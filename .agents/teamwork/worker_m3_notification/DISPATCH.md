## 2026-10-16T23:18:05Z

Your working directory is: /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m3_notification

Authoritative User Request:
Read and strictly adhere to:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/ORIGINAL_REQUEST.md

Project Specification:
Read:
/home/jonesh/project-web/lanark-marketplace/PROJECT.md
Survey analysis:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_ui_notify/analysis.md

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Your write boundaries (Exclusively owned files):
- lib/notify/index.ts
- lib/notify/types.ts
- infrastructure/adapters/notification/arc-webhook.adapter.ts
- infrastructure/adapters/notification/sse.adapter.ts
- infrastructure/adapters/notification/index.ts
- .env.example

Core Tasks:
1. Implement Hexagonal NotificationPort adapter in infrastructure/adapters/notification/.
2. Implement ArcWebhookAdapter with HMAC-SHA256 signature generation (X-LANARK-SIGNATURE, X-LANARK-TIMESTAMP) and timing-safe verification. Zero hardcoded URLs or keys.
3. Remove hardcoded Twilio and WhatsApp URLs from lib/notify/index.ts. Implement configuration-driven dispatch:
   - Reads ARC_WEBHOOK_URL and ARC_WEBHOOK_SECRET from environment.
   - If not configured, returns honest { ok: false, error: "provider_not_configured", status: "unconfigured" } with zero runtime crashes or paid SMS dependencies.
4. Support all 6 order lifecycle events (accepted, preparing, packed, dispatched, delivered, settled).
5. Update .env.example documenting all notification environment variables with 1-line descriptions.
6. Cleanse any any usages in owned files.
7. Verification:
   - Run npx tsc --noEmit -> ensure 0 errors.
   - Run npm test -> ensure all tests pass (including test/notify.test.mjs).
8. Write full handoff report to /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m3_notification/handoff.md.
