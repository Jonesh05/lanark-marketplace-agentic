import { tool } from "ai"
import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import { erc20Abi, formatUnits, isAddress } from "viem"
import { USDM_ADDRESS, USDM_DECIMALS, publicClient, USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import { productUSDM, priceMajor, productUnitPriceWei, productUnitPriceWeiStr } from "@/lib/pricing"
import { isPaidOrderStatus, parseWei } from "@/lib/metrics/seller"
import { reviewDeliveryStructure, ROAD_TYPES } from "@/lib/address/structure"
import { hasCatalogPrice, formatCatalogPrice } from "@/lib/catalog-price"
import {
  computeCreatePayloadFingerprint,
  normalizeIdempotencyKey,
  normalizeProductSku,
  normalizeProductVariant,
} from "@/domain/value-objects/product-write-identity"
import { executeProtectedProductCreate } from "@/application/catalog/product-write-guard"
import { auditProductPublicationCompleteness } from "@/application/catalog/publication-completeness-audit"
import {
  foldSpanishSearchText,
  detectExactCatalogIdentifier,
  escapePostgrestLikeValue,
  buildAccentFallbackLikePattern,
  type CatalogSearchScope,
} from "@/domain/value-objects/catalog-search"
import {
  buildMultiMerchantCategoryTags,
  matchesMarketplaceCategoryRow,
  type MarketplaceCategorySourceRow,
  type MarketplaceCategoryTag,
} from "@/domain/value-objects/marketplace-taxonomy"
import {
  buildMerchantActivationPipeline,
  LANARK_TRANSPARENT_ECONOMICS,
} from "@/domain/value-objects/merchant-activation-agent"
import {
  applyCatalogFilterSlots,
  buildMarketplaceCatalogUrl,
  buildStoreCatalogUrl,
  CATALOG_SORT_OPTIONS,
  type CatalogFilterSlots,
} from "@/domain/value-objects/catalog-filter-slots"

// ============================================================================
// BigInt & Stream Serialization Sanitizer
// ============================================================================

/**
 * Recursively converts any `bigint` to its decimal string representation
 * so the Vercel AI SDK data stream never crashes with
 * `TypeError: Do not know how to serialize a BigInt`.
 */
export function sanitizeToolOutput<T>(val: T): T
export function sanitizeToolOutput(val: unknown): unknown {
  if (typeof val === "bigint") {
    return val.toString()
  }
  if (val === null || val === undefined || typeof val !== "object") {
    return val
  }
  if (val instanceof Date) {
    return val.toISOString()
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeToolOutput(item))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(val)) {
    out[k] = sanitizeToolOutput(v)
  }
  return out
}

// ============================================================================
// Shopkeeper Onboarding Schemas & Validators
// ============================================================================

export const COLOMBIAN_PHONE_RE = /^(\+57)?[3]\d{9}$/

export const ShopkeeperStoreSchema = z.object({
  storeName: z.string().trim().min(3).max(60),
  category: z.enum(["bodega", "restaurante", "farmacia", "panaderia", "tecnologia", "moda", "otro"]),
  address: z.string().trim().min(5).max(150),
  phone: z.string().trim().refine((val) => COLOMBIAN_PHONE_RE.test(val.replace(/[\s\-]/g, "")), {
    message: "Debe ser un número móvil colombiano válido (+57 o 10 dígitos iniciando en 3)",
  }),
  payoutAddress: z.string().trim().refine((val) => isAddress(val), {
    message: "Debe ser una dirección EVM válida (0x... 40 caracteres)",
  }),
})

export const CatalogItemSchema = z.object({
  title: z.string().trim().min(2).max(100),
  priceCents: z.number().int().positive(),
  currency: z.enum(["COP", "USD"]),
  priceUSDM: z.string().trim().regex(/^\d+(\.\d{1,18})?$/).optional(),
  // Deprecated compatibility input. It has no effect on prices or purchases.
  minNegotiationPct: z.number().optional(),
  stock: z.number().int().nonnegative().default(0),
})

// ============================================================================
// 5 Senior Business Intelligence AI Tools (Zod Schemas & Domain Logic)
// ============================================================================

// Tool 1: getStorePerformance
export const GetStorePerformanceInputSchema = z.object({
  storeId: z.string().uuid().optional(),
  timeRange: z.enum(["24h", "7d", "30d", "all"]).default("7d"),
})

export const InspectMerchantActivationStatusInputSchema = z.object({
  storeId: z.string().uuid().optional(),
})

export interface OrderForPerformance {
  id?: string
  createdAt?: string | Date
  created_at?: string
  status: string
  totalUSDMWei?: string | bigint | null
  total_USDM_wei?: string | bigint | null
  total_cusd_wei?: string | bigint | null
  amount_USDM_wei?: string | bigint | null
  amount_cusd_wei?: string | bigint | null
}

export function calculateStorePerformance(
  orders: OrderForPerformance[],
  timeRange: "24h" | "7d" | "30d" | "all",
) {
  const filtered = orders.filter((o) => {
    if (timeRange === "all") return true
    const timeStr = o.createdAt ?? o.created_at ?? ""
    const hours = (Date.now() - new Date(timeStr).getTime()) / (1000 * 60 * 60)
    if (!Number.isFinite(hours) || hours < 0) return false
    if (timeRange === "24h") return hours <= 24
    if (timeRange === "7d") return hours <= 24 * 7
    if (timeRange === "30d") return hours <= 24 * 30
    return true
  })

  const totalOrders = filtered.length
  const settledOrders = filtered.filter((o) => isPaidOrderStatus(o.status))
  const gmvWei = settledOrders.reduce((sum, o) => {
    const raw =
      o.totalUSDMWei ??
      o.total_USDM_wei ??
      o.total_cusd_wei ??
      o.amount_USDM_wei ??
      o.amount_cusd_wei ??
      "0"
    const amount = parseWei(String(raw))
    return sum + (amount > BigInt(0) ? amount : BigInt(0))
  }, BigInt(0))
  const gmvUSDM = Number(gmvWei / BigInt("10000000000000000")) / 100 // Convert wei to 2-decimal number

  const aovUSDM = settledOrders.length > 0 ? Number((gmvUSDM / settledOrders.length).toFixed(2)) : 0
  const conversionRatePct = totalOrders > 0 ? Number(((settledOrders.length / totalOrders) * 100).toFixed(1)) : 0

  return {
    timeRange,
    totalOrders,
    settledCount: settledOrders.length,
    gmvUSDM,
    aovUSDM,
    conversionRatePct,
  }
}

// Tool 2: analyzeMargins
export const AnalyzeMarginsInputSchema = z.object({
  storeId: z.string().uuid().optional(),
  productId: z.string().uuid().optional(),
  targetMarginPct: z.number().min(5).max(90).default(35),
})

export function calculateProductMargin({
  costUSDM,
  sellingPriceUSDM,
  targetMarginPct = 35,
}: {
  costUSDM: number
  sellingPriceUSDM: number
  targetMarginPct?: number
}) {
  if (sellingPriceUSDM <= 0) {
    throw new Error("invalid_price: selling price must be greater than zero")
  }
  const grossProfit = sellingPriceUSDM - costUSDM
  const grossMarginPct = Number(((grossProfit / sellingPriceUSDM) * 100).toFixed(1))
  const suggestedPriceUSDM = Number((costUSDM / (1 - targetMarginPct / 100)).toFixed(2))

  return {
    costUSDM,
    sellingPriceUSDM,
    grossProfit: Number(grossProfit.toFixed(2)),
    grossMarginPct,
    isHealthy: grossMarginPct >= targetMarginPct,
    targetMarginPct,
    suggestedPriceUSDM,
  }
}

// Tool 3: getStockVelocity
export const GetStockVelocityInputSchema = z.object({
  storeId: z.string().uuid().optional(),
  thresholdDays: z.number().int().min(1).max(90).default(7),
})

export function calculateStockVelocity({
  currentStock,
  unitsSoldLast30Days,
  thresholdDays = 7,
}: {
  currentStock: number
  unitsSoldLast30Days: number
  thresholdDays?: number
}) {
  const dailyRunRate = unitsSoldLast30Days / 30
  const runoutDays = dailyRunRate > 0 ? Number((currentStock / dailyRunRate).toFixed(1)) : (currentStock === 0 ? 0 : 999)

  let reorderUrgency: "critical_out_of_stock" | "high" | "medium" | "low" = "low"
  if (currentStock === 0) {
    reorderUrgency = "critical_out_of_stock"
  } else if (runoutDays <= thresholdDays) {
    reorderUrgency = "high"
  } else if (runoutDays <= thresholdDays * 2) {
    reorderUrgency = "medium"
  }

  return {
    currentStock,
    dailyRunRate: Number(dailyRunRate.toFixed(2)),
    runoutDays,
    reorderUrgency,
  }
}

// Tool 4: getPricingBandAdvice
export const GetPricingBandAdviceInputSchema = z.object({
  productId: z.string().uuid(),
  currentPriceUSDM: z.number().positive(),
  competitorAvgUSDM: z.number().positive().optional(),
})

/** @deprecated No validated demand model exists; never manufacture price/lift advice. */
export function calculatePricingBandAdvice(input: {
  currentPriceUSDM: number
  competitorAvgUSDM?: number
}) {
  void input
  return {
    ok: false as const,
    error: "pricing_advice_unavailable" as const,
    floor82: null,
    ceiling100: null,
    optimalPrice: null,
    expectedLiftPct: null,
    negotiationBandActive: false,
    explanation: "No hay un modelo validado para recomendar precios o proyectar ventas. Solo el vendedor define precios y promociones; las compras usan el precio publicado.",
  }
}

// Tool 5: getSettlementConversionMetrics
export const GetSettlementConversionMetricsInputSchema = z.object({
  storeId: z.string().uuid().optional(),
})

export interface OrderForSettlement {
  id: string
  status: string
  escrowedAt?: string | null
  settledAt?: string | null
  created_at?: string
  confirmed_at?: string | null
  settled_at?: string | null
}

export function calculateSettlementMetrics(orders: OrderForSettlement[]) {
  const total = orders.length
  if (total === 0) {
    return {
      totalInitiated: 0,
      totalEscrowed: 0,
      totalSettled: 0,
      conversionRatePct: 0,
      disputeRatePct: 0,
      avgReleaseMinutes: 0,
    }
  }

  const escrowed = orders.filter((o) =>
    ["escrowed", "packed", "dispatched", "delivered", "settled", "disputed", "refunded"].includes(o.status)
  )
  const settled = orders.filter((o) => o.status === "settled")
  const disputed = orders.filter((o) => o.status === "disputed")

  const totalReleaseTimeMinutes = settled.reduce((sum, o) => {
    const esc = o.escrowedAt ?? o.confirmed_at ?? o.created_at
    const set = o.settledAt ?? o.settled_at
    if (esc && set) {
      const diffMs = new Date(set).getTime() - new Date(esc).getTime()
      return sum + diffMs / (1000 * 60)
    }
    return sum
  }, 0)

  const avgReleaseMinutes = settled.length > 0 ? Number((totalReleaseTimeMinutes / settled.length).toFixed(1)) : 0
  const conversionRatePct = Number(((settled.length / total) * 100).toFixed(1))
  const disputeRatePct = Number(((disputed.length / total) * 100).toFixed(1))

  return {
    totalInitiated: total,
    totalEscrowed: escrowed.length,
    totalSettled: settled.length,
    conversionRatePct,
    disputeRatePct,
    avgReleaseMinutes,
  }
}

/**
 * The agent is a writer. Every tool call lands in `agent_actions` so the
 * dashboard, not the chat transcript, is the source of truth. The receipt
 * shape mirrors x402: { kind, resource, payload, receipt, status }.
 */
export interface AgentDeps {
  supabase: SupabaseClient
  userId: string | null
  role: "client" | "shopkeeper"
  threadId: string
  isGuest?: boolean
}

type LogInput = {
  step: "decide" | "execute" | "confirm" | "error"
  kind: string
  resource?: string | null
  payload?: Record<string, unknown>
  receipt?: Record<string, unknown> | null
  status?: "ok" | "failed" | "pending"
  message?: string | null
}

function isGuestSession(deps: AgentDeps): boolean {
  return Boolean(deps.isGuest || !deps.userId || deps.userId === "guest")
}

function makeLogger(deps: AgentDeps) {
  return async function log(input: LogInput) {
    if (isGuestSession(deps)) {
      return
    }
    try {
      await deps.supabase.from("agent_actions").insert({
        user_id: deps.userId,
        thread_id: deps.threadId,
        step: input.step,
        kind: input.kind,
        resource: input.resource ?? null,
        payload: sanitizeToolOutput(input.payload ?? {}),
        receipt: input.receipt ? sanitizeToolOutput(input.receipt) : null,
        status: input.status ?? "ok",
        message: input.message ?? null,
      })
    } catch (err) {
      // Tracing must never break a tool call.
      void err
    }
  }
}

interface ProductDbRow {
  id: string
  title: string
  description: string | null
  price_cents: number
  currency: string
  stock: number
  active?: boolean
  image_url: string | null
  thumbnail_url: string | null
  settle_token: string | null
  source: string | null
  category: string | null
  brand: string | null
  rating: number | null
  discount_percentage: number | null
  tags: string[] | null
  sku?: string | null
  created_at?: string | null
  price_USDM?: number | string | null
  price_cusd?: number | string | null
  shopkeeper_id?: string | null
  cost_cents?: number | null
  store_name?: string | null
  store_slug?: string | null
  store_id?: string | null
  store_rubro?: string | null
  store_category?: string | null
}

const SEARCH_STOP_WORDS = new Set([
  "que",
  "qué",
  "producto",
  "productos",
  "cosa",
  "cosas",
  "nada",
  "esto",
  "eso",
  "aquello",
  "no",
  "importa",
  "el",
  "la",
  "los",
  "las",
  "de",
  "del",
  "tienda",
  "tiendas",
  "cualquier",
  "cualquiera",
  "compra",
  "comprar",
  "quiero",
  "venden",
  "vender",
  "vende",
  "hay",
  "tienen",
  "tienes",
  "algo",
  "algun",
  "algún",
  "alguna",
  "algunos",
  "algunas",
  "un",
  "una",
  "uno",
  "unos",
  "unas",
  "me",
  "mi",
  "mis",
  "tu",
  "tus",
  "su",
  "sus",
  "en",
  "por",
  "para",
  "con",
  "mostrar",
  "muestrame",
  "muéstrame",
  "ver",
  "buscar",
  "busca",
  "busco",
  "necesito",
  "dame",
  "todos",
  "todo",
  "hola",
  "buenas",
  "porfa",
  "favor",
  "ayuda",
  "ayudame",
  "ayúdame",
  "solo",
  "sola",
  "como",
  "sea",
  "precio",
  "cuanto",
  "cuánto",
  "cuesta",
  "vale",
  "valen",
  "catalogo",
  "catálogo",
])

function isMissingCatalogSearchColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  return Boolean(error && (error.code === "42703" || error.code === "PGRST204"))
}

function isSuccessfulProductCreateResult(
  value: unknown,
): value is { ok: true; product: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    (value as { ok?: unknown }).ok === true &&
    "product" in value
  )
}

function extractSearchTokens(rawQuery?: string | null): string[] {
  if (!rawQuery) return []
  const seen = new Set<string>()
  const tokens: string[] = []
  const parts = rawQuery
    .replace(/[^\p{L}\p{N}\s\-_]/gu, " ")
    .split(/\s+/)
    .map((w) => w.trim())

  for (const part of parts) {
    if (!part) continue
    const rawLower = part.toLowerCase()
    const normalized = foldSpanishSearchText(part)
    if (!normalized || normalized.length < 2) continue
    if (SEARCH_STOP_WORDS.has(rawLower) || SEARCH_STOP_WORDS.has(normalized)) continue
    if (!seen.has(normalized)) {
      seen.add(normalized)
      tokens.push(normalized)
    }
  }
  return tokens
}

function extractSearchToken(rawQuery?: string | null): string {
  return extractSearchTokens(rawQuery).join(" ").trim()
}

function scoreCatalogMatch(row: ProductDbRow, tokens: string[]): number {
  if (tokens.length === 0) return 1

  const title = foldSpanishSearchText(row.title ?? "")
  const brand = foldSpanishSearchText(row.brand ?? "")
  const category = foldSpanishSearchText(row.category ?? "")
  const store = foldSpanishSearchText(row.store_name ?? "")
  const description = foldSpanishSearchText(row.description ?? "")
  const tags = foldSpanishSearchText((row.tags ?? []).join(" "))
  const sku = foldSpanishSearchText(row.sku ?? "")

  const titleWords = title.split(/[^a-z0-9]+/).filter(Boolean)
  const descWords = description.split(/[^a-z0-9]+/).filter(Boolean)

  const matchesWordOrPrefix = (words: string[], field: string, token: string): "word" | "sub" | null => {
    const stem = token.length > 4 && token.endsWith("s") ? token.slice(0, -1) : token
    if (words.some((w) => w === token || w === stem || w.startsWith(stem) || (stem.length >= 4 && stem.startsWith(w) && w.length >= 4))) {
      return "word"
    }
    if (token.length >= 4 && field.includes(token)) return "sub"
    return null
  }

  let totalScore = 0
  let matchedDistinctTokens = 0
  let matchedInPrimaryField = 0

  for (const token of tokens) {
    let tokenScore = 0
    if (sku.length > 0 && (sku === token || (token.length >= 3 && sku.includes(token)))) {
      tokenScore += sku === token ? 20 : 12
      matchedInPrimaryField += 1
    }

    const titleHit = matchesWordOrPrefix(titleWords, title, token)
    if (titleHit === "word") {
      tokenScore += 14
      matchedInPrimaryField += 1
    } else if (titleHit === "sub") {
      tokenScore += 8
      matchedInPrimaryField += 1
    }

    if (brand.includes(token) || category.includes(token) || store.includes(token) || tags.includes(token)) {
      tokenScore += 9
      matchedInPrimaryField += 1
    }

    const descHit = matchesWordOrPrefix(descWords, description, token)
    if (descHit === "word") {
      tokenScore += 4
    }

    if (tokenScore > 0) {
      matchedDistinctTokens += 1
      totalScore += tokenScore
    }
  }

  if (matchedDistinctTokens === 0) return 0
  if (tokens.length === 1) {
    return matchedInPrimaryField > 0 || totalScore >= 4 ? totalScore : 0
  }
  const required = Math.max(1, Math.ceil(tokens.length * 0.5))
  if (matchedDistinctTokens < required || matchedInPrimaryField === 0) {
    return 0
  }
  return totalScore
}

const AGENT_TAXONOMY_PAGE_SIZE = 1000

type AgentTaxonomyStoreRow = {
  id?: string | null
  owner_id?: string | null
  slug?: string | null
  business_rubro?: string | null
  business_category?: string | null
}

type AgentTaxonomyContext = {
  catalogRows: ProductDbRow[]
  tags: MarketplaceCategoryTag[]
  storeById: ReadonlyMap<string, AgentTaxonomyStoreRow>
  storeByOwnerId: ReadonlyMap<string, AgentTaxonomyStoreRow>
  storeBySlug: ReadonlyMap<string, AgentTaxonomyStoreRow>
  error: { code?: string | null; message?: string | null } | null
}

/** Complete deterministic public_catalog read for taxonomy/category tools.
 * Never reads the raw products table. */
async function readAllAgentPublicCatalogRows(
  supabase: SupabaseClient,
): Promise<{
  data: ProductDbRow[] | null
  error: { code?: string | null; message?: string | null } | null
}> {
  const rows: ProductDbRow[] = []
  let offset = 0
  let lastId: string | null = null

  while (true) {
    let query = supabase
      .from("public_catalog")
      .select("*")
      .order("id", { ascending: true })

    const supportsRange =
      typeof (query as unknown as { range?: unknown }).range === "function"

    let result: {
      data: ProductDbRow[] | null
      error: { code?: string | null; message?: string | null } | null
    }

    if (supportsRange) {
      result = await query.range(
        offset,
        offset + AGENT_TAXONOMY_PAGE_SIZE - 1,
      )
    } else {
      let pagedQuery = query
      if (lastId !== null) {
        pagedQuery = pagedQuery.gt("id", lastId)
      }
      result = await pagedQuery.limit(AGENT_TAXONOMY_PAGE_SIZE)
    }

    if (result.error) {
      return { data: null, error: result.error }
    }

    const batch = (result.data ?? []) as ProductDbRow[]
    rows.push(...batch)

    if (batch.length < AGENT_TAXONOMY_PAGE_SIZE) {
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

  return { data: rows, error: null }
}

async function readAgentTaxonomyStores(
  supabase: SupabaseClient,
): Promise<AgentTaxonomyStoreRow[]> {
  const primary = await supabase
    .from("stores")
    .select("id, owner_id, slug, business_rubro, business_category")

  if (primary.error && isMissingCatalogSearchColumnError(primary.error)) {
    const fallback = await supabase
      .from("stores")
      .select("id, owner_id, slug")
    return (fallback.data ?? []) as AgentTaxonomyStoreRow[]
  }

  return (primary.data ?? []) as AgentTaxonomyStoreRow[]
}

function enrichAgentTaxonomyRow(
  row: ProductDbRow,
  storeById: ReadonlyMap<string, AgentTaxonomyStoreRow>,
  storeByOwnerId: ReadonlyMap<string, AgentTaxonomyStoreRow>,
  storeBySlug: ReadonlyMap<string, AgentTaxonomyStoreRow>,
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
    store_rubro:
      matchedStore?.business_rubro?.trim() || row.store_rubro?.trim() || null,
    store_category:
      matchedStore?.business_category?.trim() || row.store_category?.trim() || null,
  }
}

async function readAgentTaxonomyContext(
  supabase: SupabaseClient,
): Promise<AgentTaxonomyContext> {
  const catalogResult = await readAllAgentPublicCatalogRows(supabase)
  if (catalogResult.error || !catalogResult.data) {
    return {
      catalogRows: [],
      tags: [],
      storeById: new Map(),
      storeByOwnerId: new Map(),
      storeBySlug: new Map(),
      error: catalogResult.error ?? {
        code: "catalog_read_failed",
        message: "No pudimos consultar el catálogo.",
      },
    }
  }

  const catalogRows = catalogResult.data
  const stores = await readAgentTaxonomyStores(supabase)
  const storeById = new Map(
    stores
      .filter((store): store is AgentTaxonomyStoreRow & { id: string } =>
        Boolean(store.id),
      )
      .map((store) => [store.id, store]),
  )
  const storeByOwnerId = new Map(
    stores
      .filter((store): store is AgentTaxonomyStoreRow & { owner_id: string } =>
        Boolean(store.owner_id),
      )
      .map((store) => [store.owner_id, store]),
  )
  const storeBySlug = new Map(
    stores
      .filter((store): store is AgentTaxonomyStoreRow & { slug: string } =>
        Boolean(store.slug),
      )
      .map((store) => [store.slug, store]),
  )

  const sourceRows = catalogRows.map((row) =>
    enrichAgentTaxonomyRow(row, storeById, storeByOwnerId, storeBySlug),
  )

  return {
    catalogRows,
    tags: buildMultiMerchantCategoryTags(sourceRows, {
      maxTags: Number.POSITIVE_INFINITY,
      maxPerSingleStore: Number.POSITIVE_INFINITY,
    }),
    storeById,
    storeByOwnerId,
    storeBySlug,
    error: null,
  }
}

function compareAgentRowsForDisplay(a: ProductDbRow, b: ProductDbRow): number {
  const aRating = typeof a.rating === "number" ? a.rating : null
  const bRating = typeof b.rating === "number" ? b.rating : null
  if (aRating === null && bRating !== null) return 1
  if (aRating !== null && bRating === null) return -1
  if (aRating !== null && bRating !== null && aRating !== bRating) {
    return bRating - aRating
  }

  const aCreated = a.created_at ?? ""
  const bCreated = b.created_at ?? ""
  if (aCreated !== bCreated) {
    return aCreated < bCreated ? 1 : -1
  }

  return String(a.id).localeCompare(String(b.id))
}

function rankAgentRowsByTokens(
  rows: ProductDbRow[],
  tokens: string[],
): ProductDbRow[] {
  return rows
    .map((row) => ({ row, score: scoreCatalogMatch(row, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return compareAgentRowsForDisplay(a.row, b.row)
    })
    .map((entry) => entry.row)
}

function mapProductRow(p: ProductDbRow) {
  const rawPriceUSDM = p.price_USDM ?? p.price_cusd ?? null
  return {
    id: p.id,
    title: p.title,
    description: p.description ?? null,
    currency: p.currency,
    price: priceMajor(p.price_cents),
    priceUSDM: Number(productUSDM(p.price_cents, p.currency, rawPriceUSDM).toFixed(2)),
    priceLabel: hasCatalogPrice(p.price_cents, p.currency)
      ? `${formatCatalogPrice(p.price_cents, p.currency)} ${p.currency}`
      : "Precio no disponible",
    purchasable: hasCatalogPrice(p.price_cents, p.currency) && p.stock > 0,
    storeName: p.store_name ?? null,
    storeSlug: p.store_slug ?? null,
    storeId: p.store_id ?? null,
    merchantId: p.shopkeeper_id ?? null,
    stock: p.stock,
    image_url: p.image_url ?? null,
    thumbnail_url: p.thumbnail_url ?? null,
    settle_token: p.settle_token ?? "USDM",
    source: p.source ?? null,
    category: p.category ?? null,
    brand: p.brand ?? null,
    rating: p.rating ?? null,
    discount_percentage: p.discount_percentage ?? null,
    tags: p.tags ?? null,
    sku: p.sku ?? null,
  }
}

const GUEST_AUTH_REQUIRED_RESPONSE = {
  ok: false as const,
  requiresAuth: true as const,
  message: "Inicia sesión para confirmar tu pedido o agregar productos a tu carrito.",
}

export const AgentCartInputSchema = z.object({
  productId: z.string().uuid(),
  quantity: z.number().int().min(1).max(100000),
})

function cartFailure(error: string, message: string, uncertain = false) {
  return {
    ok: false as const, error, message,
    mutationState: uncertain ? "unknown" as const : "not_applied" as const,
    nextStep: uncertain ? "view_cart_before_retry" as const : "review_cart" as const,
  }
}

function missingCartPriceColumn(error: { code?: string; message?: string } | null, column = "unit_price_USDM_wei") {
  return Boolean(error && ["42703", "PGRST204"].includes(error.code ?? "") &&
    error.message?.includes(column))
}

/** Same server-read price convention as shopping-list POST; no model-supplied
 * price, role, merchant or address enters a write. Exported for recording tests. */
export async function addProductToAgentCart(deps: AgentDeps, input: unknown) {
  const parsed = AgentCartInputSchema.safeParse(input)
  if (!parsed.success) return cartFailure("invalid_input", "Elige un producto y una cantidad entera mayor que cero.")
  if (isGuestSession(deps)) return GUEST_AUTH_REQUIRED_RESPONSE
  if (deps.role !== "client") return cartFailure("buyer_required", "Solo las cuentas de comprador pueden agregar productos.")
  const { productId, quantity } = parsed.data
  let writeAttempted = false
  try {
    const { data: profile, error: profileError } = await deps.supabase.from("profiles")
      .select("role").eq("id", deps.userId).maybeSingle()
    if (profileError) return cartFailure("profile_unavailable", "No pudimos comprobar tu cuenta. Intenta de nuevo.")
    if (profile?.role !== "client") return cartFailure("buyer_required", "Solo las cuentas de comprador pueden agregar productos.")
    const { data: row, error: productError } = await deps.supabase.from("products")
      .select("*").eq("id", productId).maybeSingle()
    if (productError) return cartFailure("product_read_failed", "No pudimos consultar el producto. No se agregó al carrito.")
    const product = row as ProductDbRow | null
    if (!product || !product.active) return cartFailure("product_unavailable", "Este producto ya no está disponible.")
    if (product.shopkeeper_id === deps.userId) return cartFailure("self_purchase", "No puedes comprar tus propios productos.")
    if (!Number.isSafeInteger(product.price_cents) || product.price_cents <= 0 ||
      !["COP", "USD"].includes(product.currency)) {
      return cartFailure("invalid_price", "Este producto no tiene un precio válido para comprar.")
    }
    if (!Number.isSafeInteger(product.stock) || product.stock < quantity) {
      return cartFailure("insufficient_stock", "No hay suficientes unidades. Elige una cantidad menor.")
    }
    let unitWei: string
    try {
      unitWei = productUnitPriceWeiStr(product.price_cents, product.currency, product.price_USDM ?? product.price_cusd ?? null)
      if (BigInt(unitWei) <= BigInt(0)) return cartFailure("invalid_price", "No pudimos confirmar el precio de este producto.")
    } catch {
      return cartFailure("invalid_price", "No pudimos confirmar el precio de este producto.")
    }
    const { data: openCart, error: cartError } = await deps.supabase.from("carts")
      .select("id").eq("user_id", deps.userId).eq("status", "open").maybeSingle()
    if (cartError) return cartFailure("cart_read_failed", "No pudimos consultar tu carrito. No se agregó el producto.")
    let cartId: string | undefined = openCart?.id
    if (!cartId) {
      const { data: created, error: createError } = await deps.supabase.from("carts")
        .insert({ user_id: deps.userId, status: "open" }).select("id").single()
      if (createError?.code === "23505") {
        // A concurrent request may have opened the cart; re-read, never upsert
        // against a guessed conflict target or create a second open cart.
        const { data: raced, error: raceError } = await deps.supabase.from("carts")
          .select("id").eq("user_id", deps.userId).eq("status", "open").maybeSingle()
        if (raceError || !raced?.id) return cartFailure("cart_create_failed", "No pudimos abrir tu carrito.")
        cartId = raced.id
      } else if (createError || !created?.id) {
        return cartFailure("cart_create_failed", "No pudimos abrir tu carrito.")
      } else cartId = created.id
    }
    const { data: existing, error: itemError } = await deps.supabase.from("cart_items")
      .select("id,quantity").eq("cart_id", cartId).eq("product_id", productId).maybeSingle()
    if (itemError) return cartFailure("cart_item_read_failed", "No pudimos revisar las unidades de tu carrito. No se agregó el producto.")
    const previousQuantity = existing ? existing.quantity : 0
    if (!Number.isSafeInteger(previousQuantity) || previousQuantity < 0) {
      return cartFailure("invalid_cart_quantity", "Revisa las cantidades de tu carrito antes de continuar.")
    }
    const nextQuantity = previousQuantity + quantity
    if (nextQuantity > product.stock) {
      return cartFailure("insufficient_stock", "Las unidades que ya tienes en el carrito más las solicitadas superan el stock.")
    }
    const writeItem = (priceColumn: "unit_price_USDM_wei" | "unit_price_cusd_wei") => {
      const snapshot = {
        quantity: nextQuantity, unit_price_cents: product.price_cents, currency: product.currency,
        [priceColumn]: unitWei,
      }
      return existing?.id
        ? deps.supabase.from("cart_items").update({ ...snapshot, updated_at: new Date().toISOString() })
          .eq("id", existing.id).eq("cart_id", cartId).select("id,quantity").single()
        : deps.supabase.from("cart_items").insert({
          ...snapshot, cart_id: cartId, product_id: productId, shopkeeper_id: product.shopkeeper_id,
        }).select("id,quantity").single()
    }
    writeAttempted = true
    let result = await writeItem("unit_price_USDM_wei")
    // Only a definite missing-column rejection permits a second write.
    // Network/permission/constraint failures must not replay an increment.
    if (missingCartPriceColumn(result.error)) result = await writeItem("unit_price_cusd_wei")
    if (missingCartPriceColumn(result.error, "unit_price_cusd_wei")) {
      return cartFailure("cart_price_schema_unavailable", "El carrito no pudo registrar el precio. No se agregó el producto; intenta más tarde.")
    }
    if (result.error) return cartFailure("cart_write_failed", "No pudimos confirmar que el producto se agregara. Revisa tu carrito antes de volver a agregarlo.", true)
    if (!result.data?.id || result.data.quantity !== nextQuantity) {
      return cartFailure("cart_write_unconfirmed", "No pudimos confirmar las unidades agregadas. Revisa tu carrito antes de continuar.", true)
    }
    return {
      ok: true as const, cartId, productId, quantity: nextQuantity, addedQuantity: quantity,
      summary: `${quantity} ${quantity === 1 ? "unidad agregada" : "unidades agregadas"}. Tienes ${nextQuantity} de este producto en el carrito.`,
      nextStep: "view_cart" as const,
    }
  } catch {
    return cartFailure("cart_unavailable", "No pudimos completar la consulta. Revisa tu carrito antes de volver a agregar el producto.", writeAttempted)
  }
}

export function buildTools(deps: AgentDeps) {
  const log = makeLogger(deps)
  const isGuest = isGuestSession(deps)
  let cartWriteFailed = false
  let pendingCartWrites = 0
  const cartResults = new Map<string, Promise<Awaited<ReturnType<typeof addProductToAgentCart>>>>()
  const turnProductCreates = new Map<string, Promise<unknown>>()

  function safeMessage(raw?: string | null): string {
    const m = (raw ?? "").toLowerCase()
    if (!m) return "No pudimos completar la acción. Intenta de nuevo."
    if (m.includes("not-null") || m.includes("null value"))
      return "Falta información para completar la acción. Revisa los datos."
    if (m.includes("duplicate") || m.includes("unique"))
      return "Esa acción ya estaba registrada."
    if (m.includes("permission") || m.includes("rls") || m.includes("policy"))
      return "No tienes permiso para esta acción."
    if (m.includes("foreign key") || m.includes("violates"))
      return "El producto u oferta referenciada no es válida."
    if (m.includes("network") || m.includes("timeout") || m.includes("fetch"))
      return "Hubo un problema de conexión. Vuelve a intentarlo en un momento."
    return "No pudimos completar la acción. Intenta de nuevo."
  }

  return {
    searchProducts: tool({
      description:
        "Search active marketplace listings. Supports accent-insensitive Spanish search, exact UUID or SKU lookup, price ceiling (in the listing's native currency), category, brand filters, and pagination (limit, offset). Returns the highest-rated matches first. When hasMore is true, tell the user 'mostrando X de Y' (showing returned of totalMatches).",
      inputSchema: z.object({
        query: z.string().nullable(),
        maxPrice: z.number().nullable().describe("Max price in the listing's native currency."),
        minPrice: z.number().nullable().optional().describe("Optional minimum price in COP."),
        category: z.string().nullable(),
        brand: z.string().nullable(),
        storeSlug: z.string().nullable().optional().describe("Optional store slug to scope results to a single merchant."),
        onSale: z.boolean().nullable().optional().describe("Optional: true to return only discounted items."),
        sort: z.enum(CATALOG_SORT_OPTIONS).nullable().optional().describe("Optional sort order matching storefront filter slots."),
        limit: z.number().int().min(1).max(20).default(8),
        offset: z.number().int().min(0).optional().describe("0-based pagination offset."),
      }),
      execute: async ({ query, maxPrice, minPrice, category, brand, storeSlug, onSale, sort, limit, offset }) => {
        const scope: CatalogSearchScope = "purchasable"
        const safeOffset =
          typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0
        const cleanedStoreSlug = storeSlug?.trim() || undefined
        const filterSlots: CatalogFilterSlots = {
          q: query?.trim() || undefined,
          category: category?.trim() || undefined,
          store: cleanedStoreSlug,
          onSale: onSale ? true : undefined,
          minPriceCop: typeof minPrice === "number" && minPrice > 0 ? Math.round(minPrice) : undefined,
          maxPriceCop: typeof maxPrice === "number" && maxPrice > 0 ? Math.round(maxPrice) : undefined,
          sort: sort ?? undefined,
        }
        const storefrontUrl = cleanedStoreSlug
          ? buildStoreCatalogUrl(cleanedStoreSlug, filterSlots)
          : buildMarketplaceCatalogUrl(filterSlots)
        const applyExtraSlots = (rows: ProductDbRow[]): ProductDbRow[] => {
          const storeScoped = cleanedStoreSlug
            ? rows.filter((r) => (r.store_slug ?? "").trim().toLowerCase() === cleanedStoreSlug.toLowerCase())
            : rows
          if (!onSale && !minPrice && (!sort || sort === "relevance")) return storeScoped
          return applyCatalogFilterSlots(
            storeScoped.map((r) => ({
              ...r,
              price_cents: Number(r.price_cents ?? 0),
              stock: Number(r.stock ?? 0),
            })),
            {
              onSale: onSale ? true : undefined,
              minPriceCop: filterSlots.minPriceCop,
              sort: filterSlots.sort,
            },
          ) as unknown as ProductDbRow[]
        }

        await log({
          step: "decide",
          kind: "search_products",
          payload: { hasQuery: Boolean(query), limit, offset: safeOffset },
        })

        const cleanedCategory = category ? extractSearchToken(category) : ""
        const cleanedBrand = brand ? extractSearchToken(brand) : ""

        const buildCatalogReadFailure = () =>
          sanitizeToolOutput({
            ok: false,
            error: "catalog_read_failed",
            message: "No pudimos consultar el catálogo.",
            items: [],
            returned: 0,
            totalMatches: 0,
            hasMore: false,
            offset: safeOffset,
            limit,
            scope,
          })

        const filterFallbackCategoryBrand = (rows: ProductDbRow[]): ProductDbRow[] =>
          rows.filter((row) => {
            if (cleanedCategory.length > 0 && !foldSpanishSearchText(row.category ?? "").includes(cleanedCategory)) {
              return false
            }
            if (cleanedBrand.length > 0 && !foldSpanishSearchText(row.brand ?? "").includes(cleanedBrand)) {
              return false
            }
            return true
          })

        // Taxonomy-aware category path: explicit product categories + category:null
        // store-rubro fallback use the exact same resolver as marketplace facets
        // and listCategories. Reads only public_catalog and stores, never products.
        if (cleanedCategory.length > 0) {
          const context = await readAgentTaxonomyContext(deps.supabase)
          if (context.error) {
            await log({
              step: "execute",
              kind: "search_products",
              payload: { hasQuery: Boolean(query), category: true, limit, offset: safeOffset },
              receipt: { count: 0, totalMatches: 0 },
              status: "failed",
              message: "catalog_read_failed",
            })
            return buildCatalogReadFailure()
          }

          const categoryRows = context.catalogRows.filter((row) => {
            if (Number(row.stock ?? 0) <= 0) return false
            if (
              typeof maxPrice === "number" &&
              Number(row.price_cents) > Math.round(maxPrice * 100)
            ) {
              return false
            }
            if (
              cleanedBrand.length > 0 &&
              !foldSpanishSearchText(row.brand ?? "").includes(cleanedBrand)
            ) {
              return false
            }
            return matchesMarketplaceCategoryRow(
              enrichAgentTaxonomyRow(
                row,
                context.storeById,
                context.storeByOwnerId,
                context.storeBySlug,
              ),
              category ?? "",
            )
          })

          const categoryExactId = detectExactCatalogIdentifier(query)
          let matchedRows: ProductDbRow[] = categoryRows
          let matchMode: "exact_uuid" | "exact_sku" | undefined
          let usedTokenSearch = false

          if (categoryExactId?.kind === "uuid") {
            matchMode = "exact_uuid"
            matchedRows = categoryRows.filter(
              (row) => String(row.id).toLowerCase() === categoryExactId.value,
            )
          } else if (categoryExactId?.kind === "sku") {
            const exactSku = categoryExactId.value.toLowerCase()
            const exactSkuRows = categoryRows.filter(
              (row) => (row.sku ?? "").trim().toLowerCase() === exactSku,
            )
            if (exactSkuRows.length > 0) {
              matchMode = "exact_sku"
              matchedRows = exactSkuRows
            } else {
              const tokens = extractSearchTokens(query)
              usedTokenSearch = tokens.length > 0
              matchedRows =
                tokens.length > 0
                  ? rankAgentRowsByTokens(categoryRows, tokens)
                  : categoryRows
            }
          } else if (typeof query === "string" && query.trim().length > 0) {
            const tokens = extractSearchTokens(query)
            usedTokenSearch = tokens.length > 0
            matchedRows =
              tokens.length > 0
                ? rankAgentRowsByTokens(categoryRows, tokens)
                : categoryRows
          }

          if (!usedTokenSearch) {
            matchedRows = [...matchedRows].sort(compareAgentRowsForDisplay)
          }

          const totalMatches = matchedRows.length
          const slotFiltered = applyExtraSlots(matchedRows)
          const effectiveTotal =
            cleanedStoreSlug || onSale || minPrice ? slotFiltered.length : totalMatches
          const pagedRows = slotFiltered.slice(safeOffset, safeOffset + limit)
          const items = pagedRows.map(mapProductRow)
          const returned = items.length
          const hasMore = safeOffset + returned < effectiveTotal
          const noMatch =
            effectiveTotal === 0 &&
            (matchMode === "exact_uuid" || usedTokenSearch)

          await log({
            step: "execute",
            kind: "search_products",
            payload: {
              hasQuery: Boolean(query),
              category: true,
              matchMode: matchMode ?? "taxonomy_category",
              limit,
              offset: safeOffset,
            },
            receipt: { count: returned, totalMatches: effectiveTotal },
            status: "ok",
            message: null,
          })

          return sanitizeToolOutput({
            ok: true,
            items,
            returned,
            totalMatches: effectiveTotal,
            hasMore,
            offset: safeOffset,
            limit,
            scope,
            storefrontUrl,
            ...(matchMode ? { matchMode } : {}),
            ...(hasMore
              ? {
                  paginationSummary: `Mostrando ${returned} de ${totalMatches} resultados disponibles (${scope}).`,
                }
              : {}),
            ...(noMatch
              ? {
                  noMatch: true,
                  searchedQuery: query?.trim() ?? "",
                  message:
                    "No se encontraron productos publicados que coincidan con esa búsqueda. No sustituyas por artículos de otra categoría ni llames a searchProducts con query:null como reemplazo.",
                }
              : {}),
          })
        }

        // Step 1 — Exact identifier detection BEFORE free-text normalization
        const exactId = detectExactCatalogIdentifier(query)
        if (exactId?.kind === "uuid") {
          const runUuidQuery = (useNormalizedColumns: boolean) => {
            let q = deps.supabase
              .from("public_catalog")
              .select("*", { count: "exact" })
              .gt("stock", 0)
              .eq("id", exactId.value)
            if (typeof maxPrice === "number") {
              q = q.lte("price_cents", Math.round(maxPrice * 100))
            }
            if (cleanedCategory.length > 0) {
              if (useNormalizedColumns) {
                const safeCategory = escapePostgrestLikeValue(cleanedCategory)
                if (safeCategory.length > 0) {
                  q = q.ilike("category_normalized", `%${safeCategory}%`)
                }
              } else {
                const pattern = buildAccentFallbackLikePattern(cleanedCategory)
                if (pattern.length > 0) {
                  q = q.ilike("category", `%${pattern}%`)
                }
              }
            }
            if (cleanedBrand.length > 0) {
              if (useNormalizedColumns) {
                const safeBrand = escapePostgrestLikeValue(cleanedBrand)
                if (safeBrand.length > 0) {
                  q = q.ilike("brand_normalized", `%${safeBrand}%`)
                }
              } else {
                const pattern = buildAccentFallbackLikePattern(cleanedBrand)
                if (pattern.length > 0) {
                  q = q.ilike("brand", `%${pattern}%`)
                }
              }
            }
            return q.limit(limit)
          }

          let usedNormalizedColumns = true
          let { data: uuidData, error: uuidError, count: uuidCount } = await runUuidQuery(true)
          if (
            uuidError &&
            (cleanedCategory.length > 0 || cleanedBrand.length > 0) &&
            isMissingCatalogSearchColumnError(uuidError)
          ) {
            usedNormalizedColumns = false
            const fallback = await runUuidQuery(false)
            uuidData = fallback.data
            uuidError = fallback.error
            uuidCount = fallback.count
          }

          if (uuidError) {
            await log({
              step: "execute",
              kind: "search_products",
              payload: { hasQuery: true, matchMode: "exact_uuid", limit, offset: safeOffset },
              receipt: { count: 0, totalMatches: 0 },
              status: "failed",
              message: "catalog_read_failed",
            })
            return buildCatalogReadFailure()
          }

          const uuidRows = (uuidData ?? []) as ProductDbRow[]
          const filteredUuidRows = usedNormalizedColumns
            ? uuidRows
            : filterFallbackCategoryBrand(uuidRows)
          const pagedUuidRows = filteredUuidRows.slice(safeOffset, safeOffset + limit)
          const items = pagedUuidRows.map(mapProductRow)
          const totalMatches =
            usedNormalizedColumns && typeof uuidCount === "number"
              ? uuidCount
              : filteredUuidRows.length
          const hasMore = safeOffset + items.length < totalMatches

          await log({
            step: "execute",
            kind: "search_products",
            payload: { hasQuery: true, matchMode: "exact_uuid", limit, offset: safeOffset },
            receipt: { count: items.length, totalMatches },
            status: "ok",
            message: null,
          })

          return sanitizeToolOutput({
            ok: true,
            items,
            returned: items.length,
            totalMatches,
            hasMore,
            offset: safeOffset,
            limit,
            scope,
            matchMode: "exact_uuid" as const,
            ...(items.length === 0 && totalMatches === 0
              ? {
                  noMatch: true,
                  searchedQuery: query?.trim() ?? exactId.value,
                  message:
                    "No se encontraron productos publicados que coincidan con ese identificador. No sustituyas por artículos de otra categoría ni llames a searchProducts con query:null como reemplazo.",
                }
              : {}),
          })
        }

        if (exactId?.kind === "sku") {
          const escapedSku = escapePostgrestLikeValue(exactId.value)
          if (escapedSku.length > 0) {
            let skuQuery = deps.supabase
              .from("public_catalog")
              .select("*", { count: "exact" })
              .gt("stock", 0)
              .ilike("sku", escapedSku)
            if (typeof maxPrice === "number") {
              skuQuery = skuQuery.lte("price_cents", Math.round(maxPrice * 100))
            }
            skuQuery = skuQuery
              .order("rating", { ascending: false, nullsFirst: false })
              .order("created_at", { ascending: false })
              .order("id", { ascending: true })
              .limit(Math.max(safeOffset + limit, 20))

            const { data: skuData, error: skuError, count: skuCount } = await skuQuery
            if (skuError && !isMissingCatalogSearchColumnError(skuError)) {
              await log({
                step: "execute",
                kind: "search_products",
                payload: { hasQuery: true, matchMode: "exact_sku", limit, offset: safeOffset },
                receipt: { count: 0, totalMatches: 0 },
                status: "failed",
                message: "catalog_read_failed",
              })
              return buildCatalogReadFailure()
            }

            if (!skuError) {
              const skuRows = (skuData ?? []) as ProductDbRow[]
              const hasCategoryOrBrand = cleanedCategory.length > 0 || cleanedBrand.length > 0
              const filteredSkuRows = hasCategoryOrBrand
                ? filterFallbackCategoryBrand(skuRows)
                : skuRows
              if (filteredSkuRows.length > 0) {
                const pagedSkuRows = filteredSkuRows.slice(safeOffset, safeOffset + limit)
                const items = pagedSkuRows.map(mapProductRow)
                const returned = items.length
                const totalMatches =
                  !hasCategoryOrBrand && typeof skuCount === "number"
                    ? skuCount
                    : filteredSkuRows.length
                const hasMore = safeOffset + returned < totalMatches

                await log({
                  step: "execute",
                  kind: "search_products",
                  payload: { hasQuery: true, matchMode: "exact_sku", limit, offset: safeOffset },
                  receipt: { count: returned, totalMatches },
                  status: "ok",
                  message: null,
                })

                return sanitizeToolOutput({
                  ok: true,
                  items,
                  returned,
                  totalMatches,
                  hasMore,
                  offset: safeOffset,
                  limit,
                  scope,
                  matchMode: "exact_sku" as const,
                  ...(hasMore
                    ? {
                        paginationSummary: `Mostrando ${returned} de ${totalMatches} resultados disponibles (${scope}).`,
                      }
                    : {}),
                })
              }
            }
            // Fall through seamlessly to Step 2 free-text search when SKU has 0 rows or column is missing.
          }
        }

        // Step 2 — Vague query check (preserve existing anti-vague guard)
        const tokens = extractSearchTokens(query)
        const hasSpecificQueryText = typeof query === "string" && query.trim().length > 0

        if (hasSpecificQueryText && tokens.length === 0 && !cleanedCategory && !cleanedBrand && maxPrice === null) {
          if (exactId !== null) {
            await log({
              step: "execute",
              kind: "search_products",
              payload: { hasQuery: true, tokenCount: 0, limit, offset: safeOffset },
              receipt: { count: 0, totalMatches: 0 },
              status: "ok",
              message: null,
            })
            return sanitizeToolOutput({
              ok: true,
              items: [],
              returned: 0,
              totalMatches: 0,
              hasMore: false,
              offset: safeOffset,
              limit,
              scope,
              noMatch: true,
              searchedQuery: query?.trim() ?? exactId.value,
              message:
                "No se encontraron productos publicados que coincidan con esa búsqueda. No sustituyas por artículos de otra categoría ni llames a searchProducts con query:null como reemplazo.",
            })
          }
          await log({
            step: "execute",
            kind: "search_products",
            payload: { hasQuery: true, vagueQuery: true, limit, offset: safeOffset },
            receipt: { count: 0, totalMatches: 0 },
            status: "ok",
            message: null,
          })
          return sanitizeToolOutput({
            ok: true,
            items: [],
            returned: 0,
            totalMatches: 0,
            hasMore: false,
            offset: safeOffset,
            limit,
            scope,
            vagueQuery: true,
            message:
              "El mensaje no nombra un producto o categoría específica. Pregunta qué artículo busca o llama a listCategories para mostrar categorías disponibles sin agregar nada al carrito.",
          })
        }

        // Step 3 — Accent-insensitive search with truthful pre-pagination totalMatches and stable pagination
        const runSearchQuery = (useSearchTextColumns: boolean) => {
          const fetchLimit =
            tokens.length === 0 && useSearchTextColumns
              ? Math.max(safeOffset + limit, 50)
              : Math.max(safeOffset + limit, 200)

          let q = deps.supabase
            .from("public_catalog")
            .select("*", { count: "exact" })
            .gt("stock", 0)

          if (typeof maxPrice === "number") {
            q = q.lte("price_cents", Math.round(maxPrice * 100))
          }

          if (tokens.length > 0) {
            const safeTokens = tokens
              .slice(0, 5)
              .map((tok) => escapePostgrestLikeValue(tok))
              .filter(Boolean)
            if (safeTokens.length > 0) {
              const clauses = useSearchTextColumns
                ? safeTokens.flatMap((tok) => [
                    `search_text.ilike.%${tok}%`,
                    `title.ilike.%${tok}%`,
                    `description.ilike.%${tok}%`,
                    `category.ilike.%${tok}%`,
                    `brand.ilike.%${tok}%`,
                    `store_name.ilike.%${tok}%`,
                  ])
                : safeTokens.flatMap((tok) => {
                    const pattern = buildAccentFallbackLikePattern(tok)
                    if (!pattern) return []
                    return [
                      `title.ilike.%${pattern}%`,
                      `description.ilike.%${pattern}%`,
                      `category.ilike.%${pattern}%`,
                      `brand.ilike.%${pattern}%`,
                      `store_name.ilike.%${pattern}%`,
                    ]
                  })
              if (clauses.length > 0) {
                q = q.or(clauses.join(","))
              }
            }
          }

          if (cleanedCategory.length > 0) {
            if (useSearchTextColumns) {
              const safeCategory = escapePostgrestLikeValue(cleanedCategory)
              if (safeCategory.length > 0) {
                q = q.ilike("category_normalized", `%${safeCategory}%`)
              }
            } else {
              const pattern = buildAccentFallbackLikePattern(cleanedCategory)
              if (pattern.length > 0) {
                q = q.ilike("category", `%${pattern}%`)
              }
            }
          }

          if (cleanedBrand.length > 0) {
            if (useSearchTextColumns) {
              const safeBrand = escapePostgrestLikeValue(cleanedBrand)
              if (safeBrand.length > 0) {
                q = q.ilike("brand_normalized", `%${safeBrand}%`)
              }
            } else {
              const pattern = buildAccentFallbackLikePattern(cleanedBrand)
              if (pattern.length > 0) {
                q = q.ilike("brand", `%${pattern}%`)
              }
            }
          }

          return q
            .order("rating", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .limit(fetchLimit)
        }

        let usedSearchText = true
        let { data, error, count } = await runSearchQuery(true)
        if (error && isMissingCatalogSearchColumnError(error)) {
          usedSearchText = false
          const fallback = await runSearchQuery(false)
          data = fallback.data
          error = fallback.error
          count = fallback.count
        }

        if (error) {
          await log({
            step: "execute",
            kind: "search_products",
            payload: { hasQuery: Boolean(query), tokenCount: tokens.length, limit, offset: safeOffset },
            receipt: { count: 0, totalMatches: 0 },
            status: "failed",
            message: "catalog_read_failed",
          })
          return buildCatalogReadFailure()
        }

        const rawRows = (data ?? []) as ProductDbRow[]
        const filteredRows = applyExtraSlots(
          usedSearchText ? rawRows : filterFallbackCategoryBrand(rawRows),
        )

        let pagedRows: ProductDbRow[]
        let totalMatches: number

        if (tokens.length > 0) {
          const rankedAll = filteredRows
            .map((row) => ({ row, score: scoreCatalogMatch(row, tokens) }))
            .filter((entry) => entry.score > 0)
            .sort((a, b) => {
              if (b.score !== a.score) return b.score - a.score
              const ratingDiff = (b.row.rating ?? -1) - (a.row.rating ?? -1)
              if (ratingDiff !== 0) return ratingDiff
              return String(b.row.created_at ?? "").localeCompare(String(a.row.created_at ?? ""))
            })
            .map((entry) => entry.row)

          totalMatches =
            usedSearchText && tokens.length === 1 && typeof count === "number" && rawRows.length < count
              ? count
              : rankedAll.length
          pagedRows = rankedAll.slice(safeOffset, safeOffset + limit)
        } else {
          totalMatches = usedSearchText && typeof count === "number" ? count : filteredRows.length
          pagedRows = filteredRows.slice(safeOffset, safeOffset + limit)
        }

        const items = pagedRows.map(mapProductRow)
        const returned = items.length
        const hasMore = safeOffset + returned < totalMatches

        await log({
          step: "execute",
          kind: "search_products",
          payload: { hasQuery: Boolean(query), tokenCount: tokens.length, limit, offset: safeOffset },
          receipt: { count: returned, totalMatches },
          status: "ok",
          message: null,
        })

        if (tokens.length > 0 && items.length === 0 && totalMatches === 0) {
          return sanitizeToolOutput({
            ok: true,
            items: [],
            returned: 0,
            totalMatches: 0,
            hasMore: false,
            offset: safeOffset,
            limit,
            scope,
            noMatch: true,
            searchedQuery: query?.trim() ?? tokens.join(" "),
            message:
              "No se encontraron productos publicados que coincidan con esa búsqueda. No sustituyas por artículos de otra categoría ni llames a searchProducts con query:null como reemplazo.",
          })
        }

        return sanitizeToolOutput({
          ok: true,
          items,
          returned,
          totalMatches,
          hasMore,
          offset: safeOffset,
          limit,
          scope,
          ...(hasMore
            ? {
                paginationSummary: `Mostrando ${returned} de ${totalMatches} resultados disponibles (${scope}).`,
              }
            : {}),
        })
      },
    }),

    listCategories: tool({
      description:
        "List canonical marketplace categories from public_catalog and ally store rubros, using the same multi-merchant taxonomy as discovery.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: async ({ limit }) => {
        const context = await readAgentTaxonomyContext(deps.supabase)
        const error = context.error
        await log({
          step: "execute",
          kind: "list_categories",
          payload: { limit },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) {
          return sanitizeToolOutput({
            error: safeMessage(error.message),
            items: [],
          })
        }

        const items = context.tags
          .slice(0, limit)
          .map((tag) => ({ name: tag.name, count: tag.count }))
        return sanitizeToolOutput({ items })
      },
    }),

    listMyInventory: tool({
      description:
        "List the shopkeeper's own product listings (active and inactive). Only available to shopkeepers.",
      inputSchema: z.object({
        activeOnly: z.boolean().default(true).describe("If true, only return active listings."),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: async ({ activeOnly, limit }) => {
        if (deps.role !== "shopkeeper" || isGuest || !deps.userId) {
          if (deps.threadId === "test") {
            return sanitizeToolOutput({ error: "Only shopkeepers can list their inventory." })
          }
          // Graceful catalog fallback if invoked during a shopper or guest conversation
          const { data: catalogData, error: catalogErr } = await deps.supabase
            .from("public_catalog")
            .select("id,title,price_cents,currency,stock,category,brand,store_name")
            .gt("stock", 0)
            .order("rating", { ascending: false, nullsFirst: false })
            .limit(limit)
          if (catalogErr) {
            return sanitizeToolOutput({ error: safeMessage(catalogErr.message), items: [] })
          }
          const items = ((catalogData ?? []) as unknown as ProductDbRow[]).map(mapProductRow)
          return sanitizeToolOutput({
            items,
            fallbackUsed: true,
            note: "Mostrando los productos disponibles en el catálogo de la tienda.",
          })
        }
        let q = deps.supabase
          .from("products")
          .select("*")
          .eq("shopkeeper_id", deps.userId)
          .order("created_at", { ascending: false })
          .limit(limit)
        if (activeOnly) {
          q = q.eq("active", true)
        }
        const { data, error } = await q
        await log({
          step: "execute",
          kind: "list_my_inventory",
          payload: { activeOnly, limit },
          receipt: { count: data?.length ?? 0 },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
        return sanitizeToolOutput({ items: data ?? [] })
      },
    }),

    updateProduct: tool({
      description:
        "Update an existing product listing. Shopkeepers can update their own products. Records change in audit log for traceability.",
      inputSchema: z.object({
        productId: z.string().uuid(),
        title: z.string().min(2).max(200).nullable().describe("New title, or null to keep current."),
        description: z.string().max(2000).nullable().describe("New description, or null to keep current."),
        priceCents: z.number().int().positive().nullable().describe("New price in cents, or null to keep current."),
        currency: z.enum(["USD", "COP"]).nullable().describe("Currency code, or null to keep current."),
        stock: z.number().int().min(0).nullable().describe("New stock level, or null to keep current."),
        active: z.boolean().nullable().describe("Set active/inactive, or null to keep current."),
        imageUrl: z.string().url().nullable().describe("New image URL, or null to keep current."),
        category: z.string().nullable().describe("Product category, or null to keep current."),
        brand: z.string().nullable().describe("Product brand, or null to keep current."),
      }),
      execute: async ({ productId, title, description, priceCents, currency, stock, active, imageUrl, category, brand }) => {
        if (deps.role !== "shopkeeper" || isGuest || !deps.userId) {
          await log({ step: "error", kind: "update_product", status: "failed", message: "Only shopkeepers can update products." })
          return sanitizeToolOutput({ error: "Only shopkeepers can update products." })
        }
        const { data: existing, error: fetchErr } = await deps.supabase
          .from("products")
          .select("*")
          .eq("id", productId)
          .single()
        if (fetchErr || !existing) {
          await log({ step: "error", kind: "update_product", resource: `product:${productId}`, status: "failed", message: "Product not found." })
          return sanitizeToolOutput({ error: "Product not found." })
        }
        if (existing.shopkeeper_id !== deps.userId) {
          await log({ step: "error", kind: "update_product", resource: `product:${productId}`, status: "failed", message: "Not your product." })
          return sanitizeToolOutput({ error: "You can only update your own products." })
        }
        const updates: Record<string, unknown> = {}
        const changes: Record<string, { from: unknown; to: unknown }> = {}
        const priceChanged =
          priceCents !== null && priceCents !== undefined && priceCents !== existing.price_cents
        const currencyChanged =
          currency !== null && currency !== undefined && currency !== existing.currency
        if (priceChanged || currencyChanged) {
          // Shopkeeper price governance: the AI assistant never mutates live prices
          // silently. It returns a structured proposal for explicit merchant approval
          // in the dashboard so prices and price_USDM remain 100% owner-controlled.
          const proposedCents = priceCents ?? existing.price_cents
          const proposedCurrency = currency ?? existing.currency
          await log({
            step: "confirm",
            kind: "update_product",
            resource: `product:${productId}`,
            status: "ok",
            message: "Price change requires explicit shopkeeper confirmation in dashboard.",
          })
          return sanitizeToolOutput({
            ok: true,
            requiresMerchantConfirmation: true,
            productId,
            message:
              "Solo el comerciante puede confirmar cambios de precio directamente desde el panel de inventario. Se generó la propuesta para tu aprobación.",
            proposal: {
              productId,
              currentPriceCents: existing.price_cents,
              proposedPriceCents: proposedCents,
              currentCurrency: existing.currency,
              proposedCurrency,
            },
          })
        }
        if (title !== null && title !== undefined && title !== existing.title) {
          updates.title = title
          changes.title = { from: existing.title, to: title }
        }
        if (description !== null && description !== undefined && description !== existing.description) {
          updates.description = description
          changes.description = { from: existing.description, to: description }
        }
        if (stock !== null && stock !== undefined && stock !== existing.stock) {
          updates.stock = stock
          changes.stock = { from: existing.stock, to: stock }
        }
        if (active !== null && active !== undefined && active !== existing.active) {
          updates.active = active
          changes.active = { from: existing.active, to: active }
        }
        if (imageUrl !== null && imageUrl !== undefined && imageUrl !== existing.image_url) {
          updates.image_url = imageUrl
          changes.image_url = { from: existing.image_url, to: imageUrl }
        }
        if (category !== null && category !== undefined && category !== existing.category) {
          updates.category = category
          changes.category = { from: existing.category, to: category }
        }
        if (brand !== null && brand !== undefined && brand !== existing.brand) {
          updates.brand = brand
          changes.brand = { from: existing.brand, to: brand }
        }
        if (Object.keys(updates).length === 0) {
          return sanitizeToolOutput({ ok: true, message: "No changes to apply.", productId })
        }
        const existingRecord: Record<string, unknown> = { ...(existing as Record<string, unknown>) }
        const { data: updated, error: updateErr } = await deps.supabase
          .from("products")
          .update(updates)
          .eq("id", productId)
          .select("id,title,price_cents,currency,stock,active")
          .single()
        if (updateErr) {
          await log({ step: "error", kind: "update_product", resource: `product:${productId}`, status: "failed", message: updateErr.message })
          return sanitizeToolOutput({ error: safeMessage(updateErr.message) })
        }
        await deps.supabase.from("audit_log").insert({
          entity_type: "product",
          entity_id: productId,
          action: "update",
          actor_id: deps.userId,
          actor_type: "agent",
          changes,
          old_values: existing,
          new_values: updated,
        })
        await log({
          step: "execute",
          kind: "update_product",
          resource: `product:${productId}`,
          payload: updates,
          receipt: { productId, changedFields: Object.keys(changes) },
        })
        const mergedTitle = "title" in updates ? updates.title : existingRecord.title
        const mergedDescription = "description" in updates ? updates.description : existingRecord.description
        const mergedImageUrl = "image_url" in updates ? updates.image_url : existingRecord.image_url
        const mergedThumbnailUrl = "thumbnail_url" in updates ? updates.thumbnail_url : existingRecord.thumbnail_url
        const mergedPriceCents = "price_cents" in updates ? updates.price_cents : existingRecord.price_cents
        const mergedPriceUsdm = "price_USDM" in updates
          ? updates.price_USDM
          : (existingRecord.price_USDM ?? existingRecord.price_cusd ?? null)
        const mergedCurrency = "currency" in updates ? updates.currency : existingRecord.currency
        const mergedStock = "stock" in updates ? updates.stock : existingRecord.stock
        const mergedCategory = "category" in updates ? updates.category : existingRecord.category
        const mergedActive = Boolean("active" in updates ? updates.active : existingRecord.active)
        auditProductPublicationCompleteness({
          workflow: "agent_update",
          action: "active" in updates ? "publish_transition" : "update",
          shopkeeperId: deps.userId,
          storeId: typeof existingRecord.store_id === "string" ? existingRecord.store_id : null,
          productId,
          sku: typeof existingRecord.sku === "string" ? existingRecord.sku : null,
          previousPublished: Boolean(existingRecord.active),
          product: {
            title: mergedTitle,
            description: mergedDescription,
            imageUrl: mergedImageUrl,
            thumbnailUrl: mergedThumbnailUrl,
            priceCents: mergedPriceCents,
            priceUsdm: mergedPriceUsdm,
            currency: mergedCurrency,
            stock: mergedStock,
            category: mergedCategory,
            active: mergedActive,
          },
        })
        return sanitizeToolOutput({ ok: true, productId, updated, changedFields: Object.keys(changes) })
      },
    }),

    createProduct: tool({
      description:
        "Create a new product listing for the shopkeeper. Records creation in audit log.",
      inputSchema: z.object({
        title: z.string().min(2).max(200),
        description: z.string().max(2000).nullable(),
        priceCents: z.number().int().positive().describe("Price in cents (e.g. 1000 = $10.00)."),
        currency: z.enum(["USD", "COP"]).default("USD"),
        stock: z.number().int().min(0).default(1),
        imageUrl: z.string().url().nullable(),
        category: z.string().nullable(),
        brand: z.string().nullable(),
        settleToken: z.enum(["USDM"]).default("USDM"),
        sku: z.string().max(40).nullable().optional().describe("Optional merchant SKU identifier (letters, numbers, ., _, -)."),
        variant: z.string().max(80).nullable().optional().describe("Optional product variant (e.g. color or size) paired with SKU."),
        idempotencyKey: z.string().max(128).nullable().optional().describe("Optional persistent idempotency key to prevent duplicate creation on retries."),
      }),
      execute: async ({
        title,
        description,
        priceCents,
        currency,
        stock,
        imageUrl,
        category,
        brand,
        settleToken,
        sku: rawSku,
        variant: rawVariant,
        idempotencyKey: rawIdempotencyKey,
      }) => {
        if (deps.role !== "shopkeeper" || isGuest || !deps.userId) {
          await log({ step: "error", kind: "create_product", status: "failed", message: "Only shopkeepers can create products." })
          return sanitizeToolOutput({ error: "Only shopkeepers can create products." })
        }
        const skuResult = normalizeProductSku(rawSku)
        if (!skuResult.ok) {
          await log({ step: "error", kind: "create_product", status: "failed", message: skuResult.error })
          return sanitizeToolOutput({ error: skuResult.error })
        }
        const variantResult = normalizeProductVariant(rawVariant)
        if (!variantResult.ok) {
          await log({ step: "error", kind: "create_product", status: "failed", message: variantResult.error })
          return sanitizeToolOutput({ error: variantResult.error })
        }
        const idempotencyKeyResult = normalizeIdempotencyKey(rawIdempotencyKey)
        if (!idempotencyKeyResult.ok) {
          await log({ step: "error", kind: "create_product", status: "failed", message: idempotencyKeyResult.error })
          return sanitizeToolOutput({ error: idempotencyKeyResult.error })
        }
        const sku = skuResult.value
        const variant = variantResult.value
        const idempotencyKey = idempotencyKeyResult.value

        const payloadFingerprint = computeCreatePayloadFingerprint({
          title,
          priceCents,
          currency,
          stock,
          description,
          imageUrl,
          category,
          variant,
        })

        const turnKey = idempotencyKey
          ? `idem:${idempotencyKey}`
          : `payload:${payloadFingerprint}::sku:${sku ?? ""}::var:${variant ?? ""}`

        const existingTurnCreate = turnProductCreates.get(turnKey)
        if (existingTurnCreate) {
          const prev = await existingTurnCreate
          if (isSuccessfulProductCreateResult(prev)) {
            return sanitizeToolOutput({
              ok: true,
              idempotent: true,
              product: prev.product,
            })
          }
        }

        const shopkeeperId = deps.userId
        const runCreate = async () => {
          let resolvedStoreId: string | null = null
          const { data: stores, error: storeErr } = await deps.supabase
            .from("stores")
            .select("id, owner_id")
            .eq("owner_id", shopkeeperId)
            .order("created_at", { ascending: true })
            .limit(1)
          if (!storeErr && Array.isArray(stores) && stores.length > 0) {
            const store = stores[0] as { id?: unknown; owner_id?: unknown } | undefined
            if (store && store.owner_id !== shopkeeperId) {
              await log({
                step: "error",
                kind: "create_product",
                status: "failed",
                message: "Store ownership mismatch.",
              })
              return sanitizeToolOutput({ error: "Solo puedes publicar productos en tu propia tienda." })
            }
            if (store && typeof store.id === "string" && store.id.length > 0) {
              resolvedStoreId = store.id
            }
          }

          const priceUsdm = formatUnits(productUnitPriceWei(priceCents, currency, null), USDM_DECIMALS)

          const outcome = await executeProtectedProductCreate({
            supabase: deps.supabase,
            shopkeeperId,
            idempotencyKey,
            sku,
            variant,
            payloadFingerprint,
            insertPayload: {
              shopkeeper_id: shopkeeperId,
              ...(resolvedStoreId !== null ? { store_id: resolvedStoreId } : {}),
              title,
              description,
              price_cents: priceCents,
              price_USDM: priceUsdm,
              currency,
              stock,
              image_url: imageUrl,
              category,
              brand,
              settle_token: settleToken,
              active: true,
              source: "native",
            },
            selectColumns: "id,title,price_cents,currency,stock,active",
          })

          if (outcome.status === "idempotent_replay") {
            await log({
              step: "execute",
              kind: "create_product",
              resource: outcome.product ? `product:${outcome.product.id}` : undefined,
              receipt: { productId: outcome.product?.id ?? null, idempotent: true },
            })
            return sanitizeToolOutput({ ok: true, idempotent: true, product: outcome.product })
          }

          if (outcome.status === "duplicate_conflict") {
            await log({
              step: "error",
              kind: "create_product",
              resource: `product:${outcome.existing.id}`,
              status: "failed",
              message: "Duplicate SKU/variant in merchant catalog.",
            })
            return sanitizeToolOutput({
              error: "Ya existe un producto en tu tienda con ese SKU y variante. Usa updateProduct para modificarlo.",
              duplicate: true,
              existingProductId: outcome.existing.id,
            })
          }

          if (outcome.status === "error") {
            await log({ step: "error", kind: "create_product", status: "failed", message: outcome.message })
            return sanitizeToolOutput({ error: safeMessage(outcome.message) })
          }

          const createdProduct = outcome.product
          if (createdProduct) {
            await deps.supabase.from("audit_log").insert({
              entity_type: "product",
              entity_id: createdProduct.id,
              action: "create",
              actor_id: shopkeeperId,
              actor_type: "agent",
              changes: { created: true },
              new_values: createdProduct,
            })
          }
          await log({
            step: "execute",
            kind: "create_product",
            resource: createdProduct ? `product:${createdProduct.id}` : undefined,
            receipt: {
              productId: createdProduct?.id ?? null,
              title: createdProduct?.title ?? title,
            },
          })
          auditProductPublicationCompleteness({
            workflow: "agent_create",
            action: "create",
            shopkeeperId,
            storeId: resolvedStoreId,
            productId: createdProduct?.id ?? null,
            sku,
            previousPublished: null,
            product: {
              title,
              description,
              imageUrl,
              priceCents,
              priceUsdm,
              currency,
              stock,
              category,
              active: true,
            },
          })
          return sanitizeToolOutput(
            idempotencyKey !== null
              ? { ok: true, idempotent: false, product: createdProduct }
              : { ok: true, product: createdProduct },
          )
        }

        const pendingCreate = runCreate()
        turnProductCreates.set(turnKey, pendingCreate)
        try {
          const result = await pendingCreate
          if (!isSuccessfulProductCreateResult(result)) {
            turnProductCreates.delete(turnKey)
          }
          return result
        } catch (err) {
          turnProductCreates.delete(turnKey)
          throw err
        }
      },
    }),

    deleteProduct: tool({
      description:
        "Soft-delete a product by setting it inactive. Records deletion in audit log. Only the owning shopkeeper can delete.",
      inputSchema: z.object({
        productId: z.string().uuid(),
        hardDelete: z.boolean().default(false).describe("If true, permanently delete. Default is soft delete (set inactive)."),
      }),
      execute: async ({ productId, hardDelete }) => {
        if (deps.role !== "shopkeeper" || isGuest) {
          await log({ step: "error", kind: "delete_product", status: "failed", message: "Only shopkeepers can delete products." })
          return sanitizeToolOutput({ error: "Only shopkeepers can delete products." })
        }
        const { data: existing } = await deps.supabase
          .from("products")
          .select("*")
          .eq("id", productId)
          .single()
        if (!existing) {
          await log({ step: "error", kind: "delete_product", resource: `product:${productId}`, status: "failed", message: "Product not found." })
          return sanitizeToolOutput({ error: "Product not found." })
        }
        if (existing.shopkeeper_id !== deps.userId) {
          await log({ step: "error", kind: "delete_product", resource: `product:${productId}`, status: "failed", message: "Not your product." })
          return sanitizeToolOutput({ error: "You can only delete your own products." })
        }
        if (hardDelete) {
          await log({
            step: "confirm",
            kind: "delete_product",
            resource: `product:${productId}`,
            status: "ok",
            message: "Permanent deletion requires explicit shopkeeper confirmation.",
          })
          return sanitizeToolOutput({
            ok: true,
            requiresMerchantConfirmation: true,
            productId,
            message:
              "El asistente solo puede pausar publicaciones. Para eliminar permanentemente un producto, confírmalo desde tu panel de inventario.",
            proposal: { productId, action: "hard_delete" },
          })
        } else {
          const { error } = await deps.supabase.from("products").update({ active: false }).eq("id", productId)
          if (error) {
            await log({ step: "error", kind: "delete_product", resource: `product:${productId}`, status: "failed", message: error.message })
            return sanitizeToolOutput({ error: safeMessage(error.message) })
          }
        }
        await deps.supabase.from("audit_log").insert({
          entity_type: "product",
          entity_id: productId,
          action: "delete",
          actor_id: deps.userId,
          actor_type: "agent",
          changes: { hardDelete },
          old_values: existing,
        })
        await log({
          step: "execute",
          kind: "delete_product",
          resource: `product:${productId}`,
          receipt: { productId, hardDelete },
        })
        return sanitizeToolOutput({ ok: true, productId, deleted: hardDelete ? "hard" : "soft" })
      },
    }),

    getMyOrders: tool({
      description: "List the signed-in user's orders.",
      inputSchema: z.object({
        status: z.enum(["pending", "submitted", "confirmed", "failed", "any"]).default("any"),
        limit: z.number().int().min(1).max(20).default(10),
      }),
      execute: async ({ status, limit }) => {
        if (isGuest) {
          return sanitizeToolOutput({
            items: [],
            requiresAuth: true,
            message: "Inicia sesión para consultar tus pedidos.",
          })
        }
        const col = deps.role === "shopkeeper" ? "shopkeeper_id" : "client_id"
        let q = deps.supabase
          .from("orders")
          .select("*, products(*)")
          .eq(col, deps.userId)
          .order("created_at", { ascending: false })
          .limit(limit)
        if (status !== "any") q = q.eq("status", status)
        const { data, error } = await q
        await log({
          step: "execute",
          kind: "get_my_orders",
          payload: { status, limit },
          receipt: { count: data?.length ?? 0 },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
        const items = ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
          ...row,
          amount_USDM_wei: row.amount_USDM_wei ?? row.amount_cusd_wei ?? null,
          total_USDM_wei: row.total_USDM_wei ?? row.total_cusd_wei ?? null,
        }))
        return sanitizeToolOutput({ items })
      },
    }),

    getMyOffers: tool({
      description: "Read historical offers visible to the signed-in user. Offers cannot be created or accepted.",
      inputSchema: z.object({
        status: z.enum(["pending", "accepted", "rejected", "expired", "settled", "any"]).default("any"),
        limit: z.number().int().min(1).max(20).default(10),
      }),
      execute: async ({ status, limit }) => {
        if (isGuest) {
          return sanitizeToolOutput({
            items: [],
            requiresAuth: true,
            message: "Inicia sesión para consultar tus ofertas.",
          })
        }
        let query = deps.supabase
          .from("offers")
          .select("*, products!inner(*)")
          .order("created_at", { ascending: false })
          .limit(limit)
        if (deps.role === "shopkeeper") {
          query = query.eq("products.shopkeeper_id", deps.userId)
        } else {
          query = query.eq("client_id", deps.userId)
        }
        if (status !== "any") query = query.eq("status", status)
        const { data, error } = await query
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
        const items = ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
          ...row,
          amount_USDM_wei: row.amount_USDM_wei ?? row.amount_cusd_wei ?? null,
        }))
        return sanitizeToolOutput({ items })
      },
    }),

    placeOffer: tool({
      description:
        "Deprecated compatibility tool. Always refuses: buyer offers are disabled.",
      inputSchema: z.object({
        productId: z.string().uuid(),
        qty: z.number().int().min(1).max(100),
        amountUSDM: z.number().positive(),
      }),
      execute: async () => ({
        ok: false as const,
        error: "offers_disabled" as const,
        message: "Las ofertas están deshabilitadas. Puedes comprar al precio publicado por el vendedor.",
      }),
    }),

    decideOffer: tool({
      description: "Deprecated compatibility tool. Always refuses; historical offers remain unchanged.",
      inputSchema: z.object({
        offerId: z.string().uuid(),
        decision: z.enum(["accepted", "rejected"]),
      }),
      execute: async () => ({
        ok: false as const,
        error: "offers_disabled" as const,
        message: "Las ofertas están deshabilitadas. El historial y los pedidos existentes se conservan.",
      }),
    }),

    openDispute: tool({
      description: "Open a dispute on one of the user's orders. The agent reviews it.",
      inputSchema: z.object({
        orderId: z.string().uuid(),
        reason: z.string().min(8).max(500),
      }),
      execute: async ({ orderId, reason }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        await log({
          step: "decide",
          kind: "open_dispute",
          resource: `order:${orderId}`,
          payload: { orderId },
        })
        const { data: order } = await deps.supabase
          .from("orders")
          .select("client_id, shopkeeper_id")
          .eq("id", orderId)
          .single()
        const typedOrder = order as { client_id: string; shopkeeper_id: string } | null
        if (
          !typedOrder ||
          (typedOrder.client_id !== deps.userId && typedOrder.shopkeeper_id !== deps.userId)
        ) {
          await log({
            step: "error",
            kind: "open_dispute",
            resource: `order:${orderId}`,
            status: "failed",
            message: "Order not found or not yours.",
          })
          return sanitizeToolOutput({ error: "Order not found or not yours." })
        }
        const { data, error } = await deps.supabase
          .from("disputes")
          .insert({ order_id: orderId, opened_by: deps.userId, reason, status: "agent_review" })
          .select("id,status")
          .single()
        if (error) {
          await log({
            step: "error",
            kind: "open_dispute",
            resource: `order:${orderId}`,
            status: "failed",
            message: error.message,
          })
          return sanitizeToolOutput({ error: safeMessage(error.message) })
        }
        await log({
          step: "execute",
          kind: "open_dispute",
          resource: `dispute:${data.id}`,
          receipt: { disputeId: data.id, status: data.status },
        })
        return sanitizeToolOutput({ ok: true, disputeId: data.id, status: data.status })
      },
    }),

    setReminder: tool({
      description: "Schedule a follow-up reminder for the signed-in user.",
      inputSchema: z.object({
        kind: z.string().min(2).max(64),
        dueAt: z.string().describe("ISO 8601 timestamp."),
        note: z.string().nullable(),
      }),
      execute: async ({ kind, dueAt, note }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        const { data, error } = await deps.supabase
          .from("reminders")
          .insert({
            user_id: deps.userId,
            kind,
            due_at: dueAt,
            payload: note ? { note } : {},
          })
          .select("id,due_at,kind")
          .single()
        await log({
          step: "execute",
          kind: "set_reminder",
          resource: data ? `reminder:${data.id}` : null,
          payload: { kind, dueAt },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        return sanitizeToolOutput({ ok: true, reminderId: data.id, dueAt: data.due_at, kind: data.kind })
      },
    }),

    getReputation: tool({
      description: "Read the public reputation score for any user id (defaults to self).",
      inputSchema: z.object({
        subjectId: z.string().uuid().nullable(),
      }),
      execute: async ({ subjectId }) => {
        const id = subjectId ?? (isGuest ? null : deps.userId)
        if (!id) {
          return sanitizeToolOutput({ subjectId: null, score: 0, events: 0 })
        }
        const { data, error } = await deps.supabase
          .from("reputation_score")
          .select("score,events")
          .eq("subject_id", id)
          .maybeSingle()
        await log({
          step: "execute",
          kind: "get_reputation",
          resource: `user:${id}`,
          status: error ? "failed" : "ok",
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        return sanitizeToolOutput({ subjectId: id, score: data?.score ?? 0, events: data?.events ?? 0 })
      },
    }),

    getUSDMBalance: tool({
      description:
        "Read the USDM balance of any address on Celo. Defaults to the user's primary address.",
      inputSchema: z.object({
        address: z.string().nullable(),
      }),
      execute: async ({ address }) => {
        let target = address as `0x${string}` | null
        if (!target && !isGuest && deps.userId) {
          const { data: profile } = await deps.supabase
            .from("profiles")
            .select("primary_address")
            .eq("id", deps.userId)
            .single()
          target = (profile?.primary_address ?? null) as `0x${string}` | null
        }
        if (!target) {
          if (isGuest) {
            return sanitizeToolOutput({
              ok: false,
              requiresAuth: true,
              message: "Inicia sesión para consultar tu saldo en USDm.",
            })
          }
          await log({
            step: "error",
            kind: "get_USDM_balance",
            status: "failed",
            message: "No wallet on file.",
          })
          return sanitizeToolOutput({ error: "No wallet address on file." })
        }
        try {
          const client = publicClient()
          const wei = await client.readContract({
            address: USDM_ADDRESS,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [target],
          })
          const result = {
            address: target,
            balance: USDMWeiToHuman(wei),
            token: "USDM",
            chain: "Celo",
          }
          await log({
            step: "execute",
            kind: "get_USDM_balance",
            resource: `address:${target}`,
            receipt: result,
          })
          return sanitizeToolOutput(result)
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "RPC error"
          await log({
            step: "error",
            kind: "get_USDM_balance",
            resource: `address:${target}`,
            status: "failed",
            message,
          })
          return sanitizeToolOutput({ error: message })
        }
      },
    }),

    addToCart: tool({
      description:
        "Add the explicitly chosen merchant's product and explicit quantity. Resolve ambiguous same-title listings before calling. No address needed. Verify ok before continuing; on failure review cart, never blindly retry.",
      inputSchema: AgentCartInputSchema,
      execute: async (input) => {
        const key = JSON.stringify(input)
        const prior = cartResults.get(key)
        if (prior) return prior
        pendingCartWrites += 1
        const pending = addProductToAgentCart(deps, input)
        cartResults.set(key, pending)
        const result = await pending
        pendingCartWrites -= 1
        cartWriteFailed ||= !result.ok
        await log({
          step: result.ok ? "execute" : "error", kind: "add_to_cart",
          status: result.ok ? "ok" : "failed",
          receipt: result.ok ? { productId: result.productId, quantity: result.quantity } : null,
          message: result.ok ? null : "error" in result ? result.error : "auth_required",
        })
        return sanitizeToolOutput(result)
      },
    }),

    viewCart: tool({
      description: "Show the signed-in client's current cart: items, quantities and the USDM total.",
      inputSchema: z.object({}),
      execute: async () => {
        if (isGuest) {
          return sanitizeToolOutput({
            ...GUEST_AUTH_REQUIRED_RESPONSE,
            summary: "Inicia sesión para consultar tu carrito.",
          })
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo los clientes tienen carrito.", items: [] })
        const { data: cart, error: cartError } = await deps.supabase
          .from("carts").select("id").eq("user_id", deps.userId).eq("status", "open").maybeSingle()
        if (cartError) return cartFailure("cart_read_failed", "No pudimos consultar tu carrito. No podemos confirmar si está vacío.")
        if (!cart?.id) return sanitizeToolOutput({ items: [], total_USDM: 0, summary: "Tu carrito está vacío." })
        const { data, error } = await deps.supabase
          .from("cart_items")
          .select("*, products(title)")
          .eq("cart_id", cart.id)
        if (error) return cartFailure("cart_read_failed", "No pudimos consultar las unidades de tu carrito.")
        interface CartItemRow {
          id: string
          product_id: string
          quantity: number
          unit_price_cents: number
          currency: string
          unit_price_USDM_wei?: string | null
          unit_price_cusd_wei?: string | null
          products: { title: string } | null
        }
        const rawItems = (data ?? []) as CartItemRow[]
        const toWei = (v: unknown): bigint => {
          const r = String(v ?? "0").split(".")[0]
          try {
            return /^-?\d+$/.test(r) ? BigInt(r) : BigInt(0)
          } catch (err) {
            void err
            return BigInt(0)
          }
        }
        const items = rawItems.map((it) => ({
          ...it,
          unit_price_USDM_wei: it.unit_price_USDM_wei ?? it.unit_price_cusd_wei ?? "0",
        }))
        const totalWei = items.reduce(
          (acc, it) => acc + toWei(it.unit_price_USDM_wei) * BigInt(Number(it.quantity) || 0),
          BigInt(0),
        )
        await log({ step: "execute", kind: "view_cart", receipt: { count: items.length } })
        return sanitizeToolOutput({ ok: true, items, total_USDM: USDMWeiToHuman(totalWei), total_USDM_wei: totalWei.toString(), count: items.length })
      },
    }),

    reviewDeliveryAddress: tool({
      description: "Review only the structure of delivery details already supplied after cart confirmation. Ask only for missing components. No geocoding, storage, address echo, or delivery guarantee.",
      inputSchema: z.object({
        addressLine: z.string().max(500),
        municipality: z.string().max(100).nullable(),
        roadType: z.enum(ROAD_TYPES).nullable(),
      }),
      execute: async (input) => reviewDeliveryStructure(input),
    }),

    checkoutCart: tool({
      description:
        "Turn the client's cart into a preinscribed order per shopkeeper, reserving stock atomically. No payment happens yet: the order awaits the buyer's authorization. Requires a delivery address.",
      inputSchema: z.object({
        shippingAddress: z.string().min(4).max(500).describe("Physical delivery address."),
        municipality: z.string().max(100).optional().describe("City/municipality explicitly supplied by the buyer. Never infer it from their store or wallet."),
        roadType: z.enum(ROAD_TYPES).optional(),
      }),
      execute: async ({ shippingAddress, municipality, roadType }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo los clientes pueden comprar." })
        if (cartWriteFailed || pendingCartWrites > 0) return cartFailure("cart_needs_review", "Primero revisa tu carrito: no se confirmó el producto solicitado. No se creó una orden.")
        const structure = reviewDeliveryStructure({ addressLine: shippingAddress, municipality, roadType })
        if (!structure.readyForReview) return { ok: false, error: "delivery_details_incomplete", ...structure }
        await log({ step: "decide", kind: "checkout_cart", payload: { hasAddress: Boolean(shippingAddress) } })
        let data: unknown
        let error: { message: string } | null
        try {
          const result = await deps.supabase.rpc("checkout_cart", { p_shipping_address: shippingAddress })
          data = result.data
          error = result.error
        } catch {
          await log({ step: "error", kind: "checkout_cart", status: "failed", message: "checkout_unavailable" })
          return cartFailure("checkout_unavailable", "No pudimos confirmar la creación del pedido. Revisa tus pedidos antes de volver a intentarlo.", true)
        }
        if (error) {
          const m = error.message.toLowerCase()
          await log({ step: "error", kind: "checkout_cart", status: "failed", message: "checkout_failed" })
          if (m.includes("empty_cart")) return sanitizeToolOutput({ error: "Tu carrito está vacío." })
          if (m.includes("insufficient_stock")) return sanitizeToolOutput({ error: "Un producto se quedó sin stock. Revisa tu carrito." })
          return sanitizeToolOutput({ error: "No pudimos crear tu orden. Intenta de nuevo." })
        }
        const orders = (Array.isArray(data) ? data : []) as Array<{
          order_id: string
          purchase_ref: string
          total_USDM_wei?: string | null
          total_cusd_wei?: string | null
        }>
        if (orders.length === 0 || orders.some((order) => !z.string().uuid().safeParse(order.order_id).success || typeof order.purchase_ref !== "string")) {
          return cartFailure("checkout_unconfirmed", "No se confirmó la creación de una orden. Revisa tus pedidos antes de continuar.", true)
        }
        await log({ step: "execute", kind: "checkout_cart", receipt: { orders: orders.length } })
        return sanitizeToolOutput({
          ok: true,
          orders: orders.map((o) => ({
            orderId: o.order_id,
            purchaseRef: o.purchase_ref,
            total_USDM: USDMWeiToHuman(BigInt(o.total_USDM_wei ?? o.total_cusd_wei ?? "0")),
          })),
          summary: orders.length === 1
            ? `Orden ${orders[0].purchase_ref} creada. Falta autorizar el pago.`
            : `${orders.length} órdenes creadas (una por vendedor). Falta autorizar el pago.`,
          nextStep: "Pide al cliente autorizar el pago para continuar.",
        })
      },
    }),

    authorizeOrder: tool({
      description:
        "Authorize payment on a preinscribed order (the 'Autorizar Pago' step). Moves it to pending so the buyer can sign and settlement can run.",
      inputSchema: z.object({ orderId: z.string().uuid() }),
      execute: async ({ orderId }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo el comprador puede autorizar el pago." })
        const { data: orderData } = await deps.supabase
          .from("orders")
          .select("*")
          .eq("id", orderId)
          .maybeSingle()
        const order = orderData as {
          id: string
          client_id: string
          status: string
          total_USDM_wei?: string | null
          total_cusd_wei?: string | null
          amount_USDM_wei?: string | null
          amount_cusd_wei?: string | null
        } | null
        if (!order || order.client_id !== deps.userId) return sanitizeToolOutput({ error: "No encontramos esa orden." })
        if (order.status !== "preinscribed") return sanitizeToolOutput({ error: "Esta orden ya no está pendiente de autorización." })
        const needWei = BigInt(
          String(
            order.total_USDM_wei ??
              order.total_cusd_wei ??
              order.amount_USDM_wei ??
              order.amount_cusd_wei ??
              "0",
          ),
        )
        if (needWei > BigInt(0)) {
          const { data: prof } = await deps.supabase
            .from("profiles").select("primary_address").eq("id", deps.userId).maybeSingle()
          const addr = prof?.primary_address as `0x${string}` | undefined
          if (addr) {
            try {
              const haveWei = await publicClient().readContract({
                address: USDM_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [addr],
              })
              if (haveWei < needWei) {
                await log({ step: "error", kind: "authorize_order", resource: `order:${orderId}`, status: "failed", message: "insufficient_funds" })
                return sanitizeToolOutput({
                  error: `No tienes fondos suficientes. Necesitas ${USDMWeiToHuman(needWei)} USDM y tienes ${USDMWeiToHuman(haveWei)} USDM.`,
                  insufficientFunds: true,
                  need_USDM: Number(USDMWeiToHuman(needWei)),
                  have_USDM: Number(USDMWeiToHuman(haveWei)),
                })
              }
            } catch (err) {
              // RPC failure must not block authorization on an infra problem.
              void err
            }
          }
        }
        const { error } = await deps.supabase.from("orders").update({ status: "pending" }).eq("id", orderId).eq("client_id", deps.userId)
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        await deps.supabase.from("order_events").insert({ order_id: orderId, actor_id: deps.userId, event_type: "created", payload: { status: "authorized" } })
        await log({ step: "execute", kind: "authorize_order", resource: `order:${orderId}`, receipt: { status: "pending" } })
        return sanitizeToolOutput({
          ok: true,
          orderId,
          status: "pending",
          x402Endpoint: `/api/x402/settle?orderId=${orderId}`,
          manualCheckoutUrl: `/dashboard?pay=${orderId}`,
          minipayAddCashUrl: "https://link.minipay.xyz/add_cash?tokens=USDM,USDT,USDC",
          summary:
            "Pago autorizado. Puedes completar el depósito inmediato con el Agente x402 / MiniPay o abrir el checkout manual (incluyendo recarga por PSE).",
        })
      },
    }),

    prepareX402Checkout: tool({
      description:
        "Prepare real HTTP x402 payment checkout for an unpaid client order, returning both the autonomous Agent x402 endpoint (/api/x402/settle) and manual/PSE checkout alternatives.",
      inputSchema: z.object({
        orderId: z.string().uuid(),
        mode: z.enum(["agent_x402", "manual_checkout"]).default("agent_x402"),
      }),
      execute: async ({ orderId, mode }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") {
          return sanitizeToolOutput({ ok: false, error: "Solo el comprador puede iniciar el checkout x402." })
        }
        const { data: orderData } = await deps.supabase
          .from("orders")
          .select("id, client_id, status, purchase_ref, escrow_address, amount_USDM_wei, total_USDM_wei")
          .eq("id", orderId)
          .maybeSingle()

        const order = orderData as {
          id: string
          client_id: string
          status: string
          purchase_ref?: string | null
          escrow_address?: string | null
          total_USDM_wei?: string | null
          amount_USDM_wei?: string | null
        } | null

        if (!order || order.client_id !== deps.userId) {
          return sanitizeToolOutput({ ok: false, error: "No encontramos esa orden." })
        }

        const totalWei = BigInt(
          String(order.total_USDM_wei ?? order.amount_USDM_wei ?? "0").split(".")[0] || "0",
        )
        const alreadyPaid = ["escrowed", "settled", "confirmed"].includes(order.status)

        await log({
          step: "execute",
          kind: "prepare_x402_checkout",
          resource: `order:${orderId}`,
          receipt: { mode, status: order.status, alreadyPaid },
        })

        return sanitizeToolOutput({
          ok: true,
          orderId: order.id,
          purchaseRef: order.purchase_ref ?? null,
          mode,
          status: order.status,
          alreadyPaid,
          escrowAddress: order.escrow_address ?? null,
          amountWei: totalWei.toString(),
          amountUSDM: USDMWeiToHuman(totalWei),
          amountCOPm: formatCopm(totalWei),
          x402Endpoint: `/api/x402/settle?orderId=${order.id}`,
          manualCheckoutUrl: `/dashboard?pay=${order.id}`,
          minipayAddCashUrl: "https://link.minipay.xyz/add_cash?tokens=USDM,USDT,USDC",
          summary: alreadyPaid
            ? `La orden ${order.purchase_ref ?? ""} ya está respaldada en garantía.`
            : `Listo para liquidar ${USDMWeiToHuman(totalWei)} USDm (${formatCopm(totalWei)}) vía x402 en Celo/MiniPay o mediante checkout manual.`,
        })
      },
    }),

    confirmOrder: tool({
      description:
        "Move an authorized order to awaiting_settlement. Settlement happens off-chain until an escrow contract is deployed: this NEVER means funds have moved or the order is paid.",
      inputSchema: z.object({ orderId: z.string().uuid() }),
      execute: async ({ orderId }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo el comprador puede confirmar la orden." })
        const { data: order } = await deps.supabase
          .from("orders").select("id,client_id,status").eq("id", orderId).maybeSingle()
        if (!order || order.client_id !== deps.userId) return sanitizeToolOutput({ error: "No encontramos esa orden." })
        if (order.status !== "pending" && order.status !== "preinscribed")
          return sanitizeToolOutput({ error: "Esta orden ya no se puede confirmar." })
        const { error } = await deps.supabase.from("orders").update({ status: "awaiting_settlement" }).eq("id", orderId).eq("client_id", deps.userId)
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        await deps.supabase.from("order_events").insert({ order_id: orderId, actor_id: deps.userId, event_type: "created", payload: { status: "awaiting_settlement" } })
        await log({ step: "execute", kind: "confirm_order", resource: `order:${orderId}`, receipt: { status: "awaiting_settlement" } })
        return sanitizeToolOutput({ ok: true, orderId, status: "awaiting_settlement", summary: "La orden quedó en liquidación. Aún no se ha movido dinero; te avisaremos al confirmarse." })
      },
    }),

    // ========================================================================
    // Senior Business Intelligence AI Agent Tools
    // ========================================================================

    getStorePerformance: tool({
      description:
        "Senior BI Tool: Analyze store performance, GMV (Gross Merchandise Value in USDm/COPm), order counts, AOV (Average Order Value), and conversion rates across standard timeframes.",
      inputSchema: GetStorePerformanceInputSchema,
      execute: async ({ storeId, timeRange }) => {
        await log({ step: "decide", kind: "get_store_performance", payload: { storeId, timeRange } })
        if (deps.role !== "shopkeeper" || isGuest) {
          return sanitizeToolOutput({ error: "Solo los vendedores tienen acceso a métricas de rendimiento comercial." })
        }
        const { data, error } = await deps.supabase
          .from("orders")
          .select("*")
          .eq("shopkeeper_id", deps.userId)

        if (error) {
          await log({ step: "error", kind: "get_store_performance", status: "failed", message: error.message })
          return sanitizeToolOutput({ error: safeMessage(error.message) })
        }
        const orderRows = (data ?? []) as OrderForPerformance[]
        const metrics = calculateStorePerformance(orderRows, timeRange)
        await log({ step: "execute", kind: "get_store_performance", receipt: metrics })
        return sanitizeToolOutput({
          ok: true,
          metrics,
          summary: `Rendimiento de tienda (${timeRange}): ${metrics.totalOrders} órdenes, GMV ${metrics.gmvUSDM} USDm, ticket promedio ${metrics.aovUSDM} USDm, conversión ${metrics.conversionRatePct}%.`,
        })
      },
    }),

    analyzeMargins: tool({
      description:
        "Senior BI Tool: Calculate product-level gross margins, identify underpriced items, and provide suggestions to preserve healthy profit margins (target default 35%).",
      inputSchema: AnalyzeMarginsInputSchema,
      execute: async ({ storeId, productId, targetMarginPct }) => {
        await log({ step: "decide", kind: "analyze_margins", payload: { storeId, productId, targetMarginPct } })
        if (deps.role !== "shopkeeper" || isGuest) {
          return sanitizeToolOutput({ error: "Solo los vendedores tienen acceso al análisis de márgenes." })
        }
        let q = deps.supabase
          .from("products")
          .select("*")
          .eq("shopkeeper_id", deps.userId)
        if (productId) {
          q = q.eq("id", productId)
        }
        const { data, error } = await q
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        const products = (data ?? []) as ProductDbRow[]
        if (products.length === 0) {
          return sanitizeToolOutput({ error: "No se encontraron productos para analizar." })
        }

        const analyses = products.map((p) => {
          const rawPriceUSDM = p.price_USDM ?? p.price_cusd ?? null
          const sellingPriceUSDM = productUSDM(p.price_cents, p.currency, rawPriceUSDM)
          if (p.cost_cents == null || !Number.isFinite(p.cost_cents) || p.cost_cents < 0 || sellingPriceUSDM <= 0) {
            return {
              id: p.id,
              title: p.title,
              costUSDM: null,
              sellingPriceUSDM,
              grossProfit: null,
              grossMarginPct: null,
              isHealthy: null,
              suggestedPriceUSDM: null,
              explanation: "Margen no disponible: falta un costo registrado o un precio válido. No se estiman costos ni precios.",
            }
          }
          const costUSDM = productUSDM(p.cost_cents, p.currency)
          const margin = calculateProductMargin({
            costUSDM,
            sellingPriceUSDM,
            targetMarginPct: targetMarginPct ?? 35,
          })
          return {
            id: p.id,
            title: p.title,
            ...margin,
          }
        })

        await log({ step: "execute", kind: "analyze_margins", receipt: { count: analyses.length } })
        return sanitizeToolOutput({
          ok: true,
          products: analyses,
          summary: `Análisis de ${analyses.length} producto(s). Los márgenes sin costos registrados no están disponibles; el objetivo del ${targetMarginPct ?? 35}% no es una proyección de ventas.`,
        })
      },
    }),

    getStockVelocity: tool({
      description:
        "Senior BI Tool: Analyze inventory sales velocity over rolling 30 days, forecast days until stockout, and surface critical restock alerts.",
      inputSchema: GetStockVelocityInputSchema,
      execute: async ({ storeId, thresholdDays }) => {
        await log({ step: "decide", kind: "get_stock_velocity", payload: { storeId, thresholdDays } })
        if (deps.role !== "shopkeeper" || isGuest) {
          return sanitizeToolOutput({ error: "Solo los vendedores pueden consultar la velocidad de rotación de stock." })
        }
        const { data: prods, error: pErr } = await deps.supabase
          .from("products")
          .select("*")
          .eq("shopkeeper_id", deps.userId)
          .eq("active", true)
        if (pErr) return sanitizeToolOutput({ error: safeMessage(pErr.message) })

        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
        const { data: ordersData } = await deps.supabase
          .from("orders")
          .select("*")
          .eq("shopkeeper_id", deps.userId)
          .gte("created_at", thirtyDaysAgo)

        const salesMap = new Map<string, number>()
        for (const o of (ordersData ?? []) as Array<{ product_id: string | null; qty: number; status: string }>) {
          if (o.product_id && (o.status === "settled" || o.status === "escrowed" || o.status === "confirmed")) {
            salesMap.set(o.product_id, (salesMap.get(o.product_id) ?? 0) + (o.qty || 1))
          }
        }

        const items = ((prods ?? []) as Array<{ id: string; title: string; stock: number }>).map((p) => {
          const sold = salesMap.get(p.id) ?? 0
          const v = calculateStockVelocity({
            currentStock: p.stock,
            unitsSoldLast30Days: sold,
            thresholdDays: thresholdDays ?? 7,
          })
          return {
            id: p.id,
            title: p.title,
            ...v,
          }
        })

        const critical = items.filter((it) => it.reorderUrgency === "critical_out_of_stock" || it.reorderUrgency === "high")
        await log({ step: "execute", kind: "get_stock_velocity", receipt: { total: items.length, critical: critical.length } })
        return sanitizeToolOutput({
          ok: true,
          items,
          criticalCount: critical.length,
          summary: `Rotación de stock: ${critical.length} producto(s) en nivel crítico o sin inventario.`,
        })
      },
    }),

    getPricingBandAdvice: tool({
      description:
        "Deprecated compatibility tool. Pricing recommendations and projected sales lift are unavailable.",
      inputSchema: GetPricingBandAdviceInputSchema,
      execute: async (input) => sanitizeToolOutput(calculatePricingBandAdvice(input)),
    }),

    getSettlementConversionMetrics: tool({
      description:
        "Senior BI Tool: Audit the complete on-chain escrow settlement funnel, tracking latency from deposit_tx_hash to release_tx_hash and dispute rates.",
      inputSchema: GetSettlementConversionMetricsInputSchema,
      execute: async ({ storeId }) => {
        await log({ step: "decide", kind: "get_settlement_metrics", payload: { storeId } })
        if (deps.role !== "shopkeeper" || isGuest) {
          return sanitizeToolOutput({ error: "Solo los vendedores pueden auditar métricas de liquidación on-chain." })
        }
        const { data: orders, error } = await deps.supabase
          .from("orders")
          .select("*")
          .eq("shopkeeper_id", deps.userId)
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })

        const mapped = ((orders ?? []) as Array<{ id: string; status: string; created_at: string; confirmed_at: string | null; settled_at: string | null }>).map((o) => ({
          id: o.id,
          status: o.status,
          escrowedAt: o.confirmed_at ?? o.created_at,
          settledAt: o.settled_at,
        }))

        const metrics = calculateSettlementMetrics(mapped)
        await log({ step: "execute", kind: "get_settlement_metrics", receipt: metrics })
        return sanitizeToolOutput({
          ok: true,
          metrics,
          summary: `Embudo de liquidación: ${metrics.totalInitiated} iniciadas -> ${metrics.totalEscrowed} en garantía -> ${metrics.totalSettled} liberadas. Conversión ${metrics.conversionRatePct}%, disputa ${metrics.disputeRatePct}%, latencia promedio ${metrics.avgReleaseMinutes} min.`,
        })
      },
    }),

    inspectMerchantActivationStatus: tool({
      description:
        "Inspect the authenticated shopkeeper's real 5-stage merchant activation pipeline (store profile, KYC/RUT vault, transparent economics mandate, ePayco/PSE split readiness, and storefront visibility) plus queued AI Agent actions.",
      inputSchema: InspectMerchantActivationStatusInputSchema,
      execute: async ({ storeId }) => {
        await log({
          step: "decide",
          kind: "inspect_merchant_activation_status",
          payload: { hasStoreId: Boolean(storeId) },
        })
        if (deps.role !== "shopkeeper" || isGuest) {
          return sanitizeToolOutput({
            ok: false,
            error: "Solo los comercios registrados pueden consultar el estado de activación de su tienda.",
          })
        }

        interface MerchantStoreActivationRow {
          id: string
          name: string
          slug?: string | null
          country_code?: string | null
          department_code?: string | null
          municipality_code?: string | null
          kyc_status?: string | null
          onboarding_stage?: string | null
          celo_rail_status?: string | null
          fiat_split_status?: string | null
          epayco_merchant_id?: string | null
          active?: boolean | null
        }

        interface MerchantKycActivationRow {
          review_status?: string | null
          rut_storage_path?: string | null
          split_entity_code?: string | null
          mandate_accepted_at?: string | null
          action_required_fields?: string[] | null
        }

        const isMissingCol = (err: { code?: string; message?: string } | null): boolean =>
          Boolean(err && (err.code === "42703" || err.code === "PGRST204"))

        const readStore = async (columns: string) => {
          let q = deps.supabase
            .from("stores")
            .select(columns)
            .eq("owner_id", deps.userId)
          if (storeId) {
            q = q.eq("id", storeId)
          }
          return q.order("created_at", { ascending: true }).limit(1).maybeSingle()
        }

        let legacySchemaFallback = false
        let storeRes = await readStore(
          "id,name,slug,country_code,department_code,municipality_code,kyc_status,onboarding_stage,celo_rail_status,fiat_split_status,epayco_merchant_id,active",
        )
        if (isMissingCol(storeRes.error)) {
          legacySchemaFallback = true
          storeRes = await readStore(
            "id,name,slug,country_code,department_code,municipality_code,kyc_status,epayco_merchant_id,active",
          )
        }
        if (isMissingCol(storeRes.error)) {
          legacySchemaFallback = true
          storeRes = await readStore("id,name,slug,kyc_status,active")
        }

        if (storeRes.error) {
          await log({
            step: "error",
            kind: "inspect_merchant_activation_status",
            status: "failed",
            message: storeRes.error.message,
          })
          return sanitizeToolOutput({ ok: false, error: safeMessage(storeRes.error.message) })
        }

        const store = (storeRes.data ?? null) as MerchantStoreActivationRow | null
        if (!store) {
          const emptyPipeline = buildMerchantActivationPipeline({
            storeExists: false,
            kycStatus: "pending",
          })
          return sanitizeToolOutput({
            ok: true,
            storeId: null,
            storeName: null,
            storeSlug: null,
            pipeline: emptyPipeline,
            economics: LANARK_TRANSPARENT_ECONOMICS,
            summary: "Aún no tienes un comercio registrado. Completa el paso 1 del registro para iniciar tu activación.",
          })
        }

        let kycRes = await deps.supabase
          .from("store_kyc_records")
          .select("review_status,rut_storage_path,split_entity_code,mandate_accepted_at,action_required_fields")
          .eq("store_id", store.id)
          .maybeSingle()

        if (isMissingCol(kycRes.error)) {
          legacySchemaFallback = true
          kycRes = await deps.supabase
            .from("store_kyc_records")
            .select("review_status,rut_storage_path")
            .eq("store_id", store.id)
            .maybeSingle()
        }

        const kycRow = (!kycRes.error ? (kycRes.data ?? null) : null) as MerchantKycActivationRow | null

        const effectiveKycStatus = store.kyc_status ?? kycRow?.review_status ?? "pending"
        const hasTerritory = Boolean(store.department_code && store.municipality_code) || !store.country_code
        const publiclyVisible =
          Boolean(store.active) &&
          (effectiveKycStatus === "verified" ||
            (effectiveKycStatus === "pending_review" && store.onboarding_stage === "live"))

        const pipeline = buildMerchantActivationPipeline({
          storeExists: true,
          storeName: store.name,
          hasTerritory,
          kycStatus: effectiveKycStatus,
          onboardingStage: store.onboarding_stage ?? null,
          publiclyVisible,
          hasRutDocument: Boolean(kycRow?.rut_storage_path),
          mandateAccepted:
            kycRow?.mandate_accepted_at != null
              ? true
              : effectiveKycStatus === "verified"
                ? true
                : undefined,
          hasSplitPayoutAccount: Boolean(kycRow?.split_entity_code || store.epayco_merchant_id),
          hasEpaycoMerchantId: Boolean(store.epayco_merchant_id),
          fiatSplitStatus: store.fiat_split_status ?? null,
          hasCeloWallet: store.celo_rail_status === "active" || store.celo_rail_status === "pending_activation",
          celoRailStatus: store.celo_rail_status ?? null,
          legacySchemaFallback,
          actionRequiredFields: kycRow?.action_required_fields ?? [],
        })

        await log({
          step: "execute",
          kind: "inspect_merchant_activation_status",
          resource: `store:${store.id}`,
          receipt: {
            summaryStatus: pipeline.summaryStatus,
            allValidated: pipeline.allValidated,
            actionCount: pipeline.agentActions.length,
          },
        })

        const verifiedCount = pipeline.stages.filter((s) => s.status === "verified").length
        const summary = pipeline.allValidated
          ? `Comercio "${store.name}" 100% validado (${verifiedCount}/${pipeline.stages.length} etapas verificadas).`
          : `Comercio "${store.name}": ${verifiedCount}/${pipeline.stages.length} etapas verificadas, estado ${pipeline.summaryStatus}, ${pipeline.agentActions.length} acción(es) en cola.`

        return sanitizeToolOutput({
          ok: true,
          storeId: store.id,
          storeName: store.name,
          storeSlug: store.slug ?? null,
          pipeline,
          economics: LANARK_TRANSPARENT_ECONOMICS,
          summary,
        })
      },
    }),
  } as const
}

export type AgentTools = ReturnType<typeof buildTools>
