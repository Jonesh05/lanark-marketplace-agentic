import * as Sentry from "@sentry/nextjs"
import { redactEvent } from "./lib/observability/redact"

// Edge runtime (middleware, edge route handlers). Loaded by instrumentation.ts
// register() when NEXT_RUNTIME === "edge". No-op when SENTRY_DSN is unset.
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  sendDefaultPii: false,
  tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.05,
  enableLogs: true,
  beforeSend: redactEvent,
})
