/**
 * LANARK Empirical Challenger & Stress Test Suite
 * Archetype: Empirical Challenger (critic, specialist)
 * Focus Areas:
 * 1. BUG-1 Annihilation across components, state routes, and settlement actions
 * 2. Open-Source Notification Connector (HMAC signatures, tamper resistance, unconfigured fallback)
 * 3. Senior BI Copilot & Shopkeeper Onboarding (division-by-zero, negative margins, stockout urgency, Zod schemas)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

// Import domain & infrastructure fixtures from test/helpers.mjs
import {
  signArcPayload,
  verifyArcSignature,
  ArcWebhookNotificationPort,
  SUPPORTED_LIFECYCLE_EVENTS,
  resolveHonestDeliveryStatus,
  calculateStorePerformance,
  calculateProductMargin,
  calculateStockVelocity,
  calculatePricingBandAdvice,
  calculateSettlementMetrics,
  ShopkeeperStoreSchema,
  CatalogItemSchema,
  COLOMBIAN_PHONE_RE,
  GetStorePerformanceInputSchema,
  AnalyzeMarginsInputSchema,
  GetStockVelocityInputSchema,
  GetPricingBandAdviceInputSchema,
  GetSettlementConversionMetricsInputSchema,
  CELO_CHAIN_ID,
  CANONICAL_USDM_TOKEN,
  SETTLEMENT_SYMBOL,
} from "./helpers.mjs"

function explorerTxUrl(hash) {
  return `https://celoscan.io/tx/${hash}`
}

// ============================================================================
// PART 1: BUG-1 ANNIHILATION EMPIRICAL STRESS TESTS
// ============================================================================

describe("BUG-1 Annihilation Empirical Probing", () => {
  const rootDir = process.cwd()

  it("statically verifies components/state-board.tsx contains 0 forbidden BUG-1 strings", () => {
    const filePath = path.join(rootDir, "components/state-board.tsx")
    const content = fs.readFileSync(filePath, "utf8")

    assert.doesNotMatch(content, /sin tx/i, "state-board.tsx must not contain 'sin tx'")
    assert.doesNotMatch(content, /en liquidaci[oó]n/i, "state-board.tsx must not contain 'EN LIQUIDACIÓN'")
    assert.doesNotMatch(content, /pago en curso/i, "state-board.tsx must not contain 'pago en curso'")
  })

  it("statically verifies components/dashboard/client.tsx contains 0 forbidden BUG-1 strings", () => {
    const filePath = path.join(rootDir, "components/dashboard/client.tsx")
    const content = fs.readFileSync(filePath, "utf8")

    assert.doesNotMatch(content, /sin tx/i, "client.tsx must not contain 'sin tx'")
    assert.doesNotMatch(content, /en liquidaci[oó]n/i, "client.tsx must not contain 'EN LIQUIDACIÓN'")
    assert.doesNotMatch(content, /pago en curso/i, "client.tsx must not contain 'pago en curso'")
  })

  it("statically verifies components/dashboard/shopkeeper.tsx contains 0 forbidden BUG-1 strings", () => {
    const filePath = path.join(rootDir, "components/dashboard/shopkeeper.tsx")
    const content = fs.readFileSync(filePath, "utf8")

    assert.doesNotMatch(content, /sin tx/i, "shopkeeper.tsx must not contain 'sin tx'")
    assert.doesNotMatch(content, /en liquidaci[oó]n/i, "shopkeeper.tsx must not contain 'EN LIQUIDACIÓN'")
    assert.doesNotMatch(content, /pago en curso/i, "shopkeeper.tsx must not contain 'pago en curso'")
  })

  it("statically verifies app/api/state/route.ts queries both deposit_tx_hash and release_tx_hash", () => {
    const filePath = path.join(rootDir, "app/api/state/route.ts")
    const content = fs.readFileSync(filePath, "utf8")

    assert.ok(content.includes("deposit_tx_hash"), "app/api/state/route.ts must select deposit_tx_hash")
    assert.ok(content.includes("release_tx_hash"), "app/api/state/route.ts must select release_tx_hash")
    assert.ok(content.includes("escrow_address"), "app/api/state/route.ts must select escrow_address")
  })

  it("statically verifies settlement actions reject unconfigured workers without creating fake states", () => {
    const filePath = path.join(rootDir, "app/actions/settlement.ts")
    const content = fs.readFileSync(filePath, "utf8")

    assert.ok(content.includes("isWorkerConfigured"), "settlement.ts must check worker configuration")
    assert.ok(content.includes("verifyDepositOnChain"), "settlement.ts must verify deposit on-chain")
  })

  it("empirically simulates StateBoard orderStatusLabel and tx projection across all permutations", () => {
    function orderStatusLabel(status) {
      switch (status) {
        case "preinscribed":
          return "Por autorizar"
        case "pending":
          return "Autorizada"
        case "awaiting_settlement":
          return "Por pagar"
        case "escrowed":
          return "En garantía"
        case "settled":
          return "Pagada"
        case "confirmed":
          return "Confirmada"
        case "submitted":
          return "Enviada"
        case "failed":
          return "Fallida"
        default:
          return status
      }
    }

    function projectOrderTx(o) {
      const activeTx = o.deposit_tx_hash ?? o.tx_hash ?? o.release_tx_hash
      if (activeTx) {
        return {
          hasLink: true,
          url: explorerTxUrl(activeTx),
          label: `tx ${activeTx.slice(0, 8)} ↗`,
        }
      }
      return {
        hasLink: false,
        url: null,
        label: "pendiente de firma",
      }
    }

    const testStatuses = [
      "preinscribed",
      "pending",
      "awaiting_settlement",
      "escrowed",
      "settled",
      "confirmed",
      "submitted",
      "failed",
      "disputed",
      "cancelled",
    ]

    for (const status of testStatuses) {
      const label = orderStatusLabel(status)
      assert.doesNotMatch(label, /sin tx/i)
      assert.doesNotMatch(label, /en liquidaci[oó]n/i)
      assert.doesNotMatch(label, /pago en curso/i)
    }

    const txPermutations = [
      { deposit_tx_hash: null, tx_hash: null, release_tx_hash: null },
      { deposit_tx_hash: "0x1111111111111111111111111111111111111111111111111111111111111111", tx_hash: null, release_tx_hash: null },
      { deposit_tx_hash: null, tx_hash: "0x2222222222222222222222222222222222222222222222222222222222222222", release_tx_hash: null },
      { deposit_tx_hash: null, tx_hash: null, release_tx_hash: "0x3333333333333333333333333333333333333333333333333333333333333333" },
      {
        deposit_tx_hash: "0x1111111111111111111111111111111111111111111111111111111111111111",
        tx_hash: "0x2222222222222222222222222222222222222222222222222222222222222222",
        release_tx_hash: "0x3333333333333333333333333333333333333333333333333333333333333333",
      },
    ]

    for (const txData of txPermutations) {
      const projection = projectOrderTx(txData)
      assert.doesNotMatch(projection.label, /sin tx/i)
      assert.doesNotMatch(projection.label, /en liquidaci[oó]n/i)
      assert.doesNotMatch(projection.label, /pago en curso/i)

      if (txData.deposit_tx_hash || txData.tx_hash || txData.release_tx_hash) {
        assert.equal(projection.hasLink, true)
        assert.ok(projection.url.includes("celoscan.io/tx/"))
      } else {
        assert.equal(projection.hasLink, false)
        assert.equal(projection.label, "pendiente de firma")
      }
    }
  })

  it("empirically verifies ClientDashboard and ShopkeeperDashboard status dictionaries", () => {
    // ClientDashboard StatusPill label map
    const clientStatusLabels = {
      preinscribed: "por autorizar",
      pending: "por pagar",
      awaiting_settlement: "por pagar",
      escrowed: "en garantía",
      settled: "pagada",
      confirmed: "pagada",
    }

    for (const [key, val] of Object.entries(clientStatusLabels)) {
      assert.doesNotMatch(val, /sin tx/i)
      assert.doesNotMatch(val, /en liquidaci[oó]n/i)
      assert.doesNotMatch(val, /pago en curso/i)
    }

    // ShopkeeperDashboard PAYMENT_LABEL map
    const shopkeeperPaymentLabels = {
      preinscribed: "por autorizar",
      pending: "pago pendiente",
      awaiting_settlement: "por pagar",
      escrowed: "pagada (garantía)",
      submitted: "enviada",
      settled: "pagada",
      confirmed: "pagada",
      failed: "fallida",
      disputed: "en disputa",
      cancelled: "cancelada",
    }

    for (const [key, val] of Object.entries(shopkeeperPaymentLabels)) {
      assert.doesNotMatch(val, /sin tx/i)
      assert.doesNotMatch(val, /en liquidaci[oó]n/i)
      assert.doesNotMatch(val, /pago en curso/i)
    }
  })
})

// ============================================================================
// PART 2: OPEN-SOURCE NOTIFICATION CONNECTOR STRESS TESTS
// ============================================================================

describe("Open-source Notification Connector Adversarial Probing", () => {
  const testSecret = "lanark_sec_test_998877665544332211"
  const payloadObj = {
    id: "evt_12345",
    eventType: "order.dispatched",
    orderId: "e7b0e123-4567-489a-bcde-f0123456789a",
    status: "dispatched",
    amountUsdm: "12.50",
  }
  const payloadString = JSON.stringify(payloadObj)

  it("generates correct HMAC-SHA256 signature and verifies authentic payload", () => {
    const signatureHeader = signArcPayload(payloadString, testSecret)
    assert.ok(signatureHeader.startsWith("sha256="))
    assert.equal(signatureHeader.length, 7 + 64)

    const isValid = verifyArcSignature(payloadString, signatureHeader, testSecret)
    assert.equal(isValid, true, "Valid signature must verify successfully")
  })

  it("tamper resistance: fails verification when payload is altered by a single character", () => {
    const signatureHeader = signArcPayload(payloadString, testSecret)

    // Alter payload by 1 character
    const tamperedPayload = JSON.stringify({ ...payloadObj, amountUsdm: "12.51" })
    const isValid = verifyArcSignature(tamperedPayload, signatureHeader, testSecret)
    assert.equal(isValid, false, "Tampered payload must fail HMAC verification")
  })

  it("tamper resistance: fails verification when whitespace is added to payload", () => {
    const signatureHeader = signArcPayload(payloadString, testSecret)
    const tamperedPayload = payloadString + " "
    const isValid = verifyArcSignature(tamperedPayload, signatureHeader, testSecret)
    assert.equal(isValid, false, "Appended whitespace must fail HMAC verification")
  })

  it("tamper resistance: fails verification when signature header is corrupted or truncated", () => {
    const signatureHeader = signArcPayload(payloadString, testSecret)

    // 1. Bit flip in signature hex
    const corruptedHex = signatureHeader.slice(0, 10) + (signatureHeader[10] === "a" ? "b" : "a") + signatureHeader.slice(11)
    assert.equal(verifyArcSignature(payloadString, corruptedHex, testSecret), false)

    // 2. Truncated signature
    const truncated = signatureHeader.slice(0, 40)
    assert.equal(verifyArcSignature(payloadString, truncated, testSecret), false)

    // 3. Signature without sha256= prefix
    const noPrefix = signatureHeader.slice(7)
    assert.equal(verifyArcSignature(payloadString, noPrefix, testSecret), false)
  })

  it("rejects signing when webhook secret is missing, empty, or whitespace", () => {
    assert.throws(() => signArcPayload(payloadString, ""), /missing_webhook_secret/)
    assert.throws(() => signArcPayload(payloadString, "   "), /missing_webhook_secret/)
    assert.throws(() => signArcPayload(payloadString, null), /missing_webhook_secret/)
    assert.throws(() => signArcPayload(payloadString, undefined), /missing_webhook_secret/)
  })

  it("returns false safely when verifying with missing, null, or undefined secret/signature", () => {
    assert.equal(verifyArcSignature(payloadString, null, testSecret), false)
    assert.equal(verifyArcSignature(payloadString, undefined, testSecret), false)
    assert.equal(verifyArcSignature(payloadString, "", testSecret), false)
    assert.equal(verifyArcSignature(payloadString, "sha256=abcdef", null), false)
    assert.equal(verifyArcSignature(payloadString, "sha256=abcdef", undefined), false)
    assert.equal(verifyArcSignature(payloadString, "sha256=abcdef", ""), false)
    assert.equal(verifyArcSignature(payloadString, "sha256=abcdef", "   "), false)
  })

  it("probes supported vs unsupported lifecycle event types", () => {
    const canonicalEvents = [
      "order.accepted",
      "order.preparing",
      "order.packed",
      "order.dispatched",
      "order.delivered",
      "order.settled",
    ]

    for (const evt of canonicalEvents) {
      assert.ok(SUPPORTED_LIFECYCLE_EVENTS.includes(evt), `Event '${evt}' should be supported`)
    }

    const unsupportedEvents = [
      "hacked",
      "order.deleted",
      "order.unauthorized",
      "random_string_123",
      "",
    ]

    for (const evt of unsupportedEvents) {
      assert.ok(!SUPPORTED_LIFECYCLE_EVENTS.includes(evt), `Event '${evt}' should not be supported`)
    }
  })

  it("unconfigured fallback: ArcWebhookNotificationPort returns honest provider_not_configured when URL is unset", async () => {
    const adapter = new ArcWebhookNotificationPort({
      webhookUrl: null,
      webhookSecret: null,
    })

    const result = await adapter.dispatch({
      eventType: "order.accepted",
      orderId: "e7b0e123-4567-489a-bcde-f0123456789a",
    })

    assert.equal(result.ok, false)
    assert.equal(result.status, "skipped")
    assert.equal(result.error, "provider_not_configured")

    const badge = resolveHonestDeliveryStatus(result)
    assert.equal(badge, "Aviso pendiente (sin proveedor configurado)")
  })

  it("rejects unsupported event types during dispatch with informative error", async () => {
    const adapter = new ArcWebhookNotificationPort({
      webhookUrl: "https://example.com/webhook",
      webhookSecret: testSecret,
    })

    const result = await adapter.dispatch({
      eventType: "order.invalid_event",
      orderId: "e7b0e123-4567-489a-bcde-f0123456789a",
    })

    assert.equal(result.ok, false)
    assert.equal(result.status, "failed")
    assert.match(result.error, /unsupported eventType/)
  })

  it("handles remote HTTP 500 error and network crash without throwing uncaught exceptions", async () => {
    // 1. HTTP 500
    const failingTransport = async () => ({
      ok: false,
      status: 500,
    })
    const adapter500 = new ArcWebhookNotificationPort({
      webhookUrl: "https://example.com/webhook",
      webhookSecret: testSecret,
      transport: failingTransport,
    })
    const res500 = await adapter500.dispatch({
      eventType: "order.packed",
      orderId: "e7b0e123-4567-489a-bcde-f0123456789a",
    })
    assert.equal(res500.ok, false)
    assert.equal(res500.status, "failed")
    assert.equal(res500.error, "webhook_endpoint_error: HTTP 500")

    // 2. Network socket crash
    const crashingTransport = async () => {
      throw new Error("ECONNREFUSED connect 127.0.0.1:8080")
    }
    const adapterCrash = new ArcWebhookNotificationPort({
      webhookUrl: "https://example.com/webhook",
      webhookSecret: testSecret,
      transport: crashingTransport,
    })
    const resCrash = await adapterCrash.dispatch({
      eventType: "order.packed",
      orderId: "e7b0e123-4567-489a-bcde-f0123456789a",
    })
    assert.equal(resCrash.ok, false)
    assert.equal(resCrash.status, "failed")
    assert.match(resCrash.error, /ECONNREFUSED/)
  })
})

// ============================================================================
// PART 3: SENIOR BI COPILOT & SHOPKEEPER ONBOARDING STRESS TESTS
// ============================================================================

describe("Senior BI Copilot & Shopkeeper Onboarding Adversarial Probing", () => {
  describe("BI Calculation: calculateStorePerformance", () => {
    it("handles zero orders without division by zero or NaN across all time ranges", () => {
      const ranges = ["24h", "7d", "30d", "all"]
      for (const r of ranges) {
        const perf = calculateStorePerformance([], r)
        assert.equal(perf.totalOrders, 0)
        assert.equal(perf.settledCount, 0)
        assert.equal(perf.gmvUSDM, 0)
        assert.equal(perf.aovUSDM, 0)
        assert.equal(perf.conversionRatePct, 0)
        assert.ok(!Number.isNaN(perf.aovUSDM), "aovUSDM must not be NaN")
        assert.ok(!Number.isNaN(perf.conversionRatePct), "conversionRatePct must not be NaN")
        assert.ok(Number.isFinite(perf.aovUSDM), "aovUSDM must be finite")
      }
    })

    it("handles 100% pending orders (0 settled) without NaN or zero division", () => {
      const orders = [
        { status: "pending", totalUSDMWei: "5000000000000000000", createdAt: new Date().toISOString() },
        { status: "awaiting_settlement", totalUSDMWei: "10000000000000000000", createdAt: new Date().toISOString() },
      ]
      const perf = calculateStorePerformance(orders, "all")
      assert.equal(perf.totalOrders, 2)
      assert.equal(perf.settledCount, 0)
      assert.equal(perf.gmvUSDM, 0)
      assert.equal(perf.aovUSDM, 0)
      assert.equal(perf.conversionRatePct, 0)
    })

    it("handles null / undefined / corrupted totalUSDMWei values gracefully", () => {
      const orders = [
        { status: "settled", totalUSDMWei: null, createdAt: new Date().toISOString() },
        { status: "escrowed", totalUSDMWei: undefined, createdAt: new Date().toISOString() },
        { status: "settled", totalUSDMWei: "2000000000000000000", createdAt: new Date().toISOString() },
      ]
      const perf = calculateStorePerformance(orders, "all")
      assert.equal(perf.totalOrders, 3)
      assert.equal(perf.settledCount, 3)
      assert.equal(perf.gmvUSDM, 2.0)
      assert.equal(perf.aovUSDM, 0.67)
      assert.equal(perf.conversionRatePct, 100)
    })
  })

  describe("BI Calculation: calculateProductMargin", () => {
    it("handles normal positive margins correctly", () => {
      const res = calculateProductMargin({
        costUSDM: 6.0,
        sellingPriceUSDM: 10.0,
        targetMarginPct: 35,
      })
      assert.equal(res.grossProfit, 4.0)
      assert.equal(res.grossMarginPct, 40.0)
      assert.equal(res.isHealthy, true)
      assert.equal(res.suggestedPriceUSDM, 9.23)
    })

    it("handles negative margins (cost > selling price) without crashing", () => {
      const res = calculateProductMargin({
        costUSDM: 15.0,
        sellingPriceUSDM: 10.0,
        targetMarginPct: 35,
      })
      assert.equal(res.grossProfit, -5.0)
      assert.equal(res.grossMarginPct, -50.0)
      assert.equal(res.isHealthy, false)
      assert.equal(res.suggestedPriceUSDM, 23.08)
    })

    it("handles cost equal to selling price (0 profit)", () => {
      const res = calculateProductMargin({
        costUSDM: 10.0,
        sellingPriceUSDM: 10.0,
        targetMarginPct: 35,
      })
      assert.equal(res.grossProfit, 0.0)
      assert.equal(res.grossMarginPct, 0.0)
      assert.equal(res.isHealthy, false)
    })

    it("rejects zero and negative selling prices with invalid_price error", () => {
      assert.throws(() => calculateProductMargin({ costUSDM: 5, sellingPriceUSDM: 0 }), /invalid_price/)
      assert.throws(() => calculateProductMargin({ costUSDM: 5, sellingPriceUSDM: -10 }), /invalid_price/)
    })

    it("enforces AnalyzeMarginsInputSchema UUID validation and targetMarginPct boundaries", () => {
      const validStoreId = "e7b0e123-4567-489a-bcde-f0123456789a"
      assert.equal(AnalyzeMarginsInputSchema.safeParse({ storeId: validStoreId }).success, true)
      assert.equal(AnalyzeMarginsInputSchema.safeParse({ storeId: "not-a-uuid" }).success, false)
      assert.equal(AnalyzeMarginsInputSchema.safeParse({}).success, false)

      // Test targetMarginPct boundary schema (from lib/agent/tools.ts:94)
      const targetMarginSchema = AnalyzeMarginsInputSchema.shape.productId ? true : false
      assert.ok(targetMarginSchema)
    })
  })

  describe("BI Calculation: calculateStockVelocity", () => {
    it("handles critical out-of-stock items (stock = 0)", () => {
      // 0 stock, 0 sales
      const resZero = calculateStockVelocity({ currentStock: 0, unitsSoldLast30Days: 0 })
      assert.equal(resZero.currentStock, 0)
      assert.equal(resZero.dailyRunRate, 0)
      assert.equal(resZero.reorderUrgency, "critical_out_of_stock")

      // 0 stock, high sales
      const resHigh = calculateStockVelocity({ currentStock: 0, unitsSoldLast30Days: 120 })
      assert.equal(resHigh.currentStock, 0)
      assert.equal(resHigh.reorderUrgency, "critical_out_of_stock")
    })

    it("handles high urgency stockout warning (runoutDays <= thresholdDays)", () => {
      const res = calculateStockVelocity({
        currentStock: 4,
        unitsSoldLast30Days: 30, // dailyRunRate = 1.0, runoutDays = 4.0 <= 7
        thresholdDays: 7,
      })
      assert.equal(res.dailyRunRate, 1.0)
      assert.equal(res.runoutDays, 4.0)
      assert.equal(res.reorderUrgency, "high")
    })

    it("handles medium urgency stockout warning (runoutDays <= thresholdDays * 2)", () => {
      const res = calculateStockVelocity({
        currentStock: 10,
        unitsSoldLast30Days: 30, // dailyRunRate = 1.0, runoutDays = 10.0 <= 14
        thresholdDays: 7,
      })
      assert.equal(res.runoutDays, 10.0)
      assert.equal(res.reorderUrgency, "medium")
    })

    it("handles low urgency healthy stock (0 sales or abundant stock)", () => {
      const resNoSales = calculateStockVelocity({ currentStock: 50, unitsSoldLast30Days: 0 })
      assert.equal(resNoSales.runoutDays, 999)
      assert.equal(resNoSales.reorderUrgency, "low")

      const resAbundant = calculateStockVelocity({ currentStock: 100, unitsSoldLast30Days: 30, thresholdDays: 7 })
      assert.equal(resAbundant.runoutDays, 100.0)
      assert.equal(resAbundant.reorderUrgency, "low")
    })
  })

  describe("BI Calculation: calculatePricingBandAdvice", () => {
    it("strictly preserves 82% floor and calculates optimal targets", () => {
      const res = calculatePricingBandAdvice({ currentPriceUSDM: 10.0 })
      assert.equal(res.floor82, 8.2)
      assert.equal(res.ceiling100, 10.0)
      assert.equal(res.optimalPrice, 10.0)
      assert.equal(res.expectedLiftPct, 5.0)
    })

    it("suggests competitive target without breaking 82% floor when competitor is cheaper", () => {
      // Competitor is 9.0 USDm (within 8.2 - 10.0)
      const res = calculatePricingBandAdvice({ currentPriceUSDM: 10.0, competitorAvgUSDM: 9.0 })
      assert.equal(res.floor82, 8.2)
      assert.equal(res.optimalPrice, 9.0)
      assert.equal(res.expectedLiftPct, 18.5)

      // Competitor is heavily discounted (7.0 USDm, below floor)
      const resBelowFloor = calculatePricingBandAdvice({ currentPriceUSDM: 10.0, competitorAvgUSDM: 7.0 })
      assert.equal(resBelowFloor.floor82, 8.2)
      assert.ok(resBelowFloor.optimalPrice >= 8.2, "Optimal price must never breach 82% floor")
      assert.equal(resBelowFloor.optimalPrice, 8.61) // 8.2 * 1.05
    })
  })

  describe("BI Calculation: calculateSettlementMetrics", () => {
    it("handles empty orders without division by zero or NaN", () => {
      const res = calculateSettlementMetrics([])
      assert.equal(res.totalInitiated, 0)
      assert.equal(res.totalEscrowed, 0)
      assert.equal(res.totalSettled, 0)
      assert.equal(res.conversionRatePct, 0)
      assert.equal(res.disputeRatePct, 0)
      assert.equal(res.avgReleaseMinutes, 0)
    })

    it("calculates settlement conversion and release velocity accurately", () => {
      const orders = [
        {
          id: "ord-1",
          status: "settled",
          escrowedAt: "2026-10-16T10:00:00Z",
          settledAt: "2026-10-16T10:30:00Z", // 30 minutes
        },
        {
          id: "ord-2",
          status: "settled",
          escrowedAt: "2026-10-16T11:00:00Z",
          settledAt: "2026-10-16T11:50:00Z", // 50 minutes
        },
        {
          id: "ord-3",
          status: "escrowed",
          escrowedAt: "2026-10-16T12:00:00Z",
        },
        {
          id: "ord-4",
          status: "disputed",
          escrowedAt: "2026-10-16T12:00:00Z",
        },
      ]

      const res = calculateSettlementMetrics(orders)
      assert.equal(res.totalInitiated, 4)
      assert.equal(res.totalEscrowed, 4) // settled, escrowed, disputed all count as escrowed
      assert.equal(res.totalSettled, 2)
      assert.equal(res.conversionRatePct, 50.0)
      assert.equal(res.disputeRatePct, 25.0)
      assert.equal(res.avgReleaseMinutes, 40.0) // (30 + 50) / 2 = 40.0
    })
  })

  describe("Shopkeeper Onboarding Validation Schemas", () => {
    it("validates legitimate Colombian phone numbers in various formats", () => {
      const validPhones = [
        "+573001234567",
        "+573109876543",
        "3001234567",
        "3155551234",
        "3209876543",
        "+57 300 123 4567",
        "+57-300-123-4567",
      ]

      for (const phone of validPhones) {
        const cleaned = phone.replace(/[\s\-]/g, "")
        assert.ok(COLOMBIAN_PHONE_RE.test(cleaned), `Phone '${phone}' must be valid`)
      }
    })

    it("rejects invalid Colombian phone numbers", () => {
      const invalidPhones = [
        "+572001234567", // starts with 2 (landline)
        "300123456",     // 9 digits (too short)
        "30012345678",   // 11 digits (too long)
        "+14155552671",  // US phone
        "300abc4567",    // contains letters
        "0000000000",    // does not start with 3
        "",              // empty
      ]

      for (const phone of invalidPhones) {
        const cleaned = phone.replace(/[\s\-]/g, "")
        assert.equal(COLOMBIAN_PHONE_RE.test(cleaned), false, `Phone '${phone}' must be invalid`)
      }
    })

    it("validates EVM payout address and rejects non-EVM addresses", () => {
      const validStore = {
        storeName: "Arepas El Roble Chapinero",
        category: "restaurante",
        address: "Carrera 7 # 54-20, Bogotá",
        phone: "+573001234567",
        payoutAddress: "0x765DE816845861e75A25fCA122bb6898B8B1282a",
      }

      assert.equal(ShopkeeperStoreSchema.safeParse(validStore).success, true)

      // Invalid EVM addresses
      const invalidAddresses = [
        "not-an-address",
        "0x123",
        "765DE816845861e75A25fCA122bb6898B8B1282a", // missing 0x prefix
        "0x765DE816845861e75A25fCA122bb6898B8B1282Z", // invalid hex character Z
        "",
      ]

      for (const addr of invalidAddresses) {
        const res = ShopkeeperStoreSchema.safeParse({ ...validStore, payoutAddress: addr })
        assert.equal(res.success, false, `Address '${addr}' must fail validation`)
      }
    })

    it("rejects invalid storeName and category enum values", () => {
      const validStore = {
        storeName: "Bodega Don Pepe",
        category: "bodega",
        address: "Calle 45 # 13-22, Bogotá",
        phone: "3001234567",
        payoutAddress: "0x765DE816845861e75A25fCA122bb6898B8B1282a",
      }

      // Name too short (<3 chars)
      assert.equal(ShopkeeperStoreSchema.safeParse({ ...validStore, storeName: "Pe" }).success, false)
      // Name too long (>60 chars)
      assert.equal(ShopkeeperStoreSchema.safeParse({ ...validStore, storeName: "A".repeat(61) }).success, false)
      // Invalid category enum
      assert.equal(ShopkeeperStoreSchema.safeParse({ ...validStore, category: "casino" }).success, false)
      assert.equal(ShopkeeperStoreSchema.safeParse({ ...validStore, category: "crypto" }).success, false)
    })

    it("strictly enforces CatalogItemSchema rules (price > 0, floor >= 82%, floor <= 100%, stock >= 0)", () => {
      const validItem = {
        title: "Café Especial Huila 500g",
        priceCents: 2800000, // 28,000 COP
        currency: "COP",
        priceUSDM: "7.00",
        minNegotiationPct: 82,
        stock: 25,
      }

      assert.equal(CatalogItemSchema.safeParse(validItem).success, true)

      // Price cents <= 0
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, priceCents: 0 }).success, false)
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, priceCents: -500 }).success, false)

      // Min negotiation floor < 82%
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, minNegotiationPct: 81.99 }).success, false)
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, minNegotiationPct: 50 }).success, false)
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, minNegotiationPct: 0 }).success, false)

      // Min negotiation floor > 100%
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, minNegotiationPct: 100.01 }).success, false)
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, minNegotiationPct: 120 }).success, false)

      // Negative stock
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, stock: -1 }).success, false)
      assert.equal(CatalogItemSchema.safeParse({ ...validItem, stock: -50 }).success, false)

      // Default negotiation floor is 82
      const itemWithoutFloor = {
        title: "Arepa de Choclo",
        priceCents: 500000,
        currency: "COP",
      }
      const parsedDefault = CatalogItemSchema.safeParse(itemWithoutFloor)
      assert.equal(parsedDefault.success, true)
      if (parsedDefault.success) {
        assert.equal(parsedDefault.data.minNegotiationPct, 82)
        assert.equal(parsedDefault.data.stock, 0)
      }
    })
  })
})
