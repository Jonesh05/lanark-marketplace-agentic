/**
 * Snapshot Location Adapter — Hexagonal Architecture adapter for LocationPort.
 *
 * Backed by the committed DANE DIVIPOLA snapshot (lib/location/data), so it
 * needs no network or database. SERVER ONLY: it pulls in the full snapshot.
 *
 * Privacy: `nearestMunicipality` computes in memory and returns; coordinates
 * are never logged, cached or stored.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import type {
  LocationCoordinates,
  LocationNameQuery,
  LocationPort,
} from "@/domain/ports/location.port"
import type { LocationDirectory } from "@/lib/location/directory"
import { getSnapshotDirectory } from "@/lib/location/snapshot"
import type {
  Department,
  Municipality,
  MunicipalityMatch,
  NearestMunicipality,
} from "@/lib/location/types"

export class SnapshotLocationAdapter implements LocationPort {
  private readonly directory: LocationDirectory

  constructor(directory: LocationDirectory = getSnapshotDirectory()) {
    this.directory = directory
  }

  get country(): string {
    return this.directory.country
  }

  async listDepartments(): Promise<readonly Department[]> {
    return this.directory.listDepartments()
  }

  async getDepartment(code: string): Promise<Department | null> {
    return this.directory.getDepartment(code)
  }

  async listMunicipalities(departmentCode: string): Promise<readonly Municipality[]> {
    return this.directory.listMunicipalities(departmentCode)
  }

  async getMunicipality(code: string): Promise<Municipality | null> {
    return this.directory.getMunicipality(code)
  }

  async searchMunicipalities(query: string, limit?: number): Promise<readonly Municipality[]> {
    return this.directory.searchMunicipalities(query, limit)
  }

  async resolveMunicipality(query: LocationNameQuery): Promise<MunicipalityMatch> {
    const department =
      this.directory.getDepartment(query.departmentCode) ??
      this.directory.getDepartmentByIso(query.regionIsoCode)
    return this.directory.matchMunicipality(query.name, {
      departmentCode: department?.code ?? null,
    })
  }

  async nearestMunicipality(
    coordinates: LocationCoordinates,
  ): Promise<NearestMunicipality | null> {
    return this.directory.nearestMunicipality(coordinates.latitude, coordinates.longitude)
  }
}
