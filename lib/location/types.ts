/**
 * Location domain types (framework-free, no data imports).
 *
 * Colombia is the only country with an official dataset wired: DANE DIVIPOLA
 * (see lib/location/data/divipola-co.meta.json and docs/REPO_FACTS.md).
 * Everything here is safe to import from client components because it is
 * types only.
 */

export type MunicipalityKind = "municipio" | "isla" | "area-no-municipalizada"

export interface Department {
  /** DANE DIVIPOLA department code, exactly 2 digits (e.g. "05"). */
  code: string
  /** Display name in Spanish casing (e.g. "Valle del Cauca"). */
  name: string
  /** Official DIVIPOLA name, uppercase as published. */
  officialName: string
  /**
   * ISO 3166-2:CO subdivision code WITHOUT the "CO-" prefix (e.g. "ANT"),
   * or null when the row could not be verified by the snapshot builder.
   */
  isoCode: string | null
}

export interface Municipality {
  /** DANE DIVIPOLA municipality code, exactly 5 digits (e.g. "05001"). */
  code: string
  /** First two digits of `code`; validated by the snapshot builder. */
  departmentCode: string
  /** Display name in Spanish casing (e.g. "Bogotá, D.C."). */
  name: string
  /** Official DIVIPOLA name, uppercase as published. */
  officialName: string
  kind: MunicipalityKind
  /** Centroid published by DANE (decimal degrees, WGS84). Public data. */
  latitude: number
  longitude: number
}

export interface LocationSnapshot {
  /** ISO 3166-1 alpha-2 country the snapshot covers. */
  country: string
  departments: readonly Department[]
  municipalities: readonly Municipality[]
}

/** Public projection sent to browsers by /api/geo/* (no centroids). */
export interface MunicipalitySummary {
  code: string
  name: string
  departmentCode: string
  departmentName: string
}

export interface DepartmentSummary {
  code: string
  name: string
}

/**
 * Result of matching free text (IP city, legacy `stores.city`) to a
 * municipality.
 *  - "matched": exactly one candidate; `municipality` is set.
 *  - "ambiguous": several candidates and nothing to tell them apart;
 *    `municipality` is null on purpose (we never guess).
 *  - "none": nothing matched.
 * `via` says which rule produced the candidates:
 *  - "exact": the whole name matched (accent/case/punctuation-insensitive).
 *  - "alias": the text is the leading or trailing part of an official name
 *    ("Cali" -> "Santiago de Cali", "Cartagena" -> "Cartagena de Indias").
 */
export type MunicipalityMatch =
  | {
      status: "matched"
      municipality: Municipality
      candidates: readonly Municipality[]
      via: "exact" | "alias"
    }
  | {
      status: "ambiguous"
      municipality: null
      candidates: readonly Municipality[]
      via: "exact" | "alias"
    }
  | { status: "none"; municipality: null; candidates: readonly Municipality[]; via: null }

export interface MunicipalityMatchScope {
  /** Restrict the search to one department (DANE code). */
  departmentCode?: string | null
}

export interface NearestMunicipality {
  municipality: Municipality
  /** Great-circle distance to the centroid, in kilometres. */
  distanceKm: number
}

export interface GeoBoundingBox {
  south: number
  north: number
  west: number
  east: number
}
