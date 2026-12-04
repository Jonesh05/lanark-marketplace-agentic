/**
 * In-memory directory over a location snapshot (framework-free).
 *
 * The directory receives its data as an argument, so this module never
 * imports the ~1,100-row snapshot and is safe to reference from anywhere.
 * The snapshot-backed instance lives in lib/location/snapshot.ts (server).
 */

import { haversineKm, isValidCoordinate } from "./geo-math"
import {
  normalizeDepartmentName,
  normalizePlaceName,
  significantTokens,
  splitPlaceSegments,
  squashKey,
  tokenize,
} from "./normalize"
import type {
  Department,
  LocationSnapshot,
  Municipality,
  MunicipalityMatch,
  MunicipalityMatchScope,
  MunicipalitySummary,
  NearestMunicipality,
} from "./types"

export interface LocationDirectory {
  /** ISO 3166-1 alpha-2 country covered by the dataset. */
  readonly country: string
  /** Departments sorted by display name. */
  listDepartments(): readonly Department[]
  getDepartment(code: string | null | undefined): Department | null
  /** Accepts "ANT", "ant" or "CO-ANT". Null when the ISO row is unverified. */
  getDepartmentByIso(isoCode: string | null | undefined): Department | null
  /** Free text to a department; null unless exactly one department matches. */
  matchDepartment(text: string | null | undefined): Department | null
  /** Municipalities of one department sorted by display name. */
  listMunicipalities(departmentCode: string | null | undefined): readonly Municipality[]
  getMunicipality(code: string | null | undefined): Municipality | null
  /** Text search for pickers: best matches first, at most `limit` rows. */
  searchMunicipalities(query: string, limit?: number): Municipality[]
  /** Free text (IP city, legacy `stores.city`) to a municipality. */
  matchMunicipality(
    text: string | null | undefined,
    scope?: MunicipalityMatchScope,
  ): MunicipalityMatch
  /** Municipality whose centroid is closest (great-circle) to the point. */
  nearestMunicipality(latitude: number, longitude: number): NearestMunicipality | null
  /** Public projection (no centroid) for API responses. */
  summarize(municipality: Municipality): MunicipalitySummary
}

interface IndexedName {
  key: string
  squashed: string
  significant: readonly string[]
}

interface IndexedMunicipality extends IndexedName {
  municipality: Municipality
  /** Words of the municipality key plus the department key, for search. */
  searchTokens: readonly string[]
}

interface IndexedDepartment extends IndexedName {
  department: Department
}

export const MUNICIPALITY_SEARCH_DEFAULT_LIMIT = 20
export const MUNICIPALITY_SEARCH_MAX_LIMIT = 50

const NO_MATCH: MunicipalityMatch = {
  status: "none",
  municipality: null,
  candidates: [],
  via: null,
}

function sameTokens(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((token, i) => token === b[i])
}

function startsWithTokens(full: readonly string[], part: readonly string[]): boolean {
  return part.length <= full.length && part.every((token, i) => token === full[i])
}

function endsWithTokens(full: readonly string[], part: readonly string[]): boolean {
  const offset = full.length - part.length
  return offset >= 0 && part.every((token, i) => token === full[offset + i])
}

function indexName(key: string): IndexedName {
  return { key, squashed: squashKey(key), significant: significantTokens(key) }
}

/**
 * Candidates for a normalized key inside a pool.
 * Tier "exact": same letters ignoring spaces, or same significant words.
 * Tier "alias": the key is the leading or trailing run of significant words
 * of a longer official name. Used only when "exact" found nothing.
 */
function findByKey<T extends IndexedName>(
  pool: readonly T[],
  key: string,
  allowAlias: boolean,
): { found: T[]; via: "exact" | "alias" | null } {
  if (key.length === 0) return { found: [], via: null }
  const squashed = squashKey(key)
  const significant = significantTokens(key)
  const exact = pool.filter(
    (entry) =>
      entry.squashed === squashed ||
      (significant.length > 0 && sameTokens(entry.significant, significant)),
  )
  if (exact.length > 0) return { found: exact, via: "exact" }
  if (!allowAlias || significant.length === 0) return { found: [], via: null }
  const alias = pool.filter(
    (entry) =>
      entry.significant.length > significant.length &&
      (startsWithTokens(entry.significant, significant) ||
        endsWithTokens(entry.significant, significant)),
  )
  return alias.length > 0 ? { found: alias, via: "alias" } : { found: [], via: null }
}

export function createLocationDirectory(snapshot: LocationSnapshot): LocationDirectory {
  const collator = new Intl.Collator("es", { sensitivity: "base" })
  const byName = (a: { name: string; code: string }, b: { name: string; code: string }) =>
    collator.compare(a.name, b.name) || a.code.localeCompare(b.code)

  const departments = [...snapshot.departments].sort(byName)
  const departmentByCode = new Map<string, Department>()
  const departmentByIso = new Map<string, Department>()
  const indexedDepartments: IndexedDepartment[] = []
  for (const department of departments) {
    departmentByCode.set(department.code, department)
    if (department.isoCode) departmentByIso.set(department.isoCode.toUpperCase(), department)
    indexedDepartments.push({
      department,
      ...indexName(normalizeDepartmentName(department.officialName)),
    })
  }
  const departmentKeys = new Set(indexedDepartments.map((entry) => entry.key))

  // Code order makes every "first wins" tie-break below deterministic.
  const municipalities = [...snapshot.municipalities].sort((a, b) =>
    a.code.localeCompare(b.code),
  )
  const municipalityByCode = new Map<string, Municipality>()
  const indexedAll: IndexedMunicipality[] = []
  const indexedByDepartment = new Map<string, IndexedMunicipality[]>()
  const listedByDepartment = new Map<string, Municipality[]>()
  for (const municipality of municipalities) {
    municipalityByCode.set(municipality.code, municipality)
    const base = indexName(normalizePlaceName(municipality.officialName))
    const department = departmentByCode.get(municipality.departmentCode)
    const departmentKey = department ? normalizeDepartmentName(department.officialName) : ""
    const entry: IndexedMunicipality = {
      municipality,
      ...base,
      searchTokens: [...tokenize(base.key), ...tokenize(departmentKey)],
    }
    indexedAll.push(entry)
    const bucket = indexedByDepartment.get(municipality.departmentCode)
    if (bucket) bucket.push(entry)
    else indexedByDepartment.set(municipality.departmentCode, [entry])
    const listed = listedByDepartment.get(municipality.departmentCode)
    if (listed) listed.push(municipality)
    else listedByDepartment.set(municipality.departmentCode, [municipality])
  }
  for (const listed of listedByDepartment.values()) listed.sort(byName)

  function matchDepartmentKey(key: string): Department | null {
    const { found } = findByKey(indexedDepartments, key, true)
    return found.length === 1 ? found[0].department : null
  }

  function toMatch(
    found: readonly IndexedMunicipality[],
    via: "exact" | "alias" | null,
  ): MunicipalityMatch {
    if (via === null || found.length === 0) return NO_MATCH
    const candidates = found.map((entry) => entry.municipality)
    if (candidates.length === 1) {
      return { status: "matched", municipality: candidates[0], candidates, via }
    }
    return { status: "ambiguous", municipality: null, candidates, via }
  }

  function poolFor(departmentCode: string | null): readonly IndexedMunicipality[] {
    if (departmentCode === null) return indexedAll
    return indexedByDepartment.get(departmentCode) ?? []
  }

  function matchMunicipality(
    text: string | null | undefined,
    scope?: MunicipalityMatchScope,
  ): MunicipalityMatch {
    const key = normalizePlaceName(text)
    if (key.length === 0) return NO_MATCH
    const scopeCode = scope?.departmentCode?.trim() || null

    // A bare department name ("Antioquia") is not a municipality alias:
    // without this guard it would alias to "Santa Fé de Antioquia".
    const allowAlias = !departmentKeys.has(normalizeDepartmentName(text))
    const whole = findByKey(poolFor(scopeCode), key, allowAlias)
    if (whole.via !== null) return toMatch(whole.found, whole.via)

    // "Medellín, Antioquia" / "Bogotá - Chapinero": the first segment names
    // the municipality; a later segment may name its department.
    const segments = splitPlaceSegments(text)
    if (segments.length > 1) {
      let departmentCode = scopeCode
      if (departmentCode === null) {
        for (const segment of segments.slice(1)) {
          const department = matchDepartmentKey(segment)
          if (department) {
            departmentCode = department.code
            break
          }
        }
      }
      const headIsDepartment = departmentKeys.has(normalizeDepartmentName(segments[0]))
      const head = findByKey(poolFor(departmentCode), segments[0], !headIsDepartment)
      if (head.via !== null) return toMatch(head.found, head.via)
    }
    return NO_MATCH
  }

  function searchMunicipalities(
    query: string,
    limit: number = MUNICIPALITY_SEARCH_DEFAULT_LIMIT,
  ): Municipality[] {
    const key = normalizePlaceName(query)
    if (key.length < 2) return []
    const squashed = squashKey(key)
    const queryTokens = tokenize(key)
    const cap = Math.max(
      1,
      Math.min(MUNICIPALITY_SEARCH_MAX_LIMIT, Math.floor(limit) || MUNICIPALITY_SEARCH_DEFAULT_LIMIT),
    )

    const ranked: Array<{ rank: number; municipality: Municipality }> = []
    for (const entry of indexedAll) {
      let rank = -1
      if (entry.key === key) rank = 0
      else if (entry.key.startsWith(key)) rank = 1
      else if (` ${entry.key}`.includes(` ${key}`)) rank = 2
      else if (entry.squashed.includes(squashed)) rank = 3
      else if (
        // "armenia quin": every typed word starts a word of the municipality
        // or of its department.
        queryTokens.every((typed) =>
          entry.searchTokens.some((word) => word.startsWith(typed)),
        )
      ) {
        rank = 4
      }
      if (rank >= 0) ranked.push({ rank, municipality: entry.municipality })
    }
    ranked.sort((a, b) => a.rank - b.rank || byName(a.municipality, b.municipality))
    return ranked.slice(0, cap).map((row) => row.municipality)
  }

  function nearestMunicipality(
    latitude: number,
    longitude: number,
  ): NearestMunicipality | null {
    if (!isValidCoordinate(latitude, longitude)) return null
    let best: NearestMunicipality | null = null
    for (const municipality of municipalities) {
      const distanceKm = haversineKm(
        latitude,
        longitude,
        municipality.latitude,
        municipality.longitude,
      )
      // Strict "<" over code-ordered rows: the lowest code wins a tie.
      if (best === null || distanceKm < best.distanceKm) {
        best = { municipality, distanceKm }
      }
    }
    return best
  }

  return {
    country: snapshot.country,
    listDepartments: () => departments,
    getDepartment: (code) => (code ? departmentByCode.get(code.trim()) ?? null : null),
    getDepartmentByIso: (isoCode) => {
      if (!isoCode) return null
      const cleaned = isoCode.trim().toUpperCase().replace(/^[A-Z]{2}-/, "")
      return departmentByIso.get(cleaned) ?? null
    },
    matchDepartment: (text) => matchDepartmentKey(normalizeDepartmentName(text)),
    listMunicipalities: (departmentCode) =>
      departmentCode ? listedByDepartment.get(departmentCode.trim()) ?? [] : [],
    getMunicipality: (code) => (code ? municipalityByCode.get(code.trim()) ?? null : null),
    searchMunicipalities,
    matchMunicipality,
    nearestMunicipality,
    summarize: (municipality) => ({
      code: municipality.code,
      name: municipality.name,
      departmentCode: municipality.departmentCode,
      departmentName:
        departmentByCode.get(municipality.departmentCode)?.name ?? municipality.departmentCode,
    }),
  }
}
