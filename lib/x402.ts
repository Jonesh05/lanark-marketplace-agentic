/**
 * x402 Protocol & Payment Verification for LANARK
 *
 * Implements MoonPay PayBox compatible HTTP 402 challenge generation,
 * X-PAYMENT proof verification, and flexible payment spec normalization.
 *
 * Settles strictly on Celo Mainnet (42220) using canonical USDm
 * (0x765DE816845861e75A25fCA122bb6898B8B1282a) in 18-decimal bigint wei.
 *
 * Strict TypeScript: zero any, zero @ts-ignore.
 */

import { z } from "zod"
import { getAddress, isAddress, formatUnits, parseEventLogs, type Address, type Hex } from "viem"
import { publicClient } from "@/lib/celo"

// ============================================================================
// Canonical Constants (Single Source of Truth)
// ============================================================================
export const CELO_CHAIN_ID = 42220
export const CANONICAL_USDM_TOKEN: Address = "0x765DE816845861e75A25fCA122bb6898B8B1282a"
export const USDM_DECIMALS = 18
export const EVM_TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/
export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

export const ESCROW_DEPOSITED_EVENT_ABI = [
  {
    type: "event",
    name: "Deposited",
    inputs: [
      { name: "orderRef", type: "bytes32", indexed: true },
      { name: "buyer", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
] as const

// ============================================================================
// Zod Schemas & Types
// ============================================================================
export const X402AcceptRequirementSchema = z.object({
  scheme: z.literal("exact"),
  network: z.string(),
  chainId: z.number().int(),
  token: z.string().regex(EVM_ADDRESS_RE),
  symbol: z.string(),
  decimals: z.number().int(),
  amountWei: z.string().regex(/^\d+$/),
  amountHuman: z.string(),
  payee: z.string().regex(EVM_ADDRESS_RE),
  orderId: z.string(),
  deadline: z.number().int(),
  memo: z.string().optional(),
})

export const X402ChallengeBodySchema = z.object({
  x402Version: z.literal("1.0"),
  orderId: z.string(),
  amountWei: z.string().regex(/^\d+$/),
  amountHuman: z.string(),
  currency: z.literal("USDm"),
  accepts: z.array(X402AcceptRequirementSchema).min(1),
})

export type X402AcceptRequirement = z.infer<typeof X402AcceptRequirementSchema>
export type X402ChallengeBody = z.infer<typeof X402ChallengeBodySchema>

export interface X402PaymentSpec {
  amount: string
  currency: string
  payee: string
  facilitator?: string
  memo?: string
  raw?: Record<string, unknown>
}

export interface GenerateChallengeParams {
  orderId: string
  amountWei: bigint | string | number
  escrowAddress: string
  memo?: string
  deadlineSeconds?: number
}

export interface X402ChallengeResult {
  status: 402
  headers: {
    "Content-Type": "application/json"
    "PAYMENT-REQUIRED": string
  }
  body: X402ChallengeBody
}

export type ParsePaymentHeaderResult =
  | { ok: true; txHash: Hex; payload?: Record<string, unknown> }
  | { ok: false; error: string }

export interface OrderVerificationTarget {
  id: string
  status: string
  total_USDM_wei: string | bigint | number | null
  escrow_address: string | null
  deposit_tx_hash?: string | null
  tx_hash?: string | null
  release_tx_hash?: string | null
}

export interface SimulatedReceipt {
  status: number | string
  to: string
  depositedAmountWei?: string | bigint
  blockNumber?: bigint | number
}

export type ReceiptOracle = (txHash: Hex) => Promise<SimulatedReceipt | null>

export interface VerifyPaymentProofInput {
  order: OrderVerificationTarget
  headerValue: string | null | undefined
  receiptOracle?: ReceiptOracle
}

export type VerifyPaymentProofResult =
  | {
    status: 200
    body: {
      ok: true
      idempotent?: boolean
      orderId: string
      orderStatus?: string
      status?: "escrowed"
      txHash?: string | null
      escrowState?: number
      verifiedAt?: string
    }
  }
  | {
    status: 400
    body: {
      ok: false
      error: "invalid_payment_header"
      details: string
    }
  }
  | {
    status: 402
    headers: {
      "Content-Type": "application/json"
      "PAYMENT-REQUIRED": string
    }
    body: X402ChallengeBody
  }
  | {
    status: 422
    body: {
      ok: false
      error: "transaction_not_found" | "transaction_reverted" | "invalid_escrow_target" | "insufficient_deposit_amount"
      txHash?: string
      expected?: string
      actual?: string
      expectedWei?: string
      depositedWei?: string
    }
  }

// ============================================================================
// Core Functions
// ============================================================================

/**
 * Validate a parsed spec before it is handed to a signer. Returns false when
 * the spec is unsafe to act on (missing/invalid payee or non-positive amount).
 */
export function isPaymentSpecSignable(spec: unknown): boolean {
  if (!spec || typeof spec !== "object") return false
  const s = spec as Record<string, unknown>
  if (!s.payee || typeof s.payee !== "string" || !isAddress(s.payee)) return false
  const n = Number(s.amount)
  return Number.isFinite(n) && n > 0
}

/**
 * Normalize an arbitrary payment spec object into X402PaymentSpec.
 * Handles nested payment_spec, payment, or flat root objects safely without any.
 */
export function normalizePaymentSpec(raw: unknown): X402PaymentSpec {
  const root =
    raw && typeof raw === "object"
      ? (raw as Record<string, unknown>).payment_spec ??
      (raw as Record<string, unknown>).payment ??
      raw
      : {}
  const spec = root && typeof root === "object" ? (root as Record<string, unknown>) : {}

  const amount = String(spec.amount ?? spec.value ?? spec.price ?? "0")
  const currency = String(spec.currency ?? spec.token ?? "USDm")
  const payee = String(spec.payee ?? spec.payee_address ?? spec.merchant ?? "")
  const facilitator =
    spec.facilitator !== undefined
      ? String(spec.facilitator)
      : spec.facilitator_address !== undefined
        ? String(spec.facilitator_address)
        : undefined
  const memo =
    spec.memo !== undefined
      ? String(spec.memo)
      : spec.note !== undefined
        ? String(spec.note)
        : undefined

  return {
    amount,
    currency,
    payee,
    ...(facilitator ? { facilitator } : {}),
    ...(memo ? { memo } : {}),
    raw: spec,
  }
}

/**
 * Perform a fetch and detect a 402 payment challenge. If the server
 * returns 402, parse a payment spec and return it.
 */
export async function fetchWithX402(
  input: RequestInfo,
  init?: RequestInit,
): Promise<Response | { x402: X402PaymentSpec }> {
  const res = await fetch(input, init)
  if (res.status !== 402) return res

  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    body = null
  }

  const ps = normalizePaymentSpec(body)
  return { x402: ps }
}

/**
 * Generate standard MoonPay PayBox compatible HTTP 402 challenge.
 */
export function generateX402Challenge({
  orderId,
  amountWei,
  escrowAddress,
  memo = "LANARK Escrow Settlement",
  deadlineSeconds = 3600,
}: GenerateChallengeParams): X402ChallengeResult {
  if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
    throw new Error("invalid_order_id: orderId must be a non-empty string")
  }
  const wei = typeof amountWei === "bigint" ? amountWei : BigInt(String(amountWei).split(".")[0] || "0")
  if (wei <= BigInt(0)) {
    throw new Error("invalid_amount_wei: amountWei must be strictly greater than 0")
  }
  if (!escrowAddress || !isAddress(escrowAddress)) {
    throw new Error("invalid_escrow_address: escrowAddress must be a valid EVM address")
  }

  const checksummedPayee = getAddress(escrowAddress)
  const amountHuman = Number(formatUnits(wei, USDM_DECIMALS)).toFixed(2)
  const deadline = Math.floor(Date.now() / 1000) + deadlineSeconds

  const paymentSpec: X402ChallengeBody = {
    x402Version: "1.0",
    orderId,
    amountWei: wei.toString(),
    amountHuman,
    currency: "USDm",
    accepts: [
      {
        scheme: "exact",
        network: "celo",
        chainId: CELO_CHAIN_ID,
        token: CANONICAL_USDM_TOKEN,
        symbol: "USDm",
        decimals: USDM_DECIMALS,
        amountWei: wei.toString(),
        amountHuman,
        payee: checksummedPayee,
        orderId,
        deadline,
        memo,
      },
    ],
  }

  const encodedHeader = Buffer.from(JSON.stringify(paymentSpec)).toString("base64")

  return {
    status: 402,
    headers: {
      "Content-Type": "application/json",
      "PAYMENT-REQUIRED": encodedHeader,
    },
    body: paymentSpec,
  }
}

/**
 * Parse X-PAYMENT header.
 * Supports:
 * - 0x{64 hex} txHash directly
 * - JSON string with { txHash, orderId? }
 * - Base64 encoded JSON string
 */
export function parsePaymentHeader(headerValue: string | null | undefined): ParsePaymentHeaderResult {
  if (!headerValue || typeof headerValue !== "string" || !headerValue.trim()) {
    return { ok: false, error: "missing_payment_header" }
  }
  const trimmed = headerValue.trim()

  // 1. Direct txHash
  if (EVM_TX_HASH_RE.test(trimmed)) {
    return { ok: true, txHash: trimmed as Hex }
  }

  // 2. JSON string
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === "object") {
      const p = parsed as Record<string, unknown>
      if (typeof p.txHash === "string" && EVM_TX_HASH_RE.test(p.txHash)) {
        return { ok: true, txHash: p.txHash as Hex, payload: p }
      }
    }
  } catch {
    // not raw JSON, try Base64
  }

  // 3. Base64 encoded JSON
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8")
    const parsed: unknown = JSON.parse(decoded)
    if (parsed && typeof parsed === "object") {
      const p = parsed as Record<string, unknown>
      if (typeof p.txHash === "string" && EVM_TX_HASH_RE.test(p.txHash)) {
        return { ok: true, txHash: p.txHash as Hex, payload: p }
      }
    }
  } catch {
    // not valid base64 JSON
  }

  return { ok: false, error: "malformed_payment_header" }
}

/**
 * Verify payment proof against expected order requirements and on-chain receipt.
 */
export async function verifyPaymentProof({
  order,
  headerValue,
  receiptOracle,
}: VerifyPaymentProofInput): Promise<VerifyPaymentProofResult> {
  // Idempotency: order is already escrowed or settled
  if (order.status === "escrowed" || order.status === "settled") {
    return {
      status: 200,
      body: {
        ok: true,
        idempotent: true,
        orderId: order.id,
        orderStatus: order.status,
        txHash: order.deposit_tx_hash ?? order.tx_hash ?? null,
      },
    }
  }

  // Parse header
  const parsed = parsePaymentHeader(headerValue)
  if (!parsed.ok) {
    if (parsed.error === "missing_payment_header") {
      if (!order.escrow_address || !isAddress(order.escrow_address)) {
        return {
          status: 400,
          body: {
            ok: false,
            error: "invalid_payment_header",
            details: "order_has_no_escrow_address",
          },
        }
      }
      const challenge = generateX402Challenge({
        orderId: order.id,
        amountWei: order.total_USDM_wei ?? BigInt(0),
        escrowAddress: order.escrow_address,
      })
      return {
        status: 402,
        headers: challenge.headers,
        body: challenge.body,
      }
    }
    return {
      status: 400,
      body: {
        ok: false,
        error: "invalid_payment_header",
        details: parsed.error,
      },
    }
  }

  const { txHash } = parsed

  // Fetch receipt: use simulated oracle if provided, otherwise query live Viem publicClient
  let receipt: SimulatedReceipt | null = null
  if (receiptOracle) {
    receipt = await receiptOracle(txHash)
  } else {
    try {
      const client = publicClient()
      const liveReceipt = await client.getTransactionReceipt({ hash: txHash })
      if (liveReceipt) {
        let depositedAmountWei: bigint | undefined = undefined
        try {
          const logs = parseEventLogs({
            abi: ESCROW_DEPOSITED_EVENT_ABI,
            eventName: "Deposited",
            logs: liveReceipt.logs,
          })
          const checksummedEscrow = order.escrow_address ? getAddress(order.escrow_address) : null
          const depEvent = logs.find((l) => checksummedEscrow && getAddress(l.address) === checksummedEscrow)
          if (depEvent && typeof depEvent.args.amount === "bigint") {
            depositedAmountWei = depEvent.args.amount
          }
        } catch {
          // Event log parsing failed
        }

        receipt = {
          status: liveReceipt.status === "success" ? 1 : 0,
          to: liveReceipt.to ?? "",
          blockNumber: liveReceipt.blockNumber,
          depositedAmountWei,
        }
      }
    } catch {
      receipt = null
    }
  }

  if (!receipt) {
    return {
      status: 422,
      body: { ok: false, error: "transaction_not_found", txHash },
    }
  }

  // Check transaction status
  if (receipt.status !== 1 && receipt.status !== "0x1") {
    return {
      status: 422,
      body: { ok: false, error: "transaction_reverted", txHash },
    }
  }

  // Check target contract
  if (!order.escrow_address) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "invalid_escrow_target",
        expected: "configured_escrow",
        actual: receipt.to,
      },
    }
  }

  const targetContract = getAddress(receipt.to)
  const expectedEscrow = getAddress(order.escrow_address)
  if (targetContract !== expectedEscrow) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "invalid_escrow_target",
        expected: expectedEscrow,
        actual: targetContract,
      },
    }
  }

  // Check deposited amount - never default to order.total_USDM_wei
  const expectedWei = BigInt(String(order.total_USDM_wei ?? "0").split(".")[0] || "0")
  if (receipt.depositedAmountWei === undefined || receipt.depositedAmountWei === null) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "insufficient_deposit_amount",
        expectedWei: expectedWei.toString(),
        depositedWei: "0",
      },
    }
  }

  const depositedWei = BigInt(String(receipt.depositedAmountWei).split(".")[0] || "0")
  if (depositedWei < expectedWei) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "insufficient_deposit_amount",
        expectedWei: expectedWei.toString(),
        depositedWei: depositedWei.toString(),
      },
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      orderId: order.id,
      status: "escrowed",
      txHash,
      escrowState: 1, // State.Funded
      verifiedAt: new Date().toISOString(),
    },
  }
}
