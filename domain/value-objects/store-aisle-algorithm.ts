/**
 * Pure domain algorithms for storefront aisle consolidation and product variant
 * clustering.
 *
 * Architectural invariant:
 * - Zero React, zero DOM, zero Supabase/network dependencies.
 * - Guarantees clean storefront navigation: canonicalizes grocery/retail
 *   categories, enforces adaptive aisle caps, eliminates 1-product orphan
 *   shelves, and clusters sibling variants under one primary card without
 *   hiding any real SKU.
 */

import { foldSpanishSearchText } from "./catalog-search"
import { resolveCanonicalMarketplaceCategory } from "./marketplace-taxonomy"

export interface StoreAisleProductInput {
  readonly id: string
  readonly title: string
  readonly category?: string | null
  readonly variant?: string | null
  readonly sku?: string | null
  readonly price_cents?: number | null
  readonly price_cop?: number | null
}

export interface StoreAisleOptions {
  /** Override adaptive aisle cap (must be >= 1 when provided). */
  readonly maxAisles?: number
  /** Minimum items required to keep a dedicated aisle (default 2). */
  readonly minAisleSize?: number
  /** Label for the consolidated overflow aisle (default "Más productos"). */
  readonly fallbackLabel?: string
  /** Label when all items collapse into a single unified shelf (default "Catálogo"). */
  readonly unifiedLabel?: string
}

export interface ConsolidatedStoreAisle<T extends StoreAisleProductInput> {
  readonly key: string
  readonly label: string
  readonly products: readonly T[]
  readonly count: number
  readonly isOverflowBucket: boolean
  readonly rawCategories: readonly string[]
}

export interface ProductVariantEntry<T extends StoreAisleProductInput> {
  readonly label: string
  readonly product: T
}

export interface ProductVariantCluster<T extends StoreAisleProductInput> {
  readonly clusterKey: string
  readonly primary: T
  readonly variants: readonly ProductVariantEntry<T>[]
}

const OVERFLOW_AISLE_KEY = "otros"
const UNIFIED_AISLE_KEY = "catalogo"
const DEFAULT_FALLBACK_LABEL = "Más productos"
const DEFAULT_UNIFIED_LABEL = "Catálogo"
const DEFAULT_MIN_AISLE_SIZE = 2

interface MutableAisleBucket<T extends StoreAisleProductInput> {
  readonly key: string
  readonly label: string
  readonly products: T[]
  readonly rawCategories: Set<string>
}

function compareSpanish(a: string, b: string): number {
  return a.localeCompare(b, "es")
}

function computeAdaptiveMaxAisles(totalProducts: number): number {
  if (totalProducts <= 8) return 3
  if (totalProducts <= 24) return 5
  if (totalProducts <= 60) return 6
  return 8
}

function sortAisleBuckets<T extends StoreAisleProductInput>(
  buckets: MutableAisleBucket<T>[],
): MutableAisleBucket<T>[] {
  return buckets.sort((a, b) => {
    if (b.products.length !== a.products.length) {
      return b.products.length - a.products.length
    }
    return compareSpanish(a.label, b.label)
  })
}

function toConsolidatedAisle<T extends StoreAisleProductInput>(
  bucket: MutableAisleBucket<T>,
  isOverflowBucket: boolean,
): ConsolidatedStoreAisle<T> {
  return {
    key: bucket.key,
    label: bucket.label,
    products: bucket.products,
    count: bucket.products.length,
    isOverflowBucket,
    rawCategories: Array.from(bucket.rawCategories).sort(compareSpanish),
  }
}

/**
 * Consolidates a merchant's storefront catalog into clean, deterministic aisles:
 * 1. Canonicalizes each product's category via `resolveCanonicalMarketplaceCategory`.
 * 2. Applies an adaptive aisle cap based on total catalog size `N`.
 * 3. Eliminates 1-product orphan shelves by folding orphans/overflow into
 *    `"Más productos"` when >= `minAisleSize`, or folding a lone orphan into
 *    the largest canonical aisle (or collapsing all size-1 categories into a
 *    single `"Catálogo"` aisle).
 * 4. Orders aisles deterministically: largest first, Spanish alphabetical
 *    tie-break, with `"Más productos"` always last when present.
 */
export function consolidateStoreAisles<T extends StoreAisleProductInput>(
  products: readonly T[],
  options?: StoreAisleOptions,
): ConsolidatedStoreAisle<T>[] {
  const totalProducts = products.length
  if (totalProducts === 0) {
    return []
  }

  const fallbackLabel = options?.fallbackLabel?.trim() || DEFAULT_FALLBACK_LABEL
  const unifiedLabel = options?.unifiedLabel?.trim() || DEFAULT_UNIFIED_LABEL
  const minAisleSize =
    typeof options?.minAisleSize === "number" &&
    Number.isFinite(options.minAisleSize) &&
    options.minAisleSize >= 1
      ? Math.floor(options.minAisleSize)
      : DEFAULT_MIN_AISLE_SIZE
  const maxAisles =
    typeof options?.maxAisles === "number" &&
    Number.isFinite(options.maxAisles) &&
    options.maxAisles >= 1
      ? Math.floor(options.maxAisles)
      : computeAdaptiveMaxAisles(totalProducts)

  const canonicalBuckets = new Map<string, MutableAisleBucket<T>>()
  const overflowProducts: T[] = []
  const overflowRawCategories = new Set<string>()
  const allRawCategories = new Set<string>()

  for (const product of products) {
    const rawCat = typeof product.category === "string" ? product.category.trim() : ""
    if (rawCat.length > 0) {
      allRawCategories.add(rawCat)
    }

    const resolved = resolveCanonicalMarketplaceCategory(product.category)
    if (resolved === null || resolved.key === OVERFLOW_AISLE_KEY) {
      overflowProducts.push(product)
      if (rawCat.length > 0) {
        overflowRawCategories.add(rawCat)
      }
      continue
    }

    let bucket = canonicalBuckets.get(resolved.key)
    if (bucket === undefined) {
      bucket = {
        key: resolved.key,
        label: resolved.label,
        products: [],
        rawCategories: new Set<string>(),
      }
      canonicalBuckets.set(resolved.key, bucket)
    }
    bucket.products.push(product)
    if (rawCat.length > 0) {
      bucket.rawCategories.add(rawCat)
    }
  }

  const allBuckets = sortAisleBuckets(Array.from(canonicalBuckets.values()))

  // Single-category store with no uncategorized overflow: keep its own aisle.
  if (allBuckets.length === 1 && overflowProducts.length === 0) {
    return [toConsolidatedAisle(allBuckets[0], false)]
  }

  // Only uncategorized items: collapse into a single unified catalog shelf.
  if (allBuckets.length === 0) {
    return [
      {
        key: UNIFIED_AISLE_KEY,
        label: unifiedLabel,
        products: [...overflowProducts],
        count: overflowProducts.length,
        isOverflowBucket: false,
        rawCategories: Array.from(overflowRawCategories).sort(compareSpanish),
      },
    ]
  }

  const qualifyingBuckets: MutableAisleBucket<T>[] = []
  for (const bucket of allBuckets) {
    if (bucket.products.length >= minAisleSize) {
      qualifyingBuckets.push(bucket)
    } else {
      overflowProducts.push(...bucket.products)
      for (const raw of bucket.rawCategories) {
        overflowRawCategories.add(raw)
      }
    }
  }

  // No category meets minAisleSize (e.g. every category has 1 item):
  // collapse into a single unified "Catálogo" shelf so zero orphan shelves appear.
  if (qualifyingBuckets.length === 0) {
    return [
      {
        key: UNIFIED_AISLE_KEY,
        label: unifiedLabel,
        products: [...products],
        count: totalProducts,
        isOverflowBucket: false,
        rawCategories: Array.from(allRawCategories).sort(compareSpanish),
      },
    ]
  }

  // Enforce maxAisles cap, reserving one slot for "Más productos" whenever
  // overflow items exist or trimming creates overflow items.
  const keptBuckets = [...qualifyingBuckets]
  const willNeedOverflowSlot =
    overflowProducts.length > 0 || keptBuckets.length > maxAisles
  const maxCanonicalSlots = willNeedOverflowSlot
    ? Math.max(1, maxAisles - 1)
    : maxAisles

  while (keptBuckets.length > maxCanonicalSlots) {
    const popped = keptBuckets.pop()
    if (!popped) break
    overflowProducts.push(...popped.products)
    for (const raw of popped.rawCategories) {
      overflowRawCategories.add(raw)
    }
  }

  // Anti-orphan guarantee: never leave a 1-product "Más productos" shelf
  // hanging at the bottom when a canonical aisle exists to absorb it.
  if (overflowProducts.length > 0 && overflowProducts.length < minAisleSize) {
    const largestBucket = keptBuckets[0]
    largestBucket.products.push(...overflowProducts)
    for (const raw of overflowRawCategories) {
      largestBucket.rawCategories.add(raw)
    }
    overflowProducts.length = 0
    overflowRawCategories.clear()
  }

  sortAisleBuckets(keptBuckets)

  const result: ConsolidatedStoreAisle<T>[] = keptBuckets.map((bucket) =>
    toConsolidatedAisle(bucket, false),
  )

  if (overflowProducts.length > 0) {
    result.push({
      key: OVERFLOW_AISLE_KEY,
      label: fallbackLabel,
      products: overflowProducts,
      count: overflowProducts.length,
      isOverflowBucket: true,
      rawCategories: Array.from(overflowRawCategories).sort(compareSpanish),
    })
  }

  return result
}

function buildVariantLabel<T extends StoreAisleProductInput>(
  product: T,
  index: number,
  totalInCluster: number,
): string {
  const variant = typeof product.variant === "string" ? product.variant.trim() : ""
  if (variant.length > 0) {
    return variant
  }
  const sku = typeof product.sku === "string" ? product.sku.trim() : ""
  if (sku.length > 0) {
    return sku
  }
  if (totalInCluster === 1) {
    return "Estándar"
  }
  return `Opción ${index + 1}`
}

/**
 * Groups products sharing the same normalized Spanish base title into a single
 * variant cluster so storefront grids show one primary card with selectable
 * variant pills instead of duplicate-looking cards, while preserving every SKU.
 */
export function clusterProductVariants<T extends StoreAisleProductInput>(
  products: readonly T[],
): ProductVariantCluster<T>[] {
  if (products.length === 0) {
    return []
  }

  const grouped = new Map<string, T[]>()
  const order: string[] = []

  for (const product of products) {
    const normalizedTitle = foldSpanishSearchText(product.title)
    const clusterKey =
      normalizedTitle.length > 0 ? normalizedTitle : `id:${product.id}`
    const existing = grouped.get(clusterKey)
    if (existing !== undefined) {
      existing.push(product)
    } else {
      grouped.set(clusterKey, [product])
      order.push(clusterKey)
    }
  }

  const clusters: ProductVariantCluster<T>[] = []

  for (const clusterKey of order) {
    const items = grouped.get(clusterKey)
    if (!items || items.length === 0) continue

    const usedLabels = new Map<string, number>()
    const variants: ProductVariantEntry<T>[] = items.map((product, index) => {
      const baseLabel = buildVariantLabel(product, index, items.length)
      const count = usedLabels.get(baseLabel) ?? 0
      usedLabels.set(baseLabel, count + 1)
      const label = count === 0 ? baseLabel : `${baseLabel} (${count + 1})`
      return { label, product }
    })

    clusters.push({
      clusterKey,
      primary: items[0],
      variants,
    })
  }

  return clusters
}
