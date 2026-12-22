import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { isValidHttpsImageUrl } from "@/lib/catalog-import/schema"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const SuggestImageSchema = z.object({
  query: z.string().trim().min(2).max(120),
  sku: z.string().trim().max(40).optional(),
})

export interface SuggestedProductImage {
  url: string
  label: string
  source: "openfoodfacts"
}

interface OffProductEntry {
  product_name?: string
  brands?: string
  image_front_url?: string
  image_url?: string
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser()

    if (authErr || !user) {
      return NextResponse.json(
        { ok: false, error: "Inicia sesión para consultar sugerencias de imagen." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      )
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()

    if (profile?.role !== "shopkeeper") {
      return NextResponse.json(
        { ok: false, error: "Solo cuentas de comercio pueden consultar sugerencias." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      )
    }

    const rawBody: unknown = await req.json().catch(() => null)
    const parsed = SuggestImageSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Escribe un nombre de producto válido para buscar sugerencias." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const { query, sku } = parsed.data
    const candidates: SuggestedProductImage[] = []
    const seen = new Set<string>()

    const pushCandidate = (url: unknown, label: string) => {
      if (typeof url !== "string" || !isValidHttpsImageUrl(url) || seen.has(url)) return
      seen.add(url)
      candidates.push({ url, label, source: "openfoodfacts" })
    }

    // 1. Exact EAN / barcode lookup when SKU is 8..14 digits
    if (sku && /^\d{8,14}$/.test(sku)) {
      try {
        const res = await fetch(
          `https://co.openfoodfacts.org/api/v2/product/${encodeURIComponent(sku)}.json?fields=product_name,brands,image_front_url,image_url`,
          {
            signal: AbortSignal.timeout(4000),
            headers: { "User-Agent": "LANARK-CatalogHelper/1.0 (+https://lanarklabs.tech)" },
          },
        )
        if (res.ok) {
          const json = (await res.json()) as { product?: OffProductEntry }
          const prod = json.product
          if (prod) {
            const label = [prod.product_name, prod.brands].filter(Boolean).join(" · ") || query
            pushCandidate(prod.image_front_url ?? prod.image_url, label)
          }
        }
      } catch {
        // Non-blocking: fall through to text search
      }
    }

    // 2. Open Food Facts Colombia text search
    if (candidates.length < 4) {
      try {
        const searchUrl = new URL("https://co.openfoodfacts.org/cgi/search.pl")
        searchUrl.searchParams.set("search_terms", query)
        searchUrl.searchParams.set("search_simple", "1")
        searchUrl.searchParams.set("action", "process")
        searchUrl.searchParams.set("json", "1")
        searchUrl.searchParams.set("page_size", "6")
        searchUrl.searchParams.set("fields", "product_name,brands,image_front_url,image_url")

        const res = await fetch(searchUrl.toString(), {
          signal: AbortSignal.timeout(4500),
          headers: { "User-Agent": "LANARK-CatalogHelper/1.0 (+https://lanarklabs.tech)" },
        })
        if (res.ok) {
          const json = (await res.json()) as { products?: OffProductEntry[] }
          for (const prod of json.products ?? []) {
            if (candidates.length >= 4) break
            const label = [prod.product_name, prod.brands].filter(Boolean).join(" · ") || query
            pushCandidate(prod.image_front_url ?? prod.image_url, label)
          }
        }
      } catch {
        // Non-blocking fallback: return empty candidates cleanly
      }
    }

    return NextResponse.json(
      { ok: true, candidates },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  } catch (err) {
    console.error("[catalog-import/suggest-image] error:", err)
    return NextResponse.json(
      { ok: false, error: "No pudimos buscar sugerencias en este momento." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
