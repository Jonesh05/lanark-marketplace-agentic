import type { Product } from "@/lib/types"

/**
 * A store read as aisles ("pasillos"): its products grouped by their real
 * `category`. Pure data, no markup, so the store page stays a composition.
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

/** Legacy export: metadata percentages are not applied by checkout. */
export function hasRealDiscount(_product: Product): boolean {
  return false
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
 * Real categories, fullest first, followed by uncategorized products.
 * Do not merchandise discounts until checkout supports effective prices.
 */
export function buildAisles(products: Product[], labels: AisleLabels): Aisle[] {
  const groups = new Map<string, { title: string; items: Product[] }>()
  const rest: Product[] = []

  for (const product of products) {
    const raw = product.category?.trim()
    if (!raw) {
      rest.push(product)
      continue
    }
    const groupKey = raw.toLowerCase()
    const group = groups.get(groupKey)
    if (group) group.items.push(product)
    else groups.set(groupKey, { title: formatCategory(raw), items: [product] })
  }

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

  const aisles: Aisle[] = []

  const categories = [...groups.values()].sort(
    (a, b) =>
      b.items.length - a.items.length || a.title.localeCompare(b.title, "es"),
  )
  let number = 0
  for (const group of categories) {
    number += 1
    const key = uniqueKey(slugify(group.title))
    aisles.push({
      key,
      anchor: ANCHOR_PREFIX + key,
      kind: "category",
      title: group.title,
      shortTitle: group.title,
      number,
      items: [...group.items].sort(byShelfOrder),
    })
  }

  if (rest.length > 0) {
    number += 1
    const alone = categories.length === 0
    const key = uniqueKey(slugify(labels.restShort))
    aisles.push({
      key,
      anchor: ANCHOR_PREFIX + key,
      kind: "rest",
      title: alone ? labels.everything : labels.rest,
      shortTitle: alone ? labels.everything : labels.restShort,
      number,
      items: [...rest].sort(byShelfOrder),
    })
  }

  return aisles
}
