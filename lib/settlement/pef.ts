/**
 * Proof of Exchange & Fulfillment (PEF) Domain Service
 *
 * Enforces cryptographic proof binding between buyer intent, encrypted vault
 * delivery digests, and on-chain LanarkEscrow state transitions:
 * - State.Funded (1): On-chain deposit verification
 * - State.Released (2): On-chain release verification
 *
 * Strict TypeScript: zero any, zero @ts-ignore.
 */

import { z } from "zod"
import { keccak256, stringToBytes, type Address, type Hex } from "viem"
import {
  EscrowState,
  verifyDepositOnChain,
  verifyReleaseOnChain,
  readEscrowState,
} from "./escrow"

// ============================================================================
// Schemas & Types
// ============================================================================

export const PefIntentSchema = z.object({
  productId: z.string().uuid(),
  clientId: z.string().uuid(),
  quantity: z.number().int().positive(),
  unitPriceUSDMWei: z.string().regex(/^\d+$/),
  intentText: z.string().min(1).max(2000),
  addressHash: z.string().min(1).max(200),
  ttlSeconds: z.number().int().min(60).max(3600).default(900),
})

export type PefIntent = z.infer<typeof PefIntentSchema>

export interface PefVerificationResult {
  verified: boolean
  escrowState: EscrowState | null
  error?: string
  blockNumber?: bigint
}

// ============================================================================
// Cryptographic Hash Derivation
// ============================================================================

/**
 * Computes a salted, user-bound, non-reversible PEF delivery digest.
 * Prevents hash collisions and unauthorized rainbow table mapping (SEC-03).
 */
export function computePefAddressHash(
  userSalt: string,
  userId: string,
  rawAddressHash: string,
): Hex {
  if (!userSalt || userSalt.trim().length < 8) {
    throw new Error("invalid_salt: PEF salt must be configured")
  }
  const payload = `${userSalt}:${userId}:${rawAddressHash}`
  return keccak256(stringToBytes(payload))
}

// ============================================================================
// On-Chain Escrow Verification
// ============================================================================

/**
 * Verifies that the order escrow has transitioned to State.Funded (1)
 * with a valid, non-reverted on-chain transaction receipt.
 */
export async function verifyPefDepositReceipt(
  escrowAddress: Address,
  depositTxHash: Hex,
  expectedAmountWei?: bigint,
): Promise<PefVerificationResult> {
  const result = await verifyDepositOnChain(
    escrowAddress,
    depositTxHash,
    expectedAmountWei,
  )
  return {
    verified: result.verified,
    escrowState: result.state,
    error: result.error,
    blockNumber: result.blockNumber,
  }
}

/**
 * Verifies that the order escrow has transitioned to State.Released (2)
 * with a valid, non-reverted on-chain transaction receipt.
 */
export async function verifyPefReleaseReceipt(
  escrowAddress: Address,
  releaseTxHash: Hex,
): Promise<PefVerificationResult> {
  const result = await verifyReleaseOnChain(escrowAddress, releaseTxHash)
  return {
    verified: result.verified,
    escrowState: result.state,
    error: result.error,
  }
}

/**
 * Reads live on-chain escrow state for PEF reconciliation.
 */
export async function checkPefEscrowState(
  escrowAddress: Address,
): Promise<EscrowState | null> {
  const rawState = await readEscrowState(escrowAddress)
  return rawState !== null ? (rawState as EscrowState) : null
}
