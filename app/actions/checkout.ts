"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { USDMWeiToHuman } from "@/lib/celo"
import { formatCopm, safeWei } from "@/lib/currency"
import { notifyOrderParties } from "@/lib/notify/contacts"
import {
  SupabaseTerritoryAdapter,
  TERRITORY_MESSAGES,
} from "@/infrastructure/adapters/territory/supabase-territory.adapter"
import { isStorePubliclyActive } from "@/domain/value-objects/store-visibility"

const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"])

const CheckoutTerritorySchema = z
  .object({
    countryCode: z.string().trim().min(2).max(10).optional(),
    municipalityCode: z
      .string()
      .trim()
      .regex(/^\d{5}$/, "Código DANE de municipio inválido.")
      .nullable()
      .optional(),
  })
  .optional()

const CheckoutCartSchema = z.object({
  shippingAddress: z.string().trim().min(1, "Necesitamos una dirección de entrega."),
  territory: CheckoutTerritorySchema,
})

export interface CheckoutTerritoryOptions {
  countryCode?: string
  municipalityCode?: string | null
}

interface CartStoreComplianceRow {
  readonly id: string
  readonly owner_id: string | null
  readonly country?: string | null
  readonly country_code?: string | null
  readonly kyc_status?: string | null
  readonly onboarding_stage?: string | null
}

const AuthorizeOrderSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
})

export interface CheckoutRpcResultItem {
  order_id: string
  shopkeeper_id: string
  total_USDM_wei: string
  purchase_ref: string
}

function normalizeWeiString(value: unknown): string {
  if (typeof value === "bigint") {
    return value >= BigInt(0) ? value.toString() : "0"
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return "0"
    return Math.trunc(value).toLocaleString("fullwide", { useGrouping: false })
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return "0"
    if (/^\d+$/.test(trimmed)) return trimmed
    if (/^\d+\.\d+$/.test(trimmed)) return trimmed.split(".")[0] ?? "0"
    const asNum = Number(trimmed)
    if (Number.isFinite(asNum) && asNum > 0) {
      return Math.trunc(asNum).toLocaleString("fullwide", { useGrouping: false })
    }
  }
  return "0"
}

function normalizeCheckoutOrders(raw: unknown): CheckoutRpcResultItem[] {
  if (!Array.isArray(raw)) return []
  const orders: CheckoutRpcResultItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const orderId =
      typeof rec.order_id === "string"
        ? rec.order_id
        : typeof rec.id === "string"
          ? rec.id
          : ""
    if (!orderId) continue
    const shopkeeperId =
      typeof rec.shopkeeper_id === "string" ? rec.shopkeeper_id : ""
    const totalWei = normalizeWeiString(
      rec.total_USDM_wei ??
        rec.total_usdm_wei ??
        rec.total_cusd_wei ??
        rec.amount_USDM_wei ??
        rec.amount_usdm_wei ??
        rec.amount_cusd_wei,
    )
    const purchaseRef =
      typeof rec.purchase_ref === "string" ? rec.purchase_ref : ""
    orders.push({
      order_id: orderId,
      shopkeeper_id: shopkeeperId,
      total_USDM_wei: totalWei,
      purchase_ref: purchaseRef,
    })
  }
  return orders
}

function isTransportOrTimeoutError(message: string): boolean {
  const m = message.toLowerCase()
  return (
    m.includes("timeout") ||
    m.includes("abort") ||
    m.includes("fetch failed") ||
    m.includes("network") ||
    m.includes("econnreset") ||
    m.includes("etimedout") ||
    m.includes("socket")
  )
}

async function recoverCommittedOrders(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  openCartId: string | null,
  sinceIso: string,
): Promise<CheckoutRpcResultItem[]> {
  if (!openCartId) return []
  try {
    const { data: cartRow } = await supabase
      .from("carts")
      .select("status")
      .eq("id", openCartId)
      .eq("user_id", userId)
      .maybeSingle<{ status?: string | null }>()

    if (cartRow?.status !== "ordered") return []

    const { data: recentOrders } = await supabase
      .from("orders")
      .select("*")
      .eq("client_id", userId)
      .in("status", ["preinscribed", "pending"])
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(10)

    return normalizeCheckoutOrders(recentOrders)
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "recovery_lookup_failed"
    console.warn("[checkout] post-timeout recovery skipped:", reason)
    return []
  }
}

/**
 * Direct-purchase checkout. Converts the buyer's open cart into one order per
 * shopkeeper (single-shopkeeper purchase rule), reserving stock atomically in
 * the database (checkout_cart). The order is created in 'preinscribed' state:
 * seller + shipping address + buyer are bound, but no payment has happened.
 * The buyer then authorizes payment (authorizeOrder) and confirms (confirmOrder).
 */
export async function checkoutCart(
  shippingAddress: string,
  territory?: CheckoutTerritoryOptions,
) {
  const parsed = CheckoutCartSchema.safeParse({ shippingAddress, territory })
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Dirección requerida.",
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const address = parsed.data.shippingAddress
  const territoryAdapter = new SupabaseTerritoryAdapter(supabase)

  // Validate buyer shipping country (and optional DANE municipality) against ACTIVE territory rules.
  const selectedCountry = parsed.data.territory?.countryCode ?? "CO"
  const buyerDecision = await territoryAdapter.canCheckoutInTerritory({
    countryCode: selectedCountry,
    municipalityCode: parsed.data.territory?.municipalityCode ?? null,
  })
  if (!buyerDecision.allowed) {
    return { ok: false as const, error: buyerDecision.message }
  }

  // Validate every shopkeeper's store in the buyer's open cart is verified and in an ACTIVE country.
  const { data: openCart } = await supabase
    .from("carts")
    .select("id")
    .eq("user_id", user.id)
    .eq("status", "open")
    .maybeSingle()

  if (openCart?.id) {
    const { data: cartItems } = await supabase
      .from("cart_items")
      .select("shopkeeper_id")
      .eq("cart_id", openCart.id)

    const shopkeeperIds = Array.from(
      new Set(
        (cartItems ?? [])
          .map((item) => item.shopkeeper_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    )

    if (shopkeeperIds.includes(user.id)) {
      return {
        ok: false as const,
        error: "No puedes comprar en tu propia tienda.",
      }
    }

    if (shopkeeperIds.length > 0) {
      let storeRows: CartStoreComplianceRow[] = []
      const fullStores = await supabase
        .from("stores")
        .select("id, owner_id, country, country_code, kyc_status, onboarding_stage")
        .in("owner_id", shopkeeperIds)
        .eq("active", true)

      if (!fullStores.error && Array.isArray(fullStores.data)) {
        storeRows = fullStores.data as CartStoreComplianceRow[]
      } else if (fullStores.error && MISSING_COLUMN_CODES.has(fullStores.error.code)) {
        const withoutStage = await supabase
          .from("stores")
          .select("id, owner_id, country, country_code, kyc_status")
          .in("owner_id", shopkeeperIds)
          .eq("active", true)
        if (!withoutStage.error && Array.isArray(withoutStage.data)) {
          storeRows = withoutStage.data as CartStoreComplianceRow[]
        } else if (withoutStage.error && MISSING_COLUMN_CODES.has(withoutStage.error.code)) {
          const legacyStores = await supabase
            .from("stores")
            .select("id, owner_id, country")
            .in("owner_id", shopkeeperIds)
            .eq("active", true)
          if (!legacyStores.error && Array.isArray(legacyStores.data)) {
            storeRows = legacyStores.data as CartStoreComplianceRow[]
          }
        }
      }

      for (const store of storeRows) {
        if (!isStorePubliclyActive(store)) {
          return {
            ok: false as const,
            error: TERRITORY_MESSAGES.STORE_UNVERIFIED,
          }
        }
        const storeCountry = store.country_code ?? store.country ?? "CO"
        const storeDecision = await territoryAdapter.canCheckoutInTerritory({
          countryCode: storeCountry,
        })
        if (!storeDecision.allowed) {
          return {
            ok: false as const,
            error: storeDecision.message,
          }
        }
      }
    }
  }

  const checkoutStartedAt = new Date(Date.now() - 5_000).toISOString()
  let rpcData: unknown = null
  let rpcError: {
    message: string
    code?: string | null
    details?: string | null
    hint?: string | null
  } | null = null
  try {
    const res = await supabase.rpc("checkout_cart", {
      p_shipping_address: address,
    })
    rpcData = res.data
    rpcError = res.error
  } catch (err: unknown) {
    rpcError = {
      message: err instanceof Error ? err.message : "checkout_rpc_transport_error",
      code: err instanceof Error ? err.name : "UNKNOWN",
    }
  }

  let orders: CheckoutRpcResultItem[] = []
  if (rpcError) {
    const m = rpcError.message.toLowerCase()
    if (m.includes("empty_cart"))
      return { ok: false as const, error: "Tu carrito está vacío." }
    if (m.includes("insufficient_stock"))
      return {
        ok: false as const,
        error: "Uno de los productos se quedó sin stock. Revisa tu carrito.",
      }
    if (m.includes("unpriced_product"))
      return {
        ok: false as const,
        error: "Uno de los productos no tiene un precio válido. Revisa tu carrito.",
      }
    if (m.includes("self_purchase_forbidden"))
      return {
        ok: false as const,
        error: "No puedes comprar en tu propia tienda.",
      }
    if (m.includes("store_kyc_unverified"))
      return {
        ok: false as const,
        error: TERRITORY_MESSAGES.STORE_UNVERIFIED,
      }
    if (m.includes("territory_blocked"))
      return {
        ok: false as const,
        error: TERRITORY_MESSAGES.COUNTRY_BLOCKED_COMPLIANCE,
      }
    if (m.includes("not_authenticated")) redirect("/auth/login")

    if (isTransportOrTimeoutError(rpcError.message)) {
      const recovered = await recoverCommittedOrders(
        supabase,
        user.id,
        openCart?.id ?? null,
        checkoutStartedAt,
      )
      if (recovered.length > 0) {
        orders = recovered
      } else {
        console.error("[checkout] checkout_cart transport error:", {
          code: rpcError.code ?? "TIMEOUT",
        })
        return {
          ok: false as const,
          error:
            "No pudimos confirmar tu pedido por un problema de conexión. Revisa tus pedidos en el panel antes de reintentar.",
        }
      }
    } else {
      console.error("[checkout] checkout_cart rpc failed:", {
        code: rpcError.code ?? "UNKNOWN",
        message: rpcError.message,
        details: rpcError.details ?? null,
        hint: rpcError.hint ?? null,
      })
      return {
        ok: false as const,
        error: "No pudimos crear tu orden. Intenta de nuevo.",
      }
    }
  } else {
    orders = normalizeCheckoutOrders(rpcData)
  }

  // Persist the delivery address as the buyer's reusable default so the next
  // checkout pre-fills it and the agent can reuse "my usual address".
  // Non-critical: the order is already committed, so never fail checkout here.
  try {
    await supabase
      .from("profiles")
      .update({ delivery_address: address })
      .eq("id", user.id)
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "profile_update_failed"
    console.warn("[checkout] default address persistence skipped:", reason)
  }

  // Notify buyer and shopkeeper(s) of registered purchase.
  // Non-critical: missing admin keys or slow external providers must NEVER turn
  // a committed order into a checkout error.
  try {
    const admin = createAdminClient()
    const notifyWork = Promise.allSettled(
      orders.map(async (ord) => {
        const wei = safeWei(ord.total_USDM_wei)
        const amountCopm = formatCopm(wei)
        const amountUsdm = USDMWeiToHuman(wei)
        const ref = ord.purchase_ref || ord.order_id.slice(0, 8)
        return notifyOrderParties(admin, {
          orderId: ord.order_id,
          clientId: user.id,
          shopkeeperId: ord.shopkeeper_id || null,
          purchaseRef: ref,
          amountUsdm,
          amountCopm,
          amountWei: wei.toString(),
          kind: "order_created",
          buyerSubject: `Orden registrada · ${ref}`,
          buyerBody: `LANARK: registramos tu pedido ${ref} por ${amountCopm} (${amountUsdm} USDm). Completa el pago desde tu panel para proteger tu compra en garantía.`,
          shopkeeperSubject: `Nuevo pedido recibido · ${ref}`,
          shopkeeperBody: `LANARK Comercio: recibiste un nuevo pedido ${ref} por ${amountCopm} (${amountUsdm} USDm). Te avisaremos en cuanto quede pagado para iniciar el despacho.`,
        })
      }),
    )
    await Promise.race([
      notifyWork,
      new Promise<void>((resolve) => {
        setTimeout(resolve, 2500)
      }),
    ])
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "notify_skipped"
    console.warn("[checkout] post-order notification skipped:", reason)
  }

  try {
    revalidatePath("/dashboard")
    revalidatePath("/cart")
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "revalidate_failed"
    console.warn("[checkout] revalidatePath skipped:", reason)
  }

  return {
    ok: true as const,
    orders,
  }
}

/**
 * "Authorize payment" step: moves a preinscribed order to 'pending' so the
 * buyer can sign and the settlement balance gate (confirmOrder) can run.
 */
export async function authorizeOrder(orderId: string) {
  const parsed = AuthorizeOrderSchema.safeParse({ orderId })
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "ID de orden inválido.",
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order, error } = await supabase
    .from("orders")
    .select("id, client_id, status")
    .eq("id", parsed.data.orderId)
    .single()
  if (error || !order)
    return { ok: false as const, error: "No encontramos la orden." }
  if (order.client_id !== user.id)
    return { ok: false as const, error: "Esta orden no es tuya." }
  if (order.status !== "preinscribed")
    return {
      ok: false as const,
      error: "Esta orden ya no está pendiente de autorización.",
      status: order.status,
    }

  const { error: uerr } = await supabase
    .from("orders")
    .update({ status: "pending" })
    .eq("id", parsed.data.orderId)
    .eq("client_id", user.id)
  if (uerr)
    return { ok: false as const, error: "No pudimos autorizar el pago." }

  try {
    await supabase.from("order_events").insert({
      order_id: parsed.data.orderId,
      actor_id: user.id,
      event_type: "created",
      payload: { status: "authorized" },
    })
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "order_event_insert_failed"
    console.warn("[checkout] authorizeOrder event log skipped:", reason)
  }

  try {
    revalidatePath("/dashboard")
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "revalidate_failed"
    console.warn("[checkout] authorizeOrder revalidatePath skipped:", reason)
  }
  return { ok: true as const, status: "pending" as const }
}
