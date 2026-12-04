import type { Order, OrderItem, Product } from "@/lib/types"
import { DEFAULT_PROTOCOL_FEE_BPS, protocolFeeSplit } from "@/lib/pricing"

/**
 * Seller analytics, computed as a pure function over already-fetched rows so it
 * is deterministic and unit-testable (pass `now` to freeze time windows).
 *
 * Revenue model: a sale is an order the buyer has PAID — `escrowed` or the
 * legacy `confirmed` (paid, held until delivery is confirmed) and `settled`
 * (released to the merchant on-chain, the only status that proves a payout). `pending`, `submitted` and `awaiting_settlement` are still waiting
 * for the buyer's payment and never count as revenue. `preinscribed`,
 * `cancelled`, `failed` and `disputed` are neither.
 *
 * Time: every day/week/year boundary is a calendar date in the store's time
 * zone (default America/Bogota). The sale date is the order's `created_at`,
 * because no paid-at timestamp exists on `Order`; an order created one day and
 * paid the next is dated on the day it was created.
 *
 * All money is integer wei stored as numeric strings. Every aggregate covers
 * only the rows passed in; pass `truncated` when the fetch window was cut.
 */

export const DEFAULT_STORE_TIME_ZONE = "America/Bogota"
export const DAILY_SERIES_DAYS = 14
export const STOCK_RUNWAY_WINDOW_DAYS = 30

const PAID_STATUSES: ReadonlySet<string> = new Set(["escrowed", "settled", "confirmed"])
export function isPaidOrderStatus(status: string): boolean {
  return PAID_STATUSES.has(status)
}
const PENDING_COLLECT_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "submitted",
  "awaiting_settlement",
])

const DAY_MS = 86_400_000
const CRITICAL_STOCK = 5

export interface TopProduct {
  productId: string
  title: string
  units: number
  revenueWei: string
}

export interface MoneyBucket {
  count: number
  wei: string
}

/** One calendar day in the store time zone. `date` is YYYY-MM-DD. */
export interface DailyPoint {
  date: string
  wei: string
  count: number
}

export interface StockRunwayItem {
  id: string
  title: string
  stock: number
  unitsSold30d: number
  /** Units per day over the last 30 local days; null when nothing sold. */
  dailyRate: number | null
  /** Whole days the current stock lasts at `dailyRate`; null when nothing sold. */
  daysLeft: number | null
}

export type SellerDataStatus = "ok" | "partial" | "error"

export interface SellerMetricsOptions {
  /** IANA time zone of the store. Defaults to America/Bogota. */
  timeZone?: string
  /** True when the fetch window was cut, so history-wide totals are incomplete. */
  truncated?: boolean
}

export interface SellerMetrics {
  /** Paid orders (escrowed, settled, confirmed) across the fetched rows. */
  revenueWei: string
  ordersTotal: number
  ordersSale: number
  salesTodayCount: number
  salesTodayWei: string
  /** Last 7 local days including today (not the calendar week; see weekToDate). */
  salesWeekCount: number
  salesWeekWei: string
  avgTicketWei: string
  /** Paid orders / orders excluding `preinscribed`, rounded to a whole percent. */
  conversionPct: number
  newCustomers: number
  recurringCustomers: number
  byFulfillment: Record<string, number>
  byPaymentStatus: Record<string, number>
  topProducts: TopProduct[]
  noMovement: { id: string; title: string; stock: number }[]
  criticalInventory: { id: string; title: string; stock: number }[]

  timeZone?: string
  /** Today's date (YYYY-MM-DD) in `timeZone`. */
  todayKey?: string
  yesterday?: MoneyBucket
  /** Monday of the current calendar week through today. */
  weekToDate?: MoneyBucket
  /** Previous week, Monday through the same weekday as today. */
  prevWeekToDate?: MoneyBucket
  /** Previous week, Monday through Sunday. */
  prevWeekTotal?: MoneyBucket
  /** January 1st of the current local year through today. */
  yearToDate?: MoneyBucket
  /** Money change of weekToDate vs prevWeekToDate, one decimal; null when the previous value is zero. */
  weekDeltaPct?: number | null
  /** pending | submitted | awaiting_settlement: the buyer has not paid yet. */
  pendingCollect?: MoneyBucket
  /** escrowed | confirmed: paid by the buyer, held until delivery is confirmed. */
  inGuarantee?: MoneyBucket
  /** settled: released to the merchant. */
  received?: MoneyBucket
  feeBps?: number
  /** Estimate on `received`: no per-order fee is stored, so the default rate is applied. */
  feeEstimateWei?: string
  netEstimateWei?: string
  /** Last 14 local days including today, zero-filled, ascending. */
  dailySeries?: DailyPoint[]
  /** One entry per active product, most urgent first. */
  stockRunway?: StockRunwayItem[]
  dataStatus?: SellerDataStatus
}

/** What computeSellerMetrics returns: every field populated. */
export type ComputedSellerMetrics = Required<SellerMetrics>

type OrderWithLegacyCols = Order & {
  total_cusd_wei?: string | null
  amount_cusd_wei?: string | null
}

type OrderItemWithLegacyCols = OrderItem & {
  line_total_cusd_wei?: string | null
  unit_price_cusd_wei?: string | null
}

const ZERO = BigInt(0)

/** numeric(wei) strings represent integers; take the integer part. Unparseable input is 0. */
function toWei(v: string | null | undefined): bigint {
  if (!v) return ZERO
  const intPart = String(v).split(".")[0].replace(/[^0-9-]/g, "")
  if (!intPart || intPart === "-") return ZERO
  try {
    return BigInt(intPart)
  } catch {
    return ZERO
  }
}

/** Public alias of the wei parser, for callers that aggregate the wei strings returned here. */
export const parseWei = toWei

function orderWei(o: Order): bigint {
  // total_USDM_wei is the cart-level total; fall back to the single-line amount.
  const wei = toWei(
    o.total_USDM_wei ??
      (o as OrderWithLegacyCols).total_cusd_wei ??
      o.amount_USDM_wei ??
      (o as OrderWithLegacyCols).amount_cusd_wei,
  )
  // An order total is never negative; a negative value is corrupt and adds nothing.
  return wei < ZERO ? ZERO : wei
}

type DateKeyFn = (ms: number) => string

function buildDateKeyFn(timeZone: string): DateKeyFn {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  return (ms) => {
    let year = ""
    let month = ""
    let day = ""
    for (const part of fmt.formatToParts(new Date(ms))) {
      if (part.type === "year") year = part.value
      else if (part.type === "month") month = part.value
      else if (part.type === "day") day = part.value
    }
    return `${year.padStart(4, "0")}-${month}-${day}`
  }
}

function resolveTimeZone(requested: string | undefined): {
  timeZone: string
  dateKey: DateKeyFn
} {
  const zone = requested && requested.trim() ? requested.trim() : DEFAULT_STORE_TIME_ZONE
  try {
    return { timeZone: zone, dateKey: buildDateKeyFn(zone) }
  } catch {
    // Not an IANA zone this runtime knows: use the default and report the zone actually used.
    return {
      timeZone: DEFAULT_STORE_TIME_ZONE,
      dateKey: buildDateKeyFn(DEFAULT_STORE_TIME_ZONE),
    }
  }
}

// Date keys are plain calendar dates, so day arithmetic runs on UTC midnights
// and is independent of any zone's DST rules.
function keyToUtcMs(key: string): number {
  const [year, month, day] = key.split("-").map(Number)
  return Date.UTC(year, month - 1, day)
}

function addDays(key: string, days: number): string {
  return new Date(keyToUtcMs(key) + days * DAY_MS).toISOString().slice(0, 10)
}

/** 0 for Monday ... 6 for Sunday. */
function daysSinceMonday(key: string): number {
  return (new Date(keyToUtcMs(key)).getUTCDay() + 6) % 7
}

interface Tally {
  count: number
  wei: bigint
}

function newTally(): Tally {
  return { count: 0, wei: ZERO }
}

function addTo(tally: Tally, wei: bigint): void {
  tally.count += 1
  tally.wei += wei
}

function toBucket(tally: Tally): MoneyBucket {
  return { count: tally.count, wei: tally.wei.toString() }
}

function pctChange(current: bigint, previous: bigint): number | null {
  if (previous <= ZERO) return null
  const diff = current - previous
  const negative = diff < ZERO
  const magnitude = negative ? -diff : diff
  // Tenths of a percent, rounded half up, in integer math.
  const tenths = (magnitude * BigInt(2000) + previous) / (previous * BigInt(2))
  const pct = Number(tenths) / 10
  return negative ? -pct : pct
}

export function computeSellerMetrics(
  orders: Order[],
  items: OrderItem[],
  products: Product[],
  now: number = Date.now(),
  options?: SellerMetricsOptions,
): ComputedSellerMetrics {
  orders = Array.isArray(orders) ? orders : []
  items = Array.isArray(items) ? items : []
  products = Array.isArray(products) ? products : []

  const { timeZone, dateKey } = resolveTimeZone(options?.timeZone)
  const todayKey = dateKey(Number.isFinite(now) ? now : Date.now())
  const yesterdayKey = addDays(todayKey, -1)
  const last7StartKey = addDays(todayKey, -6)
  const weekStartKey = addDays(todayKey, -daysSinceMonday(todayKey))
  const prevWeekStartKey = addDays(weekStartKey, -7)
  const prevWeekSameDayKey = addDays(todayKey, -7)
  const prevWeekEndKey = addDays(weekStartKey, -1)
  const yearStartKey = `${todayKey.slice(0, 4)}-01-01`
  const runwayStartKey = addDays(todayKey, -(STOCK_RUNWAY_WINDOW_DAYS - 1))

  const seriesKeys: string[] = []
  const seriesByKey = new Map<string, Tally>()
  for (let i = DAILY_SERIES_DAYS - 1; i >= 0; i -= 1) {
    const key = addDays(todayKey, -i)
    seriesKeys.push(key)
    seriesByKey.set(key, newTally())
  }

  const revenue = newTally()
  const today = newTally()
  const yesterday = newTally()
  const last7 = newTally()
  const weekToDate = newTally()
  const prevWeekToDate = newTally()
  const prevWeekTotal = newTally()
  const yearToDate = newTally()
  const pendingCollect = newTally()
  const inGuarantee = newTally()
  const received = newTally()

  const paidOrderIds = new Set<string>()
  const paidOrderDateKey = new Map<string, string>()
  const byClient = new Map<string, number>()
  const byFulfillment: Record<string, number> = {}
  const byPaymentStatus: Record<string, number> = {}
  let preinscribedCount = 0

  for (const o of orders) {
    const f = o.fulfillment_status ?? "pending_review"
    byFulfillment[f] = (byFulfillment[f] ?? 0) + 1
    byPaymentStatus[o.status] = (byPaymentStatus[o.status] ?? 0) + 1
    if (o.status === "preinscribed") preinscribedCount += 1

    const wei = orderWei(o)
    if (PENDING_COLLECT_STATUSES.has(o.status)) {
      addTo(pendingCollect, wei)
      continue
    }
    if (!isPaidOrderStatus(o.status)) continue

    paidOrderIds.add(o.id)
    addTo(revenue, wei)
    addTo(o.status === "settled" ? received : inGuarantee, wei)
    if (o.client_id) byClient.set(o.client_id, (byClient.get(o.client_id) ?? 0) + 1)

    const t = Date.parse(o.created_at)
    if (Number.isNaN(t)) continue
    const key = dateKey(t)
    paidOrderDateKey.set(o.id, key)
    if (key > todayKey) continue
    if (key === todayKey) addTo(today, wei)
    if (key === yesterdayKey) addTo(yesterday, wei)
    if (key >= last7StartKey) addTo(last7, wei)
    if (key >= weekStartKey) addTo(weekToDate, wei)
    if (key >= prevWeekStartKey && key <= prevWeekSameDayKey) addTo(prevWeekToDate, wei)
    if (key >= prevWeekStartKey && key <= prevWeekEndKey) addTo(prevWeekTotal, wei)
    if (key >= yearStartKey) addTo(yearToDate, wei)
    const day = seriesByKey.get(key)
    if (day) addTo(day, wei)
  }

  let recurringCustomers = 0
  let newCustomers = 0
  for (const count of byClient.values()) {
    if (count >= 2) recurringCustomers += 1
    else newCustomers += 1
  }

  // Line items count only when they belong to a paid order.
  const agg = new Map<string, { title: string; units: number; revenue: bigint }>()
  const movedProductIds = new Set<string>()
  const unitsSold30d = new Map<string, number>()
  for (const it of items) {
    if (!paidOrderIds.has(it.order_id)) continue
    movedProductIds.add(it.product_id)
    const prev = agg.get(it.product_id) ?? {
      title: it.title_snapshot ?? "Item",
      units: 0,
      revenue: ZERO,
    }
    prev.units += it.quantity ?? 0
    prev.revenue += toWei(
      it.line_total_USDM_wei ?? (it as OrderItemWithLegacyCols).line_total_cusd_wei,
    )
    agg.set(it.product_id, prev)

    const key = paidOrderDateKey.get(it.order_id)
    if (key !== undefined && key >= runwayStartKey && key <= todayKey) {
      unitsSold30d.set(it.product_id, (unitsSold30d.get(it.product_id) ?? 0) + (it.quantity ?? 0))
    }
  }

  const topProducts: TopProduct[] = [...agg.entries()]
    .map(([productId, v]) => ({
      productId,
      title: v.title,
      units: v.units,
      revenueWei: v.revenue.toString(),
    }))
    .sort((a, b) => {
      const d = toWei(b.revenueWei) - toWei(a.revenueWei)
      return d > ZERO ? 1 : d < ZERO ? -1 : b.units - a.units
    })
    .slice(0, 5)

  const noMovement = products
    .filter((p) => p.active && !movedProductIds.has(p.id))
    .slice(0, 8)
    .map((p) => ({ id: p.id, title: p.title, stock: p.stock }))

  const criticalInventory = products
    .filter((p) => p.active && (p.stock ?? 0) <= CRITICAL_STOCK)
    .sort((a, b) => (a.stock ?? 0) - (b.stock ?? 0))
    .slice(0, 8)
    .map((p) => ({ id: p.id, title: p.title, stock: p.stock }))

  // Real velocity only: units of paid orders in the last 30 local days / 30.
  // A product with no paid sales in that window has no rate and no runway.
  const stockRunway: StockRunwayItem[] = products
    .filter((p) => p.active)
    .map((p): StockRunwayItem => {
      const stock = Math.max(0, p.stock ?? 0)
      const units = unitsSold30d.get(p.id) ?? 0
      if (units <= 0) {
        return { id: p.id, title: p.title, stock, unitsSold30d: 0, dailyRate: null, daysLeft: null }
      }
      return {
        id: p.id,
        title: p.title,
        stock,
        unitsSold30d: units,
        dailyRate: units / STOCK_RUNWAY_WINDOW_DAYS,
        daysLeft: Math.floor((stock * STOCK_RUNWAY_WINDOW_DAYS) / units),
      }
    })
    .sort((a, b) => {
      const aOut = a.stock === 0 ? 0 : 1
      const bOut = b.stock === 0 ? 0 : 1
      if (aOut !== bOut) return aOut - bOut
      if (a.daysLeft !== b.daysLeft) {
        if (a.daysLeft === null) return 1
        if (b.daysLeft === null) return -1
        return a.daysLeft - b.daysLeft
      }
      return a.stock - b.stock
    })

  const ordersSale = revenue.count
  const ordersTotal = orders.length
  const avgTicketWei = ordersSale > 0 ? (revenue.wei / BigInt(ordersSale)).toString() : "0"
  const conversionBase = ordersTotal - preinscribedCount
  const conversionPct =
    conversionBase > 0 ? Math.round((ordersSale / conversionBase) * 100) : 0

  const fee = protocolFeeSplit(received.wei, DEFAULT_PROTOCOL_FEE_BPS)

  const dailySeries: DailyPoint[] = seriesKeys.map((date) => {
    const tally = seriesByKey.get(date) ?? newTally()
    return { date, wei: tally.wei.toString(), count: tally.count }
  })

  return {
    revenueWei: revenue.wei.toString(),
    ordersTotal,
    ordersSale,
    salesTodayCount: today.count,
    salesTodayWei: today.wei.toString(),
    salesWeekCount: last7.count,
    salesWeekWei: last7.wei.toString(),
    avgTicketWei,
    conversionPct,
    newCustomers,
    recurringCustomers,
    byFulfillment,
    byPaymentStatus,
    topProducts,
    noMovement,
    criticalInventory,
    timeZone,
    todayKey,
    yesterday: toBucket(yesterday),
    weekToDate: toBucket(weekToDate),
    prevWeekToDate: toBucket(prevWeekToDate),
    prevWeekTotal: toBucket(prevWeekTotal),
    yearToDate: toBucket(yearToDate),
    weekDeltaPct: pctChange(weekToDate.wei, prevWeekToDate.wei),
    pendingCollect: toBucket(pendingCollect),
    inGuarantee: toBucket(inGuarantee),
    received: toBucket(received),
    feeBps: Number(fee.feeBps),
    feeEstimateWei: fee.feeWei.toString(),
    netEstimateWei: fee.sellerNetWei.toString(),
    dailySeries,
    stockRunway,
    dataStatus: options?.truncated ? "partial" : "ok",
  }
}
