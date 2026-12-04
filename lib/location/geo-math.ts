/**
 * Coordinate helpers (framework-free, data-free).
 *
 * PRIVACY: functions here receive shopper coordinates only as arguments and
 * return derived values. Nothing in this module logs, stores or caches them.
 */

import type { GeoBoundingBox } from "./types"

/**
 * Bounding box of Colombia including its insular and maritime territory.
 * Source: OpenStreetMap Nominatim, relation 120027 ("Colombia"),
 * boundingbox [-4.2280906, 16.0495518, -82.1243611, -66.8511118],
 * retrieved 2026-11-13 from
 * https://nominatim.openstreetmap.org/search?country=Colombia&format=jsonv2&limit=1
 * Values below are that box rounded OUTWARD to two decimals.
 * It is a sanity fence (reject coordinates that cannot be in Colombia), not a
 * border: points in neighbouring countries can fall inside a bounding box.
 */
export const COLOMBIA_BOUNDING_BOX: GeoBoundingBox = {
  south: -4.23,
  north: 16.05,
  west: -82.13,
  east: -66.85,
}

/** IUGG mean Earth radius in kilometres. */
const EARTH_MEAN_RADIUS_KM = 6371.0088

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

export function isValidCoordinate(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  )
}

export function isWithinBoundingBox(
  latitude: number,
  longitude: number,
  box: GeoBoundingBox,
): boolean {
  return (
    isValidCoordinate(latitude, longitude) &&
    latitude >= box.south &&
    latitude <= box.north &&
    longitude >= box.west &&
    longitude <= box.east
  )
}

/** Great-circle distance between two points (haversine), in kilometres. */
export function haversineKm(
  latitudeA: number,
  longitudeA: number,
  latitudeB: number,
  longitudeB: number,
): number {
  const phiA = toRadians(latitudeA)
  const phiB = toRadians(latitudeB)
  const deltaPhi = toRadians(latitudeB - latitudeA)
  const deltaLambda = toRadians(longitudeB - longitudeA)
  const a =
    Math.sin(deltaPhi / 2) ** 2 +
    Math.cos(phiA) * Math.cos(phiB) * Math.sin(deltaLambda / 2) ** 2
  return 2 * EARTH_MEAN_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

/**
 * Rounds a coordinate to `decimals` places (default 2, about 1.1 km of
 * latitude). The browser calls this BEFORE sending a position anywhere.
 */
export function roundCoordinate(value: number, decimals = 2): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

/** True when `value` carries no more precision than `decimals` places. */
export function hasAtMostDecimals(value: number, decimals = 2): boolean {
  if (!Number.isFinite(value)) return false
  return Math.abs(roundCoordinate(value, decimals) - value) < 1e-9
}
