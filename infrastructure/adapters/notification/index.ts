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
import {
  EmailNotificationAdapter,
  buildTransactionalEmailHtml,
  sendSmtpMessage,
  type EmailAdapterConfig,
  type EmailHttpTransport,
  type EmailSendPayload,
  type SmtpConfig,
} from "./email.adapter"
import {
  SmsNotificationAdapter,
  type SmsAdapterConfig,
  type SmsHttpTransport,
  type SmsSendPayload,
} from "./sms.adapter"
import {
  isDeliverableEmail,
  isPlaceholderPhone,
  maskEmail,
  maskPhone,
  normalizeColombianPhone,
  sanitizeNotificationMetadata,
} from "./pii"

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
  EmailNotificationAdapter,
  buildTransactionalEmailHtml,
  sendSmtpMessage,
  type EmailAdapterConfig,
  type EmailHttpTransport,
  type EmailSendPayload,
  type SmtpConfig,
  SmsNotificationAdapter,
  type SmsAdapterConfig,
  type SmsHttpTransport,
  type SmsSendPayload,
  isDeliverableEmail,
  isPlaceholderPhone,
  maskEmail,
  maskPhone,
  normalizeColombianPhone,
  sanitizeNotificationMetadata,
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

    if (webhookResult.ok) {
      return webhookResult
    }

    if (webhookResult.error === "provider_not_configured" && sseResult?.ok) {
      return {
        ok: true,
        status: "dispatched",
        channel: "sse_webpush",
        provider: "sse",
        eventId: sseResult.eventId,
        timestamp: sseResult.timestamp,
      }
    }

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
