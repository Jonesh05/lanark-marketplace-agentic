"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { USDMToWei } from "@/lib/celo"
import { NegotiationBand } from "@/domain/value-objects/negotiation-band"

const PlaceOfferInput = z.object({
  product_id: z.string().uuid(),
  qty: z.coerce.number().int().min(1),
  amount_USDM: z.coerce.number().positive(),
})

const DecideOfferInput = z.object({
  offerId: z.string().uuid("ID de oferta inválido"),
  decision: z.enum(["accepted", "rejected"]),
})

interface ProductRelation {
  shopkeeper_id: string
  stock: number
}

interface OfferQueryResult {
  id: string
  product_id: string
  client_id: string
  qty: number
  amount_USDM_wei: string
  products: ProductRelation | ProductRelation[] | null
}

// Server-authoritative listing price in USDM wei.
function listingFloorWei(priceCents: number, currency: string): bigint {
  const usdRate = currency === "COP" ? 4000 : 1
  const humanUsd = priceCents / 100 / usdRate
  return USDMToWei(humanUsd)
}

export async function placeOffer(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const parsed = PlaceOfferInput.safeParse({
    product_id: formData.get("product_id"),
    qty: formData.get("qty"),
    amount_USDM: formData.get("amount_USDM"),
  })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Invalid input" }
  }

  // Server-authoritative product read: validate availability, stock, ownership
  // and price floor. The client-supplied amount is an intent, not authority.
  const { data: product } = await supabase
    .from("products")
    .select("id, price_cents, currency, stock, active, shopkeeper_id")
    .eq("id", parsed.data.product_id)
    .single()
  if (!product || !product.active) {
    return { ok: false as const, error: "Product not available" }
  }
  if (product.shopkeeper_id && product.shopkeeper_id === user.id) {
    return { ok: false as const, error: "You cannot offer on your own listing" }
  }
  if (product.stock < parsed.data.qty) {
    return { ok: false as const, error: "Not enough stock" }
  }

  const amountWei = USDMToWei(parsed.data.amount_USDM)
  const listPriceWei = listingFloorWei(product.price_cents, product.currency)

  // Enforce authoritative NegotiationBand (82%–100%) invariant
  const band = NegotiationBand.fromWei(listPriceWei)
  const validation = band.validate(amountWei)
  if (!validation.valid) {
    return {
      ok: false as const,
      error: validation.reason ?? "Offer is below the acceptable 82% minimum for this listing",
    }
  }

  const { error, data } = await supabase
    .from("offers")
    .insert({
      product_id: parsed.data.product_id,
      client_id: user.id,
      qty: parsed.data.qty,
      amount_USDM_wei: amountWei.toString(),
      status: "pending",
    })
    .select("id")
    .single()

  if (error || !data) return { ok: false as const, error: "Could not place offer" }

  revalidatePath("/dashboard")
  revalidatePath(`/marketplace/${parsed.data.product_id}`)
  return { ok: true as const, id: data.id }
}

export async function decideOffer(
  offerId: string,
  decision: "accepted" | "rejected",
) {
  const parsed = DecideOfferInput.safeParse({ offerId, decision })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Invalid input" }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: offerRaw, error: oerr } = await supabase
    .from("offers")
    .select("id, product_id, client_id, qty, amount_USDM_wei, products!inner(shopkeeper_id, stock)")
    .eq("id", parsed.data.offerId)
    .single()
  if (oerr || !offerRaw) return { ok: false as const, error: "Offer not found" }

  const offer = offerRaw as unknown as OfferQueryResult
  const productRelation = Array.isArray(offer.products) ? offer.products[0] : offer.products

  if (!productRelation || productRelation.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "Not your product" }
  }

  const { error } = await supabase
    .from("offers")
    .update({ status: parsed.data.decision, decided_at: new Date().toISOString() })
    .eq("id", parsed.data.offerId)
  if (error) return { ok: false as const, error: "Could not update offer" }

  // On acceptance, promote the offer to an order in 'pending'. The unique
  // index orders_offer_uq makes this idempotent: a duplicate accept inserts
  // nothing and is not treated as a failure.
  if (parsed.data.decision === "accepted") {
    const { error: ierr } = await supabase.from("orders").insert({
      offer_id: offer.id,
      product_id: offer.product_id,
      client_id: offer.client_id,
      shopkeeper_id: user.id,
      qty: offer.qty,
      amount_USDM_wei: offer.amount_USDM_wei,
      status: "pending",
    })
    // Ignore unique-violation (23505): order already exists for this offer.
    const errCode = (ierr as { code?: string } | null)?.code
    if (ierr && errCode !== "23505") {
      return { ok: false as const, error: "Offer accepted but order could not be created" }
    }
  }

  revalidatePath("/dashboard")
  return { ok: true as const }
}
