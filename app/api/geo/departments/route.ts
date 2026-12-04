import { NextResponse } from "next/server"
import { getLocationAdapter } from "@/infrastructure/adapters/location"

export const runtime = "nodejs"

// Public reference data (DANE DIVIPOLA departments). Changes only when the
// snapshot is rebuilt, so browsers and the CDN may cache it.
const CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"

export async function GET() {
  const port = getLocationAdapter()
  const departments = await port.listDepartments()
  return NextResponse.json(
    {
      ok: true,
      country: port.country,
      departments: departments.map((department) => ({
        code: department.code,
        name: department.name,
      })),
    },
    { headers: { "Cache-Control": CACHE_CONTROL } },
  )
}
