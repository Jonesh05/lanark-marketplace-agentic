/**
 * The fallback ladder (framework-free, data-free).
 *
 * Given where the visitor is (or nothing) and a list of stores, every store is
 * annotated with the widest claim we can honestly make about it:
 *
 *   municipality -> metro -> department -> country -> everything
 *
 * and the list is returned ordered by rung. Nothing is ever discarded, so the
 * result is empty only when the input is empty. The page shows the stores of
 * the first rung that has any (`rung` / `selected`) and labels them with
 * lib/location/copy.ts.
 *
 * "metro" is inactive unless `metroAreaOf` is supplied. No metropolitan-area
 * dataset ships with the repo (see docs/REPO_FACTS.md), so today the ladder
 * goes straight from municipality to department.
 */

import type { LocationDirectory } from "./directory"
import { normalizeCountryCode, normalizePlaceName } from "./normalize"

export const LADDER_RUNGS = [
  "municipality",
  "metro",
  "department",
  "country",
  "everything",
] as const

export type LadderRung = (typeof LADDER_RUNGS)[number]

export interface LadderVisitor {
  /** ISO 3166-1 alpha-2. */
  country: string
  municipalityCode?: string | null
  departmentCode?: string | null
  /**
   * Free-text city, used ONLY for countries without an official dataset
   * (Mexico, Peru). Ignored when `municipalityCode` is present.
   */
  cityText?: string | null
}

/** What is known about where a store is. */
export interface LadderPlace {
  country: string | null
  municipalityCode: string | null
  departmentCode: string | null
  /** Normalized legacy city text, or null. */
  cityKey: string | null
}

/**
 * True when nothing at all is on file about where a store is: no municipality
 * code and no city text. Copy must not deny ("no hay tiendas en X") while
 * such stores exist, because any of them could be in X.
 */
export function isUnlocated(place: LadderPlace): boolean {
  return place.municipalityCode === null && place.cityKey === null
}

export interface LadderOptions {
  /** Identifier of the metropolitan area a municipality belongs to, if any. */
  metroAreaOf?: (municipalityCode: string) => string | null
}

export interface LadderEntry<T> {
  item: T
  rung: LadderRung
}

export interface LadderResult<T> {
  /** Every input item, annotated, ordered by rung (input order kept inside a rung). */
  entries: LadderEntry<T>[]
  /** First rung that has at least one item; null only when there are no items. */
  rung: LadderRung | null
  /** Items of that first rung, in order. */
  selected: T[]
  counts: Record<LadderRung, number>
}

export function rungFor(
  visitor: LadderVisitor,
  place: LadderPlace,
  options: LadderOptions = {},
): LadderRung {
  const visitorCountry = normalizeCountryCode(visitor.country)
  if (visitorCountry === null || place.country !== visitorCountry) return "everything"

  const visitorMunicipality = visitor.municipalityCode?.trim() || null
  if (visitorMunicipality !== null) {
    if (place.municipalityCode === visitorMunicipality) return "municipality"
    if (options.metroAreaOf && place.municipalityCode !== null) {
      const visitorMetro = options.metroAreaOf(visitorMunicipality)
      if (visitorMetro !== null && options.metroAreaOf(place.municipalityCode) === visitorMetro) {
        return "metro"
      }
    }
  } else {
    const visitorCity = normalizePlaceName(visitor.cityText)
    if (visitorCity.length > 0 && place.cityKey === visitorCity) return "municipality"
  }

  const visitorDepartment = visitor.departmentCode?.trim() || null
  if (visitorDepartment !== null && place.departmentCode === visitorDepartment) {
    return "department"
  }
  return "country"
}

export function rankByLadder<T>(
  visitor: LadderVisitor,
  items: readonly T[],
  locate: (item: T) => LadderPlace,
  options: LadderOptions = {},
): LadderResult<T> {
  const counts: Record<LadderRung, number> = {
    municipality: 0,
    metro: 0,
    department: 0,
    country: 0,
    everything: 0,
  }
  const annotated = items.map((item, index) => {
    const rung = rungFor(visitor, locate(item), options)
    counts[rung] += 1
    return { item, rung, index }
  })
  annotated.sort(
    (a, b) =>
      LADDER_RUNGS.indexOf(a.rung) - LADDER_RUNGS.indexOf(b.rung) || a.index - b.index,
  )
  const entries: LadderEntry<T>[] = annotated.map(({ item, rung }) => ({ item, rung }))
  const rung = entries.length > 0 ? entries[0].rung : null
  const selected = entries.filter((entry) => entry.rung === rung).map((entry) => entry.item)
  return { entries, rung, selected, counts }
}

/** Row shape of `stores` (and of `public_catalog` store columns) the ladder needs. */
export interface StoreLocationInput {
  country?: string | null
  city?: string | null
  municipality_code?: string | null
  department_code?: string | null
}

export interface StoreLocatorOptions {
  /** Country assumed for rows that carry none (existing home-page behaviour). */
  defaultCountry?: string | null
}

/**
 * Turns a store row into a `LadderPlace`.
 *
 * Works before AND after sql/2026_11_13_store_location.sql:
 *  - if the row has a `municipality_code` that exists in the snapshot, use it;
 *  - otherwise derive the code from the legacy free-text `city`, but only when
 *    the text matches exactly one municipality. Ambiguous or unknown text
 *    leaves the store without a municipality (it then matches at "country").
 */
export function createStoreLocator(
  directory: LocationDirectory,
  options: StoreLocatorOptions = {},
): (store: StoreLocationInput) => LadderPlace {
  const cache = new Map<string, LadderPlace>()
  return (store) => {
    const cacheKey = [store.country, store.municipality_code, store.department_code, store.city]
      .map((part) => part ?? "")
      .join("|")
    const cached = cache.get(cacheKey)
    if (cached) return cached

    const country =
      normalizeCountryCode(store.country) ?? normalizeCountryCode(options.defaultCountry)
    const cityKey = normalizePlaceName(store.city) || null
    let place: LadderPlace = { country, municipalityCode: null, departmentCode: null, cityKey }

    if (country === directory.country) {
      const knownDepartment = directory.getDepartment(store.department_code)
      let municipality = directory.getMunicipality(store.municipality_code)
      if (municipality === null && cityKey !== null) {
        const match = directory.matchMunicipality(store.city, {
          departmentCode: knownDepartment?.code ?? null,
        })
        if (match.status === "matched") municipality = match.municipality
      }
      place = {
        country,
        municipalityCode: municipality?.code ?? null,
        departmentCode: municipality?.departmentCode ?? knownDepartment?.code ?? null,
        cityKey,
      }
    }
    cache.set(cacheKey, place)
    return place
  }
}

/** Convenience: ladder over store rows using the directory for legacy text. */
export function rankStoresByLadder<T extends StoreLocationInput>(
  directory: LocationDirectory,
  visitor: LadderVisitor,
  stores: readonly T[],
  options: LadderOptions & StoreLocatorOptions = {},
): LadderResult<T> {
  return rankByLadder(visitor, stores, createStoreLocator(directory, options), options)
}
