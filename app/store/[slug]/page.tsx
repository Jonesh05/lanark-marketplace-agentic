import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { StoreFachada } from "@/components/store/store-fachada"
import { StoreCatalog } from "@/components/store/store-catalog"
import { parseCatalogFilterSlots } from "@/domain/value-objects/catalog-filter-slots"
import { isStorePubliclyActive } from "@/domain/value-objects/store-visibility"
import type { Product, Store } from "@/lib/types"

export const dynamic = "force-dynamic"

const STORE_BASE_COLUMNS = "id, owner_id, name, slug, description, logo_url, country, active"
const STORE_PROFILE_COLUMNS =
  "banner_url, city, neighborhood, business_rubro, business_category, prep_time_minutes, kyc_status, onboarding_stage, celo_rail_status, fiat_split_status"
const STORE_LEGACY_PROFILE_COLUMNS =
  "banner_url, city, neighborhood, business_rubro, business_category, prep_time_minutes, kyc_status"

type StoreRow = Pick<
  Store,
  | "id"
  | "owner_id"
  | "name"
  | "slug"
  | "description"
  | "logo_url"
  | "banner_url"
  | "country"
  | "active"
  | "city"
  | "neighborhood"
  | "business_rubro"
  | "business_category"
  | "prep_time_minutes"
  | "kyc_status"
  | "onboarding_stage"
  | "celo_rail_status"
  | "fiat_split_status"
>

function resolveHonestPaymentRailsLabel(store: StoreRow): string | null {
  const celoActive = store.celo_rail_status === "active"
  const pseActive = store.fiat_split_status === "active"
  if (celoActive && pseActive) return "COPm · PSE"
  if (celoActive) return "COPm / USDm"
  if (pseActive) return "PSE Colombia"
  return null
}

export default async function StorePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { slug } = await params
  const query = await searchParams
  const initialSlots = parseCatalogFilterSlots(query)

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const result = await supabase
    .from("stores")
    .select(`${STORE_BASE_COLUMNS}, ${STORE_PROFILE_COLUMNS}`)
    .eq("slug", slug)
    .eq("active", true)
    .maybeSingle<StoreRow>()

  let store: StoreRow | null = result.data
  if (result.error) {
    if (!["42703", "PGRST204"].includes(result.error.code)) {
      throw new Error("No pudimos cargar la tienda.")
    }
    const mid = await supabase
      .from("stores")
      .select(`${STORE_BASE_COLUMNS}, ${STORE_LEGACY_PROFILE_COLUMNS}`)
      .eq("slug", slug)
      .eq("active", true)
      .maybeSingle<StoreRow>()
    if (!mid.error) {
      store = mid.data
    } else if (["42703", "PGRST204"].includes(mid.error.code)) {
      const base = await supabase
        .from("stores")
        .select(STORE_BASE_COLUMNS)
        .eq("slug", slug)
        .eq("active", true)
        .maybeSingle<StoreRow>()
      if (base.error) throw new Error("No pudimos cargar la tienda.")
      store = base.data
    } else {
      throw new Error("No pudimos cargar la tienda.")
    }
  }

  if (!store) notFound()

  const isOwnerPreview = Boolean(user && store.owner_id === user.id)
  if (!isOwnerPreview && !isStorePubliclyActive(store, { requireSlug: true })) {
    notFound()
  }

  // Query public_catalog by store_slug AND rescue legacy products linked only
  // via shopkeeper_id (store_id IS NULL) so "/" and "/store/[slug]" stay 100% consistent.
  const byId = new Map<string, Product>()
  const batchSize = 500
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await supabase
      .from("public_catalog")
      .select("*")
      .eq("store_slug", slug)
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + batchSize - 1)
    if (error) throw new Error("No pudimos cargar los productos de esta tienda.")
    const batch = (data ?? []) as Product[]
    for (const row of batch) byId.set(row.id, row)
    if (batch.length < batchSize) break
  }

  if (store.owner_id) {
    const { data: legacyOwnerRows } = await supabase
      .from("public_catalog")
      .select("*")
      .eq("shopkeeper_id", store.owner_id)
      .is("store_id", null)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(500)
    for (const row of (legacyOwnerRows ?? []) as Product[]) {
      if (!byId.has(row.id)) {
        byId.set(row.id, {
          ...row,
          store_id: store.id,
          store_slug: store.slug,
          store_name: store.name,
        })
      }
    }
  }

  const items = Array.from(byId.values())

  const place = [store.neighborhood, store.city]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ")
  const country = store.country?.trim()
  const countryLabel =
    country?.toUpperCase() === "CO"
      ? "Colombia"
      : country && country.length > 2
        ? country
        : null
  const primaryCategory =
    items.find((item) => item.category?.trim())?.category?.trim() ?? null
  const rubricLabel =
    store.business_rubro?.trim() ||
    store.business_category?.trim() ||
    primaryCategory
  const cityLabel = place || countryLabel

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-[1440px] px-4 pb-20 pt-4 sm:px-6 lg:px-8 lg:pt-6">
        <StoreFachada
          name={store.name}
          slug={store.slug}
          logoUrl={store.logo_url}
          bannerUrl={store.banner_url}
          rubric={rubricLabel}
          cityLabel={cityLabel}
          description={store.description}
          productCount={items.length}
          prepTimeMinutes={store.prep_time_minutes}
          paymentRailsLabel={resolveHonestPaymentRailsLabel(store)}
          verified={store.kyc_status === "verified"}
          backHref="/"
          backLabel="Mercado"
        />

        <StoreCatalog
          products={items}
          storeName={store.name}
          storeSlug={slug}
          initialSlots={initialSlots}
        />
      </main>
    </div>
  )
}
