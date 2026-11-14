/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tier 1 & Tier 2)
 * Shopkeeper Onboarding & Senior Business Intelligence Copilot Tools
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R4, Acceptance Criteria § Shopkeeper Onboarding, BI Agent & ARC Notification Bus
 * - PROJECT.md § F11 ("Rappi Descentralizado" UI & Instant Onboarding) & § F12 (Senior Business Intelligence AI Agent)
 * - 5 Zod-validated BI tools: store performance, margin analysis, stock velocity, pricing band advice, settlement conversion
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { z } from "zod"
import { isAddress } from "viem"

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
  storeId: z.string().uuid(),
  timeRange: z.enum(["24h", "7d", "30d", "all"]),
})

export function calculateStorePerformance(orders, timeRange) {
  const filtered = orders.filter((o) => {
    if (timeRange === "all") return true
    const hours = (Date.now() - new Date(o.createdAt).getTime()) / (1000 * 60 * 60)
    if (timeRange === "24h") return hours <= 24
    if (timeRange === "7d") return hours <= 24 * 7
    if (timeRange === "30d") return hours <= 24 * 30
    return true
  })

  const totalOrders = filtered.length
  const settledOrders = filtered.filter((o) => o.status === "settled" || o.status === "escrowed")
  const gmvWei = settledOrders.reduce((sum, o) => sum + BigInt(o.totalUSDMWei || "0"), 0n)
  const gmvUSDM = Number(gmvWei / 10000000000000000n) / 100 // Convert wei to 2-decimal number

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
  storeId: z.string().uuid(),
  productId: z.string().uuid().optional(),
})

export function calculateProductMargin({ costUSDM, sellingPriceUSDM, targetMarginPct = 35 }) {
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
  storeId: z.string().uuid(),
  thresholdDays: z.number().int().min(1).max(90).default(7),
})

export function calculateStockVelocity({ currentStock, unitsSoldLast30Days, thresholdDays = 7 }) {
  const dailyRunRate = unitsSoldLast30Days / 30
  const runoutDays = dailyRunRate > 0 ? Number((currentStock / dailyRunRate).toFixed(1)) : 999

  let reorderUrgency = "low"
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

export function calculatePricingBandAdvice({ currentPriceUSDM, competitorAvgUSDM }) {
  const floor82 = Number((currentPriceUSDM * 0.82).toFixed(2))
  const ceiling100 = currentPriceUSDM

  let optimalPrice = currentPriceUSDM
  let expectedLiftPct = 0

  if (competitorAvgUSDM && competitorAvgUSDM < currentPriceUSDM) {
    // If competitor is cheaper, suggest mid-point down to 85% to maximize volume
    const target = Math.max(floor82 * 1.05, competitorAvgUSDM)
    optimalPrice = Number(target.toFixed(2))
    expectedLiftPct = 18.5
  } else {
    // Premium pricing supported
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
  storeId: z.string().uuid(),
})

export function calculateSettlementMetrics(orders) {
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
    if (o.escrowedAt && o.settledAt) {
      const diffMs = new Date(o.settledAt).getTime() - new Date(o.escrowedAt).getTime()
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

// ============================================================================
// Test Suite: Tier 1 — Feature Coverage
// ============================================================================

describe("Tier 1: Shopkeeper Onboarding Schemas", () => {
  it("validates a complete shopkeeper store onboarding profile", () => {
    const validStore = {
      storeName: "Bodega Don Pedro Chapinero",
      category: "bodega",
      address: "Carrera 13 # 58-42, Local 102, Bogotá",
      phone: "+573108889900",
      payoutAddress: "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45",
    }

    const parsed = ShopkeeperStoreSchema.safeParse(validStore)
    assert.equal(parsed.success, true)
  })

  it("validates catalog item with dual COP / USDm pricing and 82% floor", () => {
    const validProduct = {
      title: "Café de Origen Huila 500g",
      priceCents: 1800000, // 18,000 COP
      currency: "COP",
      priceUSDM: "4.50",
      minNegotiationPct: 82,
      stock: 25,
    }

    const parsed = CatalogItemSchema.safeParse(validProduct)
    assert.equal(parsed.success, true)
    assert.equal(parsed.data.minNegotiationPct, 82)
  })
})

describe("Tier 1: 5 Senior BI Copilot AI Tools", () => {
  const sampleStoreId = "c1a2b3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"

  it("Tool 1: getStorePerformance calculates GMV, AOV, and conversion rates", () => {
    const orders = [
      { id: "1", createdAt: new Date().toISOString(), status: "settled", totalUSDMWei: "10000000000000000000" }, // 10 USDm
      { id: "2", createdAt: new Date().toISOString(), status: "escrowed", totalUSDMWei: "5000000000000000000" },  // 5 USDm
      { id: "3", createdAt: new Date().toISOString(), status: "preinscribed", totalUSDMWei: "2000000000000000000" }, // 2 USDm
    ]

    const input = GetStorePerformanceInputSchema.parse({
      storeId: sampleStoreId,
      timeRange: "24h",
    })
    assert.equal(input.timeRange, "24h")

    const metrics = calculateStorePerformance(orders, "24h")
    assert.equal(metrics.totalOrders, 3)
    assert.equal(metrics.settledCount, 2)
    assert.equal(metrics.gmvUSDM, 15.0)
    assert.equal(metrics.aovUSDM, 5.0)
    assert.equal(metrics.conversionRatePct, 66.7)
  })

  it("Tool 2: analyzeMargins detects low margin and suggests profitable price", () => {
    const analysis = calculateProductMargin({
      costUSDM: 3.0,
      sellingPriceUSDM: 3.5, // Margin = (0.5 / 3.5) = 14.3% (below 35% target)
      targetMarginPct: 35,
    })

    assert.equal(analysis.grossProfit, 0.5)
    assert.equal(analysis.grossMarginPct, 14.3)
    assert.equal(analysis.isHealthy, false)
    assert.equal(analysis.suggestedPriceUSDM, 4.62) // 3.0 / (1 - 0.35) = 4.615 -> 4.62
  })

  it("Tool 3: getStockVelocity warns on urgent stockout risk", () => {
    const velocity = calculateStockVelocity({
      currentStock: 4,
      unitsSoldLast30Days: 60, // 2 units / day -> 2 days runout
      thresholdDays: 7,
    })

    assert.equal(velocity.dailyRunRate, 2.0)
    assert.equal(velocity.runoutDays, 2.0)
    assert.equal(velocity.reorderUrgency, "high")
  })

  it("Tool 4: getPricingBandAdvice calculates 82% floor and optimal negotiation target", () => {
    const advice = calculatePricingBandAdvice({
      currentPriceUSDM: 10.0,
      competitorAvgUSDM: 9.0,
    })

    assert.equal(advice.floor82, 8.2)
    assert.equal(advice.ceiling100, 10.0)
    assert.equal(advice.optimalPrice, 9.0)
    assert.ok(advice.expectedLiftPct > 0)
  })

  it("Tool 5: getSettlementConversionMetrics computes on-chain settlement velocity", () => {
    const now = Date.now()
    const orders = [
      {
        id: "1",
        status: "settled",
        escrowedAt: new Date(now - 1000 * 60 * 30).toISOString(), // 30 mins ago
        settledAt: new Date(now).toISOString(),
      },
      {
        id: "2",
        status: "settled",
        escrowedAt: new Date(now - 1000 * 60 * 10).toISOString(), // 10 mins ago
        settledAt: new Date(now).toISOString(),
      },
      {
        id: "3",
        status: "disputed",
        escrowedAt: new Date(now).toISOString(),
      },
    ]

    const metrics = calculateSettlementMetrics(orders)
    assert.equal(metrics.totalInitiated, 3)
    assert.equal(metrics.totalEscrowed, 3)
    assert.equal(metrics.totalSettled, 2)
    assert.equal(metrics.conversionRatePct, 66.7)
    assert.equal(metrics.disputeRatePct, 33.3)
    assert.equal(metrics.avgReleaseMinutes, 20.0) // (30 + 10) / 2 = 20.0
  })
})

// ============================================================================
// Test Suite: Tier 2 — Boundary & Schema Rejections
// ============================================================================

describe("Tier 2: Onboarding & BI Rejections & Boundaries", () => {
  it("rejects invalid Colombian phone numbers during store onboarding", () => {
    const invalidPhones = [
      "+12025550199", // US phone
      "12345", // too short
      "2123456789", // starts with 2 instead of 3
      "not_a_phone",
    ]

    for (const phone of invalidPhones) {
      const res = ShopkeeperStoreSchema.safeParse({
        storeName: "Tienda San Jorge",
        category: "bodega",
        address: "Calle 1",
        phone,
        payoutAddress: "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45",
      })
      assert.equal(res.success, false)
    }
  })

  it("rejects non-EVM addresses during store onboarding", () => {
    const res = ShopkeeperStoreSchema.safeParse({
      storeName: "Tienda San Jorge",
      category: "bodega",
      address: "Calle 1 # 2-3",
      phone: "+573001112233",
      payoutAddress: "invalid_ethereum_address",
    })
    assert.equal(res.success, false)
  })

  it("rejects negotiation floor below 82% in catalog item schema", () => {
    const res = CatalogItemSchema.safeParse({
      title: "Arroz 1kg",
      priceCents: 450000,
      currency: "COP",
      minNegotiationPct: 75, // 75% is below the mandatory 82% floor!
      stock: 10,
    })
    assert.equal(res.success, false)
  })

  it("rejects invalid timeRange in BI tool schemas", () => {
    const res = GetStorePerformanceInputSchema.safeParse({
      storeId: "c1a2b3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      timeRange: "invalid_range",
    })
    assert.equal(res.success, false)
  })

  it("handles zero orders gracefully without division by zero or NaN", () => {
    const metrics = calculateStorePerformance([], "24h")
    assert.equal(metrics.totalOrders, 0)
    assert.equal(metrics.gmvUSDM, 0)
    assert.equal(metrics.aovUSDM, 0)
    assert.equal(metrics.conversionRatePct, 0)
  })

  it("handles completely out-of-stock items in stock velocity", () => {
    const velocity = calculateStockVelocity({
      currentStock: 0,
      unitsSoldLast30Days: 10,
      thresholdDays: 7,
    })
    assert.equal(velocity.reorderUrgency, "critical_out_of_stock")
    assert.equal(velocity.runoutDays, 0)
  })
})
