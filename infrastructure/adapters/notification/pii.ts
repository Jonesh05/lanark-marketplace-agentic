/**
 * Zero-PII helpers for masking, filtering synthetic placeholder contacts,
 * and scrubbing sensitive keys before storing audit logs.
 */

const PLACEHOLDER_PHONE_DIGITS = new Set([
  "573000000040",
  "3000000040",
  "0000000000",
])

const SYNTHETIC_EMAIL_SUFFIXES = [
  "@wallet.lanark.local",
  "@lanark.local",
  "@placeholder.local",
]

export function isPlaceholderPhone(phone: string | null | undefined): boolean {
  if (!phone) return true
  const digits = phone.replace(/\D/g, "")
  if (digits.length < 7) return true
  return PLACEHOLDER_PHONE_DIGITS.has(digits)
}

export function normalizeColombianPhone(
  phone: string | null | undefined,
): string | null {
  if (isPlaceholderPhone(phone)) return null
  const trimmed = (phone ?? "").trim().replace(/[\s\-()]/g, "")
  if (!trimmed) return null

  if (/^\+\d{8,15}$/.test(trimmed)) {
    return trimmed
  }

  const digits = trimmed.replace(/\D/g, "")
  if (digits.length === 10 && digits.startsWith("3")) {
    return `+57${digits}`
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`
  }
  return null
}

export function maskPhone(phone: string | null | undefined): string | null {
  const normalized = normalizeColombianPhone(phone)
  if (!normalized) return null
  const prefix = normalized.startsWith("+") ? normalized.slice(0, 3) : "+57"
  const suffix = normalized.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

export function isDeliverableEmail(email: string | null | undefined): boolean {
  if (!email) return false
  const clean = email.trim().toLowerCase()
  if (clean.length < 5 || clean.length > 254) return false
  if (SYNTHETIC_EMAIL_SUFFIXES.some((suffix) => clean.endsWith(suffix))) {
    return false
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)
}

export function maskEmail(email: string | null | undefined): string | null {
  if (!isDeliverableEmail(email)) return null
  const clean = (email ?? "").trim()
  const atIndex = clean.indexOf("@")
  if (atIndex <= 0) return null
  const local = clean.slice(0, atIndex)
  const domain = clean.slice(atIndex + 1)
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2)
  return `${visible}***@${domain}`
}

export function sanitizeNotificationMetadata(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!meta) return {}
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    const lowerKey = key.toLowerCase()
    const segments = key
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
    if (
      lowerKey.includes("phone") ||
      lowerKey.includes("email") ||
      lowerKey.includes("address") ||
      lowerKey.includes("street") ||
      lowerKey.includes("pin") ||
      lowerKey.includes("document") ||
      lowerKey.includes("document_number") ||
      lowerKey.includes("documentnumber") ||
      lowerKey.includes("tax_id") ||
      lowerKey.includes("taxid") ||
      segments.includes("nit") ||
      segments.includes("rut") ||
      lowerKey.includes("token") ||
      lowerKey.includes("secret")
    ) {
      continue
    }
    safe[key] = value
  }
  return safe
}
