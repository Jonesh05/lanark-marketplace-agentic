/**
 * Pure Domain Value Object: CatalogFilterSlots
 *
 * Shared, URL-serializable filter schema used identically by:
 * 1) The persistent left CatalogFilterSidebar (human shoppers on /store/[slug] and /).
 * 2) LANARK's AI shopping assistant tools (structured slot filtering & deep-links).
 */

import { z } from "zod"
import { resolveProductDiscountDisplay } from "./promotional-pricing"

export const CATALOG_SORT_OPTIONS = [
  "relevance",
  "price_asc",
  "price_desc",
  "discount_desc",
  "newest",
] as const

export type CatalogSortOption = (typeof CATALOG_SORT_OPTIONS)[number]

export const CATALOG_SECTION_OPTIONS = ["offers", "season", "new"] as const
export type CatalogSectionOption = (typeof CATALOG_SECTION_OPTIONS)[number]

export const CatalogFilterSlotsSchema = z.object({
  q: z.string().trim().max(160).optional(),
  category: z.string().trim().max(80).optional(),
  subcategory: z.string().trim().max(80).optional(),
  section: z.enum(CATALOG_SECTION_OPTIONS).optional(),
  store: z.string().trim().max(120).optional(),
  inStock: z.boolean().optional(),
  onSale: z.boolean().optional(),
  minPriceCop: z.number().int().min(0).max(20_000_000).optional(),
  maxPriceCop: z.number().int().min(0).max(20_000_000).optional(),
  sort: z.enum(CATALOG_SORT_OPTIONS).optional(),
})

export type CatalogFilterSlots = z.infer<typeof CatalogFilterSlotsSchema>

function readFirst(
  raw: string | string[] | undefined | null,
): string | undefined {
  if (Array.isArray(raw)) return raw[0]?.trim() || undefined
  if (typeof raw === "string") return raw.trim() || undefined
  return undefined
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  if (lower === "1" || lower === "true" || lower === "si" || lower === "sí") return true
  return undefined
}

function parseOptionalNonNegInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const cleaned = raw.replace(/[^\d]/g, "")
  if (!cleaned) return undefined
  const num = Number.parseInt(cleaned, 10)
  if (!Number.isSafeInteger(num) || num < 0 || num > 20_000_000) return undefined
  return num
}

export function parseCatalogFilterSlots(
  params: Record<string, string | string[] | undefined>,
): CatalogFilterSlots {
  const rawSort = readFirst(params.sort)
  const sort = CATALOG_SORT_OPTIONS.includes(rawSort as CatalogSortOption)
    ? (rawSort as CatalogSortOption)
    : undefined
  const rawSection = readFirst(params.seccion) ?? readFirst(params.section)
  const section = CATALOG_SECTION_OPTIONS.includes(rawSection as CatalogSectionOption)
    ? (rawSection as CatalogSectionOption)
    : undefined

  const candidate: CatalogFilterSlots = {
    q: readFirst(params.q)?.slice(0, 160),
    category: readFirst(params.category) ?? readFirst(params.pasillo),
    subcategory: readFirst(params.sub) ?? readFirst(params.subcategory),
    section,
    store: readFirst(params.store),
    inStock: parseOptionalBool(readFirst(params.inStock)),
    onSale: parseOptionalBool(readFirst(params.onSale)),
    minPriceCop: parseOptionalNonNegInt(readFirst(params.minPrice)),
    maxPriceCop: parseOptionalNonNegInt(readFirst(params.maxPrice)),
    sort,
  }

  const parsed = CatalogFilterSlotsSchema.safeParse(candidate)
  return parsed.success ? parsed.data : {}
}

export function serializeCatalogFilterSlots(
  slots: CatalogFilterSlots,
  options?: { categoryParamName?: "category" | "pasillo" },
): URLSearchParams {
  const params = new URLSearchParams()
  const categoryKey = options?.categoryParamName ?? "category"

  if (slots.q?.trim()) params.set("q", slots.q.trim().slice(0, 160))
  if (slots.category?.trim()) params.set(categoryKey, slots.category.trim())
  if (slots.subcategory?.trim()) params.set("sub", slots.subcategory.trim())
  if (slots.section) params.set("seccion", slots.section)
  if (slots.store?.trim()) params.set("store", slots.store.trim())
  if (slots.inStock) params.set("inStock", "1")
  if (slots.onSale) params.set("onSale", "1")
  if (typeof slots.minPriceCop === "number" && slots.minPriceCop > 0) {
    params.set("minPrice", String(slots.minPriceCop))
  }
  if (typeof slots.maxPriceCop === "number" && slots.maxPriceCop > 0) {
    params.set("maxPrice", String(slots.maxPriceCop))
  }
  if (slots.sort && slots.sort !== "relevance") {
    params.set("sort", slots.sort)
  }
  return params
}

export function buildStoreCatalogUrl(
  slug: string,
  slots: CatalogFilterSlots,
): string {
  const qs = serializeCatalogFilterSlots(
    { ...slots, store: undefined },
    { categoryParamName: "pasillo" },
  ).toString()
  return qs ? `/store/${encodeURIComponent(slug)}?${qs}` : `/store/${encodeURIComponent(slug)}`
}

export function buildMarketplaceCatalogUrl(slots: CatalogFilterSlots): string {
  const qs = serializeCatalogFilterSlots(slots, {
    categoryParamName: "category",
  }).toString()
  return qs ? `/?${qs}` : "/"
}

export function countActiveCatalogFilters(slots: CatalogFilterSlots): number {
  let count = 0
  if (slots.q?.trim()) count += 1
  if (slots.category?.trim()) count += 1
  if (slots.subcategory?.trim()) count += 1
  if (slots.section) count += 1
  if (slots.store?.trim()) count += 1
  if (slots.inStock) count += 1
  if (slots.onSale) count += 1
  if (typeof slots.minPriceCop === "number" && slots.minPriceCop > 0) count += 1
  if (typeof slots.maxPriceCop === "number" && slots.maxPriceCop > 0) count += 1
  if (slots.sort && slots.sort !== "relevance") count += 1
  return count
}

export interface FilterableProductLike {
  readonly price_cents: number
  readonly compare_at_price_cents?: number | null
  readonly promo_ends_at?: string | null
  readonly price_cop?: number | null
  readonly currency?: string | null
  readonly stock: number
  readonly active?: boolean | null
  readonly created_at?: string | null
}

function resolveCopPesos(item: FilterableProductLike): number {
  if (typeof item.price_cop === "number" && Number.isFinite(item.price_cop) && item.price_cop > 0) {
    return item.price_cop
  }
  if ((item.currency ?? "COP").toUpperCase() === "COP") {
    return item.price_cents / 100
  }
  return (item.price_cents / 100) * 4000
}

export function applyCatalogFilterSlots<T extends FilterableProductLike>(
  items: readonly T[],
  slots: CatalogFilterSlots,
): T[] {
  const filtered = items.filter((item) => {
    if (slots.inStock && (item.active === false || !(item.stock > 0))) {
      return false
    }
    if (slots.onSale) {
      const discount = resolveProductDiscountDisplay({
        priceCents: item.price_cents,
        compareAtPriceCents: item.compare_at_price_cents,
        promoEndsAt: item.promo_ends_at,
      })
      if (!discount.hasDiscount) return false
    }
    const pesos = resolveCopPesos(item)
    if (typeof slots.minPriceCop === "number" && slots.minPriceCop > 0 && pesos < slots.minPriceCop) {
      return false
    }
    if (typeof slots.maxPriceCop === "number" && slots.maxPriceCop > 0 && pesos > slots.maxPriceCop) {
      return false
    }
    return true
  })

  if (!slots.sort || slots.sort === "relevance") {
    return filtered
  }

  return [...filtered].sort((a, b) => {
    if (slots.sort === "price_asc") {
      return resolveCopPesos(a) - resolveCopPesos(b)
    }
    if (slots.sort === "price_desc") {
      return resolveCopPesos(b) - resolveCopPesos(a)
    }
    if (slots.sort === "discount_desc") {
      const da = resolveProductDiscountDisplay({
        priceCents: a.price_cents,
        compareAtPriceCents: a.compare_at_price_cents,
        promoEndsAt: a.promo_ends_at,
      }).discountPct
      const db = resolveProductDiscountDisplay({
        priceCents: b.price_cents,
        compareAtPriceCents: b.compare_at_price_cents,
        promoEndsAt: b.promo_ends_at,
      }).discountPct
      return db - da
    }
    if (slots.sort === "newest") {
      const ta = a.created_at ? Date.parse(a.created_at) : 0
      const tb = b.created_at ? Date.parse(b.created_at) : 0
      return tb - ta
    }
    return 0
  })
}
