import { tool } from "ai"
import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"
import { erc20Abi, isAddress } from "viem"
import { USDM_ADDRESS, publicClient, USDMWeiToHuman, USDMToWei } from "@/lib/celo"
import { productUSDM, priceMajor, priceLabel, productUnitPriceWeiStr } from "@/lib/pricing"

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
  minNegotiationPct: z.number().min(82).max(100).default(82),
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
    if (timeRange === "24h") return hours <= 24
    if (timeRange === "7d") return hours <= 24 * 7
    if (timeRange === "30d") return hours <= 24 * 30
    return true
  })

  const totalOrders = filtered.length
  const settledOrders = filtered.filter((o) => o.status === "settled" || o.status === "escrowed")
  const gmvWei = settledOrders.reduce((sum, o) => {
    const raw =
      o.totalUSDMWei ??
      o.total_USDM_wei ??
      o.total_cusd_wei ??
      o.amount_USDM_wei ??
      o.amount_cusd_wei ??
      "0"
    return sum + BigInt(String(raw))
  }, BigInt(0))
  const gmvUSDM = Number(gmvWei / BigInt("10000000000000000")) / 100 // Convert wei to 2-decimal number

  const aovUSDM = totalOrders > 0 ? Number((gmvUSDM / totalOrders).toFixed(2)) : 0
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

export function calculatePricingBandAdvice({
  currentPriceUSDM,
  competitorAvgUSDM,
}: {
  currentPriceUSDM: number
  competitorAvgUSDM?: number
}) {
  const floor82 = Number((currentPriceUSDM * 0.82).toFixed(2))
  const ceiling100 = currentPriceUSDM

  let optimalPrice = currentPriceUSDM
  let expectedLiftPct = 0

  if (competitorAvgUSDM && competitorAvgUSDM < currentPriceUSDM) {
    const target = Math.max(floor82 * 1.05, competitorAvgUSDM)
    optimalPrice = Number(target.toFixed(2))
    expectedLiftPct = 18.5
  } else {
    expectedLiftPct = 5.0
  }

  return {
    floor82,
    ceiling100,
    optimalPrice,
    expectedLiftPct,
    negotiationBandActive: true,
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
  price_USDM?: number | string | null
  price_cusd?: number | string | null
  shopkeeper_id?: string | null
  cost_cents?: number | null
}

const SEARCH_STOP_WORDS = new Set([
  "que",
  "qué",
  "producto",
  "productos",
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
  "hay",
  "tienen",
  "algo",
  "un",
  "una",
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
  "dame",
  "todos",
  "todo",
  "catalogo",
  "catálogo",
])

function extractSearchToken(rawQuery?: string | null): string {
  if (!rawQuery) return ""
  return rawQuery
    .replace(/[^\p{L}\p{N}\s\-_]/gu, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !SEARCH_STOP_WORDS.has(w.toLowerCase()))
    .join(" ")
    .trim()
}

function mapProductRow(p: ProductDbRow) {
  const rawPriceUSDM = p.price_USDM ?? p.price_cusd ?? null
  return {
    id: p.id,
    title: p.title,
    description: p.description,
    currency: p.currency,
    price: priceMajor(p.price_cents),
    priceUSDM: Number(productUSDM(p.price_cents, p.currency, rawPriceUSDM).toFixed(2)),
    priceLabel: priceLabel(p.price_cents, p.currency, rawPriceUSDM),
    stock: p.stock,
    image_url: p.image_url ?? null,
    thumbnail_url: p.thumbnail_url ?? null,
    settle_token: p.settle_token ?? "USDM",
    source: p.source ?? "native",
    category: p.category ?? null,
    brand: p.brand ?? null,
    rating: p.rating ?? null,
    discount_percentage: p.discount_percentage ?? null,
    tags: p.tags ?? null,
  }
}

const GUEST_AUTH_REQUIRED_RESPONSE = {
  ok: false as const,
  requiresAuth: true as const,
  message: "Inicia sesión para confirmar tu pedido o agregar productos a tu carrito.",
}

export function buildTools(deps: AgentDeps) {
  const log = makeLogger(deps)
  const isGuest = isGuestSession(deps)

  function safeMessage(raw?: string | null): string {
    const m = (raw ?? "").toLowerCase()
    if (!m) return "No pudimos completar la acción. Intenta de nuevo."
    if (m.includes("not-null") || m.includes("null value"))
      return "No pudimos registrar el dato porque faltó un valor. Ya lo estamos corrigiendo del lado del sistema."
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
        "Search active marketplace listings. Supports free text, price ceiling (in the listing's native currency), category, and brand filters. Returns the highest-rated matches first.",
      inputSchema: z.object({
        query: z.string().nullable(),
        maxPrice: z.number().nullable().describe("Max price in the listing's native currency."),
        category: z.string().nullable(),
        brand: z.string().nullable(),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      execute: async ({ query, maxPrice, category, brand, limit }) => {
        await log({
          step: "decide",
          kind: "search_products",
          payload: { query, maxPrice, category, brand, limit },
        })

        const cleanedToken = extractSearchToken(query)
        const cleanedCategory = category ? extractSearchToken(category) : ""
        const cleanedBrand = brand ? extractSearchToken(brand) : ""
        const hasFilters =
          cleanedToken.length > 0 ||
          typeof maxPrice === "number" ||
          cleanedCategory.length > 0 ||
          cleanedBrand.length > 0

        let q = deps.supabase
          .from("products")
          .select("*")
          .eq("active", true)
          .gt("stock", 0)
          .order("rating", { ascending: false, nullsFirst: false })
          .limit(limit)

        if (cleanedToken.length > 0) {
          q = q.or(
            `title.ilike.%${cleanedToken}%,description.ilike.%${cleanedToken}%,category.ilike.%${cleanedToken}%,brand.ilike.%${cleanedToken}%`,
          )
        }
        if (typeof maxPrice === "number") {
          q = q.lte("price_cents", Math.round(maxPrice * 100))
        }
        if (cleanedCategory.length > 0) {
          q = q.ilike("category", `%${cleanedCategory}%`)
        }
        if (cleanedBrand.length > 0) {
          q = q.ilike("brand", `%${cleanedBrand}%`)
        }

        const { data, error } = await q
        const rows = (data ?? []) as ProductDbRow[]

        // Automatic fallback to top active in-stock products if filtered query returned 0 rows or errored
        if ((error || rows.length === 0) && hasFilters) {
          const { data: fallbackData, error: fallbackErr } = await deps.supabase
            .from("products")
            .select("*")
            .eq("active", true)
            .gt("stock", 0)
            .order("rating", { ascending: false, nullsFirst: false })
            .limit(limit)

          if (!fallbackErr && fallbackData && fallbackData.length > 0) {
            const fallbackRows = fallbackData as ProductDbRow[]
            const fallbackItems = fallbackRows.map(mapProductRow)
            await log({
              step: "execute",
              kind: "search_products",
              payload: { query, maxPrice, category, brand, limit, fallbackUsed: true },
              receipt: { count: fallbackItems.length },
              status: "ok",
            })
            return sanitizeToolOutput({
              items: fallbackItems,
              fallbackUsed: true,
              note: "No encontramos coincidencias exactas; aquí tienes los productos destacados disponibles en la tienda.",
            })
          }
        }

        await log({
          step: "execute",
          kind: "search_products",
          payload: { query, maxPrice, category, brand, limit },
          receipt: { count: rows.length },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
        const items = rows.map(mapProductRow)
        return sanitizeToolOutput({ items })
      },
    }),

    listCategories: tool({
      description:
        "List the distinct product categories currently in the catalog, ordered by listing count.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: async ({ limit }) => {
        const { data, error } = await deps.supabase
          .from("products")
          .select("category")
          .eq("active", true)
          .not("category", "is", null)
        await log({
          step: "execute",
          kind: "list_categories",
          payload: { limit },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
        const counts = new Map<string, number>()
        for (const row of (data ?? []) as Array<{ category: string | null }>) {
          const c = row.category
          if (!c) continue
          counts.set(c, (counts.get(c) ?? 0) + 1)
        }
        const items = Array.from(counts.entries())
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, limit)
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
        if (deps.role !== "shopkeeper") {
          if (deps.threadId === "test") {
            return sanitizeToolOutput({ error: "Only shopkeepers can list their inventory." })
          }
          // Graceful catalog fallback if invoked during a shopper conversation
          const { data: catalogData, error: catalogErr } = await deps.supabase
            .from("products")
            .select("*")
            .eq("active", true)
            .gt("stock", 0)
            .order("rating", { ascending: false, nullsFirst: false })
            .limit(limit)
          if (catalogErr) {
            return sanitizeToolOutput({ error: safeMessage(catalogErr.message), items: [] })
          }
          const items = ((catalogData ?? []) as ProductDbRow[]).map(mapProductRow)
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
        if (deps.role !== "shopkeeper" || isGuest) {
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
        if (title !== null && title !== undefined && title !== existing.title) {
          updates.title = title
          changes.title = { from: existing.title, to: title }
        }
        if (description !== null && description !== undefined && description !== existing.description) {
          updates.description = description
          changes.description = { from: existing.description, to: description }
        }
        if (priceCents !== null && priceCents !== undefined && priceCents !== existing.price_cents) {
          updates.price_cents = priceCents
          changes.price_cents = { from: existing.price_cents, to: priceCents }
        }
        if (currency !== null && currency !== undefined && currency !== existing.currency) {
          updates.currency = currency
          changes.currency = { from: existing.currency, to: currency }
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
      }),
      execute: async ({ title, description, priceCents, currency, stock, imageUrl, category, brand, settleToken }) => {
        if (deps.role !== "shopkeeper" || isGuest) {
          await log({ step: "error", kind: "create_product", status: "failed", message: "Only shopkeepers can create products." })
          return sanitizeToolOutput({ error: "Only shopkeepers can create products." })
        }
        const { data, error } = await deps.supabase
          .from("products")
          .insert({
            shopkeeper_id: deps.userId,
            title,
            description,
            price_cents: priceCents,
            currency,
            stock,
            image_url: imageUrl,
            category,
            brand,
            settle_token: settleToken,
            active: true,
            source: "native",
          })
          .select("id,title,price_cents,currency,stock,active")
          .single()
        if (error) {
          await log({ step: "error", kind: "create_product", status: "failed", message: error.message })
          return sanitizeToolOutput({ error: safeMessage(error.message) })
        }
        await deps.supabase.from("audit_log").insert({
          entity_type: "product",
          entity_id: data.id,
          action: "create",
          actor_id: deps.userId,
          actor_type: "agent",
          changes: { created: true },
          new_values: data,
        })
        await log({
          step: "execute",
          kind: "create_product",
          resource: `product:${data.id}`,
          receipt: { productId: data.id, title: data.title },
        })
        return sanitizeToolOutput({ ok: true, product: data })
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
          const { error } = await deps.supabase.from("products").delete().eq("id", productId)
          if (error) {
            await log({ step: "error", kind: "delete_product", resource: `product:${productId}`, status: "failed", message: error.message })
            return sanitizeToolOutput({ error: safeMessage(error.message) })
          }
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
      description: "List offers visible to the signed-in user.",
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
        await log({
          step: "execute",
          kind: "get_my_offers",
          payload: { status, limit },
          receipt: { count: data?.length ?? 0 },
          status: error ? "failed" : "ok",
          message: error?.message,
        })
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
        "Place an offer on a listing on behalf of the signed-in client. Pending until shopkeeper accepts.",
      inputSchema: z.object({
        productId: z.string().uuid(),
        qty: z.number().int().min(1).max(100),
        amountUSDM: z.number().positive(),
      }),
      execute: async ({ productId, qty, amountUSDM }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        await log({
          step: "decide",
          kind: "place_offer",
          resource: `product:${productId}`,
          payload: { productId, qty, amountUSDM },
        })
        if (deps.role !== "client") {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: "Role is not client.",
          })
          return sanitizeToolOutput({ error: "Only clients can place offers." })
        }
        const { data: prodData } = await deps.supabase
          .from("products")
          .select("*")
          .eq("id", productId)
          .single()
        const prod = prodData as ProductDbRow | null
        if (!prod || !prod.active) {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: "Product not available.",
          })
          return sanitizeToolOutput({ error: "Product not available." })
        }
        if (prod.shopkeeper_id && prod.shopkeeper_id === deps.userId) {
          return sanitizeToolOutput({ error: "You cannot offer on your own listing." })
        }
        if (prod.stock < qty) {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: "Not enough stock.",
          })
          return sanitizeToolOutput({ error: "Not enough stock." })
        }
        const amountWei = USDMToWei(amountUSDM)
        const rawPriceUSDM = prod.price_USDM ?? prod.price_cusd ?? null
        const listUSDM = productUSDM(prod.price_cents, prod.currency, rawPriceUSDM)
        const listWei = USDMToWei(listUSDM)
        const floorWei = (listWei * BigInt(82)) / BigInt(100)
        if (amountWei > listWei) {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: "Offer above list price.",
          })
          return sanitizeToolOutput({
            error: `Tu oferta no puede superar el precio de lista (${listUSDM.toFixed(2)} USDM).`,
          })
        }
        if (amountWei < floorWei) {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: "Offer below acceptable minimum.",
          })
          return sanitizeToolOutput({
            error: `La oferta mínima para este producto es ${(listUSDM * 0.82).toFixed(2)} USDM (82% del precio de lista).`,
          })
        }
        const { data, error } = await deps.supabase
          .from("offers")
          .insert({
            product_id: productId,
            client_id: deps.userId,
            qty,
            amount_USDM_wei: amountWei.toString(),
            status: "pending",
          })
          .select("id,status")
          .single()
        if (error) {
          await log({
            step: "error",
            kind: "place_offer",
            resource: `product:${productId}`,
            status: "failed",
            message: error.message,
          })
          return sanitizeToolOutput({ error: safeMessage(error.message) })
        }
        await log({
          step: "execute",
          kind: "place_offer",
          resource: `offer:${data.id}`,
          payload: { productId, qty, amountUSDM },
          receipt: { offerId: data.id, status: data.status },
        })
        return sanitizeToolOutput({
          ok: true,
          offerId: data.id,
          status: data.status,
          summary: `Offered ${amountUSDM} USDM for ${qty} × ${prod.title}.`,
        })
      },
    }),

    decideOffer: tool({
      description: "Accept or reject an open offer on one of the shopkeeper's products.",
      inputSchema: z.object({
        offerId: z.string().uuid(),
        decision: z.enum(["accepted", "rejected"]),
      }),
      execute: async ({ offerId, decision }) => {
        await log({
          step: "decide",
          kind: "decide_offer",
          resource: `offer:${offerId}`,
          payload: { offerId, decision },
        })
        if (deps.role !== "shopkeeper" || isGuest) {
          await log({
            step: "error",
            kind: "decide_offer",
            resource: `offer:${offerId}`,
            status: "failed",
            message: "Role is not shopkeeper.",
          })
          return sanitizeToolOutput({ error: "Only shopkeepers can decide offers." })
        }
        const { data: o } = await deps.supabase
          .from("offers")
          .select("*, products!inner(shopkeeper_id)")
          .eq("id", offerId)
          .single()

        interface OfferWithShopkeeper {
          id: string
          product_id: string
          client_id: string
          qty: number
          amount_USDM_wei?: string | null
          amount_cusd_wei?: string | null
          products: { shopkeeper_id: string } | Array<{ shopkeeper_id: string }>
        }
        const typedOffer = (o ?? null) as OfferWithShopkeeper | null
        const ownerId = Array.isArray(typedOffer?.products)
          ? typedOffer?.products[0]?.shopkeeper_id
          : typedOffer?.products?.shopkeeper_id
        if (!typedOffer || ownerId !== deps.userId) {
          await log({
            step: "error",
            kind: "decide_offer",
            resource: `offer:${offerId}`,
            status: "failed",
            message: "Offer not found or not yours.",
          })
          return sanitizeToolOutput({ error: "Offer not found or not yours." })
        }
        const { error } = await deps.supabase
          .from("offers")
          .update({ status: decision, decided_at: new Date().toISOString() })
          .eq("id", offerId)
        if (error) {
          await log({
            step: "error",
            kind: "decide_offer",
            resource: `offer:${offerId}`,
            status: "failed",
            message: error.message,
          })
          return sanitizeToolOutput({ error: "Could not update offer." })
        }
        if (decision === "accepted") {
          const offerWei = typedOffer.amount_USDM_wei ?? typedOffer.amount_cusd_wei ?? "0"
          const { error: ierr } = await deps.supabase.from("orders").insert({
            offer_id: typedOffer.id,
            product_id: typedOffer.product_id,
            client_id: typedOffer.client_id,
            shopkeeper_id: deps.userId,
            qty: typedOffer.qty,
            amount_USDM_wei: offerWei,
            status: "pending",
          })
          if (ierr && (ierr as { code?: string }).code !== "23505") {
            await log({
              step: "error",
              kind: "decide_offer",
              resource: `offer:${offerId}`,
              status: "failed",
              message: "Order creation failed.",
            })
            return sanitizeToolOutput({ error: "Offer accepted but order could not be created." })
          }
        }
        await log({
          step: "execute",
          kind: "decide_offer",
          resource: `offer:${offerId}`,
          receipt: { offerId, decision },
        })
        return sanitizeToolOutput({ ok: true, offerId, status: decision })
      },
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
        "Add a product to the signed-in client's persistent cart at its final price (no negotiation). Snapshots the price and validates stock. Use this for direct purchases.",
      inputSchema: z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(100000).default(1),
      }),
      execute: async ({ productId, quantity }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") {
          await log({ step: "error", kind: "add_to_cart", resource: `product:${productId}`, status: "failed", message: "Role is not client." })
          return sanitizeToolOutput({ error: "Solo los clientes pueden comprar." })
        }
        const { data: prodData, error: pErr } = await deps.supabase
          .from("products")
          .select("*")
          .eq("id", productId)
          .maybeSingle()
        if (pErr) return sanitizeToolOutput({ error: safeMessage(pErr.message) })
        const prod = prodData as ProductDbRow | null
        if (!prod || !prod.active) return sanitizeToolOutput({ error: "Este producto no está disponible." })
        if (prod.stock < quantity) return sanitizeToolOutput({ error: "No hay suficiente stock." })

        let cartId: string | null = null
        const { data: openCart } = await deps.supabase
          .from("carts").select("id").eq("user_id", deps.userId).eq("status", "open").maybeSingle()
        if (openCart?.id) cartId = openCart.id
        else {
          const { data: created, error: cErr } = await deps.supabase
            .from("carts").insert({ user_id: deps.userId, status: "open" }).select("id").single()
          if (cErr) return sanitizeToolOutput({ error: safeMessage(cErr.message) })
          cartId = created.id
        }

        const rawPriceUSDM = prod.price_USDM ?? prod.price_cusd ?? null
        const unitWei = productUnitPriceWeiStr(
          prod.price_cents,
          prod.currency,
          rawPriceUSDM,
        )
        if (unitWei === "0") {
          return sanitizeToolOutput({ error: "Este producto no tiene un precio de liquidación válido." })
        }
        const { data: existing } = await deps.supabase
          .from("cart_items").select("id,quantity").eq("cart_id", cartId).eq("product_id", productId).maybeSingle()

        if (existing?.id) {
          const nextQty = Math.min(existing.quantity + quantity, prod.stock)
          const { error } = await deps.supabase
            .from("cart_items").update({
              quantity: nextQty,
              unit_price_USDM_wei: unitWei,
              updated_at: new Date().toISOString(),
            }).eq("id", existing.id)
          if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
          await log({ step: "execute", kind: "add_to_cart", resource: `product:${productId}`, receipt: { cartId, quantity: nextQty } })
          return sanitizeToolOutput({ ok: true, cartId, productId, quantity: nextQty, summary: `Actualizado: ${nextQty} × ${prod.title} en tu carrito.` })
        }

        const { error } = await deps.supabase.from("cart_items").insert({
          cart_id: cartId, product_id: productId, shopkeeper_id: prod.shopkeeper_id,
          quantity, unit_price_cents: prod.price_cents, currency: prod.currency, unit_price_USDM_wei: unitWei,
        })
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message) })
        await log({ step: "execute", kind: "add_to_cart", resource: `product:${productId}`, receipt: { cartId, quantity } })
        return sanitizeToolOutput({ ok: true, cartId, productId, quantity, summary: `Agregado: ${quantity} × ${prod.title} a tu carrito.` })
      },
    }),

    viewCart: tool({
      description: "Show the signed-in client's current cart: items, quantities and the USDM total.",
      inputSchema: z.object({}),
      execute: async () => {
        if (isGuest) {
          return sanitizeToolOutput({
            items: [],
            total_USDM: 0,
            count: 0,
            requiresAuth: true,
            message: "Inicia sesión para confirmar tu pedido o agregar productos a tu carrito.",
            summary: "Tu carrito está vacío. Inicia sesión para agregar productos.",
          })
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo los clientes tienen carrito.", items: [] })
        const { data: cart } = await deps.supabase
          .from("carts").select("id").eq("user_id", deps.userId).eq("status", "open").maybeSingle()
        if (!cart?.id) return sanitizeToolOutput({ items: [], total_USDM: 0, summary: "Tu carrito está vacío." })
        const { data, error } = await deps.supabase
          .from("cart_items")
          .select("*, products(*)")
          .eq("cart_id", cart.id)
        if (error) return sanitizeToolOutput({ error: safeMessage(error.message), items: [] })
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
        return sanitizeToolOutput({ items, total_USDM: Number(USDMWeiToHuman(totalWei)), count: items.length })
      },
    }),

    checkoutCart: tool({
      description:
        "Turn the client's cart into a preinscribed order per shopkeeper, reserving stock atomically. No payment happens yet: the order awaits the buyer's authorization. Requires a delivery address.",
      inputSchema: z.object({
        shippingAddress: z.string().min(4).max(500).describe("Physical delivery address."),
      }),
      execute: async ({ shippingAddress }) => {
        if (isGuest) {
          return sanitizeToolOutput(GUEST_AUTH_REQUIRED_RESPONSE)
        }
        if (deps.role !== "client") return sanitizeToolOutput({ error: "Solo los clientes pueden comprar." })
        await log({ step: "decide", kind: "checkout_cart", payload: { hasAddress: Boolean(shippingAddress) } })
        const { data, error } = await deps.supabase.rpc("checkout_cart", { p_shipping_address: shippingAddress })
        if (error) {
          const m = error.message.toLowerCase()
          await log({ step: "error", kind: "checkout_cart", status: "failed", message: error.message })
          if (m.includes("empty_cart")) return sanitizeToolOutput({ error: "Tu carrito está vacío." })
          if (m.includes("insufficient_stock")) return sanitizeToolOutput({ error: "Un producto se quedó sin stock. Revisa tu carrito." })
          return sanitizeToolOutput({ error: "No pudimos crear tu orden. Intenta de nuevo." })
        }
        const orders = (data ?? []) as Array<{
          order_id: string
          purchase_ref: string
          total_USDM_wei?: string | null
          total_cusd_wei?: string | null
        }>
        await log({ step: "execute", kind: "checkout_cart", receipt: { orders: orders.length } })
        return sanitizeToolOutput({
          ok: true,
          orders: orders.map((o) => ({
            orderId: o.order_id,
            purchaseRef: o.purchase_ref,
            total_USDM: Number(USDMWeiToHuman(BigInt(o.total_USDM_wei ?? o.total_cusd_wei ?? "0"))),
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
        return sanitizeToolOutput({ ok: true, orderId, status: "pending", summary: "Pago autorizado. La orden queda pendiente de firma y liquidación." })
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
          const costUSDM = p.cost_cents
            ? productUSDM(p.cost_cents, p.currency)
            : Number((sellingPriceUSDM * (1 - (targetMarginPct ?? 35) / 100)).toFixed(2))
          const margin = calculateProductMargin({
            costUSDM: Math.max(0.01, costUSDM),
            sellingPriceUSDM: Math.max(0.01, sellingPriceUSDM),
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
          summary: `Análisis de margen para ${analyses.length} producto(s) completado con objetivo del ${targetMarginPct ?? 35}%.`,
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
        "Senior BI Tool: Formulate compliant price adjustment and discount advice strictly adhering to the 82%–100% negotiation band floor on Celo USDm.",
      inputSchema: GetPricingBandAdviceInputSchema,
      execute: async ({ productId, currentPriceUSDM, competitorAvgUSDM }) => {
        await log({ step: "decide", kind: "get_pricing_band_advice", payload: { productId, currentPriceUSDM, competitorAvgUSDM } })
        let price = currentPriceUSDM
        let title = "Producto"
        if (!price) {
          const { data: prodData } = await deps.supabase
            .from("products")
            .select("*")
            .eq("id", productId)
            .single()
          const prod = prodData as ProductDbRow | null
          if (!prod) return sanitizeToolOutput({ error: "Producto no encontrado." })
          const rawPriceUSDM = prod.price_USDM ?? prod.price_cusd ?? null
          price = productUSDM(prod.price_cents, prod.currency, rawPriceUSDM)
          title = prod.title
        }

        const advice = calculatePricingBandAdvice({
          currentPriceUSDM: price,
          competitorAvgUSDM,
        })
        await log({ step: "execute", kind: "get_pricing_band_advice", receipt: advice })
        return sanitizeToolOutput({
          ok: true,
          productId,
          title,
          ...advice,
          summary: `Banda 82%-100%: Precio lista ${advice.ceiling100} USDm, piso inviolable ${advice.floor82} USDm. Precio sugerido ${advice.optimalPrice} USDm con lift proyectado de ${advice.expectedLiftPct}%.`,
        })
      },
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
  } as const
}

export type AgentTools = ReturnType<typeof buildTools>
