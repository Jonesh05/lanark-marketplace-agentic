import { revalidatePath } from "next/cache"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import {
  commitCatalogImportUseCase,
  httpStatusForCatalogError,
} from "@/application/catalog/import-catalog"
import { catalogImportDiagnostic } from "@/lib/catalog-import/diagnostics"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const CommitRequestSchema = z.object({
  rows: z.unknown(),
})

export async function POST(req: Request) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_payload",
        diagnostic: catalogImportDiagnostic("invalid_payload", "commit"),
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    )
  }

  const parsed = CommitRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_payload",
        diagnostic: catalogImportDiagnostic("invalid_payload", "commit"),
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    )
  }

  const result = await commitCatalogImportUseCase({
    getSupabase: createClient,
    rows: parsed.data.rows,
    onCommitted: () => {
      revalidatePath("/dashboard")
      revalidatePath("/")
    },
  })

  const status = result.ok ? 200 : httpStatusForCatalogError(result.error)
  return NextResponse.json(result, {
    status,
    headers: { "Cache-Control": "no-store" },
  })
}
