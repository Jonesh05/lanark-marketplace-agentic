import "server-only"

import { createClient } from "@/lib/supabase/server"
import type { Product } from "@/lib/types"
import type { HeroStore } from "@/components/marketplace-hero-banner"
import type { LocationPort } from "@/domain/ports/location.port"
import type { TerritoryCoverageSnapshot } from "@/domain/ports/territory.port"
import {
  buildAccentFallbackLikePattern,
  detectExactCatalogIdentifier,
  escapePostgrestLikeValue,
  foldSpanishSearchText,
  matchesFoldedSearchTokens,
  tokenizeFoldedSearchQuery,
} from "@/domain/value-objects/catalog-search"
import {
  buildMultiMerchantCategoryTags,
  matchesMarketplaceCategoryRow,
  resolveCategoryFilterTag,
  type MarketplaceCategorySourceRow,
} from "@/domain/value-objects/marketplace-taxonomy"
import {
  HOME_RAIL_PREVIEW_LIMIT,
  isStorePubliclyActive,
  partitionHomeStorePreviews,
} from "@/domain/value-objects/store-visibility"
import { getLocationAdapter } from "@/infrastructure/adapters/location"
import { SupabaseTerritoryAdapter } from "@/infrastructure/adapters/territory/supabase-territory.adapter"
import type { DiscoveryFilter, DiscoveryProduct } from "./discovery"
import { hydrateDiscoveryProducts, readDiscoveryStores, type DiscoveryStoreRow } from "./store-data"

const QUERY_LIMIT = 48
const STORE_QUERY_LIMIT = 200
const CATEGORY_SCAN_PAGE_SIZE = 1000
const FALLBACK_CANDIDATE_LIMIT = 200
const VISIBLE_CATEGORY_TAG_LIMIT = 14
const MAX_SINGLE_STORE_CATEGORY_TAGS = 3
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"])
const DANE_MUNICIPALITY_REGEX = /^\d{5}$/
const NO_MATCH_UUID = "00000000-0000-0000-0000-000000000000"

type ExtendedDiscoveryStoreRow = DiscoveryStoreRow & {
  country_code?: string | null
  department_code?: string | null
  municipality_code?: string | null
  kyc_status?: string | null
  onboarding_stage?: string | null
}

type CategoryQueryMode =
  | { kind: "none" }
  | { kind: "in_categories"; rawCategories: string[] }
  | {
      kind: "js_filter"
      activeCategory: string
      rawCategories: string[]
    }
  | { kind: "exact_eq"; activeCategory: string }

export type MarketplaceData = {
  items: DiscoveryProduct[]
  stores: HeroStore[]
  storeTotals?: Record<string, number>
  categories: Array<{
    key?: string
    name: string
    count: number
    storeCount?: number
  }>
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

type ServerSupabaseClient = Awaited<ReturnType<typeof createClient>>

function buildBaseCatalogQuery(
  supabase: ServerSupabaseClient,
  filter: DiscoveryFilter,
  categoryMode: CategoryQueryMode,
  limit: number,
) {
  let query = supabase
    .from("public_catalog")
    .select("*", { count: "exact" })
    .order("rating", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(limit)

  if (categoryMode.kind === "in_categories") {
    query = query.in("category", categoryMode.rawCategories)
  } else if (categoryMode.kind === "exact_eq") {
    query = query.eq("category", categoryMode.activeCategory)
  }
  if (filter.store) query = query.eq("store_slug", filter.store)
  return query
}

function buildPrimaryCatalogQuery(
  supabase: ServerSupabaseClient,
  filter: DiscoveryFilter,
  categoryMode: CategoryQueryMode,
  rawQuery: string,
  exactId: ReturnType<typeof detectExactCatalogIdentifier>,
  searchTokens: string[],
) {
  const limit = categoryMode.kind === "js_filter" ? FALLBACK_CANDIDATE_LIMIT : QUERY_LIMIT
  let query = buildBaseCatalogQuery(supabase, filter, categoryMode, limit)

  if (exactId?.kind === "uuid") {
    query = query.eq("id", exactId.value)
  } else if (exactId?.kind === "sku") {
    const escapedSku = escapePostgrestLikeValue(exactId.value)
    const escapedFoldedSku = escapePostgrestLikeValue(foldSpanishSearchText(exactId.value))
    if (escapedSku) {
      query = query.or(
        `sku.ilike.${escapedSku},search_text.ilike.%${escapedFoldedSku || escapedSku}%`,
      )
    }
  } else if (rawQuery) {
    if (searchTokens.length > 0) {
      for (const token of searchTokens) {
        const escapedToken = escapePostgrestLikeValue(token)
        if (escapedToken) {
          query = query.ilike("search_text", `%${escapedToken}%`)
        }
      }
    } else {
      const escapedTerm = escapePostgrestLikeValue(foldSpanishSearchText(rawQuery)).slice(0, 160)
      if (escapedTerm) {
        query = query.ilike("search_text", `%${escapedTerm}%`)
      } else {
        query = query.eq("id", NO_MATCH_UUID)
      }
    }
  }

  return query
}

async function readCategoryRowsWithColumns(
  supabase: ServerSupabaseClient,
  columns: string,
): Promise<{
  data: MarketplaceCategorySourceRow[] | null
  error: { code?: string | null } | null
}> {
  const rows: MarketplaceCategorySourceRow[] = []
  let offset = 0

  while (true) {
    const baseQuery = supabase
      .from("public_catalog")
      .select(columns)
      .order("id", { ascending: true })

    // Supabase's production PostgREST client supports range pagination. The
    // ordered limit fallback keeps older/test clients deterministic without
    // pretending a single arbitrary 1000-row sample is the whole catalog.
    const supportsRange =
      typeof (baseQuery as unknown as { range?: unknown }).range === "function"
    const result = supportsRange
      ? await baseQuery.range(offset, offset + CATEGORY_SCAN_PAGE_SIZE - 1)
      : await baseQuery.limit(CATEGORY_SCAN_PAGE_SIZE)

    if (result.error) {
      return {
        data: null,
        error: result.error as { code?: string | null },
      }
    }

    const batch = (result.data ?? []) as MarketplaceCategorySourceRow[]
    rows.push(...batch)

    if (!supportsRange || batch.length < CATEGORY_SCAN_PAGE_SIZE) {
      break
    }
    offset += batch.length
  }

  return { data: rows, error: null }
}

async function readCategoryRows(supabase: ServerSupabaseClient): Promise<{
  data: MarketplaceCategorySourceRow[] | null
  error: { code?: string | null } | null
}> {
  const primary = await readCategoryRowsWithColumns(
    supabase,
    "category, store_id, shopkeeper_id, store_slug, store_rubro, store_category",
  )

  if (
    primary.error &&
    typeof primary.error.code === "string" &&
    MISSING_COLUMN_CODES.has(primary.error.code)
  ) {
    return readCategoryRowsWithColumns(
      supabase,
      "category, store_id, shopkeeper_id",
    )
  }

  return primary
}

function enrichCategorySourceRow(
  row: MarketplaceCategorySourceRow,
  storeById: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
  storeByOwnerId: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
  storeBySlug: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
): MarketplaceCategorySourceRow {
  const matchedStore =
    (row.store_id ? storeById.get(row.store_id) : undefined) ??
    (row.store_slug ? storeBySlug.get(row.store_slug) : undefined) ??
    (row.shopkeeper_id ? storeByOwnerId.get(row.shopkeeper_id) : undefined)

  return {
    category: row.category,
    store_id: row.store_id ?? matchedStore?.id ?? null,
    shopkeeper_id: row.shopkeeper_id ?? matchedStore?.owner_id ?? null,
    store_slug: row.store_slug ?? matchedStore?.slug ?? null,
    // public_catalog exposes the long tax rubro in both store_* columns in
    // several migrations. Prefer the store row's short business_category so
    // discovery does not render full SELLER_RUBRO_OPTIONS labels.
    store_rubro:
      matchedStore?.business_rubro?.trim() || row.store_rubro?.trim() || null,
    store_category:
      matchedStore?.business_category?.trim() || row.store_category?.trim() || null,
  }
}

function catalogSearchHaystack(row: Product): string {
  return [
    row.title,
    row.description,
    row.category,
    row.brand,
    row.store_name,
    row.sku,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
}

/** JS equivalent of the public catalog search filters, used only for the
 * mixed explicit-category + store-rubro fallback path where a single PostgREST
 * predicate cannot express the taxonomy union safely on old and new schemas. */
function matchesCatalogSearchRow(
  row: Product,
  rawQuery: string,
  exactId: ReturnType<typeof detectExactCatalogIdentifier>,
  searchTokens: string[],
): boolean {
  if (exactId?.kind === "uuid") {
    return row.id.toLowerCase() === exactId.value
  }

  if (exactId?.kind === "sku") {
    const exactSku = exactId.value.toLowerCase()
    if ((row.sku ?? "").trim().toLowerCase() === exactSku) {
      return true
    }
    const foldedNeedle = foldSpanishSearchText(exactId.value)
    if (foldedNeedle.length === 0) {
      return false
    }
    return foldSpanishSearchText(catalogSearchHaystack(row)).includes(foldedNeedle)
  }

  if (rawQuery.length === 0) {
    return true
  }

  if (searchTokens.length > 0) {
    return matchesFoldedSearchTokens(
      [row.title, row.description, row.category, row.brand, row.store_name, row.sku],
      searchTokens,
    )
  }

  const foldedQuery = foldSpanishSearchText(rawQuery)
  if (foldedQuery.length === 0) {
    return false
  }
  return foldSpanishSearchText(catalogSearchHaystack(row)).includes(foldedQuery)
}

function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** Matches buildBaseCatalogQuery ordering: rating DESC (nulls last),
 * created_at DESC (Postgres default nulls first), id ASC. */
function compareCatalogRowsForDisplay(a: Product, b: Product): number {
  const aRating = typeof a.rating === "number" ? a.rating : null
  const bRating = typeof b.rating === "number" ? b.rating : null
  if (aRating === null && bRating !== null) return 1
  if (aRating !== null && bRating === null) return -1
  if (aRating !== null && bRating !== null && aRating !== bRating) {
    return bRating - aRating
  }

  const aCreated = a.created_at ?? null
  const bCreated = b.created_at ?? null
  if (aCreated === null && bCreated !== null) return -1
  if (aCreated !== null && bCreated === null) return 1
  if (aCreated !== null && bCreated !== null) {
    const createdComparison = compareText(aCreated, bCreated)
    if (createdComparison !== 0) {
      return -createdComparison
    }
  }

  return compareText(String(a.id), String(b.id))
}

/**
 * Reads the complete mixed-category candidate set with deterministic
 * pagination. Explicit product categories are read with an exact IN query;
 * blank-category products are read separately and matched against the enriched
 * store rubro in JS. No 200-row sample or count-from-page approximation is used.
 */
async function readMixedCategoryRows(
  supabase: ServerSupabaseClient,
  filter: DiscoveryFilter,
  activeCategory: string,
  rawCategories: string[],
  rawQuery: string,
  exactId: ReturnType<typeof detectExactCatalogIdentifier>,
  searchTokens: string[],
  storeById: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
  storeByOwnerId: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
  storeBySlug: ReadonlyMap<string, ExtendedDiscoveryStoreRow>,
): Promise<{
  rows: Product[]
  error: { code?: string | null } | null
}> {
  type CandidateSetResult = {
    rows: Product[]
    error: { code?: string | null } | null
  }

  const readCandidateSet = async (
    kind: "explicit" | "blank",
  ): Promise<CandidateSetResult> => {
    if (kind === "explicit" && rawCategories.length === 0) {
      return { rows: [], error: null }
    }

    const rows: Product[] = []
    let offset = 0
    let lastId: string | null = null

    while (true) {
      let query = supabase.from("public_catalog").select("*")

      if (filter.store) {
        query = query.eq("store_slug", filter.store)
      }

      if (kind === "explicit") {
        query = query.in("category", rawCategories)
      } else {
        // PostgREST `or` with `is.null` plus empty-string equality covers both
        // SQL NULL and blank legacy category values.
        query = query.or("category.is.null,category.eq.")
      }

      query = query.order("id", { ascending: true })

      const supportsRange =
        typeof (query as unknown as { range?: unknown }).range === "function"

      let result: {
        data: Product[] | null
        error: { code?: string | null } | null
      }

      if (supportsRange) {
        result = await query.range(offset, offset + CATEGORY_SCAN_PAGE_SIZE - 1)
      } else {
        let pagedQuery = query
        if (lastId !== null) {
          pagedQuery = pagedQuery.gt("id", lastId)
        }
        result = await pagedQuery.limit(CATEGORY_SCAN_PAGE_SIZE)
      }

      if (result.error) {
        return { rows: [], error: result.error }
      }

      const batch = (result.data ?? []) as Product[]
      rows.push(...batch)

      if (batch.length < CATEGORY_SCAN_PAGE_SIZE) {
        break
      }

      if (supportsRange) {
        offset += batch.length
        continue
      }

      const nextLastId = batch[batch.length - 1]?.id
      if (typeof nextLastId !== "string" || nextLastId === lastId) {
        break
      }
      lastId = nextLastId
    }

    return { rows, error: null }
  }

  const [explicitResult, blankResult] = await Promise.all([
    readCandidateSet("explicit"),
    readCandidateSet("blank"),
  ])

  if (explicitResult.error) {
    return { rows: [], error: explicitResult.error }
  }
  if (blankResult.error) {
    return { rows: [], error: blankResult.error }
  }

  const uniqueRows = new Map<string, Product>()
  for (const row of [...explicitResult.rows, ...blankResult.rows]) {
    uniqueRows.set(row.id, row)
  }

  const filtered = Array.from(uniqueRows.values())
    .filter((row) =>
      matchesMarketplaceCategoryRow(
        enrichCategorySourceRow(row, storeById, storeByOwnerId, storeBySlug),
        activeCategory,
      ),
    )
    .filter((row) =>
      matchesCatalogSearchRow(row, rawQuery, exactId, searchTokens),
    )
    .sort(compareCatalogRowsForDisplay)

  return { rows: filtered, error: null }
}

/** Existing catalog view and store columns; tolerates pre-migration DB schemas. */
export async function fetchMarketplaceData(filter: DiscoveryFilter): Promise<MarketplaceData> {
  try {
    const supabase = await createClient()
    const locationPort = getLocationAdapter()
    const territoryAdapter = new SupabaseTerritoryAdapter(supabase, locationPort)

    const rawQuery = filter.q?.trim() ?? ""
    const exactId = rawQuery ? detectExactCatalogIdentifier(rawQuery) : null
    const searchTokens = rawQuery && !exactId ? tokenizeFoldedSearchQuery(rawQuery, 6) : []

    const categoryRowsPromise = readCategoryRows(supabase)
    const storesPromise = readDiscoveryStores(async (baseOnly) => {
      if (baseOnly) {
        const base = await supabase
          .from("stores")
          .select("id, owner_id, name, slug, country, logo_url")
          .eq("active", true)
          .order("name", { ascending: true })
          .limit(STORE_QUERY_LIMIT)
        return { data: base.data as DiscoveryStoreRow[] | null, error: base.error }
      }

      const extended = await supabase
        .from("stores")
        .select(
          "id, owner_id, name, slug, country, country_code, city, department_code, municipality_code, kyc_status, onboarding_stage, business_rubro, business_category, logo_url",
        )
        .eq("active", true)
        .order("name", { ascending: true })
        .limit(STORE_QUERY_LIMIT)

      if (extended.error && MISSING_COLUMN_CODES.has(extended.error.code)) {
        const withoutStage = await supabase
          .from("stores")
          .select(
            "id, owner_id, name, slug, country, country_code, city, department_code, municipality_code, kyc_status, business_rubro, business_category, logo_url",
          )
          .eq("active", true)
          .order("name", { ascending: true })
          .limit(STORE_QUERY_LIMIT)
        if (!withoutStage.error) {
          return { data: withoutStage.data as DiscoveryStoreRow[] | null, error: null }
        }
        if (MISSING_COLUMN_CODES.has(withoutStage.error.code)) {
          const legacy = await supabase
            .from("stores")
            .select("id, owner_id, name, slug, country, city, business_rubro, business_category, logo_url")
            .eq("active", true)
            .order("name", { ascending: true })
            .limit(STORE_QUERY_LIMIT)
          return { data: legacy.data as DiscoveryStoreRow[] | null, error: legacy.error }
        }
        return { data: withoutStage.data as DiscoveryStoreRow[] | null, error: withoutStage.error }
      }

      return { data: extended.data as DiscoveryStoreRow[] | null, error: extended.error }
    })
    const coveragePromise = territoryAdapter.getActiveCoverage("CO").catch((err: unknown) => {
      // Degrade gracefully if coverage query fails; keep catalog discovery available.
      void err
      return undefined
    })

    const isUnfilteredHome =
      !rawQuery && !filter.category && !filter.store

    const initialCatalogPromise = filter.category || isUnfilteredHome
      ? null
      : buildPrimaryCatalogQuery(
          supabase,
          filter,
          { kind: "none" },
          rawQuery,
          exactId,
          searchTokens,
        )

    const [initialCatalog, categoryResult, storeResult, coverage] = await Promise.all([
      initialCatalogPromise,
      categoryRowsPromise,
      storesPromise,
      coveragePromise,
    ])

    const allStoreRows = (storeResult.data ?? []) as ExtendedDiscoveryStoreRow[]
    const storeRows = allStoreRows.filter((store) => isStorePubliclyActive(store))
    const storeById = new Map(storeRows.map((store) => [store.id, store]))
    const storeByOwnerId = new Map(
      storeRows
        .filter((store): store is ExtendedDiscoveryStoreRow & { owner_id: string } =>
          Boolean(store.owner_id),
        )
        .map((store) => [store.owner_id, store]),
    )
    const storeBySlug = new Map(
      storeRows.filter((store) => Boolean(store.slug)).map((store) => [store.slug!, store]),
    )
    const stores = storeRows.filter((store) => Boolean(store.slug))

    const enrichedCategoryRows = (categoryResult.data ?? []).map((row) =>
      enrichCategorySourceRow(row, storeById, storeByOwnerId, storeBySlug),
    )
    const allTags = buildMultiMerchantCategoryTags(enrichedCategoryRows, {
      maxTags: Number.POSITIVE_INFINITY,
      // Filter resolution must see every raw category, not only visible tags.
      maxPerSingleStore: Number.POSITIVE_INFINITY,
    })
    const visibleTags = buildMultiMerchantCategoryTags(enrichedCategoryRows, {
      maxTags: VISIBLE_CATEGORY_TAG_LIMIT,
      maxPerSingleStore: MAX_SINGLE_STORE_CATEGORY_TAGS,
    })

    let categoryMode: CategoryQueryMode = { kind: "none" }
    if (filter.category) {
      const matchedTag = resolveCategoryFilterTag(filter.category, allTags)
      if (
        matchedTag &&
        matchedTag.rawStoreRubros.length === 0 &&
        matchedTag.rawCategories.length > 0
      ) {
        categoryMode = { kind: "in_categories", rawCategories: matchedTag.rawCategories }
      } else if (matchedTag) {
        categoryMode = {
          kind: "js_filter",
          activeCategory: filter.category,
          rawCategories: matchedTag.rawCategories,
        }
      } else {
        categoryMode = { kind: "exact_eq", activeCategory: filter.category }
      }
    }

    let catalogRows: Product[] = []
    let catalogTotal = 0
    let catalogError = false
    let storeTotals: Record<string, number> = {}

    if (isUnfilteredHome) {
      // Fair multi-store preview on "/": max HOME_RAIL_PREVIEW_LIMIT (10) items per
      // merchant so no single store monopolizes "/" and clicking any store opens /store/[slug].
      const homeView = await supabase
        .from("public_home_store_products")
        .select("*")
        .order("rating", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .limit(400)

      if (!homeView.error && Array.isArray(homeView.data)) {
        const rows = homeView.data as Array<Product & { store_total_products?: number | null }>
        catalogRows = rows
        const seenTotals = new Map<string, number>()
        for (const row of rows) {
          const key = row.store_slug?.trim() || "__unlinked__"
          const totalForStore =
            typeof row.store_total_products === "number" && row.store_total_products > 0
              ? row.store_total_products
              : (seenTotals.get(key) ?? 0) + 1
          seenTotals.set(key, Math.max(seenTotals.get(key) ?? 0, totalForStore))
        }
        storeTotals = Object.fromEntries(seenTotals.entries())
        catalogTotal = Array.from(seenTotals.values()).reduce((sum, n) => sum + n, 0)
        catalogError = false
      } else {
        // Pre-migration fallback: scan public_catalog boundedly and partition per store in memory.
        const scanned: Product[] = []
        let scanError = false
        let totalCount = 0
        for (let offset = 0; offset < 1000; offset += 500) {
          const page = await supabase
            .from("public_catalog")
            .select("*", { count: "exact" })
            .order("rating", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .range(offset, offset + 499)
          if (page.error) {
            scanError = true
            break
          }
          if (typeof page.count === "number") totalCount = page.count
          const batch = (page.data ?? []) as Product[]
          scanned.push(...batch)
          if (batch.length < 500) break
        }
        const partitioned = partitionHomeStorePreviews(scanned, HOME_RAIL_PREVIEW_LIMIT)
        catalogRows = partitioned.items
        storeTotals = partitioned.storeTotals
        catalogTotal = totalCount || scanned.length
        catalogError = scanError
      }
    } else if (categoryMode.kind === "js_filter") {
      // Mixed explicit categories + category:null store-rubro fallback. Read
      // complete deterministic candidate sets, then apply the taxonomy in JS
      // so the total is the true filtered count rather than a 200-row sample.
      const mixed = await readMixedCategoryRows(
        supabase,
        filter,
        categoryMode.activeCategory,
        categoryMode.rawCategories,
        rawQuery,
        exactId,
        searchTokens,
        storeById,
        storeByOwnerId,
        storeBySlug,
      )
      catalogRows = mixed.rows.slice(0, QUERY_LIMIT)
      catalogTotal = mixed.rows.length
      catalogError = Boolean(mixed.error)
    } else {
      const catalog =
        initialCatalog ??
        (await buildPrimaryCatalogQuery(
          supabase,
          filter,
          categoryMode,
          rawQuery,
          exactId,
          searchTokens,
        ))

      catalogRows = (catalog.data ?? []) as Product[]
      catalogTotal = catalog.count ?? catalogRows.length
      catalogError = Boolean(catalog.error)

      if (catalog.error && MISSING_COLUMN_CODES.has(catalog.error.code) && rawQuery) {
        if (exactId?.kind === "sku") {
          const escapedSku = escapePostgrestLikeValue(exactId.value)
          if (escapedSku) {
            let skuFallback = await buildBaseCatalogQuery(
              supabase,
              filter,
              categoryMode,
              QUERY_LIMIT,
            ).or(
              `sku.ilike.${escapedSku},title.ilike.%${escapedSku}%,description.ilike.%${escapedSku}%`,
            )
            if (skuFallback.error && MISSING_COLUMN_CODES.has(skuFallback.error.code)) {
              skuFallback = await buildBaseCatalogQuery(
                supabase,
                filter,
                categoryMode,
                QUERY_LIMIT,
              ).or(`title.ilike.%${escapedSku}%,description.ilike.%${escapedSku}%`)
            }
            catalogRows = (skuFallback.data ?? []) as Product[]
            catalogTotal = skuFallback.count ?? catalogRows.length
            catalogError = Boolean(skuFallback.error)
          }
        } else if (!exactId) {
          if (searchTokens.length > 0) {
            let fallbackQuery = buildBaseCatalogQuery(
              supabase,
              filter,
              categoryMode,
              FALLBACK_CANDIDATE_LIMIT,
            )
            for (const token of searchTokens) {
              const pattern = buildAccentFallbackLikePattern(token)
              if (pattern) {
                fallbackQuery = fallbackQuery.or(
                  `title.ilike.%${pattern}%,description.ilike.%${pattern}%,category.ilike.%${pattern}%,brand.ilike.%${pattern}%,store_name.ilike.%${pattern}%`,
                )
              }
            }
            const fallbackResult = await fallbackQuery
            if (fallbackResult.error) {
              catalogRows = []
              catalogTotal = 0
              catalogError = true
            } else {
              const candidates = (fallbackResult.data ?? []) as Product[]
              const filtered = candidates.filter((row) =>
                matchesFoldedSearchTokens(
                  [row.title, row.description, row.category, row.brand, row.store_name, row.sku],
                  searchTokens,
                ),
              )
              catalogRows = filtered.slice(0, QUERY_LIMIT)
              catalogTotal = filtered.length
              catalogError = false
            }
          } else {
            const escapedTerm = escapePostgrestLikeValue(foldSpanishSearchText(rawQuery)).slice(0, 160)
            if (escapedTerm) {
              const fallbackResult = await buildBaseCatalogQuery(
                supabase,
                filter,
                categoryMode,
                QUERY_LIMIT,
              ).or(`title.ilike.%${escapedTerm}%,description.ilike.%${escapedTerm}%`)
              catalogRows = (fallbackResult.data ?? []) as Product[]
              catalogTotal = fallbackResult.count ?? catalogRows.length
              catalogError = Boolean(fallbackResult.error)
            } else {
              catalogRows = []
              catalogTotal = 0
              catalogError = false
            }
          }
        }
      }
    }

    const hydratedProducts = hydrateDiscoveryProducts(catalogRows, storeRows)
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

    return {
      items,
      stores: heroStores,
      storeTotals,
      categories: visibleTags.map((tag) => ({
        key: tag.key,
        name: tag.name,
        count: tag.count,
        storeCount: tag.storeCount,
      })),
      total: catalogTotal,
      catalogError,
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
