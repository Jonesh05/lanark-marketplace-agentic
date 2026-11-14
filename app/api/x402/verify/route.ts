import { NextResponse } from "next/server"
import { z } from "zod"
import { type Address, type Hex } from "viem"
import { createAdminClient } from "@/lib/supabase/admin"
import { parsePaymentHeader } from "@/lib/x402"
import {
  readEscrowState,
  verifyDepositOnChain,
  verifyReleaseOnChain,
} from "@/lib/settlement/escrow"
import { publicClient, explorerTxUrl } from "@/lib/celo"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const VerifyQuerySchema = z.object({
  orderId: z.string().uuid().optional(),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
})

interface DbOrderVerification {
  id: string
  client_id: string
  shopkeeper_id: string
  status: string
  total_USDM_wei: string | null
  amount_USDM_wei: string | null
  escrow_address: string | null
  deposit_tx_hash: string | null
  release_tx_hash: string | null
  tx_hash: string | null
}

export async function POST(req: Request) {
  try {
    let rawBody: unknown = {}
    try {
      rawBody = await req.json()
    } catch {
      rawBody = {}
    }

    const url = new URL(req.url)
    const orderIdQuery = url.searchParams.get("orderId")
    const txHashQuery = url.searchParams.get("txHash")
    const headerValue = req.headers.get("X-PAYMENT") ?? req.headers.get("x-payment")

    let extractedTxHash: string | undefined = undefined
    if (headerValue) {
      const parsedHeader = parsePaymentHeader(headerValue)
      if (parsedHeader.ok) {
        extractedTxHash = parsedHeader.txHash
      }
    }

    const candidate = {
      ...(typeof rawBody === "object" && rawBody !== null ? rawBody : {}),
      ...(orderIdQuery ? { orderId: orderIdQuery } : {}),
      ...(txHashQuery ? { txHash: txHashQuery } : {}),
      ...(extractedTxHash ? { txHash: extractedTxHash } : {}),
    }

    const parsed = VerifyQuerySchema.safeParse(candidate)
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "invalid_parameters", details: parsed.error.issues[0]?.message },
        { status: 400 },
      )
    }

    const { orderId, txHash } = parsed.data

    if (!orderId && !txHash) {
      return NextResponse.json(
        { ok: false, error: "missing_parameters", message: "Debe proporcionar orderId o txHash." },
        { status: 400 },
      )
    }

    const supabase = createAdminClient()

    if (orderId) {
      const { data: order, error } = await supabase
        .from("orders")
        .select(
          "id, client_id, shopkeeper_id, status, amount_USDM_wei, total_USDM_wei, escrow_address, deposit_tx_hash, release_tx_hash, tx_hash",
        )
        .eq("id", orderId)
        .single<DbOrderVerification>()

      if (error || !order) {
        return NextResponse.json({ ok: false, error: "order_not_found" }, { status: 404 })
      }

      const activeTxHash = txHash ?? order.deposit_tx_hash ?? order.tx_hash
      let onChainState: number | null = null
      let depositVerified = false
      let releaseVerified = false

      if (order.escrow_address) {
        onChainState = await readEscrowState(order.escrow_address as Address)

        if (activeTxHash && /^0x[0-9a-fA-F]{64}$/.test(activeTxHash)) {
          const expectedWei = BigInt(
            (order.total_USDM_wei ?? order.amount_USDM_wei ?? "0").split(".")[0] || "0",
          )
          const depCheck = await verifyDepositOnChain(
            order.escrow_address as Address,
            activeTxHash as Hex,
            expectedWei,
          )
          depositVerified = depCheck.verified

          if (order.release_tx_hash && /^0x[0-9a-fA-F]{64}$/.test(order.release_tx_hash)) {
            const relCheck = await verifyReleaseOnChain(
              order.escrow_address as Address,
              order.release_tx_hash as Hex,
            )
            releaseVerified = relCheck.verified
          }
        }
      }

      return NextResponse.json(
        {
          ok: true,
          verified: depositVerified || order.status === "escrowed" || order.status === "settled",
          orderId: order.id,
          status: order.status,
          escrowAddress: order.escrow_address,
          escrowState: onChainState,
          depositVerified,
          releaseVerified,
          depositTxHash: order.deposit_tx_hash ?? order.tx_hash,
          releaseTxHash: order.release_tx_hash,
          explorerUrl: activeTxHash ? explorerTxUrl(activeTxHash) : null,
        },
        { status: 200 },
      )
    }

    // Bare txHash verification
    if (txHash) {
      try {
        const client = publicClient()
        const receipt = await client.getTransactionReceipt({ hash: txHash as Hex })
        if (!receipt) {
          return NextResponse.json({ ok: false, error: "transaction_not_found", txHash }, { status: 404 })
        }

        const isSuccess = receipt.status === "success"
        return NextResponse.json(
          {
            ok: true,
            verified: isSuccess,
            status: isSuccess ? "confirmed" : "reverted",
            txHash,
            blockNumber: receipt.blockNumber.toString(),
            to: receipt.to,
            explorerUrl: explorerTxUrl(txHash),
          },
          { status: isSuccess ? 200 : 422 },
        )
      } catch (err) {
        return NextResponse.json(
          { ok: false, error: "receipt_query_failed", details: err instanceof Error ? err.message : String(err) },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({ ok: false, error: "invalid_request" }, { status: 400 })
  } catch (err) {
    console.error("[x402/verify] error:", err)
    return NextResponse.json(
      { ok: false, error: "internal_error", details: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    )
  }
}

export async function GET(req: Request) {
  return POST(req)
}
