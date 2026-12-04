/**
 * Location Adapters Index — Hexagonal Architecture Location Adapters.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import type { LocationPort } from "@/domain/ports/location.port"
import type { Municipality, MunicipalitySummary } from "@/lib/location/types"
import { SnapshotLocationAdapter } from "./snapshot-location.adapter"

export { SnapshotLocationAdapter }

let sharedAdapter: LocationPort | null = null

/** Process-wide LocationPort (the snapshot is immutable, so one is enough). */
export function getLocationAdapter(): LocationPort {
  if (sharedAdapter === null) sharedAdapter = new SnapshotLocationAdapter()
  return sharedAdapter
}

/** Public projection for API responses: names and codes, no centroids. */
export async function toMunicipalitySummaries(
  port: LocationPort,
  municipalities: readonly Municipality[],
): Promise<MunicipalitySummary[]> {
  const departments = await port.listDepartments()
  const nameByCode = new Map(departments.map((d) => [d.code, d.name]))
  return municipalities.map((municipality) => ({
    code: municipality.code,
    name: municipality.name,
    departmentCode: municipality.departmentCode,
    departmentName: nameByCode.get(municipality.departmentCode) ?? municipality.departmentCode,
  }))
}
