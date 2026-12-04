import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { SupabaseTerritoryAdapter } from "@/infrastructure/adapters/territory/supabase-territory.adapter"

export const runtime = "nodejs"

// Zero Vercel cron/polling overhead: public coverage snapshot cached at the CDN edge.
const CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300"
const NO_STORE = { "Cache-Control": "no-store" }

const CoverageQuerySchema = z.object({
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Usa un código ISO de país de 2 letras (ej. CO).")
    .default("CO"),
})

export async function GET(request: NextRequest) {
  const rawCountry = request.nextUrl.searchParams.get("country") ?? undefined
  const parsed = CoverageQuerySchema.safeParse({ country: rawCountry })

  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_query",
        message:
          parsed.error.issues[0]?.message ??
          "Parámetro country inválido. Usa ?country=CO.",
      },
      { status: 400, headers: NO_STORE },
    )
  }

  try {
    const supabase = await createClient()
    const adapter = new SupabaseTerritoryAdapter(supabase)
    const coverage = await adapter.getActiveCoverage(parsed.data.country)

    return NextResponse.json(
      {
        ok: true,
        coverage,
      },
      {
        headers: {
          "Cache-Control": CACHE_CONTROL,
        },
      },
    )
  } catch (error: unknown) {
    // Never leak internal database details or stack traces.
    void error
    return NextResponse.json(
      {
        ok: false,
        error: "coverage_unavailable",
        message: "No pudimos consultar la cobertura territorial en este momento.",
      },
      { status: 503, headers: NO_STORE },
    )
  }
}
