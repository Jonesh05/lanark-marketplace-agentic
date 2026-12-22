import { consolidateStoreAisles } from "@/domain/value-objects/store-aisle-algorithm"
import { resolveProductDiscountDisplay } from "@/domain/value-objects/promotional-pricing"
import type { Product } from "@/lib/types"

/**
 * A store read as aisles ("pasillos"): its products grouped and consolidated
 * through the canonical storefront aisle algorithm. Pure data, no markup, so
 * the store page stays a composition.
 */

export type AisleKind = "offers" | "category" | "rest"

export interface Aisle {
  /** Value of `?pasillo=` that opens this aisle as a full grid. */
  key: string
  /** DOM id the aisle index links to. */
  anchor: string
  kind: AisleKind
  /** Heading of the aisle. */
  title: string
  /** Shorter name for the aisle index. */
  shortTitle: string
  /** 1-based position among the store's aisles; null for the offers rail. */
  number: number | null
  items: Product[]
}

export interface AisleLabels {
  offers: string
  offersShort: string
  /** Aisle of the products that have no category. */
  rest: string
  restShort: string
  /** Title of that aisle when it is the only one. */
  everything: string
}

const ANCHOR_PREFIX = "pasillo-"

/** Evaluates whether a product carries an authoritative, active shopkeeper discount. */
export function hasRealDiscount(product: Product): boolean {
  return resolveProductDiscountDisplay({
    priceCents: product.price_cents,
    compareAtPriceCents: product.compare_at_price_cents,
    promoEndsAt: product.promo_ends_at,
  }).hasDiscount
}

/** "mens-shirts" reads "Mens shirts": categories are stored lowercase. */
export function formatCategory(raw: string): string {
  const text = raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim()
  return text.charAt(0).toLocaleUpperCase("es") + text.slice(1)
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function timestamp(value: string): number {
  const time = Date.parse(value)
  return Number.isNaN(time) ? 0 : time
}

/** In stock first, then newest. */
function byShelfOrder(a: Product, b: Product): number {
  const inStock = Number(b.stock > 0) - Number(a.stock > 0)
  if (inStock !== 0) return inStock
  return timestamp(b.created_at) - timestamp(a.created_at)
}

/**
 * Canonical consolidated aisles, fullest first, with anti-orphan folding and
 * adaptive caps handled by `consolidateStoreAisles`.
 * Do not merchandise discounts until checkout supports effective prices.
 */
export function buildAisles(products: Product[], labels: AisleLabels): Aisle[] {
  const consolidated = consolidateStoreAisles(products, {
    fallbackLabel: labels.rest,
    unifiedLabel: labels.everything,
  })

  // Two categories can slugify alike, and one can be named like a fixed
  // aisle, so every key is made unique before it becomes an anchor.
  const taken = new Set<string>()
  const uniqueKey = (base: string): string => {
    const root = base || "pasillo"
    let key = root
    for (let n = 2; taken.has(key); n += 1) key = `${root}-${n}`
    taken.add(key)
    return key
  }

  const isSole = consolidated.length === 1

  return consolidated.map((aisle, index) => {
    const key = uniqueKey(slugify(aisle.key))
    const kind: AisleKind = aisle.isOverflowBucket ? "rest" : "category"
    const title = aisle.isOverflowBucket
      ? isSole
        ? labels.everything
        : labels.rest
      : aisle.label
    const shortTitle = aisle.isOverflowBucket
      ? isSole
        ? labels.everything
        : labels.restShort
      : aisle.label

    return {
      key,
      anchor: ANCHOR_PREFIX + key,
      kind,
      title,
      shortTitle,
      number: index + 1,
      items: [...aisle.products].sort(byShelfOrder),
    }
  })
}
