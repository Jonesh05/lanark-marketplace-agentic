/**
 * Region resolution for a request (framework-free, data-free).
 *
 * Order of trust:
 *  1. Explicit choice: the `lanark_region` cookie (`confidence: "chosen"`).
 *  2. IP city + IP region (`x-vercel-ip-city`, `x-vercel-ip-country-region`)
 *     matched to exactly one municipality (`source: "ip-city"`, a guess).
 *  3. IP coordinates (`x-vercel-ip-latitude/longitude`) snapped to the nearest
 *     municipality centroid (`source: "ip-coords"`, a guess).
 *  4. Country only (`source: "default"`): local development sends no edge
 *     headers and lands here; no city is assumed for anybody.
 *
 * lib/geo.ts re-exports this module under its historical names. The logic
 * lives here so that it sits next to the helpers it depends on.
 *
 * TRUST: `x-vercel-ip-*` headers are set by Vercel's edge and cannot be
 * forged by visitors there. Behind any other proxy they must be stripped from
 * inbound requests. Either way the result is a browsing hint: never an
 * authorization, a delivery address or proof of where somebody is.
 *
 * PRIVACY: IP coordinates are used in memory to pick a municipality and are
 * never logged, stored, or copied into the returned region.
 */

import { COLOMBIA_BOUNDING_BOX, haversineKm, isWithinBoundingBox } from "./geo-math"
import type {
  Department,
  GeoBoundingBox,
  Municipality,
  MunicipalityMatch,
  MunicipalityMatchScope,
  NearestMunicipality,
} from "./types"

/**
 * Where the resolved region came from. The resolver produces "cookie",
 * "ip-city", "ip-coords" or "default". "manual" is reserved for client code
 * that corrects the region in memory; the resolver never returns it.
 */
export type RegionSource = "cookie" | "ip-city" | "ip-coords" | "default" | "manual"

/**
 * How much the region can be trusted:
 *  - "chosen": the visitor picked it. Show it plainly.
 *  - "guess": derived from the IP address. Show it as a guess with a
 *    one-tap way to change it; IP geolocation is only approximate.
 *  - "none": nothing is known beyond the country.
 */
export type RegionConfidence = "chosen" | "guess" | "none"

export type ResolvedRegion = {
  country: string
  city: string
  label: string
  isDefaultFallback?: boolean
  /** DANE department code (2 digits) when the department is known. */
  departmentCode?: string
  departmentName?: string
  /** DANE municipality code (5 digits) when resolved to one municipality. */
  municipalityCode?: string
  municipalityName?: string
  source?: RegionSource
  confidence?: RegionConfidence
}

export const REGION_COOKIE_NAME = "lanark_region"
export const REGION_DEFAULT_COUNTRY = "CO"

/**
 * Placeholder kept in `city` when nothing is known beyond the country
 * (`isDefaultFallback: true`). It is a prompt, not a place.
 */
export const REGION_FALLBACK_CITY = "Seleccionar ciudad"

/**
 * Parsed `lanark_region` cookie. `municipalityCode` is present only on
 * cookies written by the DIVIPOLA picker; older `{country, city}` cookies
 * parse exactly as before.
 */
export type RegionCookie = { country: string; city: string; municipalityCode?: string }

/**
 * The slice of the location directory that region resolution needs.
 * `LocationDirectory` satisfies it. It is injected instead of imported so
 * this module stays free of the ~1,100-row snapshot and can be imported by
 * client components.
 */
export interface RegionLocationResolver {
  /** ISO 3166-1 alpha-2 country the directory covers. */
  readonly country: string
  getMunicipality(code: string | null | undefined): Municipality | null
  getDepartment(code: string | null | undefined): Department | null
  getDepartmentByIso(isoCode: string | null | undefined): Department | null
  matchMunicipality(
    text: string | null | undefined,
    scope?: MunicipalityMatchScope,
  ): MunicipalityMatch
  nearestMunicipality(latitude: number, longitude: number): NearestMunicipality | null
}

export type RegionHeaderReader = { get(name: string): string | null }

const COUNTRY_CODE = /^[A-Z]{2}$/
const MUNICIPALITY_CODE = /^\d{5}$/
const MAX_HEADER_TEXT_LENGTH = 120

/** Sanity fence for IP coordinates, per dataset country. */
const DATASET_BOUNDING_BOXES: Record<string, GeoBoundingBox> = {
  CO: COLOMBIA_BOUNDING_BOX,
}

function decodeUriSafe(raw: string): string {
  try {
    return decodeURIComponent(raw).trim()
  } catch (err) {
    if (err instanceof URIError) return raw.trim()
    throw err
  }
}

/**
 * Decodes a percent-encoded edge header value (city, region). Returns null
 * for empty, undecodable, over-long or control-character input, so header
 * text is never echoed into the page unless it is plain text.
 */
function decodeHeaderText(raw: string | null): string | null {
  if (!raw) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch (err) {
    if (err instanceof URIError) return null
    throw err
  }
  const text = decoded.trim().replace(/\s+/g, " ")
  if (text.length === 0 || text.length > MAX_HEADER_TEXT_LENGTH) return null
  return /[\u0000-\u001f\u007f]/.test(text) ? null : text
}

function extractRegionCookieValue(cookieHeader: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim()
    if (trimmed.startsWith(`${REGION_COOKIE_NAME}=`)) {
      return trimmed.slice(REGION_COOKIE_NAME.length + 1).trim()
    }
  }
  return null
}

/**
 * Parses the region cookie. Accepts the bare value, a full `Cookie` header
 * or a `Set-Cookie` string; URI-encoded JSON (`{country, city}`, optionally
 * `municipalityCode`) or the legacy `CO:City` form. Returns null for anything
 * else, including the "Seleccionar ciudad" placeholder.
 */
export function parseRegionCookie(raw: string | null | undefined): RegionCookie | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const candidate = trimmed.includes(`${REGION_COOKIE_NAME}=`)
    ? extractRegionCookieValue(trimmed)
    : trimmed
  if (!candidate) return null

  const decoded = decodeUriSafe(candidate)
  if (!decoded) return null

  if (decoded.startsWith("{")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(decoded)
    } catch (err) {
      if (err instanceof SyntaxError) return null
      throw err
    }
    if (typeof parsed !== "object" || parsed === null) return null
    const record = parsed as Record<string, unknown>
    const country = typeof record.country === "string" ? record.country.trim().toUpperCase() : ""
    const city = typeof record.city === "string" ? record.city.trim() : ""
    if (!COUNTRY_CODE.test(country) || city.length === 0 || city === REGION_FALLBACK_CITY) {
      return null
    }
    const code = typeof record.municipalityCode === "string" ? record.municipalityCode.trim() : ""
    return MUNICIPALITY_CODE.test(code)
      ? { country, city, municipalityCode: code }
      : { country, city }
  }

  if (decoded.includes(":")) {
    const colonIdx = decoded.indexOf(":")
    const country = decoded.slice(0, colonIdx).trim().toUpperCase()
    const city = decoded.slice(colonIdx + 1).trim()
    if (COUNTRY_CODE.test(country) && city.length > 0 && city !== REGION_FALLBACK_CITY) {
      return { country, city }
    }
  }

  return null
}

/**
 * Serializes the region cookie: the same URI-encoded JSON as always
 * (`{country, city}`), optionally with `municipalityCode`.
 */
export function serializeRegionCookie(
  country: string,
  city: string,
  municipalityCode?: string | null,
): string {
  const normalizedCountry = country.trim().toUpperCase() || REGION_DEFAULT_COUNTRY
  const payload: RegionCookie = { country: normalizedCountry, city: city.trim() }
  const code = municipalityCode?.trim() ?? ""
  if (MUNICIPALITY_CODE.test(code)) payload.municipalityCode = code
  const encoded = encodeURIComponent(JSON.stringify(payload))
  return `${REGION_COOKIE_NAME}=${encoded}; path=/; max-age=31536000; SameSite=Lax`
}

function readEdgeCoordinates(
  h: RegionHeaderReader,
  country: string,
): { latitude: number; longitude: number } | null {
  const rawLatitude = h.get("x-vercel-ip-latitude")?.trim()
  const rawLongitude = h.get("x-vercel-ip-longitude")?.trim()
  if (!rawLatitude || !rawLongitude) return null
  const latitude = Number(rawLatitude)
  const longitude = Number(rawLongitude)
  const box = DATASET_BOUNDING_BOXES[country]
  if (!box || !isWithinBoundingBox(latitude, longitude, box)) return null
  return { latitude, longitude }
}

function withMunicipality(
  base: ResolvedRegion,
  municipality: Municipality,
  resolver: RegionLocationResolver,
): ResolvedRegion {
  const department = resolver.getDepartment(municipality.departmentCode)
  return {
    ...base,
    city: municipality.name,
    label: `${municipality.name}, ${base.country}`,
    isDefaultFallback: false,
    municipalityCode: municipality.code,
    municipalityName: municipality.name,
    departmentCode: municipality.departmentCode,
    ...(department ? { departmentName: department.name } : {}),
  }
}

/**
 * Resolves the visitor's region (see the order of trust at the top of this
 * file). `cookieValue` may be the bare cookie value; when omitted the
 * `cookie` request header is read. Steps 2-3 and the municipality fields need
 * `resolver` (the location directory); without it the function behaves like
 * the original two-tier version (cookie, then IP city text) and still fills
 * `source` / `confidence`.
 */
export function resolveRequestRegion(
  h: RegionHeaderReader,
  cookieValue?: string | null,
  resolver?: RegionLocationResolver | null,
): ResolvedRegion {
  // 1. Explicit choice
  const fromCookie = parseRegionCookie(cookieValue) ?? parseRegionCookie(h.get("cookie"))
  if (fromCookie) {
    const { country, city } = fromCookie
    const chosen: ResolvedRegion = {
      country,
      city,
      label: `${city}, ${country}`,
      isDefaultFallback: false,
      source: "cookie",
      confidence: "chosen",
    }
    if (!resolver || resolver.country !== country) return chosen
    // The code is client-supplied: trust it only if it exists in the dataset.
    let municipality = resolver.getMunicipality(fromCookie.municipalityCode)
    if (!municipality) {
      const match = resolver.matchMunicipality(city)
      if (match.status === "matched") municipality = match.municipality
    }
    return municipality ? withMunicipality(chosen, municipality, resolver) : chosen
  }

  // 2-3. Edge (IP) headers
  const rawCountry = h.get("x-vercel-ip-country")?.trim().toUpperCase() ?? ""
  const country = COUNTRY_CODE.test(rawCountry) ? rawCountry : REGION_DEFAULT_COUNTRY
  const edgeCity = decodeHeaderText(h.get("x-vercel-ip-city"))
  const guess = (city: string, source: RegionSource): ResolvedRegion => ({
    country,
    city,
    label: `${city}, ${country}`,
    isDefaultFallback: false,
    source,
    confidence: "guess",
  })

  if (resolver && resolver.country === country) {
    const department = resolver.getDepartmentByIso(
      decodeHeaderText(h.get("x-vercel-ip-country-region")),
    )
    const coordinates = readEdgeCoordinates(h, country)

    if (edgeCity) {
      let match = department
        ? resolver.matchMunicipality(edgeCity, { departmentCode: department.code })
        : resolver.matchMunicipality(edgeCity)
      // City and region disagree: look for the city anywhere in the country.
      if (department && match.status === "none") match = resolver.matchMunicipality(edgeCity)
      if (match.status === "matched") {
        return withMunicipality(guess(edgeCity, "ip-city"), match.municipality, resolver)
      }
      if (match.status === "ambiguous" && coordinates) {
        // Same name in several places: the IP coordinates break the tie.
        const closest = [...match.candidates].sort(
          (a, b) =>
            haversineKm(coordinates.latitude, coordinates.longitude, a.latitude, a.longitude) -
              haversineKm(coordinates.latitude, coordinates.longitude, b.latitude, b.longitude) ||
            a.code.localeCompare(b.code),
        )[0]
        return withMunicipality(guess(edgeCity, "ip-city"), closest, resolver)
      }
    }

    if (coordinates) {
      const nearest = resolver.nearestMunicipality(coordinates.latitude, coordinates.longitude)
      if (nearest) {
        return withMunicipality(
          guess(nearest.municipality.name, "ip-coords"),
          nearest.municipality,
          resolver,
        )
      }
    }

    // City unknown or ambiguous and no coordinates: keep what the IP gave us
    // (text and/or department) without inventing a municipality.
    if (edgeCity || department) {
      return {
        ...guess(edgeCity ?? department?.name ?? REGION_FALLBACK_CITY, "ip-city"),
        ...(department
          ? { departmentCode: department.code, departmentName: department.name }
          : {}),
      }
    }
  } else if (edgeCity) {
    return guess(edgeCity, "ip-city")
  }

  // 4. Country only
  return {
    country,
    city: REGION_FALLBACK_CITY,
    label: `${REGION_FALLBACK_CITY}, ${country}`,
    isDefaultFallback: true,
    source: "default",
    confidence: "none",
  }
}
