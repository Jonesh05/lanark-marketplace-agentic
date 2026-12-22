import { z } from "zod"
import { formatUnits } from "viem"
import { USDM_DECIMALS } from "@/lib/celo"
import { productUnitPriceWei } from "@/lib/pricing"
import { computePromotionalPrice } from "@/domain/value-objects/promotional-pricing"
import type { CatalogImportRow } from "./schema"
import type { CatalogImportErrorCode, CatalogImportTotals, CatalogPreviewRow } from "./types"

// What a brand-new product gets when the cell is left blank.
export const NEW_PRODUCT_DEFAULTS = { published: false, negotiable: false } as const

/** The columns of an existing product that the import needs to read. */
export const existingCatalogProductSchema = z.object({
  id: z.string(),
  sku: z.string(),
  active: z.boolean(),
  negotiable: z.boolean().nullable(),
  category: z.string().nullable(),
  description: z.string().nullable(),
  image_url: z.string().nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
  subcategory: z.string().nullable().optional(),
  season_tag: z.string().nullable().optional(),
})

export type ExistingCatalogProduct = z.infer<typeof existingCatalogProductSchema>

export const EXISTING_PRODUCT_COLUMNS =
  "id, sku, active, negotiable, category, description, image_url, thumbnail_url"

/** One row of the single upsert statement. Every record has the same keys. */
export interface CatalogUpsertRecord {
  shopkeeper_id: string
  sku: string
  title: string
  price_cents: number
  /** Recomputed from the imported COP price; never retain a stale onboarding override. */
  price_USDM?: string
  currency: "COP"
  stock: number
  active: boolean
  negotiable: boolean
  category: string | null
  description: string | null
  image_url: string | null
  store_id?: string
  compare_at_price_cents?: number | null
  discount_percentage?: number | null
  subcategory?: string | null
  season_tag?: string | null
}

export interface PlannedCatalogRow {
  row: CatalogImportRow
  existing: ExistingCatalogProduct | null
  /** Values the product will have after the import. */
  published: boolean
  negotiable: boolean
  category: string | null
  subcategory: string | null
  seasonTag: string | null
  description: string | null
  imageUrl: string | null
  effectivePriceCents: number
  compareAtPriceCents: number | null
  discountPercentage: number | null
}

/**
 * Decides, per row, what the product ends up with. A blank cell never changes
 * a product's published state, category, description, or image. All imported
 * products use fixed prices, including existing products with a legacy negotiable flag.
 */
export function planCatalogImport(
  rows: ReadonlyArray<CatalogImportRow>,
  existingBySku: ReadonlyMap<string, ExistingCatalogProduct>,
): PlannedCatalogRow[] {
  return rows.map((row) => {
    const existing = existingBySku.get(row.sku) ?? null
    const discountPct = row.discountPercentage ?? 0
    const promo =
      discountPct > 0
        ? computePromotionalPrice({
            basePriceCents: row.priceCents,
            discountPercent: discountPct,
            currency: "COP",
          })
        : {
            priceCents: row.priceCents,
            compareAtPriceCents: null,
            discountPercentage: null,
          }
    return {
      row,
      existing,
      published: row.published ?? existing?.active ?? NEW_PRODUCT_DEFAULTS.published,
      negotiable: false,
      category: row.category ?? existing?.category ?? null,
      subcategory: row.subcategory ?? existing?.subcategory ?? null,
      seasonTag: row.seasonTag ?? existing?.season_tag ?? null,
      description: row.description ?? existing?.description ?? null,
      imageUrl: row.imageUrl ?? existing?.image_url ?? null,
      effectivePriceCents: promo.priceCents,
      compareAtPriceCents: promo.compareAtPriceCents,
      discountPercentage: promo.discountPercentage,
    }
  })
}

export function buildCatalogUpsertRecords(
  plan: ReadonlyArray<PlannedCatalogRow>,
  owner: { shopkeeperId: string; storeId: string | null },
  options: { includeExtendedColumns?: boolean } = {},
): CatalogUpsertRecord[] {
  // Preserve the exported parameter shape, but fail closed for legacy null callers.
  const storeId = owner.storeId
  if (!storeId) throw new Error("store_required")
  const includeExtended =
    options.includeExtendedColumns ??
    plan.some(
      (item) =>
        item.compareAtPriceCents !== null ||
        item.discountPercentage !== null ||
        item.subcategory !== null ||
        item.seasonTag !== null,
    )

  return plan.map((item) => {
    const record: CatalogUpsertRecord = {
      shopkeeper_id: owner.shopkeeperId,
      sku: item.row.sku,
      title: item.row.name,
      price_cents: item.effectivePriceCents,
      // Checkout prioritizes this column. Use canonical wei, not display rounding,
      // to keep its value consistent with the newly imported COP price.
      price_USDM: formatUnits(
        productUnitPriceWei(item.effectivePriceCents, "COP", null),
        USDM_DECIMALS,
      ),
      currency: "COP",
      stock: item.row.stock,
      active: item.published,
      negotiable: false,
      category: item.category,
      description: item.description,
      image_url: item.imageUrl,
      store_id: storeId,
      ...(includeExtended
        ? {
            compare_at_price_cents: item.compareAtPriceCents,
            discount_percentage: item.discountPercentage,
            subcategory: item.subcategory,
            season_tag: item.seasonTag,
          }
        : {}),
    }
    return record
  })
}

export function summarizeCatalogPlan(plan: ReadonlyArray<PlannedCatalogRow>, errorCount = 0): CatalogImportTotals {
  const updates = plan.filter((item) => item.existing !== null).length
  const published = plan.filter((item) => item.published).length
  return {
    total: plan.length + errorCount,
    nuevos: plan.length - updates,
    seActualizan: updates,
    errores: errorCount,
    publicados: published,
    borradores: plan.length - published,
    skuGenerados: plan.filter((item) => item.row.skuGenerated).length,
  }
}

/** Same product name, ignoring case, accents and extra spaces. */
export function normalizeProductTitle(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

export function describePlannedRow(
  item: PlannedCatalogRow,
  titlesWithoutSku: ReadonlySet<string>,
): CatalogPreviewRow {
  const warnings: string[] = []
  if (item.existing !== null) {
    if (item.existing.active && !item.published) {
      warnings.push("Hoy está publicado y con este archivo pasa a borrador: los clientes dejan de verlo.")
    }
  } else if (titlesWithoutSku.has(normalizeProductTitle(item.row.name))) {
    warnings.push("Ya tienes un producto con este mismo nombre y sin SKU. Si lo importas, te queda repetido.")
  }
  return {
    rowNumber: item.row.rowNumber,
    sku: item.row.sku,
    name: item.row.name,
    status: item.existing !== null ? "se_actualiza" : "nuevo",
    messages: [],
    warnings,
    published: item.published,
    negotiable: item.negotiable,
  }
}

export function chunk<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size))
  }
  return chunks
}

// PostgREST / Postgres codes meaning "products.sku or products.negotiable (or
// their unique index) is not there yet": undefined_column on reads, unknown
// column in the schema cache on writes, no index matching ON CONFLICT.
const MIGRATION_PENDING_CODES = new Set(["42703", "42P01", "PGRST200", "PGRST202", "PGRST204", "PGRST205", "42P10"])
const FORBIDDEN_CODES = new Set(["42501"])
const UNAUTHENTICATED_CODES = new Set(["PGRST301", "PGRST302", "PGRST303"])

export interface DatabaseFailure {
  code?: string | null
  /** HTTP status of the response; 0 means the request never got an answer. */
  status?: number
}

/**
 * Maps a failed database call to a typed error by its code, never by its
 * message. A write with no answer may still have been applied, so it is
 * reported as unconfirmed instead of failed.
 */
export function classifyDatabaseFailure(
  failure: DatabaseFailure,
  operation: "read" | "write",
): CatalogImportErrorCode {
  const code = failure.code ?? ""
  if (MIGRATION_PENDING_CODES.has(code)) return "migration_pending"
  if (code === "PGRST300") return "configuration"
  if (UNAUTHENTICATED_CODES.has(code) || failure.status === 401) return "unauthenticated"
  if (FORBIDDEN_CODES.has(code) || failure.status === 403) return "forbidden"
  if (failure.status === 0) {
    return operation === "write" ? "write_unconfirmed" : "unavailable"
  }
  if (operation === "read") {
    return failure.status === undefined || failure.status >= 500 ||
      ["PGRST000", "PGRST001", "PGRST002", "PGRST003", "57014", "53300"].includes(code)
      ? "unavailable"
      : "unexpected"
  }
  return "rejected"
}
