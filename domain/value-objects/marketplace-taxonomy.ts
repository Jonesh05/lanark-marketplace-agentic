/**
 * Pure domain value objects and taxonomy helpers for multi-merchant marketplace
 * category canonicalization and anti-monopoly discovery tag ordering.
 *
 * Architectural role:
 * - Normalizes case/accent/synonym drift and legacy slugs into broad,
 *   merchant-neutral Spanish marketplace verticals while dynamically preserving
 *   unique categories created by new ally shopkeepers and wholesale chains.
 * - Falls back to `store_rubro` / `store_category` when `products.category` is
 *   null or blank so ally merchants with uncategorized SKUs remain discoverable.
 * - Prevents any single high-SKU store from monopolizing the discovery strip by
 *   prioritizing shared multi-merchant verticals first and round-robin
 *   interleaving single-merchant verticals across participating stores.
 */

import { foldSpanishSearchText } from "./catalog-search"

export interface MarketplaceCategorySourceRow {
  category?: string | null
  store_id?: string | null
  shopkeeper_id?: string | null
  store_slug?: string | null
  store_rubro?: string | null
  store_category?: string | null
}

export interface CanonicalCategoryResolution {
  /** Canonical folded key (e.g. "tecnologia", "despensa-y-abarrotes", or folded merchant category) */
  key: string
  /** Clean properly-cased Spanish display label (e.g. "Tecnología", "Despensa y abarrotes") */
  label: string
  /** Whether matched via canonical crosswalk vs dynamic merchant category */
  source: "canonical" | "merchant"
}

export interface MarketplaceCategoryTag {
  key: string
  /** Clean display label — also backward-compatible with `{ name, count }` */
  name: string
  count: number
  /** Distinct ally merchants/chains carrying at least one product in this category */
  storeCount: number
  /** Exact distinct raw `products.category` DB values folded into this tag */
  rawCategories: string[]
  /** Exact distinct raw `store_rubro` / `store_category` DB values matched when `products.category IS NULL` */
  rawStoreRubros: string[]
}

export interface BuildCategoryTagsOptions {
  /** Maximum visible tags for the search bar strip (default 14) */
  maxTags?: number
  /** Maximum single-merchant-only tags any one store can contribute when 2+ merchants exist (default 3; ignored for a lone merchant) */
  maxPerSingleStore?: number
}

interface CanonicalDepartmentSpec {
  readonly key: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
}

interface ResolvedRowCategorySource {
  readonly resolution: CanonicalCategoryResolution
  readonly origin: "category" | "store_rubro"
  readonly rawValue: string
}

interface LabelCandidate {
  readonly formatted: string
  readonly accentCount: number
  readonly hasProperCase: boolean
  readonly hasReadableSpaces: boolean
  readonly length: number
}

interface CategoryAccumulator {
  readonly key: string
  readonly source: "canonical" | "merchant"
  label: string
  labelCandidate: LabelCandidate | null
  count: number
  readonly stores: Set<string>
  readonly rawCategories: Set<string>
  readonly rawStoreRubros: Set<string>
}

const DEFAULT_MAX_TAGS = 14
const DEFAULT_MAX_PER_SINGLE_STORE = 3
const UNLINKED_MERCHANT_ID = "__unlinked__"

const ASCII_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g
const COMBINING_DIACRITICAL_MARKS_RE = /[\u0300-\u036f]/g
const NON_ALPHANUMERIC_RE = /[^a-z0-9]+/g
const EDGE_HYPHENS_RE = /^-+|-+$/g

const CANONICAL_DEPARTMENTS: ReadonlyArray<CanonicalDepartmentSpec> = [
  {
    key: "tecnologia",
    label: "Tecnología",
    aliases: [
      "tecnologia",
      "tecnologia y electronica",
      "tecnologia audio y computacion",
      "electronica",
      "hardware",
      "computacion",
      "smartphones",
      "laptops",
      "tablets",
      "mobile-accessories",
      "celulares",
    ],
  },
  {
    key: "bebidas",
    label: "Bebidas y café",
    aliases: [
      "bebidas",
      "bar",
      "bar y cafe",
      "cafeteria",
      "cafe",
      "licores",
      "bebidas y licores",
      "beverages",
      "gastrobar",
      "gastrobar cerveceria o licores",
    ],
  },
  {
    key: "despensa",
    label: "Despensa y abarrotes",
    aliases: [
      "despensa",
      "bodega",
      "bodega y abarrotes",
      "abarrotes",
      "groceries",
      "supermercado",
      "mercado",
      "alimentos",
      "tienda de barrio",
      "minimercado",
      "minimercado supermercado",
      "tienda de barrio minimercado o supermercado",
      "aceites",
      "aceites y grasas",
      "grasas",
      "granos",
      "granos y cereales",
      "cereales",
      "enlatados",
      "conservas",
      "lacteos",
      "lacteos y huevos",
      "huevos",
      "carnes",
      "carnes y embutidos",
      "pollo",
      "pescados",
      "frutas",
      "verduras",
      "frutas y verduras",
      "fruver",
      "condimentos",
      "especias",
      "salsas",
      "harinas",
      "pastas",
      "arroz",
      "azucar",
      "congelados",
      "charcuteria",
      "canasta familiar",
    ],
  },
  {
    key: "panaderia",
    label: "Panadería",
    aliases: ["panaderia", "panaderia y reposteria", "reposteria"],
  },
  {
    key: "snacks",
    label: "Snacks y pasabocas",
    aliases: ["snacks", "pasabocas", "dulces", "confiteria", "mecato"],
  },
  {
    key: "comida",
    label: "Restaurante y comida",
    aliases: [
      "restaurante",
      "restaurante y comida",
      "comida",
      "comidas",
      "gastronomia",
      "comida rapida",
      "restaurante cafeteria o comidas preparadas",
    ],
  },
  {
    key: "moda",
    label: "Moda y vestuario",
    aliases: [
      "moda",
      "moda y vestuario",
      "ropa",
      "vestuario",
      "calzado",
      "moda ropa y calzado",
      "moda calzado",
      "mens-shirts",
      "mens-shoes",
      "mens-watches",
      "womens-dresses",
      "womens-shoes",
      "womens-bags",
      "womens-jewellery",
      "womens-watches",
      "tops",
      "sunglasses",
    ],
  },
  {
    key: "belleza",
    label: "Belleza y cuidado",
    aliases: [
      "belleza",
      "belleza y cuidado",
      "barberia",
      "peluqueria",
      "cuidado personal",
      "beauty",
      "fragrances",
      "skin-care",
      "salud y belleza",
      "barberia cuidado personal",
      "peluqueria barberia o cuidado personal",
    ],
  },
  {
    key: "hogar",
    label: "Hogar y cocina",
    aliases: [
      "hogar",
      "hogar y decoracion",
      "muebles",
      "furniture",
      "home-decoration",
      "kitchen-accessories",
      "cocina",
      "aseo",
      "aseo y hogar",
    ],
  },
  {
    key: "libros-y-papeleria",
    label: "Libros y papelería",
    aliases: [
      "libros",
      "libreria",
      "papeleria",
      "libreria y papeleria",
      "libros y papeleria",
      "books",
      "oficina",
      "papeleria libreria o miscelanea",
    ],
  },
  {
    key: "variedades",
    label: "Variedades",
    aliases: [
      "variedades",
      "variedades miscelanea y comercio al por menor",
      "variedades, miscelanea y comercio al por menor",
      "variedades miscelanea",
      "miscelanea",
      "bazar",
    ],
  },
  {
    key: "ferreteria-y-vehiculos",
    label: "Ferretería y vehículos",
    aliases: [
      "ferreteria",
      "ferreteria y herramientas",
      "herramientas",
      "construccion",
      "automotive",
      "motorcycle",
      "vehiculos",
    ],
  },
  {
    key: "deportes",
    label: "Deportes y bienestar",
    aliases: ["deportes", "deporte", "sports-accessories", "fitness", "salud"],
  },
  {
    key: "mascotas",
    label: "Mascotas",
    aliases: ["mascotas", "pet", "pets", "veterinaria"],
  },
  {
    key: "farmacia",
    label: "Farmacia y salud",
    aliases: ["farmacia", "drogueria", "salud y farmacia"],
  },
]

function toCategorySlug(raw: string): string {
  return foldSpanishSearchText(raw)
    .replace(NON_ALPHANUMERIC_RE, "-")
    .replace(EDGE_HYPHENS_RE, "")
}

const CANONICAL_ALIAS_INDEX: ReadonlyMap<string, CanonicalCategoryResolution> =
  ((): Map<string, CanonicalCategoryResolution> => {
    const index = new Map<string, CanonicalCategoryResolution>()
    for (const department of CANONICAL_DEPARTMENTS) {
      const resolution: CanonicalCategoryResolution = {
        key: department.key,
        label: department.label,
        source: "canonical",
      }
      index.set(toCategorySlug(department.key), resolution)
      index.set(toCategorySlug(department.label), resolution)
      for (const alias of department.aliases) {
        const slug = toCategorySlug(alias)
        if (slug.length > 0) {
          index.set(slug, resolution)
        }
      }
    }
    return index
  })()

function cleanDisplayWhitespace(raw: string): string {
  return raw.replace(ASCII_CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim()
}

function formatDynamicMerchantLabel(raw: string): string {
  const cleaned = cleanDisplayWhitespace(raw)
  if (cleaned.length === 0) {
    return ""
  }

  const lower = cleaned.toLocaleLowerCase("es-CO")
  const upper = cleaned.toLocaleUpperCase("es-CO")

  if (cleaned === lower || cleaned === upper) {
    return lower.charAt(0).toLocaleUpperCase("es-CO") + lower.slice(1)
  }

  return cleaned.charAt(0).toLocaleUpperCase("es-CO") + cleaned.slice(1)
}

function scoreLabelCandidate(raw: string, formatted: string): LabelCandidate {
  const cleaned = cleanDisplayWhitespace(raw)
  const combiningMatches = cleaned
    .normalize("NFD")
    .match(COMBINING_DIACRITICAL_MARKS_RE)
  const accentCount = combiningMatches ? combiningMatches.length : 0

  const firstChar = cleaned.charAt(0)
  const isAllUpper =
    cleaned === cleaned.toLocaleUpperCase("es-CO") &&
    cleaned !== cleaned.toLocaleLowerCase("es-CO")
  const startsUpper =
    firstChar === firstChar.toLocaleUpperCase("es-CO") &&
    firstChar !== firstChar.toLocaleLowerCase("es-CO")
  const hasProperCase = startsUpper && !isAllUpper
  const hasReadableSpaces = !cleaned.includes("-") || cleaned.includes(" ")

  return {
    formatted,
    accentCount,
    hasProperCase,
    hasReadableSpaces,
    length: formatted.length,
  }
}

function isBetterLabelCandidate(
  candidate: LabelCandidate,
  current: LabelCandidate,
): boolean {
  if (candidate.accentCount !== current.accentCount) {
    return candidate.accentCount > current.accentCount
  }
  if (candidate.hasProperCase !== current.hasProperCase) {
    return candidate.hasProperCase
  }
  if (candidate.hasReadableSpaces !== current.hasReadableSpaces) {
    return candidate.hasReadableSpaces
  }
  if (candidate.length !== current.length) {
    return candidate.length < current.length
  }
  // Stable tie-break independent of query/page/row arrival order.
  if (candidate.formatted === current.formatted) {
    return false
  }
  return candidate.formatted < current.formatted
}

function firstNonBlankString(
  ...values: ReadonlyArray<string | null | undefined>
): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value
    }
  }
  return null
}

function resolveMerchantId(row: MarketplaceCategorySourceRow): string {
  const merchant = firstNonBlankString(
    row.store_id,
    row.store_slug,
    row.shopkeeper_id,
  )
  return merchant !== null ? merchant.trim() : UNLINKED_MERCHANT_ID
}

function resolveRowCategorySource(
  row: MarketplaceCategorySourceRow,
): ResolvedRowCategorySource | null {
  if (typeof row.category === "string" && row.category.trim().length > 0) {
    const resolution = resolveCanonicalMarketplaceCategory(row.category)
    if (resolution === null) {
      return null
    }
    return {
      resolution,
      origin: "category",
      rawValue: row.category,
    }
  }

  // Prefer the short merchant category (stores.business_category / view's
  // store_category) over a long tax-rubro label. Both are resolved through the
  // same canonical crosswalk, so aliases like "Ferretería" and
  // "Ferretería y Herramientas" still collapse to one vertical.
  const fallbackRubro = firstNonBlankString(row.store_category, row.store_rubro)
  if (fallbackRubro === null) {
    return null
  }

  const resolution = resolveCanonicalMarketplaceCategory(fallbackRubro)
  if (resolution === null) {
    return null
  }

  return {
    resolution,
    origin: "store_rubro",
    rawValue: fallbackRubro,
  }
}

function compareSpanish(a: string, b: string): number {
  return a.localeCompare(b, "es")
}

function toTag(acc: CategoryAccumulator): MarketplaceCategoryTag {
  return {
    key: acc.key,
    name: acc.label,
    count: acc.count,
    storeCount: acc.stores.size,
    rawCategories: Array.from(acc.rawCategories).sort(compareSpanish),
    rawStoreRubros: Array.from(acc.rawStoreRubros).sort(compareSpanish),
  }
}

/**
 * Resolves a raw product category or store rubro into a canonical multi-sector
 * marketplace vertical, or preserves a clean dynamic merchant vertical when no
 * canonical alias applies.
 */
export function resolveCanonicalMarketplaceCategory(
  raw: string | null | undefined,
): CanonicalCategoryResolution | null {
  if (typeof raw !== "string") {
    return null
  }

  const folded = foldSpanishSearchText(raw)
  if (folded.length === 0) {
    return null
  }

  const slug = toCategorySlug(folded)
  if (slug.length === 0) {
    return null
  }

  const canonical = CANONICAL_ALIAS_INDEX.get(slug)
  if (canonical !== undefined) {
    return canonical
  }

  const label = formatDynamicMerchantLabel(raw)
  if (label.length === 0) {
    return null
  }

  return {
    key: slug,
    label,
    source: "merchant",
  }
}

/**
 * Aggregates catalog rows into canonical, fair-ordered marketplace discovery tags:
 * 1. Shared multi-merchant verticals (`storeCount >= 2`) always lead, ordered by
 *    `storeCount DESC`, `count DESC`, `name ASC`.
 * 2. Single-merchant verticals (`storeCount === 1`) are grouped by merchant and
 *    interleaved round-robin across stores. With 2+ merchants, each store is
 *    capped at `maxPerSingleStore` (default `3`) and one slot per merchant is
 *    reserved before shared tags can consume the visible lane. A lone merchant
 *    is not capped because there is no diversity to protect.
 */
export function buildMultiMerchantCategoryTags(
  rows: ReadonlyArray<MarketplaceCategorySourceRow>,
  options?: BuildCategoryTagsOptions,
): MarketplaceCategoryTag[] {
  const rawMaxTags = options?.maxTags ?? DEFAULT_MAX_TAGS
  if (Number.isNaN(rawMaxTags) || rawMaxTags <= 0) {
    return []
  }
  const effectiveMaxTags =
    rawMaxTags === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Math.floor(rawMaxTags)

  const rawMaxPerStore =
    options?.maxPerSingleStore ?? DEFAULT_MAX_PER_SINGLE_STORE
  const effectiveMaxPerStore =
    rawMaxPerStore === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Number.isNaN(rawMaxPerStore)
        ? DEFAULT_MAX_PER_SINGLE_STORE
        : Math.max(0, Math.floor(rawMaxPerStore))

  const accumulators = new Map<string, CategoryAccumulator>()

  for (const row of rows) {
    const resolved = resolveRowCategorySource(row)
    if (resolved === null) {
      continue
    }

    const { resolution, origin, rawValue } = resolved
    const merchantId = resolveMerchantId(row)

    let acc = accumulators.get(resolution.key)
    if (acc === undefined) {
      const candidate =
        resolution.source === "merchant"
          ? scoreLabelCandidate(rawValue, resolution.label)
          : null
      acc = {
        key: resolution.key,
        source: resolution.source,
        label: resolution.label,
        labelCandidate: candidate,
        count: 0,
        stores: new Set<string>(),
        rawCategories: new Set<string>(),
        rawStoreRubros: new Set<string>(),
      }
      accumulators.set(resolution.key, acc)
    } else if (acc.source === "merchant") {
      const candidate = scoreLabelCandidate(rawValue, resolution.label)
      if (
        acc.labelCandidate === null ||
        isBetterLabelCandidate(candidate, acc.labelCandidate)
      ) {
        acc.label = candidate.formatted
        acc.labelCandidate = candidate
      }
    }

    acc.count += 1
    acc.stores.add(merchantId)
    if (origin === "category") {
      acc.rawCategories.add(rawValue)
    } else {
      acc.rawStoreRubros.add(rawValue)
    }
  }

  const sharedTags: MarketplaceCategoryTag[] = []
  const singleMerchantBuckets = new Map<string, MarketplaceCategoryTag[]>()

  for (const acc of accumulators.values()) {
    const tag = toTag(acc)
    if (tag.storeCount >= 2) {
      sharedTags.push(tag)
    } else {
      const owningMerchant =
        acc.stores.values().next().value ?? UNLINKED_MERCHANT_ID
      const bucket = singleMerchantBuckets.get(owningMerchant)
      if (bucket !== undefined) {
        bucket.push(tag)
      } else {
        singleMerchantBuckets.set(owningMerchant, [tag])
      }
    }
  }

  sharedTags.sort((a, b) => {
    if (b.storeCount !== a.storeCount) {
      return b.storeCount - a.storeCount
    }
    if (b.count !== a.count) {
      return b.count - a.count
    }
    return compareSpanish(a.name, b.name)
  })

  interface MerchantGroup {
    readonly merchantId: string
    readonly tags: MarketplaceCategoryTag[]
    readonly totalProducts: number
  }

  const merchantGroups: MerchantGroup[] = []
  for (const [merchantId, tags] of singleMerchantBuckets.entries()) {
    tags.sort((a, b) => {
      if (b.count !== a.count) {
        return b.count - a.count
      }
      return compareSpanish(a.name, b.name)
    })

    let totalProducts = 0
    for (const tag of tags) {
      totalProducts += tag.count
    }

    merchantGroups.push({
      merchantId,
      tags,
      totalProducts,
    })
  }

  merchantGroups.sort((a, b) => {
    if (b.totalProducts !== a.totalProducts) {
      return b.totalProducts - a.totalProducts
    }
    if (b.tags.length !== a.tags.length) {
      return b.tags.length - a.tags.length
    }
    return a.merchantId.localeCompare(b.merchantId)
  })

  const ordered: MarketplaceCategoryTag[] = []
  const hasMultipleMerchants = merchantGroups.length > 1

  if (effectiveMaxTags === Number.POSITIVE_INFINITY) {
    ordered.push(...sharedTags)
  } else if (hasMultipleMerchants && merchantGroups.length > 0) {
    // Reserve one visible slot per merchant that has an exclusive vertical so
    // a long shared-tag list cannot crowd every single-merchant ally out.
    const reservedSlots = Math.min(merchantGroups.length, effectiveMaxTags)
    const sharedBudget = Math.max(0, effectiveMaxTags - reservedSlots)
    ordered.push(...sharedTags.slice(0, sharedBudget))
  } else {
    ordered.push(...sharedTags)
  }

  let maxBucketDepth = 0
  for (const group of merchantGroups) {
    if (group.tags.length > maxBucketDepth) {
      maxBucketDepth = group.tags.length
    }
  }

  // Diversity wins over lane length: with 2+ merchants, each store may
  // contribute at most `maxPerSingleStore` exclusive tags. With a single
  // merchant there is no diversity to protect, so it may fill the lane.
  const rounds = hasMultipleMerchants
    ? Math.min(maxBucketDepth, effectiveMaxPerStore)
    : maxBucketDepth

  for (let round = 0; round < rounds; round += 1) {
    for (const group of merchantGroups) {
      const tag = group.tags[round]
      if (tag !== undefined) {
        ordered.push(tag)
      }
    }
  }

  if (effectiveMaxTags === Number.POSITIVE_INFINITY) {
    return ordered
  }

  return ordered.slice(0, effectiveMaxTags)
}

/**
 * Resolves an active category filter string (key, display label, synonym, raw
 * product category, or raw store rubro) against a set of built discovery tags.
 */
export function resolveCategoryFilterTag(
  activeCategory: string | null | undefined,
  tags: ReadonlyArray<MarketplaceCategoryTag>,
): MarketplaceCategoryTag | null {
  if (typeof activeCategory !== "string") {
    return null
  }

  const foldedQuery = foldSpanishSearchText(activeCategory)
  if (foldedQuery.length === 0) {
    return null
  }

  const slugQuery = toCategorySlug(foldedQuery)
  const canonicalKey =
    resolveCanonicalMarketplaceCategory(activeCategory)?.key ?? null

  for (const tag of tags) {
    if (
      tag.key === activeCategory ||
      tag.key === foldedQuery ||
      (slugQuery.length > 0 && tag.key === slugQuery) ||
      (canonicalKey !== null && tag.key === canonicalKey)
    ) {
      return tag
    }
  }

  for (const tag of tags) {
    if (foldSpanishSearchText(tag.name) === foldedQuery) {
      return tag
    }
  }

  for (const tag of tags) {
    for (const rawCategory of tag.rawCategories) {
      if (foldSpanishSearchText(rawCategory) === foldedQuery) {
        return tag
      }
    }
    for (const rawStoreRubro of tag.rawStoreRubros) {
      if (foldSpanishSearchText(rawStoreRubro) === foldedQuery) {
        return tag
      }
    }
  }

  return null
}

/**
 * Pure predicate checking whether a catalog row belongs to `activeCategory`,
 * evaluating `row.category` when present or falling back to `row.store_rubro`
 * / `row.store_category` when `row.category` is null or blank.
 */
export function matchesMarketplaceCategoryRow(
  row: MarketplaceCategorySourceRow,
  activeCategory: string,
): boolean {
  const foldedTarget = foldSpanishSearchText(activeCategory)
  if (foldedTarget.length === 0) {
    return false
  }

  const resolvedRow = resolveRowCategorySource(row)
  if (resolvedRow === null) {
    return false
  }

  if (foldSpanishSearchText(resolvedRow.rawValue) === foldedTarget) {
    return true
  }

  const targetResolution = resolveCanonicalMarketplaceCategory(activeCategory)
  if (targetResolution === null) {
    return false
  }

  return resolvedRow.resolution.key === targetResolution.key
}
