import type { MunicipalitySummary } from "@/lib/location/types"
import type { RequestRegion } from "@/lib/geo"

export function parseMunicipalityResults(body: unknown): MunicipalitySummary[] {
  if (typeof body !== "object" || body === null || !("municipalities" in body) ||
    !Array.isArray(body.municipalities)) throw new Error("invalid_municipality_response")
  return body.municipalities.map((row: unknown) => {
    if (typeof row !== "object" || row === null ||
      !("code" in row) || typeof row.code !== "string" || !/^\d{5}$/.test(row.code) ||
      !("name" in row) || typeof row.name !== "string" ||
      !("departmentCode" in row) || typeof row.departmentCode !== "string" ||
      !("departmentName" in row) || typeof row.departmentName !== "string") {
      throw new Error("invalid_municipality_response")
    }
    return { code: row.code, name: row.name, departmentCode: row.departmentCode, departmentName: row.departmentName }
  })
}

export function municipalityRegion(municipality: MunicipalitySummary): RequestRegion {
  return {
    country: "CO",
    city: municipality.name,
    label: `${municipality.name}, ${municipality.departmentName}`,
    municipalityCode: municipality.code,
    municipalityName: municipality.name,
    departmentCode: municipality.departmentCode,
    departmentName: municipality.departmentName,
    source: "manual",
    confidence: "chosen",
    isDefaultFallback: false,
  }
}
