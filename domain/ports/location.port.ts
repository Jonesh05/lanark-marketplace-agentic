import type {
  Department,
  Municipality,
  MunicipalityMatch,
  NearestMunicipality,
} from "@/lib/location/types"

/**
 * Official administrative geography of a country (departments and
 * municipalities). Colombia is backed by the DANE DIVIPOLA snapshot; the port
 * is asynchronous so a database-backed adapter can replace it later.
 *
 * Privacy contract for every adapter: coordinates passed to
 * `nearestMunicipality` belong to a shopper. They must be used in memory only
 * and never logged, stored or forwarded.
 */
export interface LocationPort {
  /** ISO 3166-1 alpha-2 country this adapter covers. */
  readonly country: string

  /** All departments, sorted by display name. */
  listDepartments(): Promise<readonly Department[]>

  getDepartment(code: string): Promise<Department | null>

  /** Municipalities of one department, sorted by display name. */
  listMunicipalities(departmentCode: string): Promise<readonly Municipality[]>

  getMunicipality(code: string): Promise<Municipality | null>

  /** Text search across every municipality, best matches first. */
  searchMunicipalities(query: string, limit?: number): Promise<readonly Municipality[]>

  /**
   * Resolves a free-text name to a municipality. The search is scoped to a
   * department when `departmentCode` (DANE) or `regionIsoCode` (ISO 3166-2,
   * with or without the country prefix) identifies one. A name that exists in
   * several places without a scope yields `status: "ambiguous"` with every
   * candidate; adapters never pick one.
   */
  resolveMunicipality(query: LocationNameQuery): Promise<MunicipalityMatch>

  /** Municipality whose centroid is closest to the coordinates. */
  nearestMunicipality(coordinates: LocationCoordinates): Promise<NearestMunicipality | null>
}

export interface LocationNameQuery {
  name: string
  departmentCode?: string | null
  regionIsoCode?: string | null
}

export interface LocationCoordinates {
  latitude: number
  longitude: number
}
