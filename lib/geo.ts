export type RequestRegion = {
  country: string
  city: string
  label: string
  isDefaultFallback?: boolean
}

export const REGION_CITIES: Record<string, string[]> = {
  CO: ["Bogotá D.C.", "Soacha", "Medellín", "Cali", "Barranquilla", "Bucaramanga"],
  MX: ["CDMX", "Monterrey", "Guadalajara"],
  PE: ["Lima"],
}

export const REGION_COUNTRY_NAMES: Record<string, string> = {
  CO: "Colombia",
  MX: "México",
  PE: "Perú",
}

export const LANARK_REGION_COOKIE = "lanark_region"

const DEFAULT_COUNTRY = "CO"
const FALLBACK_CITY = "Seleccionar ciudad"

function decodeUriSafe(raw: string): string {
  try {
    return decodeURIComponent(raw).trim()
  } catch (err) {
    if (err instanceof Error) {
      return raw.trim()
    }
    return raw.trim()
  }
}

function decodeCity(raw: string | null): string | null {
  if (!raw) return null
  const city = decodeUriSafe(raw)
  return city.length > 0 ? city : null
}

function extractRegionCookieValue(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null
  const parts = cookieHeader.split(";")
  for (const part of parts) {
    const trimmed = part.trim()
    if (trimmed.startsWith(`${LANARK_REGION_COOKIE}=`)) {
      return trimmed.slice(LANARK_REGION_COOKIE.length + 1).trim()
    }
  }
  return null
}

export function parseRegionCookie(
  raw: string | null | undefined,
): { country: string; city: string } | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const candidate = trimmed.includes(`${LANARK_REGION_COOKIE}=`)
    ? extractRegionCookieValue(trimmed)
    : trimmed
  if (!candidate) return null

  const decoded = decodeUriSafe(candidate)
  if (!decoded) return null

  if (decoded.startsWith("{")) {
    try {
      const parsed = JSON.parse(decoded) as Record<string, unknown>
      const country =
        typeof parsed.country === "string" ? parsed.country.trim().toUpperCase() : ""
      const city = typeof parsed.city === "string" ? parsed.city.trim() : ""
      if (/^[A-Z]{2}$/.test(country) && city.length > 0 && city !== FALLBACK_CITY) {
        return { country, city }
      }
      return null
    } catch (err) {
      if (err instanceof Error) {
        return null
      }
      return null
    }
  }

  if (decoded.includes(":")) {
    const colonIdx = decoded.indexOf(":")
    const country = decoded.slice(0, colonIdx).trim().toUpperCase()
    const city = decoded.slice(colonIdx + 1).trim()
    if (/^[A-Z]{2}$/.test(country) && city.length > 0 && city !== FALLBACK_CITY) {
      return { country, city }
    }
  }

  return null
}

export function serializeRegionCookie(country: string, city: string): string {
  const normalizedCountry = country.trim().toUpperCase() || DEFAULT_COUNTRY
  const normalizedCity = city.trim()
  const encoded = encodeURIComponent(
    JSON.stringify({ country: normalizedCountry, city: normalizedCity }),
  )
  return `${LANARK_REGION_COOKIE}=${encoded}; path=/; max-age=31536000; SameSite=Lax`
}

/**
 * 3-Tier Real Location Engine:
 * Tier 1: Explicit cookie (`lanark_region`)
 * Tier 2: Edge IP geolocation headers (`x-vercel-ip-country`, `x-vercel-ip-city`)
 * Tier 3: Local dev / no-header fallback (`Seleccionar ciudad, <COUNTRY>`)
 */
export function getRequestRegion(
  h: { get(name: string): string | null },
  cookieValue?: string | null,
): RequestRegion {
  // Tier 1: Cookie
  const fromCookie =
    parseRegionCookie(cookieValue) ?? parseRegionCookie(h.get("cookie"))
  if (fromCookie) {
    const { country, city } = fromCookie
    return {
      country,
      city,
      label: `${city}, ${country}`,
      isDefaultFallback: false,
    }
  }

  // Tier 2: Edge Headers
  const rawCountry = h.get("x-vercel-ip-country")?.trim().toUpperCase() ?? ""
  const resolvedCountry = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : DEFAULT_COUNTRY
  const edgeCity = decodeCity(h.get("x-vercel-ip-city"))

  if (edgeCity) {
    return {
      country: resolvedCountry,
      city: edgeCity,
      label: `${edgeCity}, ${resolvedCountry}`,
      isDefaultFallback: false,
    }
  }

  // Tier 3: Local Dev / No-Header Fallback
  const fallbackCountry = resolvedCountry || DEFAULT_COUNTRY
  return {
    country: fallbackCountry,
    city: FALLBACK_CITY,
    label: `${FALLBACK_CITY}, ${fallbackCountry}`,
    isDefaultFallback: true,
  }
}
