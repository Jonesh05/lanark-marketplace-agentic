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

export type NotificationChannel =
  | "email"
  | "resend"
  | "smtp"
  | "notificationapi"
  | "twilio_sms"
  | "twilio_whatsapp"
  | "sms_webhook"
  | "whatsapp_cloud"
  | "arc_webhook"
  | "sse_webpush"
  | "onchain_attestation"
  | "local_outbox"
  | "skipped"

export type NotificationDispatchStatus =
  | "dispatched"
  | "sent"
  | "queued"
  | "skipped"
  | "failed"
  | "unconfigured"

export interface OrderLifecycleEvent {
  orderId: string
  eventType: OrderLifecycleEventType | string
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
  recipientRole?: "buyer" | "shopkeeper"
  destinationPhoneMasked?: string
  destinationEmailMasked?: string
  timestamp?: string
  metadata?: Record<string, unknown>
}

export interface NotificationDispatchResult {
  ok: boolean
  status: NotificationDispatchStatus
  channel?: NotificationChannel
  provider?: string
  error?: "provider_not_configured" | string
  details?: string
  eventId?: string
  signature?: string | null
  timestamp?: string
}

export interface NotificationPort {
  dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult>
}
