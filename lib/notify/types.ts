/**
 * Notification types and Hexagonal Port interface definitions.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

export const SUPPORTED_LIFECYCLE_EVENTS = [
  "order.created",
  "order.accepted",
  "order.preparing",
  "order.packed",
  "order.dispatched",
  "order.delivered",
  "order.settled",
] as const

export type SupportedLifecycleEvent = (typeof SUPPORTED_LIFECYCLE_EVENTS)[number]

export type OrderLifecycleEventName =
  | "created"
  | "accepted"
  | "preparing"
  | "packed"
  | "dispatched"
  | "delivered"
  | "settled"

export type OrderLifecycleEventType =
  | SupportedLifecycleEvent
  | OrderLifecycleEventName
  | "order_created"
  | "order_accepted"
  | "order_preparing"
  | "order_packed"
  | "order_dispatched"
  | "order_delivered"
  | "order_funded"
  | "order_settled"
  | "order_cancelled"

export interface OrderLifecycleEvent {
  orderId: string
  eventType: string
  status?: string
  escrowAddress?: string
  amountWei?: string | bigint
  amountUsdm?: string
  amountCopm?: string
  purchaseRef?: string
  storeName?: string
  prepTimeMinutes?: number
  orderDateFormatted?: string
  estimatedReadyAt?: string
  recipientUserId?: string
  destinationPhoneMasked?: string
  timestamp?: string
  metadata?: Record<string, unknown>
}

export type NotificationChannel =
  | "arc_webhook"
  | "sse_webpush"
  | "onchain_attestation"
  | "whatsapp_cloud"
  | "twilio_sms"
  | "twilio_whatsapp"
  | "local_outbox"
  | "skipped"

export interface NotificationDispatchResult {
  ok: boolean
  status: "dispatched" | "sent" | "queued" | "skipped" | "failed" | "unconfigured"
  channel?: NotificationChannel
  error?: "provider_not_configured" | string
  details?: string
  eventId?: string
  signature?: string | null
  timestamp?: string
}

export interface NotificationPort {
  dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult>
}

export type NotifyChannel =
  | "sms"
  | "whatsapp"
  | "email"
  | "inapp"
  | "arc_webhook"
  | "sse"
  | "whatsapp_cloud"
  | "twilio_sms"
  | "twilio_whatsapp"
  | "local_outbox"

export interface NotifyInput {
  userId: string
  /** E.164 phone, e.g. +573001234567. If null, the attempt is logged skipped. */
  phone?: string | null
  kind: string
  body: string
  orderId?: string | null
  metadata?: Record<string, unknown>
  amountUsdm?: string
  amountCopm?: string
  amountWei?: string | bigint
  escrowAddress?: string
  txHash?: string
  purchaseRef?: string
  storeName?: string
  prepTimeMinutes?: number
  orderDateFormatted?: string
  estimatedReadyAt?: string
}

export type NotifyStatus =
  | "sent"
  | "failed"
  | "skipped"
  | "queued"
  | "unconfigured"
  | "dispatched"

export interface NotifyResult {
  ok: boolean
  status: NotifyStatus
  channel?: NotificationChannel
  ref?: string
  error?: string
  provider?: string
  eventId?: string
}

/**
 * Determine honest UI delivery status label.
 * Eliminates fake "Aviso enviado" when notifications are skipped or unconfigured.
 */
export function resolveHonestDeliveryStatus(
  notificationResult?: { ok?: boolean; status?: string; error?: string } | null,
): string {
  if (!notificationResult) return "Aviso no iniciado"
  if (notificationResult.status === "sent" || notificationResult.status === "dispatched") {
    return "Aviso SMS/WhatsApp enviado ✓"
  }
  if (notificationResult.status === "queued") {
    return "Aviso SMS/WhatsApp registrado en cola local ✓"
  }
  if (
    notificationResult.status === "skipped" ||
    notificationResult.status === "unconfigured" ||
    notificationResult.error === "provider_not_configured"
  ) {
    return "Aviso pendiente (sin proveedor configurado)"
  }
  if (notificationResult.status === "failed") {
    return "Aviso no entregado (error de red)"
  }
  return "Aviso en cola"
}
