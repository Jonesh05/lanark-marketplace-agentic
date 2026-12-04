import { z } from "zod"
import type { Address, Hex } from "viem"
import type { X402PaymentSpec, X402Port } from "@/domain/ports/x402.port"
import {
  CANONICAL_USDM_TOKEN,
  CELO_CHAIN_ID,
  USDM_DECIMALS,
  EVM_TX_HASH_RE,
  generateX402Challenge,
  verifyPaymentProof,
} from "@/lib/x402"

export const MINIPAY_ADD_CASH_URL =
  "https://link.minipay.xyz/add_cash?tokens=USDM,USDT,USDC"

export const CELO_X402_FACILITATOR_DEFAULT_URL = "https://x402.celo.org"

export function resolveX402FacilitatorUrl(): string {
  const configured = process.env.X402_FACILITATOR_URL?.trim()
  return configured && /^https?:\/\//i.test(configured)
    ? configured.replace(/\/+$/, "")
    : CELO_X402_FACILITATOR_DEFAULT_URL
}

export function buildX402ChallengeHeaders(
  base: Record<string, string>,
): Record<string, string> {
  return {
    ...base,
    "X-MiniPay-Supported": "true",
    "X-Celo-Fee-Currency": CANONICAL_USDM_TOKEN,
    "X-MiniPay-Add-Cash": MINIPAY_ADD_CASH_URL,
    "X-X402-Facilitator": resolveX402FacilitatorUrl(),
  }
}

export function buildMiniPayChallengeExtension(amountHuman?: string) {
  return {
    supported: true,
    chainId: CELO_CHAIN_ID,
    feeCurrency: CANONICAL_USDM_TOKEN,
    feeCurrencySymbol: "USDm",
    amountHuman: amountHuman ?? null,
    addCashUrl: MINIPAY_ADD_CASH_URL,
    facilitatorUrl: resolveX402FacilitatorUrl(),
  }
}

const FacilitatorVerifyResponseSchema = z.object({
  isValid: z.boolean().optional(),
  valid: z.boolean().optional(),
  txHash: z.string().regex(EVM_TX_HASH_RE).optional(),
  invalidReason: z.string().optional(),
  error: z.string().optional(),
})

/**
 * Verify an EIP-3009 authorization payload against a configured Celo x402
 * facilitator (`X402_FACILITATOR_URL` or https://x402.celo.org) only when
 * explicit authorization data is supplied. Never fabricates approvals.
 */
export async function verifyWithFacilitator(params: {
  paymentPayload: Record<string, unknown>
  paymentRequirements: Record<string, unknown>
}): Promise<{ valid: boolean; txHash?: Hex; error?: string }> {
  const facilitatorUrl = resolveX402FacilitatorUrl()
  try {
    const res = await fetch(`${facilitatorUrl}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        x402Version: 1,
        paymentPayload: params.paymentPayload,
        paymentRequirements: params.paymentRequirements,
      }),
      cache: "no-store",
    })
    const json: unknown = await res.json().catch(() => null)
    const parsed = FacilitatorVerifyResponseSchema.safeParse(json)
    if (!res.ok || !parsed.success) {
      return {
        valid: false,
        error: `Facilitador x402 respondió HTTP ${res.status}`,
      }
    }
    const ok = Boolean(parsed.data.isValid ?? parsed.data.valid)
    return {
      valid: ok,
      txHash: parsed.data.txHash as Hex | undefined,
      error: ok ? undefined : (parsed.data.invalidReason ?? parsed.data.error ?? "Autorización rechazada"),
    }
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : "Error conectando con facilitador x402",
    }
  }
}

export class CeloX402Adapter implements X402Port {
  generateChallenge(
    orderId: string,
    amountWei: bigint,
    escrowAddress: Address,
  ): X402PaymentSpec {
    const challenge = generateX402Challenge({
      orderId,
      amountWei,
      escrowAddress,
    })
    const accept = challenge.body.accepts[0]
    return {
      x402Version: challenge.body.x402Version,
      orderId: challenge.body.orderId,
      accepts: [
        {
          scheme: "escrow",
          network: accept?.network ?? "celo",
          chainId: accept?.chainId ?? CELO_CHAIN_ID,
          tokenAddress: (accept?.token as Address | undefined) ?? CANONICAL_USDM_TOKEN,
          symbol: accept?.symbol ?? "USDm",
          decimals: accept?.decimals ?? USDM_DECIMALS,
          amountWei: challenge.body.amountWei,
          payeeAddress: (accept?.payee as Address | undefined) ?? escrowAddress,
          escrowAddress,
          feeCurrency: CANONICAL_USDM_TOKEN,
          facilitatorUrl: resolveX402FacilitatorUrl(),
          minipayAddCashUrl: MINIPAY_ADD_CASH_URL,
        },
      ],
      memo: accept?.memo,
      expiresAt: accept?.deadline,
    }
  }

  async verifyPaymentProof(
    orderId: string,
    paymentHeader: string,
  ): Promise<{ valid: boolean; txHash?: Hex; error?: string }> {
    const res = await verifyPaymentProof({
      order: {
        id: orderId,
        status: "awaiting_settlement",
        total_USDM_wei: "0",
        escrow_address: null,
      },
      headerValue: paymentHeader,
    })
    if (res.status === 200) {
      return { valid: true, txHash: (res.body.txHash ?? undefined) as Hex | undefined }
    }
    return {
      valid: false,
      error: "error" in res.body ? res.body.error : "payment_proof_invalid",
    }
  }
}
