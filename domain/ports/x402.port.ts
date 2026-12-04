import type { EvmAddress, HexString } from "@/domain/value-objects/chain-primitives"

export interface X402PaymentAccept {
  scheme?: "exact" | "escrow"
  network: string
  chainId: number
  tokenAddress: EvmAddress
  symbol: string
  decimals: number
  amountWei: string
  payeeAddress: EvmAddress
  escrowAddress?: EvmAddress
  feeCurrency?: EvmAddress
  facilitatorUrl?: string
  minipayAddCashUrl?: string
}

export interface X402PaymentSpec {
  x402Version: string
  orderId: string
  accepts: X402PaymentAccept[]
  memo?: string
  expiresAt?: number
}

export interface X402Port {
  generateChallenge(
    orderId: string,
    amountWei: bigint,
    escrowAddress: EvmAddress,
  ): X402PaymentSpec

  verifyPaymentProof(
    orderId: string,
    paymentHeader: string,
  ): Promise<{ valid: boolean; txHash?: HexString; error?: string }>
}
