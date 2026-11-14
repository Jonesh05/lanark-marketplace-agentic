export type OrderLifecycleEventType =
  | "order_created"
  | "order_accepted"
  | "order_preparing"
  | "order_dispatched"
  | "order_delivered"
  | "order_funded"
  | "order_settled"
  | "order_cancelled"

export interface OrderLifecycleEvent {
  orderId: string
  purchaseRef?: string
  eventType: OrderLifecycleEventType
  recipientUserId: string
  destinationPhoneMasked?: string
  metadata?: Record<string, unknown>
}

export interface NotificationDispatchResult {
  ok: boolean
  status: "dispatched" | "skipped" | "failed"
  channel?: "arc_webhook" | "sse_webpush" | "onchain_attestation" | "skipped"
  error?: "provider_not_configured" | string
}

export interface NotificationPort {
  dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult>
}
