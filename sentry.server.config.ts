import * as Sentry from "@sentry/nextjs"
import { redactEvent } from "./lib/observability/redact"

// Node.js server runtime. Loaded by instrumentation.ts register() when
// NEXT_RUNTIME === "nodejs". No-op when SENTRY_DSN is unset.
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  // Wallet sign-in handles signatures, nonces and service keys: never ship
  // request PII or local variable values to third-party telemetry.
  sendDefaultPii: false,
  includeLocalVariables: false,
  tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.05,
  enableLogs: true,
  beforeSend: redactEvent,
})
