/**
 * Configuration-driven Open-Source & Transactional Notification Dispatcher.
 *
 * Supports:
 * - Email: Resend (RESEND_API_KEY), NotificationAPI, or Open-Standard SMTP (SMTP_HOST)
 * - SMS/WhatsApp: NotificationAPI, Twilio, or Signed Webhook (NOTIFY_SMS_WEBHOOK_URL)
 * - Lifecycle Bus: Open-source ARC Webhook (ARC_WEBHOOK_URL) & SSE (NOTIFY_PROVIDER=sse|composite)
 *
 * If no provider is configured, returns honest:
 *   { ok: false, error: "provider_not_configured", status: "unconfigured" }
 * Never logs or persists raw PII (email/phone) in logs or `public.notifications.destination`.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */
import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  ArcWebhookAdapter,
  CompositeNotificationAdapter,
  EmailNotificationAdapter,
  SmsNotificationAdapter,
  SseNotificationAdapter,
  buildTransactionalEmailHtml,
  createNotificationAdapter,
  isDeliverableEmail,
  isPlaceholderPhone,
  isSupportedLifecycleEvent,
  maskEmail,
  maskPhone,
  normalizeColombianPhone,
  sanitizeNotificationMetadata,
  signArcPayload,
  signLanarkPayload,
  verifyArcSignature,
  verifyLanarkSignature,
} from "@/infrastructure/adapters/notification"
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotifyChannelAttempt,
  NotifyInput,
  NotifyResult,
  NotifyStatus,
  OrderLifecycleEvent,
} from "./types"

export * from "./types"
export {
  ArcWebhookAdapter,
  CompositeNotificationAdapter,
  EmailNotificationAdapter,
  SmsNotificationAdapter,
  SseNotificationAdapter,
  createNotificationAdapter,
  isDeliverableEmail,
  isPlaceholderPhone,
  isSupportedLifecycleEvent,
  maskEmail,
  maskPhone,
  normalizeColombianPhone,
  signArcPayload,
  verifyArcSignature,
  signLanarkPayload,
  verifyLanarkSignature,
}

function defaultEmailSubject(kind: string, purchaseRef?: string): string {
  const refSuffix = purchaseRef ? ` · ${purchaseRef}` : ""
  const k = kind.toLowerCase().trim()
  if (k.includes("paid") || k.includes("funded") || k.includes("accepted")) {
    return `Pago confirmado en garantía${refSuffix}`
  }
  if (k.includes("dispatch") || k.includes("ship")) {
    return `Tu pedido va en camino${refSuffix}`
  }
  if (k.includes("delivered")) {
    return `Entrega confirmada${refSuffix}`
  }
  if (k.includes("settled")) {
    return `Pago liberado al comercio${refSuffix}`
  }
  if (k.includes("created")) {
    return `Nueva orden registrada en LANARK${refSuffix}`
  }
  return `Actualización de tu pedido en LANARK${refSuffix}`
}

/**
 * Returns true if at least one outbound notification channel is configured.
 */
export function isProviderConfigured(): boolean {
  const arcUrl = process.env.ARC_WEBHOOK_URL?.trim()
  const provider = (process.env.NOTIFY_PROVIDER ?? "").toLowerCase().trim()
  const emailAdapter = new EmailNotificationAdapter()
  const smsAdapter = new SmsNotificationAdapter()

  return Boolean(
    (arcUrl && arcUrl.length > 0) ||
      provider === "sse" ||
      emailAdapter.isConfigured() ||
      smsAdapter.isConfigured(),
  )
}

function mapKindToLifecycleEvent(kind: string): string {
  const normalized = kind.toLowerCase().trim()
  if (normalized.startsWith("order.")) return normalized

  switch (normalized) {
    case "created":
    case "order_created":
      return "order.created"
    case "accepted":
    case "order_accepted":
    case "funded":
    case "order_funded":
    case "order_paid":
      return "order.accepted"
    case "preparing":
    case "order_preparing":
      return "order.preparing"
    case "packed":
    case "order_packed":
      return "order.packed"
    case "ship":
    case "shipped":
    case "order_shipped":
    case "dispatched":
    case "order_dispatched":
      return "order.dispatched"
    case "delivered":
    case "order_delivered":
      return "order.delivered"
    case "settled":
    case "order_settled":
      return "order.settled"
    default:
      if (isSupportedLifecycleEvent(normalized)) return normalized
      return "order.accepted"
  }
}

async function auditNotificationRow(params: {
  userId: string
  channel: string
  kind: string
  destination: string | null
  body: string
  status: NotifyStatus
  provider: string
  providerRef?: string | null
  error?: string | null
  orderId?: string | null
}): Promise<void> {
  try {
    const admin = createAdminClient()
    await admin.from("notifications").insert({
      user_id: params.userId,
      channel: params.channel,
      kind: params.kind,
      destination: params.destination,
      body: params.body,
      status: params.status,
      provider: params.provider,
      provider_ref: params.providerRef ?? null,
      error: params.error ?? null,
      order_id: params.orderId ?? null,
    })
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "db_insert_skipped"
    console.warn("[notify] notification audit skipped:", reason)
  }
}

/**
 * Send (and audit) multi-channel notifications for a user across configured channels:
 * - Email (Resend / NotificationAPI / Open-Standard SMTP)
 * - SMS/WhatsApp (NotificationAPI / Twilio / Signed SMS Webhook)
 * - ARC Lifecycle Webhook / SSE bus
 *
 * Never throws — notification failure must never block purchases or settlements.
 */
export async function notifyUser(input: NotifyInput): Promise<NotifyResult> {
  const emailAdapter = new EmailNotificationAdapter()
  const smsAdapter = new SmsNotificationAdapter()
  const maskedPhone = maskPhone(input.phone ?? null)
  const maskedEmail = maskEmail(input.email ?? null)
  const deliverableEmail = isDeliverableEmail(input.email) ? input.email!.trim() : null
  const cleanPhone = normalizeColombianPhone(input.phone)
  const safeMetadata = sanitizeNotificationMetadata(input.metadata)

  const arcConfigured = Boolean(process.env.ARC_WEBHOOK_URL?.trim())
  const sseSelected = (process.env.NOTIFY_PROVIDER ?? "").toLowerCase().trim() === "sse"
  const anyConfigured =
    emailAdapter.isConfigured() ||
    smsAdapter.isConfigured() ||
    arcConfigured ||
    sseSelected

  if (!anyConfigured) {
    await auditNotificationRow({
      userId: input.userId,
      channel: deliverableEmail ? "email" : "sms",
      kind: input.kind,
      destination: maskedPhone ?? maskedEmail,
      body: input.body,
      status: "unconfigured",
      provider: "none",
      error: "provider_not_configured",
      orderId: input.orderId ?? null,
    })

    return {
      ok: false,
      error: "provider_not_configured",
      status: "unconfigured",
      ref: undefined,
    }
  }

  const attempts: NotifyChannelAttempt[] = []
  const subject = input.subject ?? defaultEmailSubject(input.kind, input.purchaseRef)
  const lifecycleAdapter = createNotificationAdapter()

  const tasks: Array<Promise<void>> = []

  if (emailAdapter.isConfigured() && deliverableEmail) {
    tasks.push(
      emailAdapter
        .send({
          userId: input.userId,
          to: deliverableEmail,
          subject,
          text: input.body,
          html: buildTransactionalEmailHtml({
            subject,
            body: input.body,
            purchaseRef: input.purchaseRef,
          }),
          orderId: input.orderId,
          kind: input.kind,
          purchaseRef: input.purchaseRef,
        })
        .then(async (res) => {
          const channel: NotificationChannel = res.channel ?? "email"
          const provider = res.provider ?? "email"
          attempts.push({
            channel,
            provider,
            ok: res.ok,
            status: res.status,
            ref: res.eventId,
            error: res.error,
          })
          await auditNotificationRow({
            userId: input.userId,
            channel,
            kind: input.kind,
            destination: maskedEmail,
            body: input.body,
            status: res.status,
            provider,
            providerRef: res.eventId ?? null,
            error: res.error ?? null,
            orderId: input.orderId ?? null,
          })
        }),
    )
  }

  if (smsAdapter.isConfigured() && cleanPhone) {
    tasks.push(
      smsAdapter
        .send({
          userId: input.userId,
          to: cleanPhone,
          body: input.body,
          orderId: input.orderId,
          kind: input.kind,
          purchaseRef: input.purchaseRef,
        })
        .then(async (res) => {
          const channel: NotificationChannel = res.channel ?? "twilio_sms"
          const provider = res.provider ?? "sms"
          attempts.push({
            channel,
            provider,
            ok: res.ok,
            status: res.status,
            ref: res.eventId,
            error: res.error,
          })
          await auditNotificationRow({
            userId: input.userId,
            channel,
            kind: input.kind,
            destination: maskedPhone,
            body: input.body,
            status: res.status,
            provider,
            providerRef: res.eventId ?? null,
            error: res.error ?? null,
            orderId: input.orderId ?? null,
          })
        }),
    )
  }

  if (arcConfigured || sseSelected) {
    const lifecycleEvent: OrderLifecycleEvent = {
      orderId: input.orderId || `order-${input.userId}`,
      eventType: mapKindToLifecycleEvent(input.kind),
      recipientUserId: input.userId,
      recipientRole: input.recipientRole,
      destinationPhoneMasked: maskedPhone ?? undefined,
      destinationEmailMasked: maskedEmail ?? undefined,
      amountUsdm: input.amountUsdm,
      amountCopm: input.amountCopm,
      amountWei: input.amountWei,
      escrowAddress: input.escrowAddress,
      purchaseRef: input.purchaseRef,
      storeName: input.storeName,
      timestamp: new Date().toISOString(),
      metadata: {
        body: input.body,
        kind: input.kind,
        phoneMasked: maskedPhone,
        emailMasked: maskedEmail,
        ...safeMetadata,
      },
    }

    tasks.push(
      lifecycleAdapter.dispatch(lifecycleEvent).then(async (res) => {
        const channel: NotificationChannel = res.channel ?? "arc_webhook"
        const provider = res.provider ?? (sseSelected && !arcConfigured ? "sse" : "arc_webhook")
        const status: NotifyStatus = res.ok
          ? "dispatched"
          : res.status === "skipped"
            ? "skipped"
            : "failed"
        attempts.push({
          channel,
          provider,
          ok: res.ok,
          status,
          ref: res.eventId,
          error: res.error,
        })
        await auditNotificationRow({
          userId: input.userId,
          channel,
          kind: input.kind,
          destination: maskedPhone ?? maskedEmail,
          body: input.body,
          status,
          provider,
          providerRef: res.eventId ?? null,
          error: res.error ?? null,
          orderId: input.orderId ?? null,
        })
      }),
    )
  }

  if (tasks.length === 0) {
    // External providers are configured, but user lacked a valid deliverable email/phone
    await auditNotificationRow({
      userId: input.userId,
      channel: "email",
      kind: input.kind,
      destination: null,
      body: input.body,
      status: "skipped",
      provider: "none",
      error: "missing_recipient_contact",
      orderId: input.orderId ?? null,
    })

    return {
      ok: false,
      status: "skipped",
      error: "missing_recipient_contact",
      channels: [],
    }
  }

  await Promise.allSettled(tasks)

  const succeeded = attempts.find((a) => a.ok)
  if (succeeded) {
    return {
      ok: true,
      status: succeeded.status,
      channel: succeeded.channel,
      channels: attempts,
      ref: succeeded.ref,
      eventId: succeeded.ref,
      provider: succeeded.provider,
    }
  }

  const firstAttempt = attempts[0]
  return {
    ok: false,
    status: firstAttempt?.status ?? "failed",
    channel: firstAttempt?.channel,
    channels: attempts,
    error: firstAttempt?.error ?? "dispatch_failed",
    provider: firstAttempt?.provider,
  }
}

/**
 * Dispatch an order lifecycle event across the configured webhook/SSE bus.
 */
export async function notifyOrderLifecycle(
  event: OrderLifecycleEvent,
): Promise<NotificationDispatchResult> {
  const arcConfigured = Boolean(process.env.ARC_WEBHOOK_URL?.trim())
  const sseSelected = (process.env.NOTIFY_PROVIDER ?? "").toLowerCase().trim() === "sse"
  if (!arcConfigured && !sseSelected) {
    return {
      ok: false,
      status: "unconfigured",
      channel: "skipped",
      error: "provider_not_configured",
      details: "No ARC_WEBHOOK_URL configured; notifications recorded as queued/skipped.",
    }
  }

  const adapter = createNotificationAdapter()
  return adapter.dispatch(event)
}
