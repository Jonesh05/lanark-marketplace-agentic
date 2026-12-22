import { NextResponse } from "next/server"
import { z } from "zod"
import { getAddress, parseUnits, type Address, type Hex } from "viem"
import { createAdminClient } from "@/lib/supabase/admin"
import { createClient } from "@/lib/supabase/server"
import { ensureOrderFundedEventAndPin } from "@/lib/vault/funded-pin"
import { productUSDM } from "@/lib/pricing"
import {
  verifyPaymentProof,
  type OrderVerificationTarget,
} from "@/lib/x402"
import {
  isWorkerConfigured,
  createEscrowForOrder,
} from "@/lib/settlement/escrow"
import { explorerTxUrl, USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import { notifyOrderParties } from "@/lib/notify/contacts"
import {
  buildMiniPayChallengeExtension,
  buildX402ChallengeHeaders,
} from "@/infrastructure/adapters/x402/celo-x402.adapter"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const SettleBodySchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  paymentProof: z.string().optional(),
  txHash: z.string().optional(),
})

const TERMINAL_UNPAYABLE_STATUSES = new Set([
  "cancelled",
  "canceled",
  "failed",
  "refunded",
  "disputed",
])

interface DbOrderRow {
  id: string
  client_id: string
  shopkeeper_id: string
  status: string
  amount_USDM_wei: string | null
  total_USDM_wei: string | null
  escrow_address: string | null
  deposit_tx_hash: string | null
  tx_hash: string | null
  release_tx_hash: string | null
  purchase_ref: string | null
  delivery_vault_id: string | null
}

interface DbOrderItemRow {
  line_total_USDM_wei: string | null
  unit_price_cents: number | null
  quantity: number | null
  currency: string | null
}

function extractHeaderPaymentProof(
  req: Request,
  bodyProof?: string,
  bodyTxHash?: string,
): string | null {
  return (
    req.headers.get("X-PAYMENT") ??
    req.headers.get("PAYMENT-SIGNATURE") ??
    req.headers.get("x-payment") ??
    bodyProof ??
    bodyTxHash ??
    null
  )
}

type X402ContextResult =
  | { ok: false; response: NextResponse }
  | {
      ok: true
      supabase: ReturnType<typeof createAdminClient>
      order: DbOrderRow
      amountWei: bigint
      callerUserId: string | null
    }

async function resolveX402OrderContext(orderId: string): Promise<X402ContextResult> {
  const supabase = createAdminClient()
  const { data: order, error: orderErr } = await supabase
    .from("orders")
    .select(
      "id, client_id, shopkeeper_id, status, amount_USDM_wei, total_USDM_wei, escrow_address, deposit_tx_hash, tx_hash, release_tx_hash, purchase_ref, delivery_vault_id",
    )
    .eq("id", orderId)
    .single<DbOrderRow>()

  if (orderErr || !order) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "order_not_found", message: "La orden especificada no existe." },
        { status: 404 },
      ),
    }
  }

  let callerUserId: string | null = null
  try {
    const userClient = await createClient()
    const {
      data: { user },
    } = await userClient.auth.getUser()
    callerUserId = user?.id ?? null
  } catch (authErr) {
    console.warn(
      "[x402/settle] no interactive session context:",
      authErr instanceof Error ? authErr.message : String(authErr),
    )
  }

  if (!callerUserId) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "unauthorized", message: "Debes iniciar sesión para liquidar esta orden." },
        { status: 401 },
      ),
    }
  }

  if (callerUserId !== order.client_id) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "forbidden", message: "No tienes permiso para liquidar esta orden." },
        { status: 403 },
      ),
    }
  }

  if (TERMINAL_UNPAYABLE_STATUSES.has(order.status)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          ok: false,
          error: "invalid_order_status",
          status: order.status,
          message: "Esta orden ya no admite nuevos pagos.",
        },
        { status: 409 },
      ),
    }
  }

  const amountWeiStr = order.total_USDM_wei ?? order.amount_USDM_wei ?? "0"
  let amountWei = BigInt(amountWeiStr.split(".")[0] || "0")
  if (amountWei <= BigInt(0)) {
    const { data: itemRows } = await supabase
      .from("order_items")
      .select("line_total_USDM_wei, unit_price_cents, quantity, currency")
      .eq("order_id", order.id)
    let itemsWei = BigInt(0)
    for (const item of (itemRows ?? []) as DbOrderItemRow[]) {
      const lineStr = item.line_total_USDM_wei?.split(".")[0]
      if (lineStr && /^\d+$/.test(lineStr) && BigInt(lineStr) > BigInt(0)) {
        itemsWei += BigInt(lineStr)
      } else if (typeof item.unit_price_cents === "number" && item.unit_price_cents > 0) {
        const qty = Math.max(1, item.quantity ?? 1)
        const usdm = productUSDM(item.unit_price_cents * qty, item.currency ?? "COP")
        itemsWei += parseUnits(usdm.toFixed(6), 18)
      }
    }
    if (itemsWei > BigInt(0)) {
      amountWei = itemsWei
    }
  }

  if (amountWei <= BigInt(0)) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "invalid_order_amount", message: "El total de la orden no es válido." },
        { status: 400 },
      ),
    }
  }

  return { ok: true, supabase, order, amountWei, callerUserId }
}

export async function POST(req: Request) {
  try {
    let rawBody: unknown = {}
    try {
      rawBody = await req.json()
    } catch {
      rawBody = {}
    }

    // Allow orderId in query parameter or request body
    const url = new URL(req.url)
    const orderIdQuery = url.searchParams.get("orderId")
    const candidateBody = {
      ...(typeof rawBody === "object" && rawBody !== null ? rawBody : {}),
      ...(orderIdQuery ? { orderId: orderIdQuery } : {}),
    }

    const parsed = SettleBodySchema.safeParse(candidateBody)
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "invalid_payload", details: parsed.error.issues[0]?.message },
        { status: 400 },
      )
    }

    const ctx = await resolveX402OrderContext(parsed.data.orderId)
    if (!ctx.ok) return ctx.response

    const { supabase, order, amountWei, callerUserId } = ctx

    // Only authenticated order owners may trigger gas-consuming on-chain escrow deployment.
    if (!order.escrow_address) {
      if (callerUserId !== order.client_id) {
        return NextResponse.json(
          {
            ok: false,
            error: "unauthorized_escrow_init",
            message: "Inicia sesión como comprador para inicializar el contrato de garantía.",
          },
          { status: 401 },
        )
      }

      if (isWorkerConfigured()) {
        try {
          const { data: buyerProfile } = await supabase
            .from("profiles").select("primary_address").eq("id", order.client_id).single()
          const { data: sellerProfile } = await supabase
            .from("profiles").select("primary_address").eq("id", order.shopkeeper_id).single()

          const buyer = buyerProfile?.primary_address as Address | undefined
          const seller = sellerProfile?.primary_address as Address | undefined

          if (buyer && seller && buyer.toLowerCase() !== seller.toLowerCase()) {
            const { escrow, txHash } = await createEscrowForOrder({
              orderId: order.id,
              buyer: getAddress(buyer),
              seller: getAddress(seller),
              amountWei,
            })
            order.escrow_address = escrow
            await supabase
              .from("orders")
              .update({ escrow_address: escrow, status: "awaiting_settlement" })
              .eq("id", order.id)
            if (txHash) {
              await supabase.from("order_events").insert({
                order_id: order.id,
                actor_id: order.client_id,
                event_type: "escrow_created",
                payload: { escrow, status: "awaiting_settlement" },
                tx_hash: txHash,
              })
            }
          }
        } catch (err) {
          console.error("[x402/settle] escrow deployment failed:", err)
        }
      }
    }

    // Determine payment proof from X-PAYMENT, PAYMENT-SIGNATURE, or body
    const headerValue = extractHeaderPaymentProof(
      req,
      parsed.data.paymentProof,
      parsed.data.txHash,
    )

    if (!callerUserId && !headerValue && !order.escrow_address) {
      return NextResponse.json(
        { ok: false, error: "unauthorized", message: "Autenticación o prueba X-PAYMENT requerida." },
        { status: 401 },
      )
    }

    const verificationTarget: OrderVerificationTarget = {
      id: order.id,
      status: order.status,
      total_USDM_wei: amountWei.toString(),
      escrow_address: order.escrow_address,
      deposit_tx_hash: order.deposit_tx_hash,
      tx_hash: order.tx_hash,
      release_tx_hash: order.release_tx_hash,
    }

    const verification = await verifyPaymentProof({
      order: verificationTarget,
      headerValue,
    })

    // 1. Missing payment proof -> emit HTTP 402 challenge with MiniPay CIP-64 metadata
    if (verification.status === 402) {
      const challengePayload = {
        ...verification.body,
        minipay: buildMiniPayChallengeExtension(verification.body.amountHuman),
      }
      return new NextResponse(JSON.stringify(challengePayload), {
        status: 402,
        headers: buildX402ChallengeHeaders(verification.headers),
      })
    }

    // 2. Invalid header format -> HTTP 400
    if (verification.status === 400) {
      return NextResponse.json(verification.body, { status: 400 })
    }

    // 3. Reverted, underfunded, wrong target -> HTTP 422
    if (verification.status === 422) {
      return NextResponse.json(verification.body, { status: 422 })
    }

    // 4. Success -> HTTP 200
    if (verification.status === 200) {
      if (verification.body.idempotent) {
        return NextResponse.json(verification.body, { status: 200 })
      }

      const verifiedTxHash = (verification.body.txHash ?? headerValue) as Hex

      // Atomically update DB state to escrowed with verified on-chain deposit tx
      await supabase
        .from("orders")
        .update({
          status: "escrowed",
          deposit_tx_hash: verifiedTxHash,
          tx_hash: verifiedTxHash,
        })
        .eq("id", order.id)

      await supabase.from("order_events").insert({
        order_id: order.id,
        actor_id: order.client_id,
        event_type: "deposited",
        payload: { status: "escrowed", mode: "x402_paybox" },
        tx_hash: verifiedTxHash,
      })

      // Generate delivery PIN & sync encrypted vault for pickup verification
      let pinCreated = false
      try {
        const vaultResult = await ensureOrderFundedEventAndPin({
          orderId: order.id,
          clientId: order.client_id,
          txHash: verifiedTxHash,
          deliveryVaultId: order.delivery_vault_id,
          emitNotification: false,
        })
        pinCreated = Boolean(vaultResult.pin)
      } catch (vaultErr) {
        console.error("[x402/settle] vault PIN generation failed:", vaultErr)
      }

      // Send email + SMS/webhook notifications to buyer and shopkeeper
      try {
        const ref = order.purchase_ref ?? order.id.slice(0, 8)
        const txUrl = explorerTxUrl(verifiedTxHash)
        const amountUsdm = USDMWeiToHuman(amountWei)
        const amountCopm = formatCopm(amountWei)

        await notifyOrderParties(supabase, {
          orderId: order.id,
          clientId: order.client_id,
          shopkeeperId: order.shopkeeper_id,
          deliveryVaultId: order.delivery_vault_id,
          purchaseRef: ref,
          amountUsdm,
          amountCopm,
          amountWei: amountWei.toString(),
          escrowAddress: order.escrow_address,
          txUrl,
          kind: "order_paid",
          buyerSubject: `Pago confirmado vía x402 · ${ref}`,
          buyerBody: `LANARK: confirmamos tu pago de ${amountCopm} (${amountUsdm} USDm) para el pedido ${ref}. Tu PIN de entrega de 4 dígitos ya está disponible en tu panel. Comprobante: ${txUrl}`,
          shopkeeperSubject: `Pago confirmado vía x402 · prepara el envío ${ref}`,
          shopkeeperBody: `LANARK Comercio: recibimos el pago de ${amountCopm} (${amountUsdm} USDm) para el pedido ${ref}. Revisa los datos de entrega en tu panel, despacha y valida el PIN de 4 dígitos al entregar. Comprobante: ${txUrl}`,
        })
      } catch (notifyErr) {
        console.warn(
          "[x402/settle] notification delivery warning:",
          notifyErr instanceof Error ? notifyErr.message : String(notifyErr),
        )
      }

      return NextResponse.json(
        {
          ok: true,
          status: "escrowed",
          orderId: order.id,
          depositTxHash: verifiedTxHash,
          explorerUrl: explorerTxUrl(verifiedTxHash),
          escrowState: 1, // State.Funded
          pinCreated,
        },
        { status: 200 },
      )
    }

    return NextResponse.json({ ok: false, error: "unknown_state" }, { status: 500 })
  } catch (err) {
    console.error("[x402/settle] unhandled error:", err)
    return NextResponse.json(
      { ok: false, error: "internal_error" },
      { status: 500 },
    )
  }
}

export async function GET(req: Request) {
  // Strictly read-only HTTP 402 challenge or status probe: never deploys contracts or mutates DB.
  const url = new URL(req.url)
  const parsed = SettleBodySchema.safeParse({ orderId: url.searchParams.get("orderId") })
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "invalid_order_id", details: parsed.error.issues[0]?.message },
      { status: 400 },
    )
  }

  const ctx = await resolveX402OrderContext(parsed.data.orderId)
  if (!ctx.ok) return ctx.response

  const { order, amountWei, callerUserId } = ctx
  if (!order.escrow_address && callerUserId !== order.client_id) {
    return NextResponse.json(
      {
        ok: false,
        error: "escrow_pending",
        message: "El comprador autenticado debe inicializar la orden primero vía POST.",
      },
      { status: 409 },
    )
  }

  const verification = await verifyPaymentProof({
    order: {
      id: order.id,
      status: order.status,
      total_USDM_wei: amountWei.toString(),
      escrow_address: order.escrow_address,
      deposit_tx_hash: order.deposit_tx_hash,
      tx_hash: order.tx_hash,
      release_tx_hash: order.release_tx_hash,
    },
    headerValue: null,
  })

  if (verification.status === 402) {
    const challengePayload = {
      ...verification.body,
      minipay: buildMiniPayChallengeExtension(verification.body.amountHuman),
    }
    return new NextResponse(JSON.stringify(challengePayload), {
      status: 402,
      headers: buildX402ChallengeHeaders(verification.headers),
    })
  }

  if (verification.status === 200) {
    const existingTx = order.deposit_tx_hash ?? order.tx_hash ?? order.release_tx_hash
    return NextResponse.json(
      {
        ok: true,
        idempotent: true,
        status: order.status,
        orderId: order.id,
        ...(existingTx ? { explorerUrl: explorerTxUrl(existingTx) } : {}),
      },
      { status: 200 },
    )
  }

  return NextResponse.json(verification.body, { status: verification.status })
}
