/**
 * Multi-provider transactional Email adapter supporting:
 * 1. Resend REST API (RESEND_API_KEY)
 * 2. NotificationAPI REST API (NOTIFICATIONAPI_CLIENT_ID + NOTIFICATIONAPI_CLIENT_SECRET)
 * 3. Open-standard SMTP (SMTP_HOST + SMTP_PORT + SMTP_USER + SMTP_PASS) via Node TLS/STARTTLS
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import net from "node:net"
import tls from "node:tls"
import type { NotificationDispatchResult } from "@/lib/notify/types"
import { isDeliverableEmail } from "./pii"

export interface EmailSendPayload {
  userId: string
  to: string
  subject: string
  text: string
  html: string
  orderId?: string | null
  kind: string
  purchaseRef?: string
}

export type EmailHttpTransport = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal?: AbortSignal
  },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user?: string
  pass?: string
  from: string
  timeoutMs?: number
}

export interface EmailAdapterConfig {
  resendApiKey?: string | null
  resendFromEmail?: string | null
  notificationApiClientId?: string | null
  notificationApiClientSecret?: string | null
  notificationApiRegion?: string | null
  notificationApiId?: string | null
  smtp?: Partial<SmtpConfig> | null
  transport?: EmailHttpTransport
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

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function cleanHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim()
}

function encodeSubjectUtf8(subject: string): string {
  const cleaned = cleanHeaderValue(subject)
  if (/^[\x20-\x7e]*$/.test(cleaned)) return cleaned
  const b64 = Buffer.from(cleaned, "utf8").toString("base64")
  return `=?UTF-8?B?${b64}?=`
}

function dotStuffBody(text: string): string {
  return text
    .replace(/\r?\n/g, "\r\n")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n")
}

export function buildTransactionalEmailHtml(params: {
  subject: string
  body: string
  purchaseRef?: string
}): string {
  const safeSubject = escapeHtml(params.subject)
  const paragraphs = params.body
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(
      (line) =>
        `<p style="margin:0 0 12px 0;color:#1f2937;font-size:15px;line-height:1.55;">${escapeHtml(line)}</p>`,
    )
    .join("")

  const refBadge = params.purchaseRef
    ? `<p style="margin:0 0 14px 0;font-family:monospace;font-size:12px;color:#047857;letter-spacing:0.08em;text-transform:uppercase;">Referencia ${escapeHtml(params.purchaseRef)}</p>`
    : ""

  return [
    '<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;">',
    '<div style="font-family:monospace;font-size:12px;font-weight:700;letter-spacing:0.18em;color:#0f172a;margin-bottom:16px;">LANARK</div>',
    refBadge,
    `<h1 style="margin:0 0 14px 0;font-size:20px;line-height:1.3;color:#0f172a;">${safeSubject}</h1>`,
    paragraphs,
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0 14px 0;" />',
    '<p style="margin:0;font-size:12px;color:#64748b;">Aviso transaccional automático de tu pedido en LANARK.</p>',
    "</div></body></html>",
  ].join("")
}

type SmtpSocket = net.Socket | tls.TLSSocket

function readSmtpReply(socket: SmtpSocket): Promise<{ code: number; lines: string[] }> {
  return new Promise((resolve, reject) => {
    let buffer = ""
    const lines: string[] = []

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8")
      let idx = buffer.indexOf("\n")
      while (idx !== -1) {
        const rawLine = buffer.slice(0, idx).replace(/\r$/, "")
        buffer = buffer.slice(idx + 1)
        if (rawLine.length >= 3) {
          lines.push(rawLine)
          const code = Number(rawLine.slice(0, 3))
          const sep = rawLine.charAt(3)
          if (Number.isFinite(code) && (sep === " " || sep === "")) {
            cleanup()
            resolve({ code, lines })
            return
          }
        }
        idx = buffer.indexOf("\n")
      }
    }

    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }

    const onClose = () => {
      cleanup()
      reject(new Error("smtp_connection_closed"))
    }

    const onTimeout = () => {
      cleanup()
      reject(new Error("smtp_socket_timeout"))
    }

    const cleanup = () => {
      socket.off("data", onData)
      socket.off("error", onError)
      socket.off("close", onClose)
      socket.off("timeout", onTimeout)
    }

    socket.on("data", onData)
    socket.once("error", onError)
    socket.once("close", onClose)
    socket.once("timeout", onTimeout)
  })
}

async function sendSmtpCommand(
  socket: SmtpSocket,
  command: string,
  expectedCodes: number[],
): Promise<{ code: number; lines: string[] }> {
  socket.write(`${command}\r\n`)
  const reply = await readSmtpReply(socket)
  if (!expectedCodes.includes(reply.code)) {
    throw new Error(`smtp_unexpected_reply_${reply.code}`)
  }
  return reply
}

function extractBareAddress(fromHeader: string): string {
  const match = fromHeader.match(/<([^>\s]+)>/)
  return cleanHeaderValue(match ? match[1] : fromHeader)
}

export async function sendSmtpMessage(
  config: SmtpConfig,
  payload: EmailSendPayload,
): Promise<{ ok: boolean; ref?: string; error?: string }> {
  const timeoutMs = config.timeoutMs ?? 8000
  let socket: SmtpSocket = config.secure
    ? tls.connect({
        host: config.host,
        port: config.port,
        servername: config.host,
      })
    : net.createConnection({ host: config.host, port: config.port })

  socket.setTimeout(timeoutMs)

  try {
    const greeting = await readSmtpReply(socket)
    if (greeting.code !== 220) {
      throw new Error(`smtp_greeting_${greeting.code}`)
    }

    const ehlo = await sendSmtpCommand(socket, "EHLO lanark.local", [250])
    const supportsStartTls = ehlo.lines.some((line) =>
      line.toUpperCase().includes("STARTTLS"),
    )

    if (!config.secure && supportsStartTls) {
      await sendSmtpCommand(socket, "STARTTLS", [220])
      const upgraded = tls.connect({
        socket,
        servername: config.host,
      })
      await new Promise<void>((resolve, reject) => {
        upgraded.once("secureConnect", () => resolve())
        upgraded.once("error", (err) => reject(err))
      })
      socket = upgraded
      socket.setTimeout(timeoutMs)
      await sendSmtpCommand(socket, "EHLO lanark.local", [250])
    }

    if (config.user && config.pass) {
      const authPlain = Buffer.from(
        `\0${config.user}\0${config.pass}`,
        "utf8",
      ).toString("base64")
      await sendSmtpCommand(socket, `AUTH PLAIN ${authPlain}`, [235])
    }

    const envelopeFrom = extractBareAddress(config.from)
    const cleanTo = cleanHeaderValue(payload.to)
    await sendSmtpCommand(socket, `MAIL FROM:<${envelopeFrom}>`, [250])
    await sendSmtpCommand(socket, `RCPT TO:<${cleanTo}>`, [250, 251])
    await sendSmtpCommand(socket, "DATA", [354])

    const boundary = `lanark_${Date.now().toString(36)}`
    const messageId = `<${payload.orderId ?? payload.userId}-${Date.now()}@lanarklabs.tech>`
    const mimeLines = [
      `From: ${cleanHeaderValue(config.from)}`,
      `To: ${cleanTo}`,
      `Subject: ${encodeSubjectUtf8(payload.subject)}`,
      `Message-ID: ${messageId}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      dotStuffBody(payload.text),
      "",
      `--${boundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      dotStuffBody(payload.html),
      "",
      `--${boundary}--`,
      ".",
    ]

    socket.write(`${mimeLines.join("\r\n")}\r\n`)
    const dataReply = await readSmtpReply(socket)
    if (dataReply.code !== 250) {
      throw new Error(`smtp_data_${dataReply.code}`)
    }

    socket.write("QUIT\r\n")
    return { ok: true, ref: messageId }
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "smtp_send_error",
    }
  } finally {
    if (!socket.destroyed) {
      socket.destroy()
    }
  }
}

export class EmailNotificationAdapter {
  private readonly resendApiKey: string | null
  private readonly fromEmail: string | null
  private readonly notificationApiClientId: string | null
  private readonly notificationApiClientSecret: string | null
  private readonly notificationApiRegion: string
  private readonly notificationApiId: string
  private readonly smtpConfig: SmtpConfig | null
  private readonly transport: EmailHttpTransport
  private readonly timeoutMs: number

  constructor(config: EmailAdapterConfig = {}) {
    this.resendApiKey =
      config.resendApiKey !== undefined
        ? config.resendApiKey
        : process.env.RESEND_API_KEY?.trim() || null
    this.fromEmail =
      config.resendFromEmail !== undefined
        ? config.resendFromEmail
        : process.env.NOTIFY_FROM_EMAIL?.trim() ||
          process.env.RESEND_FROM_EMAIL?.trim() ||
          process.env.SMTP_FROM?.trim() ||
          null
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

    const smtpHost = config.smtp?.host ?? process.env.SMTP_HOST?.trim() ?? ""
    if (smtpHost) {
      const port = Number(config.smtp?.port ?? process.env.SMTP_PORT ?? 587)
      this.smtpConfig = {
        host: smtpHost,
        port: Number.isFinite(port) && port > 0 ? port : 587,
        secure:
          config.smtp?.secure !== undefined
            ? config.smtp.secure
            : process.env.SMTP_SECURE === "true" || port === 465,
        user: config.smtp?.user ?? process.env.SMTP_USER?.trim() ?? undefined,
        pass: config.smtp?.pass ?? process.env.SMTP_PASS?.trim() ?? undefined,
        from:
          config.smtp?.from ??
          this.fromEmail ??
          `LANARK <no-reply@${smtpHost}>`,
        timeoutMs: config.smtp?.timeoutMs ?? config.timeoutMs ?? 8000,
      }
    } else {
      this.smtpConfig = null
    }

    this.transport = config.transport ?? defaultHttpTransport
    this.timeoutMs = config.timeoutMs ?? 6000
  }

  isConfigured(): boolean {
    return Boolean(
      this.resendApiKey ||
        (this.notificationApiClientId && this.notificationApiClientSecret) ||
        this.smtpConfig,
    )
  }

  async send(payload: EmailSendPayload): Promise<NotificationDispatchResult> {
    if (!isDeliverableEmail(payload.to)) {
      return {
        ok: false,
        status: "skipped",
        channel: "skipped",
        error: "missing_deliverable_email",
      }
    }

    if (!this.isConfigured()) {
      return {
        ok: false,
        status: "unconfigured",
        channel: "email",
        provider: "none",
        error: "provider_not_configured",
      }
    }

    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(this.timeoutMs)
        : undefined

    if (this.resendApiKey) {
      try {
        const res = await this.transport("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.resendApiKey}`,
          },
          body: JSON.stringify({
            from: this.fromEmail ?? "LANARK <onboarding@resend.dev>",
            to: [payload.to],
            subject: payload.subject,
            text: payload.text,
            html: payload.html,
          }),
          signal,
        })

        if (!res.ok) {
          return {
            ok: false,
            status: "failed",
            channel: "resend",
            provider: "resend",
            error: `resend_http_${res.status}`,
          }
        }

        const rawText = await res.text().catch(() => "")
        let refId: string | undefined
        try {
          const parsed = JSON.parse(rawText) as { id?: string }
          refId = parsed.id
        } catch {
          refId = undefined
        }

        return {
          ok: true,
          status: "sent",
          channel: "resend",
          provider: "resend",
          eventId: refId,
          timestamp: new Date().toISOString(),
        }
      } catch (err: unknown) {
        return {
          ok: false,
          status: "failed",
          channel: "resend",
          provider: "resend",
          error: err instanceof Error ? err.message : "resend_network_error",
        }
      }
    }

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
                email: payload.to,
              },
              email: {
                subject: payload.subject,
                html: payload.html,
              },
              mergeTags: {
                orderId: payload.orderId ?? "",
                purchaseRef: payload.purchaseRef ?? "",
                subject: payload.subject,
                body: payload.text,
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
            error: `notificationapi_http_${res.status}`,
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
            err instanceof Error ? err.message : "notificationapi_network_error",
        }
      }
    }

    if (this.smtpConfig) {
      const smtpRes = await sendSmtpMessage(this.smtpConfig, payload)
      if (!smtpRes.ok) {
        return {
          ok: false,
          status: "failed",
          channel: "smtp",
          provider: "smtp",
          error: smtpRes.error ?? "smtp_send_error",
        }
      }
      return {
        ok: true,
        status: "sent",
        channel: "smtp",
        provider: "smtp",
        eventId: smtpRes.ref,
        timestamp: new Date().toISOString(),
      }
    }

    return {
      ok: false,
      status: "unconfigured",
      channel: "email",
      provider: "none",
      error: "provider_not_configured",
    }
  }
}
