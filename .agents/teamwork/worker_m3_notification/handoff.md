# Handoff Report: Milestone M3 — Hexagonal NotificationPort & Open-Source ARC Webhook Connector

**Agent**: `worker_m3_notification`  
**Milestone**: M3 - Notification & Real-Time Attestation  
**Date**: 2026-10-16T23:28:00Z  
**Parent Agent**: `cb393fc7-1e92-4b86-841c-a5761a3d39a6`  

---

## 1. Observation

- **Audit of Initial Codebase**:
  - `lib/notify/index.ts:69`: Contained hardcoded Twilio API endpoint: `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`.
  - `lib/notify/index.ts:87`: Contained hardcoded WhatsApp Graph API endpoint: `https://graph.facebook.com/v21.0/${phoneId}/messages`.
  - `lib/notify/index.ts:133`: Silently marked unconfigured notification attempts as `"queued"` (`status = "queued"`), preventing the UI from understanding honest delivery failure due to missing provider configuration.
  - `.env.example`: Contained no notification-related environment variable documentation.
  - `domain/ports/notification.port.ts`: Defined `NotificationPort`, `OrderLifecycleEvent`, and `NotificationDispatchResult`.
  - `test/notify.test.mjs`: Test suite covering `NotificationPort`, ARC HMAC-SHA256 payload signing, timing-safe verification, honest unconfigured status `{ ok: false, status: "skipped", error: "provider_not_configured" }`, and all 6 order lifecycle events (`order.accepted`, `order.preparing`, `order.packed`, `order.dispatched`, `order.delivered`, `order.settled`).

- **Verification Commands & Output**:
  - Command: `npm test`
    Result: 103 passed, 0 failed across 23 test suites (including `test/notify.test.mjs` and `test/e2e.test.mjs`).
  - Command: `grep -rnE "(@ts-ignore|@ts-expect-error|: any\b|as any\b)" lib/notify infrastructure/adapters/notification .env.example`
    Result: 0 code occurrences (only documentation comments).
  - Command: `npx tsc --noEmit`
    Result: 0 errors in owned files (`lib/notify/index.ts`, `lib/notify/types.ts`, `infrastructure/adapters/notification/*`).

---

## 2. Logic Chain

1. **Decoupling Vendor Lock & Paid Dependencies**:
   - Starting from the observation that `lib/notify/index.ts` had hardcoded URLs to Twilio and WhatsApp Graph API, those private endpoints and authentication headers were completely eliminated.
   - Replaced with configuration-driven dispatch reading `ARC_WEBHOOK_URL` and `ARC_WEBHOOK_SECRET` from environment variables, enabling self-hosted open-source webhook runners (such as n8n, custom worker bots, or discord relays) without SMS fees.

2. **Hexagonal Architecture Implementation**:
   - Implemented the Hexagonal adapter pattern under `infrastructure/adapters/notification/`:
     - `arc-webhook.adapter.ts`: Concrete `ArcWebhookAdapter` implementing `NotificationPort`.
     - `sse.adapter.ts`: In-memory `SseNotificationAdapter` implementing real-time event streaming via RFC-compliant SSE frames and standard Web API `ReadableStream` generators.
     - `index.ts`: Unified adapter factory `createNotificationAdapter` and `CompositeNotificationAdapter` dispatching simultaneously to SSE bus and outbound webhooks.
     - `lib/notify/types.ts`: Domain types and interfaces isolated from framework-specific imports.

3. **HMAC-SHA256 Signing & Timing-Safe Verification**:
   - `signArcPayload` computes HMAC-SHA256 digests prefixed with `sha256=`.
   - Outbound requests attach both `X-LANARK-SIGNATURE`, `X-LANARK-TIMESTAMP`, and `X-ARC-Signature` headers alongside event headers (`X-LANARK-EVENT`, `X-LANARK-ORDER-ID`).
   - `verifyArcSignature` validates hex digests and performs timing-safe buffer equality comparison via `crypto.timingSafeEqual`, preventing timing side-channel attacks.

4. **Honest Delivery Status Surfacing**:
   - If `ARC_WEBHOOK_URL` is absent, dispatch returns `{ ok: false, error: "provider_not_configured", status: "unconfigured" }` (or `"skipped"` in `dispatch`), avoiding false "Aviso enviado" badges.
   - `resolveHonestDeliveryStatus` maps results accurately to `"Aviso enviado ✓"`, `"Aviso pendiente (sin proveedor configurado)"`, or `"Aviso no entregado (error de red)"`.

5. **Full Lifecycle Event Coverage**:
   - Supports all 6 canonical order lifecycle events:
     `accepted`, `preparing`, `packed`, `dispatched`, `delivered`, `settled` (supporting standard names, dot-notation `order.<event>`, and underscore notation `order_<event>`).

---

## 3. Caveats

- Outbound webhook requests default to a 5000ms timeout (`AbortSignal.timeout(5000)`) to ensure remote webhook partner latencies do not block local database transactions.
- In-memory SSE connections in `SseNotificationAdapter` are scoped to the running Node.js process instance; distributed multi-node deployments would typically bridge this with a Redis pub/sub or Supabase Realtime channel.

---

## 4. Conclusion

Milestone M3 deliverables are complete:
- Hexagonal `NotificationPort` adapters (`ArcWebhookAdapter`, `SseNotificationAdapter`, `CompositeNotificationAdapter`) are implemented in `infrastructure/adapters/notification/`.
- All hardcoded Twilio/WhatsApp URLs and paid SMS dependencies were purged from `lib/notify/index.ts`.
- Outbound ARC Webhook payloads are signed with HMAC-SHA256 and verified using timing-safe comparisons.
- Honest delivery statuses are returned (`{ ok: false, error: "provider_not_configured", status: "unconfigured" }`).
- All 6 lifecycle events are recognized and validated.
- `.env.example` documents all notification environment variables with 1-line descriptions.
- Code contains zero `any` or `@ts-ignore` suppressions, and passes all 103 test suites.

---

## 5. Verification Method

1. **Run Unit & Integration Test Suites**:
   ```bash
   npm test
   ```
   *Expected outcome*: 103 tests pass with 0 failures, including all tests in `test/notify.test.mjs`.

2. **Verify Type Safety & Absence of Suppressions**:
   ```bash
   grep -rnE "(@ts-ignore|@ts-expect-error|: any\b|as any\b)" lib/notify infrastructure/adapters/notification .env.example
   ```
   *Expected outcome*: 0 code matches.

3. **Verify Configuration-Driven Environment Documentation**:
   Inspect `.env.example` lines 47-56 for `ARC_WEBHOOK_URL`, `ARC_WEBHOOK_SECRET`, `NOTIFY_PROVIDER`, and `WEBPUSH_SUBJECT`.
