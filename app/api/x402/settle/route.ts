import { NextResponse } from "next/server"
import { z } from "zod"
import { getAddress, type Address, type Hex } from "viem"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  generateX402Challenge,
  verifyPaymentProof,
  type OrderVerificationTarget,
} from "@/lib/x402"
import {
  isWorkerConfigured,
  createEscrowForOrder,
} from "@/lib/settlement/escrow"
import { explorerTxUrl } from "@/lib/celo"
import { notifyUser } from "@/lib/notify"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const SettleBodySchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  paymentProof: z.string().optional(),
  txHash: z.string().optional(),
})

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

    const { orderId } = parsed.data
    const supabase = createAdminClient()

    const { data: order, error: orderErr } = await supabase
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, status, amount_USDM_wei, total_USDM_wei, escrow_address, deposit_tx_hash, tx_hash, release_tx_hash, purchase_ref",
      )
      .eq("id", orderId)
      .single<DbOrderRow>()

    if (orderErr || !order) {
      return NextResponse.json(
        { ok: false, error: "order_not_found", message: "La orden especificada no existe." },
        { status: 404 },
      )
    }

    const amountWeiStr = order.total_USDM_wei ?? order.amount_USDM_wei ?? "0"
    const amountWei = BigInt(amountWeiStr.split(".")[0] || "0")
    if (amountWei <= BigInt(0)) {
      return NextResponse.json(
        { ok: false, error: "invalid_order_amount", message: "El total de la orden no es válido." },
        { status: 400 },
      )
    }

    // Deploy or resolve on-chain escrow clone if not already established
    if (!order.escrow_address && isWorkerConfigured()) {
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

    // Determine payment proof from X-PAYMENT, PAYMENT-SIGNATURE, or body
    const headerValue =
      req.headers.get("X-PAYMENT") ??
      req.headers.get("PAYMENT-SIGNATURE") ??
      req.headers.get("x-payment") ??
      parsed.data.paymentProof ??
      parsed.data.txHash ??
      null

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

    // 1. Missing payment proof -> emit HTTP 402 challenge
    if (verification.status === 402) {
      return new NextResponse(JSON.stringify(verification.body), {
        status: 402,
        headers: verification.headers,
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

      // Send notification
      try {
        const { data: prof } = await supabase
          .from("profiles").select("phone").eq("id", order.client_id).single()
        const ref = order.purchase_ref ?? order.id.slice(0, 8)
        await notifyUser({
          userId: order.client_id,
          phone: prof?.phone ?? null,
          kind: "order_paid",
          orderId: order.id,
          body: `LANARK: tu compra ${ref} fue pagada vía x402 PayBox. Comprobante: ${explorerTxUrl(verifiedTxHash)}`,
        })
      } catch {
        /* best effort */
      }

      return NextResponse.json(
        {
          ok: true,
          status: "escrowed",
          orderId: order.id,
          depositTxHash: verifiedTxHash,
          explorerUrl: explorerTxUrl(verifiedTxHash),
          escrowState: 1, // State.Funded
        },
        { status: 200 },
      )
    }

    return NextResponse.json({ ok: false, error: "unknown_state" }, { status: 500 })
  } catch (err) {
    console.error("[x402/settle] unhandled error:", err)
    return NextResponse.json(
      { ok: false, error: "internal_error", details: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    )
  }
}

export async function GET(req: Request) {
  // GET /api/x402/settle?orderId=... emits the 402 challenge
  const url = new URL(req.url)
  const orderId = url.searchParams.get("orderId")
  if (!orderId) {
    return NextResponse.json({ ok: false, error: "missing_order_id" }, { status: 400 })
  }
  return POST(req)
}
