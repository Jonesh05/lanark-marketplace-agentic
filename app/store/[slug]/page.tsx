import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { StoreFachada } from "@/components/store/store-fachada"
import { StoreCatalog } from "@/components/store/store-catalog"
import { buildStoreFacts } from "@/domain/value-objects/store-brand"
import type { Product, Store } from "@/lib/types"

export const dynamic = "force-dynamic"

const STORE_COLUMNS = "name, slug, description, logo_url, country"
const PROFILE_COLUMNS =
  "banner_url, city, neighborhood, business_rubro, business_category, prep_time_minutes"
type StoreRow = Pick<
  Store,
  | "name"
  | "slug"
  | "description"
  | "logo_url"
  | "banner_url"
  | "country"
  | "city"
  | "neighborhood"
  | "business_rubro"
  | "business_category"
  | "prep_time_minutes"
>

export default async function StorePage({ params, searchParams }: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ pasillo?: string | string[]; q?: string | string[] }>
}) {
  const { slug } = await params
  const query = await searchParams
  const supabase = await createClient()
  const result = await supabase.from("stores")
    .select(`${STORE_COLUMNS}, ${PROFILE_COLUMNS}`).eq("slug", slug).eq("active", true).maybeSingle()
  let store: StoreRow | null = result.data
  if (result.error) {
    // Only missing optional profile columns permit the pre-migration fallback.
    if (!["42703", "PGRST204"].includes(result.error.code)) throw new Error("No pudimos cargar la tienda.")
    const base = await supabase.from("stores").select(STORE_COLUMNS)
      .eq("slug", slug).eq("active", true).maybeSingle()
    if (base.error) throw new Error("No pudimos cargar la tienda.")
    store = base.data
  }
  if (!store) notFound()

  // Read in bounded batches so search/counts cover the real catalog, not a
  // silently truncated first shelf. Stable ordering prevents pagination ties.
  const items: Product[] = []
  const batchSize = 500
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await supabase.from("public_catalog").select("*")
      .eq("store_slug", slug).order("created_at", { ascending: false }).order("id")
      .range(offset, offset + batchSize - 1)
    if (error) throw new Error("No pudimos cargar los productos de esta tienda.")
    const batch = (data ?? []) as Product[]
    items.push(...batch)
    if (batch.length < batchSize) break
  }
  const place = [store.neighborhood, store.city].map((part) => part?.trim()).filter(Boolean).join(", ")
  const country = store.country?.trim()
  const countryLabel = country?.toUpperCase() === "CO" ? "Colombia" : country && country.length > 2 ? country : null
  const primaryCategory = items.find((item) => item.category?.trim())?.category?.trim() ?? null
  const rubricLabel =
    store.business_rubro?.trim() ||
    store.business_category?.trim() ||
    primaryCategory
  const byline = [rubricLabel, place || countryLabel].filter(Boolean).join(" · ")
  const aisleCount = new Set(
    items.map((item) => item.category?.trim()).filter(Boolean),
  ).size
  const facts = buildStoreFacts({
    city: store.city,
    neighborhood: store.neighborhood,
    countryLabel,
    rubric: rubricLabel,
    productCount: items.length,
    aisleCount,
    prepTimeMinutes: store.prep_time_minutes,
  })

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <StoreFachada name={store.name} logoUrl={store.logo_url} bannerUrl={store.banner_url}
          rubric={rubricLabel}
          byline={byline || null} description={store.description}
          facts={facts}
          backHref="/" backLabel="Mercado" />
        <StoreCatalog products={items} storeName={store.name}
          initialAisle={typeof query.pasillo === "string" ? query.pasillo : ""}
          initialSearch={typeof query.q === "string" ? query.q : ""} />
      </main>
    </div>
  )
}
