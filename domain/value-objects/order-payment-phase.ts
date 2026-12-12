// Payment phase of an order, derived from `orders.status` + `orders.payment_rail`.
//
// Two independent rails share the same `status` column:
// - celo_onchain: pending → awaiting_settlement (escrow assigned, no funds)
//   → escrowed (deposit verified) → settled (release tx to merchant).
//   `confirmed` is a legacy direct on-chain payment, finalized without escrow.
// - pse_colombia (ePayco / Davivienda): pending → settled when the gateway
//   webhook confirms. There is NO escrow, deposit or release tx on this rail.
//
// Fulfillment (`fulfillment_status`) is a separate axis and never overrides
// the payment phase.

export type PaymentPhase =
  | "awaiting_authorization" // preinscribed
  | "unpaid" // pending
  | "awaiting_deposit" // awaiting_settlement: escrow assigned, funds not deposited
  | "processing" // submitted: payment broadcast, not verified
  | "held_in_escrow" // escrowed: funds locked in Celo escrow
  | "released_onchain" // settled on celo_onchain: release tx sent to merchant
  | "paid_onchain_direct" // confirmed: legacy direct on-chain payment, final
  | "paid_gateway" // settled on pse_colombia: ePayco confirmed
  | "failed"
  | "disputed"
  | "cancelled"
  | "unknown"

export function resolvePaymentPhase(
  status: string,
  paymentRail?: string | null,
): PaymentPhase {
  switch (status) {
    case "preinscribed":
      return "awaiting_authorization"
    case "pending":
      return "unpaid"
    case "awaiting_settlement":
      return "awaiting_deposit"
    case "submitted":
      return "processing"
    case "escrowed":
      return "held_in_escrow"
    case "settled":
      return paymentRail === "pse_colombia" ? "paid_gateway" : "released_onchain"
    case "confirmed":
      return "paid_onchain_direct"
    case "failed":
      return "failed"
    case "disputed":
      return "disputed"
    case "cancelled":
      return "cancelled"
    default:
      return "unknown"
  }
}

/** Money reached the merchant (or the gateway confirmed it). Counts as a sale. */
export function isPaymentFinal(phase: PaymentPhase): boolean {
  return (
    phase === "released_onchain" ||
    phase === "paid_onchain_direct" ||
    phase === "paid_gateway"
  )
}

/** Buyer funds are secured: either locked in escrow or already final. */
export function isPaymentSecured(phase: PaymentPhase): boolean {
  return phase === "held_in_escrow" || isPaymentFinal(phase)
}

/** Only Celo escrow can be released; mirrors the guard in releaseOrder. */
export function canReleaseEscrow(status: string, paymentRail?: string | null): boolean {
  return status === "escrowed" && paymentRail !== "pse_colombia"
}
