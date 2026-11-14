/**
 * Notification Adapters Index — Hexagonal Architecture Notification Adapters.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import type {
  OrderLifecycleEvent,
  NotificationDispatchResult,
  NotificationPort,
} from "@/lib/notify/types"
import {
  ArcWebhookAdapter,
  ArcWebhookNotificationPort,
  signArcPayload,
  verifyArcSignature,
  signLanarkPayload,
  verifyLanarkSignature,
  isSupportedLifecycleEvent,
  type ArcWebhookConfig,
  type ArcWebhookTransport,
  type ArcWebhookTransportResponse,
} from "./arc-webhook.adapter"
import { SseNotificationAdapter, SseAdapter, type SseEventListener } from "./sse.adapter"

export {
  ArcWebhookAdapter,
  ArcWebhookNotificationPort,
  signArcPayload,
  verifyArcSignature,
  signLanarkPayload,
  verifyLanarkSignature,
  isSupportedLifecycleEvent,
  type ArcWebhookConfig,
  type ArcWebhookTransport,
  type ArcWebhookTransportResponse,
  SseNotificationAdapter,
  SseAdapter,
  type SseEventListener,
}

/**
 * CompositeNotificationAdapter dispatches to both ARC Webhook and SSE bus.
 */
export class CompositeNotificationAdapter implements NotificationPort {
  private webhookAdapter: ArcWebhookAdapter
  private sseAdapter: SseNotificationAdapter

  constructor(config?: ArcWebhookConfig) {
    this.webhookAdapter = new ArcWebhookAdapter(config)
    this.sseAdapter = SseNotificationAdapter.getInstance()
  }

  async dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult> {
    // 1. Always push to local SSE subscribers for live UI updates
    const sseResult = await this.sseAdapter.dispatch(event).catch(() => null)

    // 2. Dispatch to external ARC webhook if configured
    const webhookResult = await this.webhookAdapter.dispatch(event)

    // If webhook succeeded, return its result (including eventId & signature)
    if (webhookResult.ok) {
      return webhookResult
    }

    // If webhook was unconfigured or skipped, but SSE dispatched
    if (webhookResult.error === "provider_not_configured" && sseResult?.ok) {
      return {
        ok: true,
        status: "dispatched",
        channel: "sse_webpush",
        eventId: sseResult.eventId,
        timestamp: sseResult.timestamp,
      }
    }

    // Otherwise return honest webhook status (e.g. provider_not_configured or failed)
    return webhookResult
  }
}

/**
 * Factory to instantiate the appropriate NotificationPort adapter based on environment.
 */
export function createNotificationAdapter(provider?: string): NotificationPort {
  const selected = (provider || process.env.NOTIFY_PROVIDER || "").toLowerCase().trim()

  if (selected === "sse") {
    return SseNotificationAdapter.getInstance()
  }

  if (selected === "composite") {
    return new CompositeNotificationAdapter()
  }

  return new ArcWebhookAdapter()
}
