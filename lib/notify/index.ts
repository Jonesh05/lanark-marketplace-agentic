/**
 * Configuration-driven Open-Source Notification Port & Dispatcher.
 *
 * Requirements:
 * - Hexagonal NotificationPort adapter.
 * - Zero hardcoded Twilio / WhatsApp URLs or keys.
 * - Configuration-driven dispatch: reads ARC_WEBHOOK_URL & ARC_WEBHOOK_SECRET.
 * - If not configured, returns honest:
 *   { ok: false, error: "provider_not_configured", status: "unconfigured" }
 * - Zero runtime crashes or paid SMS dependencies.
 * - Supports all 6 order lifecycle events (accepted, preparing, packed, dispatched, delivered, settled).
 * - Strict TypeScript: 0 any, 0 @ts-ignore.
 */
import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  ArcWebhookAdapter,
  CompositeNotificationAdapter,
  SseNotificationAdapter,
  createNotificationAdapter,
  signArcPayload,
  verifyArcSignature,
  signLanarkPayload,
  verifyLanarkSignature,
  isSupportedLifecycleEvent,
} from "@/infrastructure/adapters/notification"
import type {
  NotifyInput,
  NotifyResult,
  NotifyStatus,
  OrderLifecycleEvent,
  NotificationDispatchResult,
} from "./types"

export * from "./types"
export {
  ArcWebhookAdapter,
  CompositeNotificationAdapter,
  SseNotificationAdapter,
  createNotificationAdapter,
  signArcPayload,
  verifyArcSignature,
  signLanarkPayload,
  verifyLanarkSignature,
  isSupportedLifecycleEvent,
}

export function maskPhone(phone: string | null): string | null {
  if (!phone) return null
  const cleaned = phone.trim().replace(/[\s\-()]/g, "")
  if (cleaned.length <= 6) return cleaned
  const prefix = cleaned.startsWith("+") ? cleaned.slice(0, 3) : "+57"
  const suffix = cleaned.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

/**
 * Returns true if an active outbound notification provider is configured in environment.
 */
export function isProviderConfigured(): boolean {
  const arcUrl = process.env.ARC_WEBHOOK_URL?.trim()
  const provider = (process.env.NOTIFY_PROVIDER ?? "").toLowerCase().trim()
  return Boolean((arcUrl && arcUrl.length > 0) || provider === "sse")
}

/**
 * Normalizes kind strings into supported order lifecycle event types.
 */
function mapKindToLifecycleEvent(kind: string): string {
  const normalized = kind.toLowerCase().trim()
  if (normalized.startsWith("order.")) return normalized

  switch (normalized) {
    case "accepted":
    case "order_accepted":
    case "funded":
    case "order_funded":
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
    case "order_paid":
      return "order.settled"
    default:
      if (isSupportedLifecycleEvent(normalized)) return normalized
      return "order.accepted"
  }
}

function sanitizeNotificationMetadata(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!meta) return {}
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    const lowerKey = key.toLowerCase()
    if (
      lowerKey.includes("phone") ||
      lowerKey.includes("address") ||
      lowerKey.includes("street") ||
      lowerKey.includes("pin")
    ) {
      continue
    }
    safe[key] = value
  }
  return safe
}

/**
 * Send (or log) a notification to the user.
 * Never throws — notification failure must never break the purchase/settlement flow.
 * Strictly zero raw PII in logs or persisted notification payloads.
 */
export async function notifyUser(input: NotifyInput): Promise<NotifyResult> {
  const configured = isProviderConfigured()
  const maskedDestination = maskPhone(input.phone ?? null)
  const safeMetadata = sanitizeNotificationMetadata(input.metadata)

  if (!configured) {
    // Record intent in notifications table if Supabase is reachable
    try {
      const admin = createAdminClient()
      await admin.from("notifications").insert({
        user_id: input.userId,
        channel: "arc_webhook",
        kind: input.kind,
        destination: maskedDestination,
        body: input.body,
        status: "unconfigured",
        provider: "none",
        provider_ref: null,
        error: "provider_not_configured",
        order_id: input.orderId ?? null,
      })
    } catch (err: unknown) {
      // Logging failure must not break the flow; log only non-PII error code.
      const reason = err instanceof Error ? err.name : "db_insert_skipped"
      console.warn("[notify] notification audit skipped:", reason)
    }

    return {
      ok: false,
      error: "provider_not_configured",
      status: "unconfigured",
      ref: undefined,
    }
  }

  const adapter = createNotificationAdapter()
  const lifecycleEvent: OrderLifecycleEvent = {
    orderId: input.orderId || `order-${input.userId}`,
    eventType: mapKindToLifecycleEvent(input.kind),
    recipientUserId: input.userId,
    destinationPhoneMasked: maskedDestination ?? undefined,
    amountUsdm: input.amountUsdm,
    amountCopm: input.amountCopm,
    amountWei: input.amountWei,
    escrowAddress: input.escrowAddress,
    timestamp: new Date().toISOString(),
    metadata: {
      body: input.body,
      kind: input.kind,
      phoneMasked: maskedDestination,
      ...safeMetadata,
    },
  }

  const result = await adapter.dispatch(lifecycleEvent)
  const notifyStatus: NotifyStatus = result.ok
    ? "dispatched"
    : result.status === "skipped"
      ? "skipped"
      : "failed"

  try {
    const admin = createAdminClient()
    await admin.from("notifications").insert({
      user_id: input.userId,
      channel: "arc_webhook",
      kind: input.kind,
      destination: maskedDestination,
      body: input.body,
      status: notifyStatus,
      provider: "arc_webhook",
      provider_ref: result.eventId ?? null,
      error: result.error ?? null,
      order_id: input.orderId ?? null,
    })
  } catch (err: unknown) {
    // Logging failure must not break the flow; log only non-PII error code.
    const reason = err instanceof Error ? err.name : "db_insert_skipped"
    console.warn("[notify] notification audit skipped:", reason)
  }

  if (result.ok) {
    return {
      ok: true,
      status: "dispatched",
      ref: result.eventId,
      eventId: result.eventId,
      provider: "arc_webhook",
    }
  }

  return {
    ok: false,
    status: notifyStatus,
    error: result.error,
    provider: "arc_webhook",
  }
}

/**
 * Dispatch an order lifecycle event across all 6 supported lifecycle phases:
 * accepted, preparing, packed, dispatched, delivered, settled.
 */
export async function notifyOrderLifecycle(
  event: OrderLifecycleEvent,
): Promise<NotificationDispatchResult> {
  if (!isProviderConfigured()) {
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
