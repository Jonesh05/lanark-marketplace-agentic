/**
 * Multi-provider transactional SMS & WhatsApp adapter supporting:
 * 1. NotificationAPI REST API (NOTIFICATIONAPI_CLIENT_ID + NOTIFICATIONAPI_CLIENT_SECRET)
 * 2. Twilio REST API (TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM_NUMBER)
 * 3. Open-source HMAC-signed SMS/WhatsApp Webhook (NOTIFY_SMS_WEBHOOK_URL + NOTIFY_SMS_WEBHOOK_SECRET)
 *
 * Zero raw PII is written to audit tables or console logs by callers.
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import crypto from "node:crypto"
import type { NotificationDispatchResult } from "@/lib/notify/types"
import { signArcPayload } from "./arc-webhook.adapter"
import { normalizeColombianPhone } from "./pii"

export interface SmsSendPayload {
  userId: string
  to: string
  body: string
  orderId?: string | null
  kind: string
  purchaseRef?: string
}

export type SmsHttpTransport = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>

export interface SmsAdapterConfig {
  notificationApiClientId?: string | null
  notificationApiClientSecret?: string | null
  notificationApiRegion?: string | null
  notificationApiId?: string | null
  twilioAccountSid?: string | null
  twilioAuthToken?: string | null
  twilioFromNumber?: string | null
  smsWebhookUrl?: string | null
  smsWebhookSecret?: string | null
  transport?: SmsHttpTransport
  timeoutMs?: number
}

async function defaultHttpTransport(
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  const res = await fetch(url, init)
  return { ok: res.ok, status: res.status, text: () => res.text() }
}

export class SmsNotificationAdapter {
  private readonly notificationApiClientId: string | null
  private readonly notificationApiClientSecret: string | null
  private readonly notificationApiRegion: string
  private readonly notificationApiId: string
  private readonly twilioAccountSid: string | null
  private readonly twilioAuthToken: string | null
  private readonly twilioFromNumber: string | null
  private readonly smsWebhookUrl: string | null
  private readonly smsWebhookSecret: string | null
  private readonly transport: SmsHttpTransport
  private readonly timeoutMs: number

  constructor(config: SmsAdapterConfig = {}) {
    this.notificationApiClientId =
      config.notificationApiClientId !== undefined
        ? config.notificationApiClientId
        : process.env.NOTIFICATIONAPI_CLIENT_ID?.trim() || null
    this.notificationApiClientSecret =
      config.notificationApiClientSecret !== undefined
        ? config.notificationApiClientSecret
        : process.env.NOTIFICATIONAPI_CLIENT_SECRET?.trim() || null
    this.notificationApiRegion = (
      config.notificationApiRegion ??
      process.env.NOTIFICATIONAPI_REGION ??
      "us"
    )
      .toLowerCase()
      .trim()
    this.notificationApiId =
      config.notificationApiId ??
      process.env.NOTIFICATIONAPI_NOTIFICATION_ID?.trim() ??
      "lanark_order_update"

    this.twilioAccountSid =
      config.twilioAccountSid !== undefined
        ? config.twilioAccountSid
        : process.env.TWILIO_ACCOUNT_SID?.trim() || null
    this.twilioAuthToken =
      config.twilioAuthToken !== undefined
        ? config.twilioAuthToken
        : process.env.TWILIO_AUTH_TOKEN?.trim() || null
    this.twilioFromNumber =
      config.twilioFromNumber !== undefined
        ? config.twilioFromNumber
        : process.env.TWILIO_FROM_NUMBER?.trim() || null

    this.smsWebhookUrl =
      config.smsWebhookUrl !== undefined
        ? config.smsWebhookUrl
        : process.env.NOTIFY_SMS_WEBHOOK_URL?.trim() || null
    this.smsWebhookSecret =
      config.smsWebhookSecret !== undefined
        ? config.smsWebhookSecret
        : process.env.NOTIFY_SMS_WEBHOOK_SECRET?.trim() || null

    this.transport = config.transport ?? defaultHttpTransport
    this.timeoutMs = config.timeoutMs ?? 6000
  }

  isConfigured(): boolean {
    return Boolean(
      (this.notificationApiClientId && this.notificationApiClientSecret) ||
        (this.twilioAccountSid && this.twilioAuthToken && this.twilioFromNumber) ||
        this.smsWebhookUrl,
    )
  }

  async send(payload: SmsSendPayload): Promise<NotificationDispatchResult> {
    const cleanPhone = normalizeColombianPhone(payload.to)
    if (!cleanPhone) {
      return {
        ok: false,
        status: "skipped",
        channel: "skipped",
        error: "missing_valid_phone",
      }
    }

    if (!this.isConfigured()) {
      return {
        ok: false,
        status: "unconfigured",
        channel: "twilio_sms",
        provider: "none",
        error: "provider_not_configured",
      }
    }

    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(this.timeoutMs)
        : undefined

    if (this.notificationApiClientId && this.notificationApiClientSecret) {
      const baseHost =
        this.notificationApiRegion === "eu"
          ? "https://api.eu.notificationapi.com"
          : this.notificationApiRegion === "ca"
            ? "https://api.ca.notificationapi.com"
            : "https://api.notificationapi.com"
      const basicAuth = Buffer.from(
        `${this.notificationApiClientId}:${this.notificationApiClientSecret}`,
        "utf8",
      ).toString("base64")

      try {
        const res = await this.transport(
          `${baseHost}/${encodeURIComponent(this.notificationApiClientId)}/sender`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Basic ${basicAuth}`,
            },
            body: JSON.stringify({
              notificationId: this.notificationApiId,
              to: {
                id: payload.userId,
                number: cleanPhone,
              },
              sms: {
                message: payload.body,
              },
              mergeTags: {
                orderId: payload.orderId ?? "",
                purchaseRef: payload.purchaseRef ?? "",
                body: payload.body,
              },
            }),
            signal,
          },
        )

        if (!res.ok) {
          return {
            ok: false,
            status: "failed",
            channel: "notificationapi",
            provider: "notificationapi",
            error: `notificationapi_sms_http_${res.status}`,
          }
        }

        return {
          ok: true,
          status: "sent",
          channel: "notificationapi",
          provider: "notificationapi",
          timestamp: new Date().toISOString(),
        }
      } catch (err: unknown) {
        return {
          ok: false,
          status: "failed",
          channel: "notificationapi",
          provider: "notificationapi",
          error:
            err instanceof Error
              ? err.message
              : "notificationapi_sms_network_error",
        }
      }
    }

    if (this.twilioAccountSid && this.twilioAuthToken && this.twilioFromNumber) {
      const basicAuth = Buffer.from(
        `${this.twilioAccountSid}:${this.twilioAuthToken}`,
        "utf8",
      ).toString("base64")
      const form = new URLSearchParams({
        To: cleanPhone,
        From: this.twilioFromNumber,
        Body: payload.body,
      })

      try {
        const res = await this.transport(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.twilioAccountSid)}/Messages.json`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Authorization: `Basic ${basicAuth}`,
            },
            body: form.toString(),
            signal,
          },
        )

        if (!res.ok) {
          return {
            ok: false,
            status: "failed",
            channel: "twilio_sms",
            provider: "twilio",
            error: `twilio_http_${res.status}`,
          }
        }

        const rawText = await res.text().catch(() => "")
        let sid: string | undefined
        try {
          const parsed = JSON.parse(rawText) as { sid?: string }
          sid = parsed.sid
        } catch {
          sid = undefined
        }

        return {
          ok: true,
          status: "sent",
          channel: "twilio_sms",
          provider: "twilio",
          eventId: sid,
          timestamp: new Date().toISOString(),
        }
      } catch (err: unknown) {
        return {
          ok: false,
          status: "failed",
          channel: "twilio_sms",
          provider: "twilio",
          error: err instanceof Error ? err.message : "twilio_network_error",
        }
      }
    }

    if (this.smsWebhookUrl) {
      const eventId = crypto.randomUUID()
      const timestamp = new Date().toISOString()
      const bodyString = JSON.stringify({
        id: eventId,
        timestamp,
        kind: payload.kind,
        orderId: payload.orderId ?? null,
        purchaseRef: payload.purchaseRef ?? null,
        to: cleanPhone,
        message: payload.body,
      })
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-LANARK-EVENT": payload.kind,
      }
      if (this.smsWebhookSecret) {
        const sig = signArcPayload(bodyString, this.smsWebhookSecret)
        headers["X-LANARK-SIGNATURE"] = sig
        headers["X-LANARK-TIMESTAMP"] = timestamp
        headers["X-ARC-Signature"] = sig
      }

      try {
        const res = await this.transport(this.smsWebhookUrl, {
          method: "POST",
          headers,
          body: bodyString,
          signal,
        })
        if (!res.ok) {
          return {
            ok: false,
            status: "failed",
            channel: "sms_webhook",
            provider: "sms_webhook",
            error: `sms_webhook_http_${res.status}`,
          }
        }
        return {
          ok: true,
          status: "dispatched",
          channel: "sms_webhook",
          provider: "sms_webhook",
          eventId,
          timestamp,
        }
      } catch (err: unknown) {
        return {
          ok: false,
          status: "failed",
          channel: "sms_webhook",
          provider: "sms_webhook",
          error: err instanceof Error ? err.message : "sms_webhook_network_error",
        }
      }
    }

    return {
      ok: false,
      status: "unconfigured",
      channel: "twilio_sms",
      provider: "none",
      error: "provider_not_configured",
    }
  }
}
