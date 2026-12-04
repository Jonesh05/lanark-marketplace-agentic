/**
 * Seller metrics — unit suite for the PRODUCTION lib/metrics/seller.ts.
 *
 * Covers the single definition of a sale (paid orders only), store-time-zone
 * day/week/year boundaries, the 14-day series, real stock runway, the fee
 * estimate and the data-status flag.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import createJiti from "jiti"
import { fileURLToPath } from "node:url"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { computeSellerMetrics, DAILY_SERIES_DAYS, DEFAULT_STORE_TIME_ZONE } = jiti(
  "../lib/metrics/seller.ts",
)
const { DEFAULT_PROTOCOL_FEE_BPS, protocolFeeSplit } = jiti("../lib/pricing.ts")

const ONE = 10n ** 18n
const usdm = (n) => (BigInt(n) * ONE).toString()
const at = (iso) => Date.parse(iso)

let seq = 0
function order(status, createdAt, amount = 1, extra = {}) {
  seq += 1
  return {
    id: `o${seq}`,
    offer_id: null,
    product_id: null,
    client_id: `c${seq}`,
    shopkeeper_id: "s1",
    qty: 1,
    amount_USDM_wei: usdm(amount),
    total_USDM_wei: usdm(amount),
    tx_hash: null,
    user_op_hash: null,
    status,
    created_at: createdAt,
    confirmed_at: null,
    ...extra,
  }
}

function item(orderId, productId, quantity, lineAmount = 1) {
  seq += 1
  return {
    id: `i${seq}`,
    order_id: orderId,
    product_id: productId,
    shopkeeper_id: "s1",
    store_id: null,
    title_snapshot: `Producto ${productId}`,
    quantity,
    unit_price_cents: 0,
    currency: "COP",
    unit_price_USDM_wei: usdm(lineAmount),
    line_total_USDM_wei: usdm(lineAmount),
    created_at: "2026-11-01T00:00:00Z",
  }
}

function product(id, stock, active = true) {
  return {
    id,
    shopkeeper_id: "s1",
    title: `Producto ${id}`,
    description: null,
    image_url: null,
    price_cents: 1000000,
    currency: "COP",
    settle_token: "USDM",
    stock,
    active,
    source: "native",
    external_id: null,
    category: null,
    brand: null,
    thumbnail_url: null,
    rating: null,
    discount_percentage: null,
    tags: null,
    price_USDM: null,
    price_cop: null,
    created_at: "2026-01-01T00:00:00Z",
  }
}

// 2026-11-12 is a Thursday. 20:30 in Bogota (UTC-5) is already Nov 13 in UTC.
const THURSDAY_EVENING_BOGOTA = at("2026-11-13T01:30:00Z")

describe("seller metrics: store time zone", () => {
  it("dates an order at 2026-11-13T01:30:00Z on 2026-11-12 in Bogota", () => {
    const orders = [order("escrowed", "2026-11-13T01:30:00Z", 3)]
    const m = computeSellerMetrics(orders, [], [], at("2026-11-13T02:00:00Z"))

    assert.equal(m.timeZone, "America/Bogota")
    assert.equal(m.todayKey, "2026-11-12")
    assert.equal(m.salesTodayCount, 1)
    assert.equal(m.salesTodayWei, usdm(3))
    const last = m.dailySeries[m.dailySeries.length - 1]
    assert.deepEqual(last, { date: "2026-11-12", wei: usdm(3), count: 1 })
  })

  it("moves that same order to yesterday once Bogota reaches Nov 13", () => {
    const orders = [order("settled", "2026-11-13T01:30:00Z", 3)]
    const m = computeSellerMetrics(orders, [], [], at("2026-11-13T12:00:00Z"))

    assert.equal(m.todayKey, "2026-11-13")
    assert.equal(m.salesTodayCount, 0)
    assert.equal(m.salesTodayWei, "0")
    assert.deepEqual(m.yesterday, { count: 1, wei: usdm(3) })
  })

  it("shifts the day boundary for America/Mexico_City (UTC-6)", () => {
    // 00:30 on Nov 13 in Bogota, 23:30 on Nov 12 in Mexico City.
    const orders = [order("escrowed", "2026-11-13T05:30:00Z", 2)]
    const now = at("2026-11-13T15:00:00Z")

    const bogota = computeSellerMetrics(orders, [], [], now)
    assert.equal(bogota.todayKey, "2026-11-13")
    assert.equal(bogota.salesTodayCount, 1)
    assert.deepEqual(bogota.yesterday, { count: 0, wei: "0" })

    const mexico = computeSellerMetrics(orders, [], [], now, { timeZone: "America/Mexico_City" })
    assert.equal(mexico.timeZone, "America/Mexico_City")
    assert.equal(mexico.todayKey, "2026-11-13")
    assert.equal(mexico.salesTodayCount, 0)
    assert.deepEqual(mexico.yesterday, { count: 1, wei: usdm(2) })
  })

  it("follows daylight-saving changes instead of a fixed offset", () => {
    // New York leaves DST on 2026-11-01: 04:30Z is 00:30 EDT, and the next
    // day's 04:30Z is 23:30 EST. Both are Nov 1 on the local calendar.
    const orders = [
      order("settled", "2026-11-01T04:30:00Z", 1),
      order("settled", "2026-11-02T04:30:00Z", 1),
    ]
    const m = computeSellerMetrics(orders, [], [], at("2026-11-02T04:45:00Z"), {
      timeZone: "America/New_York",
    })
    assert.equal(m.todayKey, "2026-11-01")
    assert.equal(m.salesTodayCount, 2)
  })

  it("handles a zone ahead of UTC", () => {
    // 08:30 on Nov 13 in Tokyo (UTC+9) is still Nov 12 in UTC.
    const orders = [order("escrowed", "2026-11-12T23:30:00Z", 1)]
    const m = computeSellerMetrics(orders, [], [], at("2026-11-12T23:45:00Z"), {
      timeZone: "Asia/Tokyo",
    })
    assert.equal(m.todayKey, "2026-11-13")
    assert.equal(m.salesTodayCount, 1)
  })

  it("falls back to the default zone and reports it when the zone is unknown", () => {
    const m = computeSellerMetrics([], [], [], THURSDAY_EVENING_BOGOTA, {
      timeZone: "Not/AZone",
    })
    assert.equal(m.timeZone, DEFAULT_STORE_TIME_ZONE)
    assert.equal(m.todayKey, "2026-11-12")
  })
})

describe("seller metrics: what counts as a sale", () => {
  const now = THURSDAY_EVENING_BOGOTA
  const day = "2026-11-12T15:00:00Z"

  it("keeps unpaid orders out of revenue and reports them as pending collection", () => {
    const orders = [
      order("pending", day, 10),
      order("submitted", day, 20),
      order("awaiting_settlement", day, 30),
      order("escrowed", day, 7),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.equal(m.revenueWei, usdm(7))
    assert.equal(m.ordersSale, 1)
    assert.equal(m.salesTodayCount, 1)
    assert.equal(m.salesTodayWei, usdm(7))
    assert.equal(m.salesWeekCount, 1)
    assert.equal(m.salesWeekWei, usdm(7))
    assert.equal(m.avgTicketWei, usdm(7))
    assert.deepEqual(m.pendingCollect, { count: 3, wei: usdm(60) })
  })

  it("counts preinscribed, cancelled, failed and disputed as neither", () => {
    const orders = [
      order("preinscribed", day, 5),
      order("cancelled", day, 5),
      order("failed", day, 5),
      order("disputed", day, 5),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.equal(m.revenueWei, "0")
    assert.equal(m.ordersSale, 0)
    assert.equal(m.ordersTotal, 4)
    assert.deepEqual(m.pendingCollect, { count: 0, wei: "0" })
    assert.deepEqual(m.inGuarantee, { count: 0, wei: "0" })
    assert.deepEqual(m.received, { count: 0, wei: "0" })
    assert.equal(m.byPaymentStatus.disputed, 1)
  })

  it("splits paid orders into held-in-guarantee and received", () => {
    const orders = [
      order("escrowed", day, 4),
      order("escrowed", day, 6),
      order("settled", day, 11),
      order("confirmed", day, 13),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.deepEqual(m.inGuarantee, { count: 3, wei: usdm(23) })
    assert.deepEqual(m.received, { count: 1, wei: usdm(11) })
    assert.equal(m.revenueWei, usdm(34))
    assert.equal(m.ordersSale, 4)
  })

  it("computes conversion as paid orders over orders excluding preinscribed", () => {
    const orders = [
      order("escrowed", day),
      order("settled", day),
      order("pending", day),
      order("cancelled", day),
      order("preinscribed", day),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.equal(m.ordersTotal, 5)
    assert.equal(m.conversionPct, 50)
    assert.equal(computeSellerMetrics([order("preinscribed", day)], [], [], now).conversionPct, 0)
  })

  it("derives customers, top products and no-movement from paid orders only", () => {
    const paidA = order("settled", day, 2, { client_id: "repeat" })
    const paidB = order("escrowed", day, 2, { client_id: "repeat" })
    const paidC = order("confirmed", day, 2, { client_id: "once" })
    const unpaid = order("pending", day, 9, { client_id: "window-shopper" })
    const items = [
      item(paidA.id, "p-sold", 2, 2),
      item(paidB.id, "p-sold", 1, 2),
      item(unpaid.id, "p-unpaid", 5, 9),
    ]
    const products = [product("p-sold", 10), product("p-unpaid", 10)]
    const m = computeSellerMetrics([paidA, paidB, paidC, unpaid], items, products, now)

    assert.equal(m.recurringCustomers, 1)
    assert.equal(m.newCustomers, 1)
    assert.deepEqual(m.topProducts, [
      { productId: "p-sold", title: "Producto p-sold", units: 3, revenueWei: usdm(4) },
    ])
    assert.deepEqual(m.noMovement.map((p) => p.id), ["p-unpaid"])
  })
})

describe("seller metrics: week, year and series windows", () => {
  const now = THURSDAY_EVENING_BOGOTA

  it("compares this week to the previous week like for like", () => {
    const orders = [
      order("settled", "2026-11-09T15:00:00Z", 10), // Monday, this week
      order("escrowed", "2026-11-12T15:00:00Z", 5), // Thursday, today
      order("settled", "2026-11-02T15:00:00Z", 4), // previous Monday
      order("settled", "2026-11-05T15:00:00Z", 6), // previous Thursday
      order("settled", "2026-11-06T15:00:00Z", 100), // previous Friday
      order("settled", "2026-11-08T15:00:00Z", 1), // previous Sunday
      order("settled", "2026-11-01T15:00:00Z", 50), // the Sunday before that
      order("pending", "2026-11-10T15:00:00Z", 999), // unpaid, never counted
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.deepEqual(m.weekToDate, { count: 2, wei: usdm(15) })
    assert.deepEqual(m.prevWeekToDate, { count: 2, wei: usdm(10) })
    assert.deepEqual(m.prevWeekTotal, { count: 4, wei: usdm(111) })
    assert.equal(m.weekDeltaPct, 50)
  })

  it("reports a decrease as a negative percentage with one decimal", () => {
    const orders = [
      order("settled", "2026-11-10T15:00:00Z", 2),
      order("settled", "2026-11-03T15:00:00Z", 3),
    ]
    const m = computeSellerMetrics(orders, [], [], now)
    assert.equal(m.weekDeltaPct, -33.3)
  })

  it("returns a null delta when the previous period has no paid sales", () => {
    const orders = [
      order("settled", "2026-11-10T15:00:00Z", 8),
      order("pending", "2026-11-03T15:00:00Z", 8),
      order("settled", "2026-11-06T15:00:00Z", 8), // previous Friday: outside like-for-like
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.deepEqual(m.prevWeekToDate, { count: 0, wei: "0" })
    assert.equal(m.weekDeltaPct, null)
    assert.equal(computeSellerMetrics([], [], [], now).weekDeltaPct, null)
  })

  it("treats salesWeek as the last 7 local days including today", () => {
    const orders = [
      order("settled", "2026-11-06T15:00:00Z", 1), // six days ago: inside
      order("settled", "2026-11-05T15:00:00Z", 1), // a full week ago: outside
    ]
    const m = computeSellerMetrics(orders, [], [], now)
    assert.equal(m.salesWeekCount, 1)
    assert.equal(m.salesWeekWei, usdm(1))
  })

  it("starts the year at local midnight on January 1st", () => {
    const orders = [
      order("settled", "2026-01-01T04:59:59Z", 40), // still Dec 31, 2025 in Bogota
      order("settled", "2026-01-01T05:00:00Z", 2), // 00:00 on Jan 1, 2026 in Bogota
      order("settled", "2026-11-12T15:00:00Z", 3),
    ]
    const m = computeSellerMetrics(orders, [], [], now)
    assert.deepEqual(m.yearToDate, { count: 2, wei: usdm(5) })
    assert.equal(m.revenueWei, usdm(45))
  })

  it("returns exactly 14 ascending, zero-filled daily points ending today", () => {
    const orders = [
      order("settled", "2026-10-30T15:00:00Z", 2), // first day of the window
      order("escrowed", "2026-11-12T15:00:00Z", 3),
      order("settled", "2026-11-12T16:00:00Z", 4),
      order("settled", "2026-10-29T15:00:00Z", 9), // one day before the window
      order("pending", "2026-11-11T15:00:00Z", 9),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    assert.equal(DAILY_SERIES_DAYS, 14)
    assert.equal(m.dailySeries.length, 14)
    const dates = m.dailySeries.map((p) => p.date)
    assert.deepEqual(dates, [
      "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03",
      "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08",
      "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12",
    ])
    assert.deepEqual(m.dailySeries[0], { date: "2026-10-30", wei: usdm(2), count: 1 })
    assert.deepEqual(m.dailySeries[13], { date: "2026-11-12", wei: usdm(7), count: 2 })
    for (const point of m.dailySeries.slice(1, 13)) {
      assert.deepEqual({ wei: point.wei, count: point.count }, { wei: "0", count: 0 })
    }

    const empty = computeSellerMetrics([], [], [], now)
    assert.equal(empty.dailySeries.length, 14)
    assert.ok(empty.dailySeries.every((p) => p.wei === "0" && p.count === 0))
  })
})

describe("seller metrics: stock runway", () => {
  const now = THURSDAY_EVENING_BOGOTA

  it("uses real 30-day velocity and returns null when there are no paid sales", () => {
    const recent = order("settled", "2026-11-10T15:00:00Z")
    const windowEdge = order("escrowed", "2026-10-14T15:00:00Z") // 30th local day back
    const tooOld = order("settled", "2026-10-13T15:00:00Z") // 31st local day back
    const unpaid = order("awaiting_settlement", "2026-11-11T15:00:00Z")
    const items = [
      item(recent.id, "fast", 4),
      item(windowEdge.id, "fast", 2),
      item(tooOld.id, "fast", 50),
      item(tooOld.id, "old-only", 3),
      item(unpaid.id, "unpaid-only", 7),
      item("order-not-fetched", "fast", 99),
    ]
    const products = [
      product("fast", 10),
      product("old-only", 8),
      product("unpaid-only", 8),
      product("never-sold", 0),
      product("paused", 3, false),
    ]
    const m = computeSellerMetrics([recent, windowEdge, tooOld, unpaid], items, products, now)
    const byId = new Map(m.stockRunway.map((r) => [r.id, r]))

    assert.deepEqual(byId.get("fast"), {
      id: "fast",
      title: "Producto fast",
      stock: 10,
      unitsSold30d: 6,
      dailyRate: 6 / 30,
      daysLeft: 50,
    })
    for (const id of ["old-only", "unpaid-only", "never-sold"]) {
      const row = byId.get(id)
      assert.equal(row.unitsSold30d, 0, id)
      assert.equal(row.dailyRate, null, id)
      assert.equal(row.daysLeft, null, id)
    }
    assert.equal(byId.has("paused"), false)
    assert.equal(m.stockRunway.length, 4)
    // Out of stock first, then the shortest real runway.
    assert.deepEqual(m.stockRunway.slice(0, 2).map((r) => r.id), ["never-sold", "fast"])
  })

  it("reports zero days left for a sold-out product that is still selling", () => {
    const paid = order("settled", "2026-11-10T15:00:00Z")
    const m = computeSellerMetrics([paid], [item(paid.id, "gone", 3)], [product("gone", 0)], now)
    assert.deepEqual(m.stockRunway, [
      { id: "gone", title: "Producto gone", stock: 0, unitsSold30d: 3, dailyRate: 0.1, daysLeft: 0 },
    ])
  })
})

describe("seller metrics: fee estimate and data status", () => {
  const now = THURSDAY_EVENING_BOGOTA

  it("estimates the fee as 1% of received money with bigint math", () => {
    const receivedWei = 123456789012345678901n
    const heldWei = 5n * ONE
    const orders = [
      order("settled", "2026-11-12T15:00:00Z", 0, { total_USDM_wei: receivedWei.toString() }),
      order("escrowed", "2026-11-12T15:00:00Z", 0, { total_USDM_wei: heldWei.toString() }),
    ]
    const m = computeSellerMetrics(orders, [], [], now)

    const expectedFee = (receivedWei * 100n) / 10000n
    assert.equal(m.feeBps, 100)
    assert.equal(m.feeBps, Number(DEFAULT_PROTOCOL_FEE_BPS))
    assert.equal(m.received.wei, receivedWei.toString())
    assert.equal(m.feeEstimateWei, expectedFee.toString())
    assert.equal(m.feeEstimateWei, "1234567890123456789")
    assert.equal(m.netEstimateWei, (receivedWei - expectedFee).toString())
    assert.equal(BigInt(m.feeEstimateWei) + BigInt(m.netEstimateWei), receivedWei)

    const split = protocolFeeSplit(receivedWei, DEFAULT_PROTOCOL_FEE_BPS)
    assert.equal(m.feeEstimateWei, split.feeWei.toString())
    assert.equal(m.netEstimateWei, split.sellerNetWei.toString())
  })

  it("flags a truncated fetch window as partial and a full one as ok", () => {
    assert.equal(computeSellerMetrics([], [], [], now).dataStatus, "ok")
    assert.equal(computeSellerMetrics([], [], [], now, {}).dataStatus, "ok")
    assert.equal(computeSellerMetrics([], [], [], now, { truncated: false }).dataStatus, "ok")
    assert.equal(computeSellerMetrics([], [], [], now, { truncated: true }).dataStatus, "partial")
  })

  it("is deterministic and leaves its inputs untouched", () => {
    const paid = order("settled", "2026-11-12T15:00:00Z", 3)
    const orders = [paid, order("pending", "2026-11-12T15:00:00Z", 2)]
    const items = [item(paid.id, "p1", 1, 3)]
    const products = [product("p1", 4)]
    const snapshot = JSON.stringify({ orders, items, products })

    const first = computeSellerMetrics(orders, items, products, now)
    const second = computeSellerMetrics(orders, items, products, now)

    assert.deepEqual(first, second)
    assert.equal(JSON.stringify({ orders, items, products }), snapshot)
  })

  it("survives missing or malformed rows without inventing sales", () => {
    const m = computeSellerMetrics(null, undefined, null, now)
    assert.equal(m.revenueWei, "0")
    assert.equal(m.ordersTotal, 0)
    assert.deepEqual(m.stockRunway, [])

    const undated = computeSellerMetrics([order("settled", "not-a-date", 6)], [], [], now)
    assert.equal(undated.revenueWei, usdm(6))
    assert.equal(undated.salesTodayCount, 0)
    assert.deepEqual(undated.yearToDate, { count: 0, wei: "0" })
  })
})
