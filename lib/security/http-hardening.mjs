/**
 * Cloudflare anti-SSL-stripping, security header builder, real-IP resolution,
 * and open-redirect sanitization helpers.
 *
 * Shared between Next config (Node ESM), proxy middleware (Edge/Node), API routes,
 * and node:test verification suites.
 */

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"])

/**
 * Builds a Content-Security-Policy string that stops SSL stripping & clickjacking
 * in production while preserving Web3 wallet modals, Turnstile, and Supabase storage.
 * @param {boolean} isProduction
 * @returns {string}
 */
export function buildCspHeader(isProduction) {
  const connectSources = isProduction
    ? "'self' https: wss:"
    : "'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*"

  const directives = [
    "default-src 'self' https: data: blob:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com https://*.vercel-scripts.com",
    "style-src 'self' 'unsafe-inline' https:",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    "worker-src 'self' blob:",
    `connect-src ${connectSources}`,
    "frame-src 'self' https://challenges.cloudflare.com https://verify.walletconnect.org https://verify.walletconnect.com https://*.walletconnect.org",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    isProduction ? "form-action 'self' https:" : "form-action 'self' http: https:",
  ]

  if (isProduction) {
    directives.push("upgrade-insecure-requests")
  }

  return directives.join("; ")
}

/**
 * Returns HTTP security headers enforcing HSTS preload, CSP, anti-clickjacking,
 * MIME-sniff protection, and referrer minimization.
 * @param {{ isProduction: boolean }} options
 * @returns {Array<{ key: string; value: string }>}
 */
export function buildSecurityHeaders({ isProduction }) {
  /** @type {Array<{ key: string; value: string }>} */
  const headers = [
    { key: "Content-Security-Policy", value: buildCspHeader(isProduction) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(self)" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ]

  if (isProduction) {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains; preload",
    })
  }

  return headers
}

/**
 * Detects an SSL-stripped HTTP request behind Cloudflare or reverse proxies.
 * Never triggers on local development hosts.
 * @param {Headers} headers
 * @param {string} nextUrlProtocol
 * @param {string} hostname
 * @returns {boolean}
 */
export function detectDowngradedHttp(headers, nextUrlProtocol, hostname) {
  const cleanHost = hostname.trim().toLowerCase().split(":")[0]
  if (!cleanHost || LOCAL_HOSTNAMES.has(cleanHost) || cleanHost.endsWith(".local")) {
    return false
  }

  const cfVisitorRaw = headers.get("cf-visitor")
  if (cfVisitorRaw) {
    try {
      const parsed = JSON.parse(cfVisitorRaw)
      if (parsed && typeof parsed === "object" && parsed.scheme === "http") {
        return true
      }
      if (parsed && typeof parsed === "object" && parsed.scheme === "https") {
        return false
      }
    } catch {
      // Ignore malformed cf-visitor and fall back to X-Forwarded-Proto
    }
  }

  const forwardedProto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
  if (forwardedProto === "http") return true
  if (forwardedProto === "https") return false

  return nextUrlProtocol === "http:" && Boolean(headers.get("cf-ray"))
}

/**
 * Extracts client IP prioritizing Cloudflare-injected headers to prevent
 * X-Forwarded-For spoofing in edge rate limits and Turnstile verification.
 * @param {Headers} headers
 * @returns {string}
 */
export function extractClientIp(headers) {
  return (
    headers.get("cf-connecting-ip")?.trim() ||
    headers.get("true-client-ip")?.trim() ||
    headers.get("x-real-ip")?.trim() ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "anon"
  )
}

/**
 * Sanitizes redirect targets to prevent open-redirect attacks (//evil.com, https://, %5c).
 * @param {string | null | undefined} rawNext
 * @param {string} [fallback="/dashboard"]
 * @returns {string}
 */
export function sanitizeRedirectPath(rawNext, fallback = "/dashboard") {
  if (!rawNext || typeof rawNext !== "string") return fallback
  const trimmed = rawNext.trim()
  if (!trimmed.startsWith("/")) return fallback
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return fallback

  let decoded = trimmed
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    return fallback
  }
  if (decoded.startsWith("//") || decoded.startsWith("/\\") || decoded.includes("\\")) {
    return fallback
  }

  try {
    const check = new URL(trimmed, "https://lanark.internal")
    if (check.origin !== "https://lanark.internal") return fallback
    return `${check.pathname}${check.search}${check.hash}`
  } catch {
    return fallback
  }
}

/**
 * Resolves a trusted server-side canonical origin without reading spoofable Origin headers.
 * @param {string} requestUrl
 * @param {string | undefined} [configuredSiteUrl]
 * @returns {string}
 */
export function resolveCanonicalOrigin(requestUrl, configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL) {
  const configured = configuredSiteUrl?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === "https:" || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
        return parsed.origin
      }
    } catch {
      // Ignore malformed NEXT_PUBLIC_SITE_URL and derive from request URL
    }
  }
  return new URL(requestUrl).origin
}
