/**
 * Notification types re-exporting unified DDD NotificationPort definitions
 * alongside application-level dispatch payloads and honest status helpers.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

export {
  SUPPORTED_LIFECYCLE_EVENTS,
  type SupportedLifecycleEvent,
  type OrderLifecycleEventName,
  type OrderLifecycleEventType,
  type NotificationChannel,
  type NotificationDispatchStatus,
  type OrderLifecycleEvent,
  type NotificationDispatchResult,
  type NotificationPort,
} from "@/domain/ports/notification.port"

import type {
  NotificationChannel,
  NotificationDispatchStatus,
} from "@/domain/ports/notification.port"

export type NotifyChannel =
  | "sms"
  | "whatsapp"
  | "email"
  | "inapp"
  | "resend"
  | "smtp"
  | "notificationapi"
  | "sms_webhook"
  | "arc_webhook"
  | "sse"
  | "whatsapp_cloud"
  | "twilio_sms"
  | "twilio_whatsapp"
  | "local_outbox"

export interface NotifyInput {
  userId: string
  /** E.164 phone, e.g. +573001234567. Synthetic placeholders and null are skipped cleanly. */
  phone?: string | null
  /** Deliverable email address. Synthetic @wallet.lanark.local addresses are skipped cleanly. */
  email?: string | null
  subject?: string
  recipientRole?: "buyer" | "shopkeeper"
  kind: string
  body: string
  orderId?: string | null
  metadata?: Record<string, unknown>
  amountUsdm?: string
  amountCopm?: string
  amountWei?: string | bigint
  escrowAddress?: string
  txHash?: string
  txUrl?: string
  purchaseRef?: string
  storeName?: string
  prepTimeMinutes?: number
  orderDateFormatted?: string
  estimatedReadyAt?: string
}

export type NotifyStatus = NotificationDispatchStatus

export interface NotifyChannelAttempt {
  channel: NotificationChannel
  provider: string
  ok: boolean
  status: NotifyStatus
  ref?: string
  error?: string
}

export interface NotifyResult {
  ok: boolean
  status: NotifyStatus
  channel?: NotificationChannel
  channels?: NotifyChannelAttempt[]
  ref?: string
  error?: string
  provider?: string
  eventId?: string
}

/**
 * Determine honest UI delivery status label.
 * Distinguishes confirmed Email, SMS/WhatsApp, webhook, local queue, unconfigured, and network errors.
 */
export function resolveHonestDeliveryStatus(
  notificationResult?: {
    ok?: boolean
    status?: string
    error?: string
    channel?: string | null
    provider?: string | null
  } | null,
): string {
  if (!notificationResult) return "Aviso no iniciado"

  const status = notificationResult.status?.toLowerCase().trim()
  const channel = notificationResult.channel?.toLowerCase().trim()
  const provider = notificationResult.provider?.toLowerCase().trim()

  if (status === "sent" || status === "dispatched") {
    if (
      channel === "email" ||
      channel === "resend" ||
      channel === "smtp" ||
      provider === "resend" ||
      provider === "smtp"
    ) {
      return "Aviso por correo enviado ✓"
    }
    if (
      channel === "twilio_sms" ||
      channel === "twilio_whatsapp" ||
      channel === "whatsapp_cloud" ||
      channel === "sms_webhook" ||
      provider === "twilio" ||
      provider === "sms_webhook"
    ) {
      return "Aviso SMS/WhatsApp enviado ✓"
    }
    if (channel === "notificationapi" || provider === "notificationapi") {
      return "Aviso correo y SMS enviado ✓"
    }
    return "Aviso enviado ✓"
  }

  if (status === "queued") {
    return "Aviso en cola de envío ✓"
  }

  if (
    status === "skipped" ||
    status === "unconfigured" ||
    notificationResult.error === "provider_not_configured"
  ) {
    return "Aviso pendiente (sin proveedor configurado)"
  }

  if (status === "failed") {
    return "Aviso no entregado (error de entrega)"
  }

  return "Aviso en cola"
}
