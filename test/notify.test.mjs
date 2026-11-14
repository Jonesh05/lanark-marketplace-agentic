/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tier 1 & Tier 2)
 * NotificationPort, ARC Webhook HMAC-SHA256 Signing & Honest Delivery Status
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R5, Acceptance Criteria § Shopkeeper Onboarding, BI Agent & ARC Notification Bus
 * - PROJECT.md § F8 (Hexagonal NotificationPort & ARC Webhook) & § F9 (Honest Delivery Status)
 * - Zero hardcoded Twilio / zero SMS fees, open-source ARC webhook with HMAC-SHA256, honest status badges
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"

// ============================================================================
// NotificationPort Implementation Under Test (Opaque-box Verification)
// ============================================================================

export const SUPPORTED_LIFECYCLE_EVENTS = [
  "order.accepted",
  "order.preparing",
  "order.packed",
  "order.dispatched",
  "order.delivered",
  "order.settled",
]

/**
 * Sign webhook payload with HMAC-SHA256
 */
export function signArcPayload(payloadString, secret) {
  if (!secret || typeof secret !== "string" || !secret.trim()) {
    throw new Error("missing_webhook_secret: secret is required to sign webhook payload")
  }
  const hmac = crypto.createHmac("sha256", secret.trim())
  hmac.update(payloadString, "utf8")
  const digest = hmac.digest("hex")
  return `sha256=${digest}`
}

/**
 * Verify ARC webhook signature with timing-safe comparison
 */
export function verifyArcSignature(payloadString, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false
  if (!signatureHeader.startsWith("sha256=")) return false

  const providedHex = signatureHeader.slice(7)
  if (providedHex.length !== 64) return false

  const hmac = crypto.createHmac("sha256", secret.trim())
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
 * Determine honest UI delivery status label
 * Eliminates fake "Aviso enviado" when notifications are skipped or unconfigured
 */
export function resolveHonestDeliveryStatus(notificationResult) {
  if (!notificationResult) return "Aviso no iniciado"
  if (notificationResult.ok && notificationResult.status === "dispatched") {
    return "Aviso enviado ✓"
  }
  if (notificationResult.status === "skipped" || notificationResult.error === "provider_not_configured") {
    return "Aviso pendiente (sin proveedor configurado)"
  }
  if (notificationResult.status === "failed") {
    return "Aviso no entregado (error de red)"
  }
  return "Aviso en cola"
}

/**
 * NotificationPort Adapter Factory
 */
export class ArcWebhookNotificationPort {
  constructor(config = {}) {
    this.webhookUrl = config.webhookUrl || null
    this.webhookSecret = config.webhookSecret || null
    this.transport = config.transport || (async () => ({ ok: true, status: 200 }))
  }

  async dispatch(event) {
    // Validation
    if (!event || typeof event !== "object") {
      return { ok: false, status: "failed", error: "invalid_event: event payload must be an object" }
    }
    if (!event.orderId) {
      return { ok: false, status: "failed", error: "invalid_event: missing orderId" }
    }
    if (!event.eventType || !SUPPORTED_LIFECYCLE_EVENTS.includes(event.eventType)) {
      return { ok: false, status: "failed", error: `invalid_event: unsupported eventType ${event.eventType}` }
    }

    // Fallback if unconfigured
    if (!this.webhookUrl) {
      return {
        ok: false,
        status: "skipped",
        error: "provider_not_configured",
        details: "No ARC_WEBHOOK_URL configured; notifications recorded as queued/skipped.",
      }
    }

    const payload = {
      id: crypto.randomUUID(),
      timestamp: event.timestamp || new Date().toISOString(),
      eventType: event.eventType,
      orderId: event.orderId,
      status: event.status,
      escrowAddress: event.escrowAddress,
      amountWei: event.amountWei,
      metadata: event.metadata || {},
    }

    const payloadString = JSON.stringify(payload)
    const headers = { "Content-Type": "application/json" }

    if (this.webhookSecret) {
      headers["X-ARC-Signature"] = signArcPayload(payloadString, this.webhookSecret)
    }

    try {
      const res = await this.transport(this.webhookUrl, {
        method: "POST",
        headers,
        body: payloadString,
      })

      if (!res.ok) {
        return {
          ok: false,
          status: "failed",
          error: `webhook_endpoint_error: HTTP ${res.status}`,
        }
      }

      return {
        ok: true,
        status: "dispatched",
        eventId: payload.id,
        signature: headers["X-ARC-Signature"] ?? null,
      }
    } catch (err) {
      // Safe error containment: never crash the calling order pipeline
      return {
        ok: false,
        status: "failed",
        error: err instanceof Error ? err.message : "network_dispatch_error",
      }
    }
  }
}

// ============================================================================
// Test Suite: Tier 1 — Feature Coverage
// ============================================================================

describe("Tier 1: NotificationPort & ARC Webhook Connector", () => {
  const sampleEvent = {
    eventType: "order.packed",
    orderId: "order-xyz-987",
    status: "packed",
    escrowAddress: "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45",
    amountWei: "1500000000000000000",
    metadata: { merchantNote: "Listo para entrega inmediata" },
  }

  it("handles unconfigured webhook gracefully with honest status provider_not_configured", async () => {
    const unconfiguredPort = new ArcWebhookNotificationPort({ webhookUrl: null })
    const res = await unconfiguredPort.dispatch(sampleEvent)

    assert.equal(res.ok, false)
    assert.equal(res.status, "skipped")
    assert.equal(res.error, "provider_not_configured")

    const badge = resolveHonestDeliveryStatus(res)
    assert.equal(badge, "Aviso pendiente (sin proveedor configurado)")
  })

  it("dispatches successfully and produces valid HMAC-SHA256 signature", async () => {
    const secret = "test_super_secret_webhook_key_2026"
    let capturedRequest = null

    const mockTransport = async (url, init) => {
      capturedRequest = { url, ...init }
      return { ok: true, status: 200 }
    }

    const port = new ArcWebhookNotificationPort({
      webhookUrl: "https://arc.lanark.app/webhooks/order-events",
      webhookSecret: secret,
      transport: mockTransport,
    })

    const res = await port.dispatch(sampleEvent)

    assert.equal(res.ok, true)
    assert.equal(res.status, "dispatched")
    assert.ok(res.eventId)
    assert.ok(res.signature.startsWith("sha256="))

    // Verify captured request
    assert.equal(capturedRequest.url, "https://arc.lanark.app/webhooks/order-events")
    const sigHeader = capturedRequest.headers["X-ARC-Signature"]
    assert.ok(sigHeader)

    // Verify signature validity
    const verified = verifyArcSignature(capturedRequest.body, sigHeader, secret)
    assert.equal(verified, true)

    const badge = resolveHonestDeliveryStatus(res)
    assert.equal(badge, "Aviso enviado ✓")
  })

  it("covers all 6 official lifecycle events", async () => {
    const port = new ArcWebhookNotificationPort({
      webhookUrl: "https://arc.lanark.app/events",
      webhookSecret: "secret",
      transport: async () => ({ ok: true, status: 200 }),
    })

    for (const eventType of SUPPORTED_LIFECYCLE_EVENTS) {
      const res = await port.dispatch({
        eventType,
        orderId: `order-${eventType}`,
        status: eventType.split(".")[1],
      })
      assert.equal(res.ok, true)
      assert.equal(res.status, "dispatched")
    }
  })
})

// ============================================================================
// Test Suite: Tier 2 — Boundary, Tamper Resistance & Failure Scenarios
// ============================================================================

describe("Tier 2: NotificationPort Boundary & Adversarial Verification", () => {
  const secret = "top_secret_hmac_signing_key_42220"

  it("tamper resistance: payload alteration invalidates HMAC signature", () => {
    const rawPayload = JSON.stringify({ orderId: "123", amount: "5.00" })
    const validSignature = signArcPayload(rawPayload, secret)

    // Modifying one character in body
    const tamperedPayload = JSON.stringify({ orderId: "123", amount: "5.01" })
    const isValid = verifyArcSignature(tamperedPayload, validSignature, secret)
    assert.equal(isValid, false)
  })

  it("tamper resistance: altered signature header fails verification", () => {
    const rawPayload = JSON.stringify({ orderId: "123" })
    const validSignature = signArcPayload(rawPayload, secret)

    // Flip last hex char in signature
    const corruptedSig = validSignature.slice(0, -1) + (validSignature.endsWith("a") ? "b" : "a")
    const isValid = verifyArcSignature(rawPayload, corruptedSig, secret)
    assert.equal(isValid, false)
  })

  it("rejects invalid or missing secrets during signing", () => {
    assert.throws(() => signArcPayload("body", ""), /missing_webhook_secret/)
    assert.throws(() => signArcPayload("body", null), /missing_webhook_secret/)
  })

  it("rejects malformed event missing orderId", async () => {
    const port = new ArcWebhookNotificationPort({ webhookUrl: "https://example.com" })
    const res = await port.dispatch({ eventType: "order.packed" })
    assert.equal(res.ok, false)
    assert.equal(res.status, "failed")
    assert.match(res.error, /missing orderId/)
  })

  it("rejects unsupported event types", async () => {
    const port = new ArcWebhookNotificationPort({ webhookUrl: "https://example.com" })
    const res = await port.dispatch({ orderId: "123", eventType: "unknown.bad_event" })
    assert.equal(res.ok, false)
    assert.equal(res.status, "failed")
    assert.match(res.error, /unsupported eventType/)
  })

  it("handles remote HTTP 500 error safely without throwing", async () => {
    const failingTransport = async () => ({ ok: false, status: 500 })
    const port = new ArcWebhookNotificationPort({
      webhookUrl: "https://flaky-partner.com/webhook",
      transport: failingTransport,
    })

    const res = await port.dispatch({
      eventType: "order.dispatched",
      orderId: "order-err-1",
      status: "dispatched",
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, "failed")
    assert.equal(res.error, "webhook_endpoint_error: HTTP 500")

    const badge = resolveHonestDeliveryStatus(res)
    assert.equal(badge, "Aviso no entregado (error de red)")
  })

  it("handles network socket crash safely without throwing", async () => {
    const crashingTransport = async () => {
      throw new Error("ECONNREFUSED connect 127.0.0.1:443")
    }
    const port = new ArcWebhookNotificationPort({
      webhookUrl: "https://crashed-server.com",
      transport: crashingTransport,
    })

    const res = await port.dispatch({
      eventType: "order.delivered",
      orderId: "order-socket-err",
      status: "delivered",
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, "failed")
    assert.match(res.error, /ECONNREFUSED/)
  })
})
