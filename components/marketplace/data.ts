import "server-only"

import { createClient } from "@/lib/supabase/server"
import type { Product } from "@/lib/types"
import type { HeroStore } from "@/components/marketplace-hero-banner"
import type { LocationPort } from "@/domain/ports/location.port"
import type { TerritoryCoverageSnapshot } from "@/domain/ports/territory.port"
import { getLocationAdapter } from "@/infrastructure/adapters/location"
import { SupabaseTerritoryAdapter } from "@/infrastructure/adapters/territory/supabase-territory.adapter"
import type { DiscoveryFilter, DiscoveryProduct } from "./discovery"
import { hydrateDiscoveryProducts, readDiscoveryStores, type DiscoveryStoreRow } from "./store-data"

const QUERY_LIMIT = 48
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"])
const DANE_MUNICIPALITY_REGEX = /^\d{5}$/

type ExtendedDiscoveryStoreRow = DiscoveryStoreRow & {
  country_code?: string | null
  department_code?: string | null
  municipality_code?: string | null
  kyc_status?: string | null
}

export type MarketplaceData = {
  items: DiscoveryProduct[]
  stores: HeroStore[]
  categories: Array<{ name: string; count: number }>
  total: number
  catalogError: boolean
  storesError: boolean
  categoriesError: boolean
  coverage?: TerritoryCoverageSnapshot
}

async function resolveDiscoveryMunicipalityCode(
  place: {
    country?: string | null
    countryCode?: string | null
    city?: string | null
    departmentCode?: string | null
    municipalityCode?: string | null
  },
  locationPort: LocationPort,
): Promise<string | null> {
  const country = (place.countryCode ?? place.country ?? "").trim().toUpperCase()
  if (country !== locationPort.country) return null

  const storedCode = place.municipalityCode?.trim()
  if (storedCode && DANE_MUNICIPALITY_REGEX.test(storedCode)) {
    const known = await locationPort.getMunicipality(storedCode)
    if (known) return known.code
  }

  const city = place.city?.trim()
  if (!city) return null
  const match = await locationPort.resolveMunicipality({
    name: city,
    departmentCode: place.departmentCode ?? undefined,
  })
  return match.status === "matched" && match.municipality ? match.municipality.code : null
}

/** Existing catalog view and store columns; tolerates pre-migration DB schemas. */
export async function fetchMarketplaceData(filter: DiscoveryFilter): Promise<MarketplaceData> {
  try {
    const supabase = await createClient()
    const locationPort = getLocationAdapter()
    const territoryAdapter = new SupabaseTerritoryAdapter(supabase, locationPort)

    let query = supabase
      .from("public_catalog")
      .select("*", { count: "exact" })
      .order("rating", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(QUERY_LIMIT)

    if (filter.category) query = query.eq("category", filter.category)
    if (filter.store) query = query.eq("store_slug", filter.store)
    if (filter.q?.trim()) {
      // PostgREST filter punctuation must not become another filter expression.
      const term = filter.q.replace(/[%,()."\\]/g, " ").trim().slice(0, 160)
      if (term) query = query.or(`title.ilike.%${term}%,description.ilike.%${term}%`)
      else query = query.ilike("title", filter.q.slice(0, 160))
    }

    const [catalog, categoryResult, storeResult, coverage] = await Promise.all([
      query,
      supabase.from("public_catalog").select("category").not("category", "is", null),
      readDiscoveryStores(async (baseOnly) => {
        if (baseOnly) {
          const base = await supabase
            .from("stores")
            .select("id, owner_id, name, slug, country, logo_url")
            .eq("active", true)
            .order("name", { ascending: true })
            .limit(QUERY_LIMIT)
          return { data: base.data as DiscoveryStoreRow[] | null, error: base.error }
        }

        const extended = await supabase
          .from("stores")
          .select(
            "id, owner_id, name, slug, country, country_code, city, department_code, municipality_code, kyc_status, business_rubro, business_category, logo_url",
          )
          .eq("active", true)
          .order("name", { ascending: true })
          .limit(QUERY_LIMIT)

        if (extended.error && MISSING_COLUMN_CODES.has(extended.error.code)) {
          const legacy = await supabase
            .from("stores")
            .select("id, owner_id, name, slug, country, city, business_rubro, business_category, logo_url")
            .eq("active", true)
            .order("name", { ascending: true })
            .limit(QUERY_LIMIT)
          return { data: legacy.data as DiscoveryStoreRow[] | null, error: legacy.error }
        }

        return { data: extended.data as DiscoveryStoreRow[] | null, error: extended.error }
      }),
      territoryAdapter.getActiveCoverage("CO").catch((err: unknown) => {
        // Degrade gracefully if coverage query fails; keep catalog discovery available.
        void err
        return undefined
      }),
    ])

    const allStoreRows = (storeResult.data ?? []) as ExtendedDiscoveryStoreRow[]
    const storeRows = allStoreRows.filter(
      (store) => !store.kyc_status || store.kyc_status === "verified",
    )
    const storeById = new Map(storeRows.map((store) => [store.id, store]))
    const storeBySlug = new Map(
      storeRows.filter((store) => Boolean(store.slug)).map((store) => [store.slug!, store]),
    )
    const stores = storeRows.filter((store) => Boolean(store.slug))

    const hydratedProducts = hydrateDiscoveryProducts((catalog.data ?? []) as Product[], storeRows)
    const [items, heroStores] = await Promise.all([
      Promise.all(
        hydratedProducts.map(async (product): Promise<DiscoveryProduct> => {
          const matchedStore =
            (product.store_id ? storeById.get(product.store_id) : undefined) ??
            (product.store_slug ? storeBySlug.get(product.store_slug) : undefined)
          const discoveryMunicipalityCode = await resolveDiscoveryMunicipalityCode(
            {
              country: product.store_country,
              countryCode: matchedStore?.country_code,
              city: product.store_city,
              departmentCode: matchedStore?.department_code,
              municipalityCode: matchedStore?.municipality_code,
            },
            locationPort,
          )
          return {
            ...product,
            discoveryMunicipalityCode,
          }
        }),
      ),
      Promise.all(
        stores.map(async (store): Promise<HeroStore> => ({
          name: store.name?.trim() || "Tienda sin nombre publicado",
          slug: store.slug!,
          category: store.business_rubro ?? store.business_category,
          country: store.country_code ?? store.country,
          city: store.city,
          logoUrl: store.logo_url,
          municipalityCode: await resolveDiscoveryMunicipalityCode(
            {
              country: store.country,
              countryCode: store.country_code,
              city: store.city,
              departmentCode: store.department_code,
              municipalityCode: store.municipality_code,
            },
            locationPort,
          ),
        })),
      ),
    ])

    const counts = new Map<string, number>()
    for (const row of categoryResult.data ?? []) {
      if (row.category) counts.set(row.category, (counts.get(row.category) ?? 0) + 1)
    }

    return {
      items,
      stores: heroStores,
      categories: Array.from(counts, ([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      total: catalog.count ?? items.length,
      catalogError: Boolean(catalog.error),
      storesError: Boolean(storeResult.error),
      categoriesError: Boolean(categoryResult.error),
      coverage,
    }
  } catch (error: unknown) {
    // Never log request headers, user input, or raw database error payloads.
    void error
    return {
      items: [], stores: [], categories: [], total: 0,
      catalogError: true, storesError: true, categoriesError: true,
    }
  }
}
