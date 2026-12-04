import type { ErrorEvent, EventHint } from "@sentry/nextjs"

/**
 * Sentry beforeSend hook. Scrubs wallet-auth material and credentials from
 * any event payload before it leaves the server. Works on plain JSON, so it
 * runs in both the Node and Edge runtimes.
 */
const SENSITIVE_KEY =
  /^(signature|message|nonce|api[-_]?key|authorization|cookie|set-cookie|private[-_]?key|service[-_]?role|password|secret|token|access_token|refresh_token|nit|tax[-_]?id|taxid|rut|document[-_]?number|documentnumber)$/i

// 0x-prefixed 65-byte signatures / 32-byte private keys.
const HEX_SECRET = /0x[0-9a-fA-F]{64,}/g

const REDACTED = "[redacted]"
const MAX_DEPTH = 8

function scrub(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return REDACTED
  if (typeof value === "string") return value.replace(HEX_SECRET, REDACTED)
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1))
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : scrub(v, depth + 1)
    }
    return out
  }
  return value
}

export function redactEvent(event: ErrorEvent, _hint: EventHint): ErrorEvent {
  if (event.request) {
    event.request = scrub(event.request, 0) as ErrorEvent["request"]
  }
  if (event.extra) {
    event.extra = scrub(event.extra, 0) as ErrorEvent["extra"]
  }
  if (event.contexts) {
    event.contexts = scrub(event.contexts, 0) as ErrorEvent["contexts"]
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = scrub(event.breadcrumbs, 0) as ErrorEvent["breadcrumbs"]
  }
  return event
}
