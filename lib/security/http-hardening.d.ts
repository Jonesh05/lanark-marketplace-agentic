export interface SecurityHeaderEntry {
  key: string
  value: string
}

export function buildCspHeader(isProduction: boolean): string

export function buildSecurityHeaders(options: { isProduction: boolean }): SecurityHeaderEntry[]

export function detectDowngradedHttp(
  headers: Headers,
  nextUrlProtocol: string,
  hostname: string,
): boolean

export function extractClientIp(headers: Headers): string

export function sanitizeRedirectPath(
  rawNext: string | null | undefined,
  fallback?: string,
): string

export function resolveCanonicalOrigin(
  requestUrl: string,
  configuredSiteUrl?: string,
): string
