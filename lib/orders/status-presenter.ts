// Spanish UI labels for the two independent order axes: payment and fulfillment.
// Every dashboard must render both badges instead of letting one hide the other.

import {
  resolvePaymentPhase,
  type PaymentPhase,
} from "@/domain/value-objects/order-payment-phase"

export type StatusTone = "emerald" | "sky" | "amber" | "destructive" | "neutral"

export interface StatusBadge {
  label: string
  tone: StatusTone
}

const PAYMENT_PHASE_BADGE: Record<Exclude<PaymentPhase, "unknown">, StatusBadge> = {
  awaiting_authorization: { label: "Por autorizar", tone: "amber" },
  unpaid: { label: "Pendiente de pago", tone: "amber" },
  awaiting_deposit: { label: "Esperando depósito en garantía", tone: "amber" },
  processing: { label: "Pago en verificación", tone: "neutral" },
  held_in_escrow: { label: "En garantía · Celo", tone: "sky" },
  released_onchain: { label: "Liquidado on-chain", tone: "emerald" },
  paid_onchain_direct: { label: "Pagado on-chain", tone: "emerald" },
  paid_gateway: { label: "Pagado · PSE ePayco", tone: "emerald" },
  failed: { label: "Pago fallido", tone: "destructive" },
  disputed: { label: "En disputa", tone: "destructive" },
  cancelled: { label: "Cancelado", tone: "destructive" },
}

export function paymentBadge(status: string, paymentRail?: string | null): StatusBadge {
  const phase = resolvePaymentPhase(status, paymentRail)
  return phase === "unknown" ? { label: status, tone: "neutral" } : PAYMENT_PHASE_BADGE[phase]
}

const FULFILLMENT_BADGE: Record<string, StatusBadge> = {
  pending_review: { label: "Por aprobar", tone: "neutral" },
  accepted: { label: "Aceptado", tone: "sky" },
  preparing: { label: "En preparación", tone: "sky" },
  dispatched: { label: "En camino", tone: "sky" },
  delivered: { label: "Entregado", tone: "emerald" },
  rejected: { label: "Rechazado", tone: "destructive" },
  cancelled: { label: "Cancelado", tone: "destructive" },
}

export function fulfillmentBadge(fulfillmentStatus?: string | null): StatusBadge {
  const key = fulfillmentStatus ?? "pending_review"
  return FULFILLMENT_BADGE[key] ?? { label: key, tone: "neutral" }
}

export function paymentRailLabel(paymentRail?: string | null): string {
  return paymentRail === "pse_colombia" ? "PSE · ePayco" : "Celo on-chain"
}
