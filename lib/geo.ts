/**
 * lib/geo.ts — request region, under its historical names.
 *
 * Every legacy export remains with the same name and call signature:
 *   RequestRegion, REGION_CITIES, REGION_COUNTRY_NAMES, LANARK_REGION_COOKIE,
 *   parseRegionCookie, serializeRegionCookie, getRequestRegion.
 * Pure legacy cookie helpers live in lib/location/region.ts. Mounted browsing
 * uses only direct approximate IP headers, never the persisted legacy choice.
 */

import {
  parseRegionCookie as parseCookie,
  REGION_COOKIE_NAME,
  REGION_FALLBACK_CITY as FALLBACK_CITY,
  serializeRegionCookie as serializeCookie,
  type RegionCookie,
  type RegionHeaderReader,
  type RegionLocationResolver,
  type ResolvedRegion,
  type RegionSource as LegacyRegionSource,
} from "./location/region"

export type {
  RegionConfidence,
  RegionCookie,
  RegionLocationResolver,
} from "./location/region"

export type RegionSource = LegacyRegionSource | "manual"
/**
 * Resolved region of a request. `country`, `city`, `label` and
 * `isDefaultFallback` are the original fields; the rest are optional
 * additions (department/municipality codes and names, `source`,
 * `confidence`). See lib/location/region.ts.
 */
export type RequestRegion = Omit<ResolvedRegion, "source"> & { source?: RegionSource }

/**
 * Static lists retained only for backward-compatible imports.
 * The mounted shopper correction does not use these or a DANE directory.
 */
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

export const LANARK_REGION_COOKIE = REGION_COOKIE_NAME

/**
 * Placeholder kept in `RequestRegion.city` when nothing is known beyond the
 * country (`isDefaultFallback: true`). It is a prompt, not a place: no city is
 * assumed for anybody.
 */
export const REGION_FALLBACK_CITY = FALLBACK_CITY

/** Spanish display name of a country code; falls back to the code itself. */
export function regionCountryName(country: string): string {
  const known = REGION_COUNTRY_NAMES[country]
  if (known) return known
  try {
    return new Intl.DisplayNames(["es"], { type: "region" }).of(country) ?? country
  } catch (err) {
    if (err instanceof RangeError) return country
    throw err
  }
}

/**
 * Parses the `lanark_region` cookie (bare value or a whole Cookie header).
 * Existing `{country, city}` cookies parse exactly as before; cookies written
 * by the municipality picker also carry `municipalityCode`.
 */
export function parseRegionCookie(raw: string | null | undefined): RegionCookie | null {
  return parseCookie(raw)
}

/**
 * Legacy pure helper, not for mounted browsing: the same URI-encoded JSON as before
 * (`{country, city}`), optionally with `municipalityCode`.
 */
export function serializeRegionCookie(
  country: string,
  city: string,
  municipalityCode?: string | null,
): string {
  return serializeCookie(country, city, municipalityCode)
}

/**
 * Read trusted Vercel edge city/country directly. Deploy behind Vercel or a
 * proxy that strips inbound x-vercel-ip-* headers. This is a browsing hint,
 * never an authorization, delivery or exact municipality assertion.
 * No cookies, coordinate lookup, persistence or telemetry. Legacy optional
 * arguments are intentionally ignored, preserving call-site compatibility.
 */
export function getRequestRegion(
  h: RegionHeaderReader,
  _cookieValue?: string | null,
  _resolver?: RegionLocationResolver | null,
): RequestRegion {
  const rawCountry = h.get("x-vercel-ip-country")?.trim().toUpperCase() ?? ""
  const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "CO"
  let city: string | null = null
  try {
    const decoded = decodeURIComponent(h.get("x-vercel-ip-city") ?? "").trim()
    if (decoded && decoded.length <= 120 && !/[\u0000-\u001f\u007f]/.test(decoded)) {
      city = decoded.replace(/\s+/g, " ")
    }
  } catch {
    city = null
  }
  return {
    country,
    city: city ?? FALLBACK_CITY,
    label: `${city ?? FALLBACK_CITY}, ${country}`,
    isDefaultFallback: !city,
    source: city ? "ip-city" : "default",
    confidence: city ? "guess" : "none",
  }
}

function foldGeoCityName(raw: string): string {
  return raw
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Resolves the Home discovery region to Colombia whenever edge headers come
 * from outside Colombia (e.g. a US server/proxy IP) or lack a city. Preserves
 * any genuine Colombian IP city untouched while keeping `isDefaultFallback: true`
 * so the picker displays Colombia cleanly instead of claiming an unverified city.
 */
export function resolveColombiaHomeRegion(
  raw: RequestRegion,
  activeCities?: readonly string[],
): RequestRegion {
  if (raw.country === "CO" && !raw.isDefaultFallback) {
    return raw
  }

  let hasBogota = false
  let hasSoacha = false

  if (Array.isArray(activeCities)) {
    for (const candidate of activeCities) {
      if (typeof candidate !== "string") continue
      const folded = foldGeoCityName(candidate)
      if (!folded) continue
      if (folded === "soacha") {
        hasSoacha = true
      } else if (folded === "bogota" || folded.startsWith("bogota ")) {
        hasBogota = true
      }
    }
  }

  const defaultCity = REGION_CITIES.CO[0] ?? "Bogotá D.C."
  const preferredCity = hasSoacha && !hasBogota ? "Soacha" : defaultCity

  return {
    country: "CO",
    city: preferredCity,
    label: `${preferredCity}, CO`,
    isDefaultFallback: true,
    source: "default",
    confidence: "none",
  }
}
