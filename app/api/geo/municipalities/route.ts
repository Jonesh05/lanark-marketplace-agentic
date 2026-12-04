import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import {
  getLocationAdapter,
  toMunicipalitySummaries,
} from "@/infrastructure/adapters/location"

export const runtime = "nodejs"

// Feeds the municipality picker so the ~1,100-row snapshot never ships in the
// client bundle. Public reference data: cacheable by browsers and the CDN.
//
//   GET /api/geo/municipalities?department=05     municipalities of Antioquia
//   GET /api/geo/municipalities?q=mede            text search, all departments
//
// Exactly one of `department` or `q` is required.

const CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"
const NO_STORE = { "Cache-Control": "no-store" }

const Query = z
  .object({
    department: z
      .string()
      .regex(/^\d{2}$/)
      .optional(),
    q: z.string().trim().min(2).max(60).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .refine((value) => (value.department === undefined) !== (value.q === undefined), {
    message: "exactly one of department or q is required",
  })

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const parsed = Query.safeParse({
    department: params.get("department") ?? undefined,
    q: params.get("q") ?? undefined,
    limit: params.get("limit") ?? undefined,
  })
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_query",
        message:
          "Usa ?department=<código DANE de 2 dígitos> o ?q=<texto de 2 a 60 caracteres>.",
      },
      { status: 400, headers: NO_STORE },
    )
  }

  const port = getLocationAdapter()
  const { department: departmentCode, q, limit } = parsed.data

  if (departmentCode !== undefined) {
    const department = await port.getDepartment(departmentCode)
    if (!department) {
      return NextResponse.json(
        { ok: false, error: "unknown_department", message: "Departamento no encontrado." },
        { status: 404, headers: NO_STORE },
      )
    }
    const municipalities = await toMunicipalitySummaries(
      port,
      await port.listMunicipalities(department.code),
    )
    return NextResponse.json(
      {
        ok: true,
        department: { code: department.code, name: department.name },
        municipalities,
      },
      { headers: { "Cache-Control": CACHE_CONTROL } },
    )
  }

  const municipalities = await toMunicipalitySummaries(
    port,
    await port.searchMunicipalities(q ?? "", limit),
  )
  return NextResponse.json(
    { ok: true, department: null, municipalities },
    { headers: { "Cache-Control": CACHE_CONTROL } },
  )
}
