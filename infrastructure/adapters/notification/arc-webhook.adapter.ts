/**
 * ArcWebhookAdapter — Hexagonal NotificationPort Adapter for ARC & Open-Source Webhooks.
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R5 (Open-source configurable notification connector)
 * - Zero hardcoded Twilio/WhatsApp URLs or secrets.
 * - HMAC-SHA256 signature generation (X-LANARK-SIGNATURE, X-LANARK-TIMESTAMP, X-ARC-Signature).
 * - Timing-safe verification using crypto.timingSafeEqual.
 * - Support for all 6 order lifecycle events (accepted, preparing, packed, dispatched, delivered, settled).
 * - Honest status: { ok: false, error: "provider_not_configured", status: "skipped" } when unconfigured.
 * - Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import crypto from "node:crypto"
import type {
  OrderLifecycleEvent,
  NotificationDispatchResult,
  NotificationPort,
} from "@/lib/notify/types"
import { SUPPORTED_LIFECYCLE_EVENTS } from "@/lib/notify/types"

const ALL_RECOGNIZED_EVENTS: readonly string[] = [
  ...SUPPORTED_LIFECYCLE_EVENTS,
  "accepted",
  "preparing",
  "packed",
  "dispatched",
  "delivered",
  "settled",
  "order_created",
  "order_accepted",
  "order_preparing",
  "order_packed",
  "order_dispatched",
  "order_delivered",
  "order_funded",
  "order_settled",
  "order_cancelled",
]

export function isSupportedLifecycleEvent(eventType: string): boolean {
  if (!eventType || typeof eventType !== "string") return false
  return ALL_RECOGNIZED_EVENTS.includes(eventType)
}

/**
 * Sign webhook payload with HMAC-SHA256.
 * Returns `sha256=${digest}`.
 * Throws if secret is empty or missing.
 */
export function signArcPayload(payloadString: string, secret: string): string {
  if (!secret || typeof secret !== "string" || !secret.trim()) {
    throw new Error("missing_webhook_secret: secret is required to sign webhook payload")
  }
  const hmac = crypto.createHmac("sha256", secret.trim())
  hmac.update(payloadString, "utf8")
  const digest = hmac.digest("hex")
  return `sha256=${digest}`
}

/**
 * Verify ARC webhook signature with timing-safe comparison.
 */
export function verifyArcSignature(
  payloadString: string,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!signatureHeader || !secret) return false
  const cleanSecret = secret.trim()
  if (!cleanSecret) return false
  if (!signatureHeader.startsWith("sha256=")) return false

  const providedHex = signatureHeader.slice(7)
  if (providedHex.length !== 64) return false

  const hmac = crypto.createHmac("sha256", cleanSecret)
  hmac.update(payloadString, "utf8")
  const expectedHex = hmac.digest("hex")

  try {
    const providedBuf = Buffer.from(providedHex, "hex")
    const expectedBuf = Buffer.from(expectedHex, "hex")
    if (providedBuf.length !== expectedBuf.length) return false
    return crypto.timingSafeEqual(providedBuf, expectedBuf)
  } catch {
    return false
  }
}

/**
 * Sign LANARK webhook payload returning signature and timestamp.
 */
export function signLanarkPayload(
  payloadString: string,
  secret: string,
  timestamp?: string,
): { signature: string; timestamp: string } {
  const ts = timestamp || new Date().toISOString()
  const sig = signArcPayload(payloadString, secret)
  return { signature: sig, timestamp: ts }
}

/**
 * Verify LANARK webhook signature with timing-safe comparison.
 */
export function verifyLanarkSignature(
  payloadString: string,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  return verifyArcSignature(payloadString, signatureHeader, secret)
}

export interface ArcWebhookTransportResponse {
  ok: boolean
  status: number
  text?: () => Promise<string>
  json?: () => Promise<unknown>
}

export type ArcWebhookTransport = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
) => Promise<ArcWebhookTransportResponse>

export interface ArcWebhookConfig {
  webhookUrl?: string | null
  webhookSecret?: string | null
  transport?: ArcWebhookTransport
  timeoutMs?: number
}

async function defaultFetchTransport(
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
): Promise<ArcWebhookTransportResponse> {
  const response = await fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  })
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
    json: () => response.json(),
  }
}

export class ArcWebhookAdapter implements NotificationPort {
  readonly webhookUrl: string | null
  readonly webhookSecret: string | null
  private readonly transport: ArcWebhookTransport
  private readonly timeoutMs: number

  constructor(config: ArcWebhookConfig = {}) {
    this.webhookUrl =
      config.webhookUrl !== undefined
        ? config.webhookUrl
        : (process.env.ARC_WEBHOOK_URL?.trim() || null)
    this.webhookSecret =
      config.webhookSecret !== undefined
        ? config.webhookSecret
        : (process.env.ARC_WEBHOOK_SECRET?.trim() || null)
    this.transport = config.transport || defaultFetchTransport
    this.timeoutMs = config.timeoutMs ?? 5000
  }

  async dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult> {
    if (!event || typeof event !== "object") {
      return {
        ok: false,
        status: "failed",
        channel: "arc_webhook",
        error: "invalid_event: event payload must be an object",
      }
    }
    if (!event.orderId) {
      return {
        ok: false,
        status: "failed",
        channel: "arc_webhook",
        error: "invalid_event: missing orderId",
      }
    }
    if (!event.eventType || !isSupportedLifecycleEvent(event.eventType)) {
      return {
        ok: false,
        status: "failed",
        channel: "arc_webhook",
        error: `invalid_event: unsupported eventType ${event.eventType}`,
      }
    }

    if (!this.webhookUrl) {
      return {
        ok: false,
        status: "skipped",
        channel: "skipped",
        error: "provider_not_configured",
        details: "No ARC_WEBHOOK_URL configured; notifications recorded as queued/skipped.",
      }
    }

    const eventId = crypto.randomUUID()
    const timestamp = event.timestamp || new Date().toISOString()
    const payload = {
      id: eventId,
      timestamp,
      eventType: event.eventType,
      orderId: event.orderId,
      status:
        event.status ??
        (event.eventType.includes(".")
          ? event.eventType.split(".")[1]
          : event.eventType),
      escrowAddress: event.escrowAddress,
      amountWei: event.amountWei ? event.amountWei.toString() : undefined,
      amountUsdm: event.amountUsdm,
      amountCopm: event.amountCopm,
      purchaseRef: event.purchaseRef,
      recipientUserId: event.recipientUserId,
      metadata: event.metadata || {},
    }

    const payloadString = JSON.stringify(payload)
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-LANARK-EVENT": event.eventType,
      "X-LANARK-ORDER-ID": event.orderId,
    }

    let signature: string | null = null
    if (this.webhookSecret) {
      signature = signArcPayload(payloadString, this.webhookSecret)
      headers["X-LANARK-SIGNATURE"] = signature
      headers["X-LANARK-TIMESTAMP"] = timestamp
      headers["X-ARC-Signature"] = signature
    }

    try {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(this.timeoutMs)
          : undefined

      const res = await this.transport(this.webhookUrl, {
        method: "POST",
        headers,
        body: payloadString,
        signal,
      })

      if (!res.ok) {
        return {
          ok: false,
          status: "failed",
          channel: "arc_webhook",
          error: `webhook_endpoint_error: HTTP ${res.status}`,
        }
      }

      return {
        ok: true,
        status: "dispatched",
        channel: "arc_webhook",
        eventId,
        signature,
        timestamp,
      }
    } catch (err) {
      return {
        ok: false,
        status: "failed",
        channel: "arc_webhook",
        error: err instanceof Error ? err.message : "network_dispatch_error",
      }
    }
  }
}

/**
 * Compatible alias for the notification port class.
 */
export const ArcWebhookNotificationPort = ArcWebhookAdapter
