import crypto from "node:crypto"
import { NextResponse } from "next/server"
import { z } from "zod"
import { getAddress, isAddress, parseUnits, type Address } from "viem"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { productUSDM } from "@/lib/pricing"
import { resolveEffectiveProductPricing } from "@/domain/value-objects/promotional-pricing"
import { USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import {
  isWorkerConfigured,
  createEscrowForOrder,
} from "@/lib/settlement/escrow"
import { generateX402Challenge } from "@/lib/x402"
import {
  buildMiniPayChallengeExtension,
  buildX402ChallengeHeaders,
} from "@/infrastructure/adapters/x402/celo-x402.adapter"
import {
  computeSaltedHash,
  encryptVaultData,
  generateUserSalt,
  maskAddress,
  normalizeAddress,
  normalizePhone,
} from "@/lib/vault/crypto"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const ExpressX402Schema = z.object({
  productId: z.string().uuid("ID de producto inválido"),
  quantity: z
    .number()
    .int("La cantidad debe ser un número entero")
    .min(1, "La cantidad mínima es 1")
    .max(99, "La cantidad máxima por compra express es 99"),
  shippingAddress: z
    .string()
    .trim()
    .min(5, "Ingresa una dirección de entrega más detallada")
    .max(240, "La dirección de entrega es demasiado larga"),
  municipality: z
    .string()
    .trim()
    .min(2, "Indica el municipio o ciudad de entrega")
    .max(80, "El nombre del municipio es demasiado largo"),
})

export type ExpressX402Input = z.infer<typeof ExpressX402Schema>

interface BuyerProfileRow {
  role: string | null
  primary_address: string | null
  phone?: string | null
}

interface ProductRow {
  id: string
  owner_id: string | null
  title: string
  price_cents: number | null
  compare_at_price_cents?: number | null
  promo_ends_at?: string | null
  price_USDM: number | string | null
  currency: string | null
  stock: number | null
  active: boolean | null
}

interface ExistingVaultRow {
  user_salt: string
  contact_hash: string | null
  reception_pin_ciphertext?: string | null
  reception_pin_iv?: string | null
  reception_pin_tag?: string | null
  reception_pin_attempts?: number | null
  reception_pin_verified_at?: string | null
}

function buildPurchaseRef(): string {
  const now = new Date()
  const yy = String(now.getUTCFullYear()).slice(-2)
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(now.getUTCDate()).padStart(2, "0")
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase()
  return `LNK-${yy}${mm}${dd}-${suffix}`
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    // 1. Authenticate caller via Supabase session
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        {
          ok: false,
          error: "unauthorized",
          message: "Inicia sesión para completar tu compra express con x402.",
        },
        { status: 401 },
      )
    }

    // 2. Enforce buyer role ("client")
    const admin = createAdminClient()
    const { data: buyerProfile, error: profileErr } = await admin
      .from("profiles")
      .select("role, primary_address, phone")
      .eq("id", user.id)
      .maybeSingle<BuyerProfileRow>()

    if (profileErr || !buyerProfile || buyerProfile.role !== "client") {
      return NextResponse.json(
        {
          ok: false,
          error: "forbidden_role",
          message: "Solo las cuentas de comprador pueden realizar compras express.",
        },
        { status: 403 },
      )
    }

    // 3. Parse and validate request body with Zod
    let rawBody: unknown = null
    try {
      rawBody = await req.json()
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_json",
          message: "El cuerpo de la solicitud no es un JSON válido.",
        },
        { status: 400 },
      )
    }

    const parsed = ExpressX402Schema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message: parsed.error.issues[0]?.message ?? "Parámetros de compra inválidos.",
          issues: parsed.error.issues,
        },
        { status: 400 },
      )
    }

    const { productId, quantity, shippingAddress, municipality } = parsed.data

    // 4. Load active product and enforce stock + no self-buy
    let product: ProductRow | null = null
    let productErr: { code?: string | null; message?: string | null } | null = null
    const fullProductRes = await admin
      .from("products")
      .select("id, owner_id, title, price_cents, compare_at_price_cents, promo_ends_at, price_USDM, currency, stock, active")
      .eq("id", productId)
      .maybeSingle<ProductRow>()
    product = fullProductRes.data
    productErr = fullProductRes.error
    if (productErr && (productErr.code === "42703" || productErr.code === "PGRST204")) {
      const legacyProductRes = await admin
        .from("products")
        .select("id, owner_id, title, price_cents, price_USDM, currency, stock, active")
        .eq("id", productId)
        .maybeSingle<ProductRow>()
      product = legacyProductRes.data
      productErr = legacyProductRes.error
    }

    if (productErr || !product || product.active === false) {
      return NextResponse.json(
        {
          ok: false,
          error: "product_unavailable",
          message: "El producto no existe o ya no está activo.",
        },
        { status: 404 },
      )
    }

    if (!product.owner_id) {
      return NextResponse.json(
        {
          ok: false,
          error: "product_missing_owner",
          message: "Este producto no tiene un comercio válido asignado.",
        },
        { status: 409 },
      )
    }

    if (product.owner_id === user.id) {
      return NextResponse.json(
        {
          ok: false,
          error: "self_purchase_forbidden",
          message: "No puedes comprar tu propio producto.",
        },
        { status: 403 },
      )
    }

    const currentStock = typeof product.stock === "number" ? product.stock : 0
    if (currentStock < quantity) {
      return NextResponse.json(
        {
          ok: false,
          error: "insufficient_stock",
          message: "No hay suficiente inventario disponible para la cantidad solicitada.",
        },
        { status: 409 },
      )
    }

    // 5. Compute canonical USDm wei + COPm display amount (honoring promo expiration)
    const currency = product.currency ?? "COP"
    const rawUnitPriceCents = typeof product.price_cents === "number" ? product.price_cents : 0
    const effectivePricing = resolveEffectiveProductPricing({
      priceCents: rawUnitPriceCents,
      compareAtPriceCents: product.compare_at_price_cents,
      promoEndsAt: product.promo_ends_at,
      priceUSDM: product.price_USDM,
    })
    const unitPriceCents = effectivePricing.priceCents
    const unitUsdm = productUSDM(unitPriceCents, currency, effectivePricing.priceUSDM)
    if (!Number.isFinite(unitUsdm) || unitUsdm <= 0) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_product_price",
          message: "El producto no tiene un precio válido para liquidación.",
        },
        { status: 400 },
      )
    }

    const unitWei = parseUnits(unitUsdm.toFixed(6), 18)
    const amountWei = unitWei * BigInt(quantity)
    const usdmAmount = USDMWeiToHuman(amountWei)
    const copAmount = formatCopm(amountWei)

    // 6. Atomically reserve stock via reserve_stock RPC
    const { data: reserved, error: reserveErr } = await admin.rpc("reserve_stock", {
      p_product_id: product.id,
      p_qty: quantity,
    })

    if (reserveErr || reserved !== true) {
      return NextResponse.json(
        {
          ok: false,
          error: "insufficient_stock",
          message: "El inventario cambió mientras procesábamos tu compra. Intenta de nuevo.",
        },
        { status: 409 },
      )
    }

    // 7. Zero-PII Ley 1581 encrypted delivery vault (never persist raw PII in orders or logs)
    const { data: existingVault } = await admin
      .from("delivery_vault")
      .select(
        "user_salt, contact_hash, reception_pin_ciphertext, reception_pin_iv, reception_pin_tag, reception_pin_attempts, reception_pin_verified_at",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<ExistingVaultRow>()

    const userSalt = existingVault?.user_salt ?? generateUserSalt()
    const combinedAddress = `${shippingAddress}, ${municipality}`
    const normAddress = normalizeAddress(combinedAddress)
    const addressHash = computeSaltedHash(normAddress, userSalt)

    const fallbackContactSeed =
      normalizePhone(buyerProfile.phone) || user.email?.trim().toLowerCase() || user.id
    const contactHash =
      existingVault?.contact_hash ?? computeSaltedHash(fallbackContactSeed, userSalt)

    const encryptedDelivery = encryptVaultData({
      streetAddress: shippingAddress,
      city: municipality,
      normalizedAddress: normAddress,
      source: "express_x402",
    })

    const { data: vaultRow, error: vaultErr } = await admin
      .from("delivery_vault")
      .insert({
        user_id: user.id,
        order_id: null,
        user_salt: userSalt,
        address_hash: addressHash,
        contact_hash: contactHash,
        encrypted_data: encryptedDelivery.ciphertext,
        iv: encryptedDelivery.iv,
        auth_tag: encryptedDelivery.authTag,
        key_version: 1,
        reception_pin_ciphertext: existingVault?.reception_pin_ciphertext ?? null,
        reception_pin_iv: existingVault?.reception_pin_iv ?? null,
        reception_pin_tag: existingVault?.reception_pin_tag ?? null,
        reception_pin_attempts: existingVault?.reception_pin_attempts ?? 0,
        reception_pin_verified_at: existingVault?.reception_pin_verified_at ?? null,
      })
      .select("id")
      .single<{ id: string }>()

    if (vaultErr || !vaultRow) {
      console.error("[express-x402] delivery_vault insert failed:", vaultErr?.message ?? "unknown")
      // Restore reserved stock on failure
      await admin
        .from("products")
        .update({ stock: currentStock })
        .eq("id", product.id)
      return NextResponse.json(
        {
          ok: false,
          error: "vault_creation_failed",
          message: "No pudimos proteger tus datos de entrega en la bóveda segura.",
        },
        { status: 500 },
      )
    }

    const vaultId = vaultRow.id
    const purchaseRef = buildPurchaseRef()
    const maskedDeliveryLabel = maskAddress(shippingAddress)

    // 8. Create order + order_items + order_events
    const { data: createdOrder, error: orderErr } = await admin
      .from("orders")
      .insert({
        client_id: user.id,
        shopkeeper_id: product.owner_id,
        source: "direct",
        status: "pending",
        qty: quantity,
        amount_USDM_wei: amountWei.toString(),
        total_USDM_wei: amountWei.toString(),
        shipping_address: maskedDeliveryLabel,
        delivery_vault_id: vaultId,
        delivery_address_hash: addressHash,
        delivery_contact_hash: contactHash,
        purchase_ref: purchaseRef,
        payment_rail: "celo_onchain",
        protocol_fee_bps: 100,
      })
      .select("id")
      .single<{ id: string }>()

    if (orderErr || !createdOrder) {
      console.error("[express-x402] order creation failed:", orderErr?.message ?? "unknown")
      await admin
        .from("products")
        .update({ stock: currentStock })
        .eq("id", product.id)
      return NextResponse.json(
        {
          ok: false,
          error: "order_creation_failed",
          message: "No pudimos registrar la orden express. Intenta de nuevo.",
        },
        { status: 500 },
      )
    }

    const orderId = createdOrder.id

    // Link vault record and buyer profile metadata (non-blocking if profile update lags)
    await Promise.allSettled([
      admin.from("delivery_vault").update({ order_id: orderId }).eq("id", vaultId),
      admin
        .from("profiles")
        .update({
          delivery_vault_id: vaultId,
          delivery_address_hash: addressHash,
          delivery_contact_hash: contactHash,
          delivery_address: maskedDeliveryLabel,
        })
        .eq("id", user.id),
      admin.from("order_items").insert({
        order_id: orderId,
        product_id: product.id,
        shopkeeper_id: product.owner_id,
        title_snapshot: product.title,
        quantity,
        unit_price_cents: unitPriceCents,
        currency,
        unit_price_USDM_wei: unitWei.toString(),
        line_total_USDM_wei: amountWei.toString(),
      }),
      admin.from("order_events").insert({
        order_id: orderId,
        actor_id: user.id,
        event_type: "created",
        payload: {
          status: "pending",
          source: "express_x402",
          total_USDM_wei: amountWei.toString(),
          purchase_ref: purchaseRef,
        },
      }),
    ])

    // 9. Initialize LanarkEscrow on-chain when settlement worker & both wallets are ready
    let escrowAddress: Address | null = null
    if (isWorkerConfigured()) {
      const { data: sellerProfile } = await admin
        .from("profiles")
        .select("primary_address")
        .eq("id", product.owner_id)
        .maybeSingle<{ primary_address: string | null }>()

      const buyerWallet = buyerProfile.primary_address
      const sellerWallet = sellerProfile?.primary_address ?? null

      if (
        buyerWallet &&
        sellerWallet &&
        isAddress(buyerWallet) &&
        isAddress(sellerWallet) &&
        buyerWallet.toLowerCase() !== sellerWallet.toLowerCase()
      ) {
        try {
          const { escrow, txHash } = await createEscrowForOrder({
            orderId,
            buyer: getAddress(buyerWallet),
            seller: getAddress(sellerWallet),
            amountWei,
          })
          escrowAddress = escrow
          await admin
            .from("orders")
            .update({ escrow_address: escrow, status: "awaiting_settlement" })
            .eq("id", orderId)

          if (txHash) {
            await admin.from("order_events").insert({
              order_id: orderId,
              actor_id: user.id,
              event_type: "escrow_created",
              payload: { escrow, status: "awaiting_settlement", source: "express_x402" },
              tx_hash: txHash,
            })
          }
        } catch (escrowErr) {
          console.error(
            "[express-x402] escrow initialization failed:",
            escrowErr instanceof Error ? escrowErr.message : String(escrowErr),
          )
        }
      }
    }

    // 10. Emit HTTP 402 Payment Required challenge for immediate single-signature settlement
    const challenge =
      escrowAddress && isAddress(escrowAddress)
        ? generateX402Challenge({
            orderId,
            amountWei,
            escrowAddress,
            memo: `LANARK Express x402 · ${purchaseRef}`,
          })
        : null

    const minipayExtension = buildMiniPayChallengeExtension(usdmAmount)
    const x402Payload = challenge
      ? {
          ...challenge.body,
          minipay: minipayExtension,
        }
      : {
          x402Version: "1.0" as const,
          orderId,
          amountWei: amountWei.toString(),
          amountHuman: usdmAmount,
          currency: "USDm" as const,
          accepts: [],
          minipay: minipayExtension,
        }

    const headers = buildX402ChallengeHeaders(
      challenge ? challenge.headers : { "Content-Type": "application/json" },
    )

    return new NextResponse(
      JSON.stringify({
        ok: false,
        paymentRequired: true,
        orderId,
        purchaseRef,
        escrowAddress,
        amountWei: amountWei.toString(),
        usdmAmount,
        copAmount,
        x402: x402Payload,
      }),
      {
        status: 402,
        headers,
      },
    )
  } catch (err) {
    console.error(
      "[express-x402] unhandled error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      {
        ok: false,
        error: "internal_error",
        message: "Ocurrió un error inesperado al iniciar la compra express.",
      },
      { status: 500 },
    )
  }
}
