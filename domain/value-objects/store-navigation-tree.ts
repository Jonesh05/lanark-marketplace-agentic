/**
 * Pure Domain Value Object: StoreNavigationTree
 *
 * Builds a clean, brand-grade store navigation structure strictly from REAL
 * merchant inventory (zero hardcoded clipart, zero fake sections, zero counts
 * forced on UI):
 * - Dynamic top sections only when backed by real products (Ofertas, Temporada,
 *   Recién llegados).
 * - Preserves real merchant subcategories (`product.subcategory` or distinct
 *   `rawCategories` inside a consolidated aisle) with min-size anti-orphan rules.
 * - Automatically picks a representative real product thumbnail per category
 *   and section so the visual left rail works for groceries, liquor, hardware,
 *   fashion, or wholesale without hardcoding a single icon.
 */

import { consolidateStoreAisles } from "./store-aisle-algorithm"
import { resolveProductDiscountDisplay } from "./promotional-pricing"

export type StoreSectionKey = "offers" | "season" | "new"

export interface StoreNavigationProductLike {
  readonly id: string
  readonly title: string
  readonly category?: string | null
  readonly subcategory?: string | null
  readonly season_tag?: string | null
  readonly brand?: string | null
  readonly tags?: readonly string[] | null
  readonly image_url?: string | null
  readonly thumbnail_url?: string | null
  readonly price_cents: number
  readonly compare_at_price_cents?: number | null
  readonly promo_ends_at?: string | null
  readonly stock: number
  readonly active?: boolean | null
  readonly created_at?: string | null
}

export interface StoreNavSubcategory<T extends StoreNavigationProductLike> {
  readonly key: string
  readonly label: string
  readonly thumbnailUrl: string | null
  readonly items: readonly T[]
}

export interface StoreNavCategory<T extends StoreNavigationProductLike> {
  readonly key: string
  readonly label: string
  readonly thumbnailUrl: string | null
  readonly items: readonly T[]
  readonly subcategories: readonly StoreNavSubcategory<T>[]
}

export interface StoreNavSection<T extends StoreNavigationProductLike> {
  readonly key: StoreSectionKey
  readonly label: string
  readonly thumbnailUrl: string | null
  readonly items: readonly T[]
}

export interface StoreNavigationTree<T extends StoreNavigationProductLike> {
  readonly sections: readonly StoreNavSection<T>[]
  readonly categories: readonly StoreNavCategory<T>[]
  readonly totalProducts: number
  readonly discountedCount: number
  readonly shouldUseExplorationShelves: boolean
}

const KNOWN_SEASON_KEYWORDS: Readonly<Record<string, string>> = {
  navidad: "Navidad",
  navideno: "Navidad",
  navidena: "Navidad",
  temporada: "Temporada",
  escolar: "Temporada escolar",
  semana_santa: "Semana Santa",
  verano: "Temporada",
  black_friday: "Black Friday",
  destacado: "Destacados",
  destacados: "Destacados",
  mayorista: "Mayorista",
  combo: "Combos",
  combos: "Combos",
}

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function normalizeTagKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_")
}

function formatHumanLabel(raw: string): string {
  const cleaned = raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim()
  if (!cleaned) return ""
  return cleaned.charAt(0).toLocaleUpperCase("es-CO") + cleaned.slice(1)
}

function isSafeHttpsOrRelative(src?: string | null): src is string {
  const trimmed = src?.trim()
  if (!trimmed) return false
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true
  return /^https:\/\//i.test(trimmed)
}

function pickRepresentativeThumb<T extends StoreNavigationProductLike>(
  items: readonly T[],
): string | null {
  // Prefer an in-stock product with a real thumbnail or primary photo.
  const inStockWithPhoto = items.find(
    (p) =>
      p.stock > 0 &&
      (isSafeHttpsOrRelative(p.thumbnail_url) || isSafeHttpsOrRelative(p.image_url)),
  )
  if (inStockWithPhoto) {
    return (
      (isSafeHttpsOrRelative(inStockWithPhoto.thumbnail_url)
        ? inStockWithPhoto.thumbnail_url
        : inStockWithPhoto.image_url) ?? null
    )
  }
  const anyWithPhoto = items.find(
    (p) => isSafeHttpsOrRelative(p.thumbnail_url) || isSafeHttpsOrRelative(p.image_url),
  )
  if (!anyWithPhoto) return null
  return (
    (isSafeHttpsOrRelative(anyWithPhoto.thumbnail_url)
      ? anyWithPhoto.thumbnail_url
      : anyWithPhoto.image_url) ?? null
  )
}

function resolveProductSeasonLabel(product: StoreNavigationProductLike): string | null {
  const explicit = product.season_tag?.trim()
  if (explicit) return formatHumanLabel(explicit)

  if (Array.isArray(product.tags)) {
    for (const rawTag of product.tags) {
      if (typeof rawTag !== "string") continue
      const key = normalizeTagKey(rawTag)
      if (key in KNOWN_SEASON_KEYWORDS) {
        return KNOWN_SEASON_KEYWORDS[key]
      }
    }
  }
  return null
}

function interleaveByCategory<T extends StoreNavigationProductLike>(items: readonly T[]): T[] {
  const buckets = new Map<string, T[]>()
  for (const item of items) {
    const key = (item.category ?? "otros").trim().toLowerCase() || "otros"
    const list = buckets.get(key) ?? []
    list.push(item)
    buckets.set(key, list)
  }
  const queues = Array.from(buckets.values())
  const result: T[] = []
  let round = 0
  while (result.length < items.length) {
    let added = false
    for (const queue of queues) {
      if (round < queue.length) {
        result.push(queue[round])
        added = true
      }
    }
    if (!added) break
    round += 1
  }
  return result
}

function buildSubcategoriesForAisle<T extends StoreNavigationProductLike>(
  aisleLabel: string,
  items: readonly T[],
): StoreNavSubcategory<T>[] {
  const parentSlug = slugify(aisleLabel)
  const buckets = new Map<string, { label: string; items: T[] }>()

  for (const item of items) {
    const rawSub =
      item.subcategory?.trim() ||
      (item.category?.trim() && slugify(item.category.trim()) !== parentSlug
        ? item.category.trim()
        : null)
    if (!rawSub) continue
    const key = slugify(rawSub)
    if (!key || key === parentSlug) continue
    const existing = buckets.get(key) ?? {
      label: formatHumanLabel(rawSub),
      items: [],
    }
    existing.items.push(item)
    buckets.set(key, existing)
  }

  // Anti-redundancy invariant: only expose subcategories when at least 2 items
  // share a subcategory and it does not trivially equal 100% of the parent aisle.
  const valid = Array.from(buckets.entries())
    .filter(([, group]) => group.items.length >= 2 && group.items.length < items.length)
    .sort((a, b) => b[1].items.length - a[1].items.length)
    .slice(0, 8)
    .map(([key, group]) => ({
      key,
      label: group.label,
      thumbnailUrl: pickRepresentativeThumb(group.items),
      items: group.items,
    }))

  return valid
}

export function buildStoreNavigationTree<T extends StoreNavigationProductLike>(
  products: readonly T[],
  options?: { now?: Date },
): StoreNavigationTree<T> {
  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000

  const discountedItems = products
    .filter((p) => {
      if (p.active === false || !(p.stock > 0)) return false
      return resolveProductDiscountDisplay({
        priceCents: p.price_cents,
        compareAtPriceCents: p.compare_at_price_cents,
        promoEndsAt: p.promo_ends_at,
        now,
      }).hasDiscount
    })
    .sort((a, b) => {
      const da = resolveProductDiscountDisplay({
        priceCents: a.price_cents,
        compareAtPriceCents: a.compare_at_price_cents,
        promoEndsAt: a.promo_ends_at,
        now,
      }).discountPct
      const db = resolveProductDiscountDisplay({
        priceCents: b.price_cents,
        compareAtPriceCents: b.compare_at_price_cents,
        promoEndsAt: b.promo_ends_at,
        now,
      }).discountPct
      return db - da
    })

  // Seasonal / themed section derived strictly from merchant's season_tag or known tags.
  const seasonGroups = new Map<string, T[]>()
  for (const product of products) {
    if (product.active === false) continue
    const label = resolveProductSeasonLabel(product)
    if (!label) continue
    const list = seasonGroups.get(label) ?? []
    list.push(product)
    seasonGroups.set(label, list)
  }
  const topSeason = Array.from(seasonGroups.entries()).sort(
    (a, b) => b[1].length - a[1].length,
  )[0]

  // Recent arrivals (only when store has >= 10 SKUs and < 70% are newly created).
  const newItems = products.filter((p) => {
    if (p.active === false || !(p.stock > 0) || !p.created_at) return false
    const ts = Date.parse(p.created_at)
    return Number.isFinite(ts) && nowMs - ts <= FOURTEEN_DAYS_MS
  })

  const sections: StoreNavSection<T>[] = []
  if (discountedItems.length >= 1) {
    sections.push({
      key: "offers",
      label: "Ofertas",
      thumbnailUrl: pickRepresentativeThumb(discountedItems),
      items: discountedItems,
    })
  }
  if (topSeason && topSeason[1].length >= 2) {
    sections.push({
      key: "season",
      label: topSeason[0],
      thumbnailUrl: pickRepresentativeThumb(topSeason[1]),
      items: topSeason[1],
    })
  }
  if (
    products.length >= 10 &&
    newItems.length >= 2 &&
    newItems.length < Math.ceil(products.length * 0.7)
  ) {
    const diversifiedNewItems = interleaveByCategory(newItems)
    sections.push({
      key: "new",
      label: "Recién llegados",
      thumbnailUrl: pickRepresentativeThumb(diversifiedNewItems),
      items: diversifiedNewItems,
    })
  }

  // Build Category -> Subcategory tree from consolidated store aisles.
  const consolidated = consolidateStoreAisles([...products], {
    fallbackLabel: "Otros productos",
    unifiedLabel: "Catálogo",
  })

  const takenKeys = new Set<string>()
  const categories: StoreNavCategory<T>[] = consolidated.map((aisle) => {
    const baseKey = slugify(aisle.key) || "categoria"
    let key = baseKey
    for (let n = 2; takenKeys.has(key); n += 1) key = `${baseKey}-${n}`
    takenKeys.add(key)

    // Keep merchant's specific label when the aisle consists of a single raw category
    // (e.g. "Granos" or "Licores") instead of forcing a generic umbrella title.
    const singleRaw =
      aisle.rawCategories.length === 1 && aisle.rawCategories[0]?.trim()
        ? formatHumanLabel(aisle.rawCategories[0])
        : null
    const label = singleRaw || aisle.label
    const aisleItems = aisle.products as readonly T[]
    const subcategories = buildSubcategoriesForAisle(label, aisleItems)

    return {
      key,
      label,
      thumbnailUrl: pickRepresentativeThumb(aisleItems),
      items: aisleItems,
      subcategories,
    }
  })

  const shouldUseExplorationShelves =
    products.length >= 8 && (categories.length >= 2 || sections.length >= 1)

  return {
    sections,
    categories,
    totalProducts: products.length,
    discountedCount: discountedItems.length,
    shouldUseExplorationShelves,
  }
}
