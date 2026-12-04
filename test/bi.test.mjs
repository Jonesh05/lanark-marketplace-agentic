/**
 * Exercise production BI/schema exports, not copies of their implementation.
 * No network, credentials, settlement transactions or database required.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
export const {
  COLOMBIAN_PHONE_RE,
  ShopkeeperStoreSchema,
  CatalogItemSchema,
  GetStorePerformanceInputSchema,
  calculateStorePerformance,
  AnalyzeMarginsInputSchema,
  calculateProductMargin,
  GetStockVelocityInputSchema,
  calculateStockVelocity,
  GetPricingBandAdviceInputSchema,
  calculatePricingBandAdvice,
  GetSettlementConversionMetricsInputSchema,
  calculateSettlementMetrics,
} = jiti("../lib/agent/tools.ts")
const { buildTools } = jiti("../lib/agent/tools.ts")

describe("production catalog and BI schemas", () => {
  const product = { title: "Arroz 1kg", priceCents: 450000, currency: "COP", stock: 10 }

  it("accepts fixed-price catalog items without a negotiation input or default", () => {
    const result = CatalogItemSchema.parse(product)
    assert.equal("minNegotiationPct" in result, false)
    assert.equal(result.priceCents, product.priceCents)
  })

  it("keeps legacy negotiation input inert without enforcing an obsolete floor", () => {
    for (const minNegotiationPct of [0, 75, 82, 100]) {
      const result = CatalogItemSchema.parse({ ...product, minNegotiationPct })
      assert.equal(result.priceCents, product.priceCents)
    }
  })

  it("still rejects invalid prices, stocks and time ranges", () => {
    assert.equal(CatalogItemSchema.safeParse({ ...product, priceCents: -1 }).success, false)
    assert.equal(CatalogItemSchema.safeParse({ ...product, stock: -1 }).success, false)
    assert.equal(GetStorePerformanceInputSchema.safeParse({ timeRange: "invalid_range" }).success, false)
    assert.equal(GetStockVelocityInputSchema.safeParse({ thresholdDays: 0 }).success, false)
  })

  it("rejects invalid onboarding contact and wallet fields without PII fixtures", () => {
    assert.equal(COLOMBIAN_PHONE_RE.test("not_a_phone"), false)
    assert.equal(ShopkeeperStoreSchema.shape.phone.safeParse("not_a_phone").success, false)
    assert.equal(ShopkeeperStoreSchema.shape.payoutAddress.safeParse("invalid_address").success, false)
  })
})

describe("production BI calculations", () => {
  it("calculates existing store metrics and handles empty orders", () => {
    const orders = [
      { createdAt: new Date().toISOString(), status: "settled", totalUSDMWei: "10000000000000000000" },
      { createdAt: new Date().toISOString(), status: "escrowed", totalUSDMWei: "5000000000000000000" },
      { createdAt: new Date().toISOString(), status: "preinscribed", totalUSDMWei: "2000000000000000000" },
    ]
    const metrics = calculateStorePerformance(orders, "24h")
    assert.equal(metrics.gmvUSDM, 15)
    assert.equal(metrics.aovUSDM, 7.5)
    assert.equal(metrics.conversionRatePct, 66.7)
    assert.equal(calculateStorePerformance([], "24h").conversionRatePct, 0)
  })

  it("uses the same paid statuses as merchant BI and excludes unpaid orders from AOV", () => {
    const metrics = calculateStorePerformance([
      { status: "confirmed", totalUSDMWei: "5000000000000000000" },
      { status: "settled", totalUSDMWei: "10000000000000000000" },
      { status: "pending", totalUSDMWei: "99000000000000000000" },
    ], "all")
    assert.equal(metrics.gmvUSDM, 15)
    assert.equal(metrics.settledCount, 2)
    assert.equal(metrics.aovUSDM, 7.5)
  })

  it("calculates margins only from supplied costs, not demand forecasts", () => {
    const margin = calculateProductMargin({ costUSDM: 3, sellingPriceUSDM: 3.5, targetMarginPct: 35 })
    assert.equal(margin.grossProfit, 0.5)
    assert.equal(margin.grossMarginPct, 14.3)
    assert.equal(margin.suggestedPriceUSDM, 4.62)
    assert.throws(() => calculateProductMargin({ costUSDM: 3, sellingPriceUSDM: 0 }), /invalid_price/)
  })

  it("reports missing costs as unavailable instead of fabricating a margin", async () => {
    const products = [
      { id: "missing", title: "Arroz", price_cents: 1000, currency: "USD", cost_cents: null },
      { id: "known", title: "Panela", price_cents: 1000, currency: "USD", cost_cents: 600 },
      { id: "zero", title: "Muestra", price_cents: 1000, currency: "USD", cost_cents: 0 },
    ]
    const supabase = {
      from(table) {
        if (table === "agent_actions") return { insert: async () => ({ error: null }) }
        assert.equal(table, "products")
        const query = {
          select: () => query,
          eq: () => query,
          then: (resolve) => Promise.resolve({ data: products, error: null }).then(resolve),
        }
        return query
      },
    }
    const tools = buildTools({ supabase, userId: "seller", role: "shopkeeper", threadId: "test", isGuest: false })
    const result = await tools.analyzeMargins.execute({ targetMarginPct: 35 })
    assert.equal(result.products[0].grossMarginPct, null)
    assert.equal(result.products[0].suggestedPriceUSDM, null)
    assert.match(result.products[0].explanation, /no disponible/)
    assert.equal(result.products[1].grossMarginPct, 40)
    assert.equal(result.products[2].grossMarginPct, 100)
  })

  it("retains inventory velocity calculation for real sales counts", () => {
    const result = calculateStockVelocity({ currentStock: 4, unitsSoldLast30Days: 60, thresholdDays: 7 })
    assert.equal(result.dailyRunRate, 2)
    assert.equal(result.runoutDays, 2)
    assert.equal(result.reorderUrgency, "high")
    assert.equal(calculateStockVelocity({ currentStock: 0, unitsSoldLast30Days: 10 }).reorderUrgency, "critical_out_of_stock")
  })

  it("returns unavailable/null pricing advice for every former heuristic branch", () => {
    for (const competitorAvgUSDM of [undefined, 1, 9, 10, 20]) {
      const result = calculatePricingBandAdvice({ currentPriceUSDM: 10, competitorAvgUSDM })
      assert.equal(result.ok, false)
      assert.equal(result.error, "pricing_advice_unavailable")
      assert.equal(result.expectedLiftPct, null)
      assert.equal(result.optimalPrice, null)
      assert.equal(result.floor82, null)
      assert.equal(result.ceiling100, null)
      assert.equal(result.negotiationBandActive, false)
      assert.match(result.explanation, /modelo validado/)
    }
  })

  it("preserves settlement metric calculation without executing settlement", () => {
    const now = Date.now()
    const metrics = calculateSettlementMetrics([
      { id: "1", status: "settled", escrowedAt: new Date(now - 1800000).toISOString(), settledAt: new Date(now).toISOString() },
      { id: "2", status: "settled", escrowedAt: new Date(now - 600000).toISOString(), settledAt: new Date(now).toISOString() },
      { id: "3", status: "disputed" },
    ])
    assert.equal(metrics.totalInitiated, 3)
    assert.equal(metrics.totalSettled, 2)
    assert.equal(metrics.avgReleaseMinutes, 20)
    assert.equal(metrics.conversionRatePct, 66.7)
    assert.equal(metrics.disputeRatePct, 33.3)
  })
})
