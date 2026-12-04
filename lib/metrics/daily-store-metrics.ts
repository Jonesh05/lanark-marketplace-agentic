import type { SupabaseClient } from "@supabase/supabase-js"
import type { Order, PaymentRail } from "@/lib/types"
import { USDMWeiToCop } from "@/lib/currency"
import { DEFAULT_PROTOCOL_FEE_BPS } from "@/lib/pricing"

export const DEFAULT_METRICS_TIME_ZONE = "America/Bogota"
export const DAILY_ROLLUP_LIMIT = 30
export const WEEKLY_ROLLUP_LIMIT = 12
export const MONTHLY_ROLLUP_LIMIT = 12

const DAY_MS = 86_400_000
const VERIFIED_SETTLED_STATUSES: ReadonlySet<string> = new Set(["settled", "confirmed"])
const PENDING_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "submitted",
  "awaiting_settlement",
])

export type SalesRollupGranularity = "daily" | "weekly" | "monthly"

export interface CopFeeSplit {
  grossCop: number
  protocolFeeCop: number
  sellerNetCop: number
  feeBps: number
}

export interface SalesRollupBucket {
  /** Period start key: YYYY-MM-DD (day, Monday of ISO week, or 1st of month). */
  periodKey: string
  ordersCount: number
  grossCop: number
  protocolFeeCop: number
  sellerNetCop: number
  avgTicketCop: number
  celoOnchainOrders: number
  celoOnchainGrossCop: number
  pseColombiaOrders: number
  pseColombiaGrossCop: number
}

export interface SalesRollupTotals {
  ordersCount: number
  grossCop: number
  protocolFeeCop: number
  sellerNetCop: number
  avgTicketCop: number
  celoOnchainOrders: number
  celoOnchainGrossCop: number
  pseColombiaOrders: number
  pseColombiaGrossCop: number
}

export interface OrderSeparationSummary {
  verifiedSettledCount: number
  verifiedSettledGrossCop: number
  preinscribedCount: number
  preinscribedEstimatedCop: number
  pendingPaymentCount: number
  inEscrowCount: number
}

export interface SalesPeriodRollups {
  source: "postgres_metrics" | "orders_fallback"
  feeBps: number
  timeZone: string
  daily: SalesRollupBucket[]
  weekly: SalesRollupBucket[]
  monthly: SalesRollupBucket[]
  totals: {
    daily: SalesRollupTotals
    weekly: SalesRollupTotals
    monthly: SalesRollupTotals
  }
  orderSeparation: OrderSeparationSummary
}

export interface BuildRollupsOptions {
  timeZone?: string
  feeBps?: number
}

interface RawPgMetricRow {
  metric_date?: string | null
  week_start?: string | null
  month_start?: string | null
  orders_count?: number | string | null
  gross_cop?: number | string | null
  protocol_fee_cop?: number | string | null
  seller_net_cop?: number | string | null
  avg_ticket_cop?: number | string | null
  celo_onchain_orders?: number | string | null
  celo_onchain_gross_cop?: number | string | null
  pse_colombia_orders?: number | string | null
  pse_colombia_gross_cop?: number | string | null
}

export type MetricsSupabaseClient = Pick<SupabaseClient, "from">

/**
 * Integer-safe COP protocol fee calculation aligned with LANARK's 100 bps (1.00%)
 * zero-subscription protocol fee on Celo Mainnet (`LanarkEscrowFactory`).
 */
export function calculateCopFeeSplit(
  grossCop: number,
  feeBps: number = Number(DEFAULT_PROTOCOL_FEE_BPS),
): CopFeeSplit {
  if (!Number.isFinite(grossCop) || grossCop < 0) {
    throw new Error("invalid_gross_cop: grossCop must be a non-negative finite number")
  }
  if (!Number.isFinite(feeBps) || !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10000) {
    throw new Error("invalid_fee_bps: feeBps must be an integer between 0 and 10000")
  }
  const normalizedGross = Math.round(grossCop)
  const protocolFeeCop = Math.round((normalizedGross * feeBps) / 10000)
  const sellerNetCop = Math.max(0, normalizedGross - protocolFeeCop)
  return {
    grossCop: normalizedGross,
    protocolFeeCop,
    sellerNetCop,
    feeBps,
  }
}

export function formatCopCurrency(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0
  return `COP ${safe.toLocaleString("es-CO", { maximumFractionDigits: 0 })}`
}

function toFiniteNumber(value: number | string | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}

function resolveDateKeyFn(requested?: string): {
  timeZone: string
  toDateKey: (ms: number) => string
} {
  const build = (tz: string) => {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
    return (ms: number): string => {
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

  const candidate = requested?.trim() || DEFAULT_METRICS_TIME_ZONE
  try {
    return { timeZone: candidate, toDateKey: build(candidate) }
  } catch {
    return { timeZone: DEFAULT_METRICS_TIME_ZONE, toDateKey: build(DEFAULT_METRICS_TIME_ZONE) }
  }
}

function weekStartFromDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number)
  const utcMs = Date.UTC(y, m - 1, d)
  const daysSinceMonday = (new Date(utcMs).getUTCDay() + 6) % 7
  return new Date(utcMs - daysSinceMonday * DAY_MS).toISOString().slice(0, 10)
}

function monthStartFromDateKey(dateKey: string): string {
  return `${dateKey.slice(0, 7)}-01`
}

function orderGrossCop(order: Order): number {
  if (order.gross_cop !== null && order.gross_cop !== undefined) {
    const explicit = toFiniteNumber(order.gross_cop)
    if (explicit >= 0) return roundMoney(explicit)
  }
  const projected = USDMWeiToCop(order.total_USDM_wei ?? order.amount_USDM_wei)
  return Number.isFinite(projected) && projected > 0 ? Math.round(projected) : 0
}

function resolveOrderRail(order: Order): PaymentRail {
  return order.payment_rail === "pse_colombia" ? "pse_colombia" : "celo_onchain"
}

function emptyBucket(periodKey: string): SalesRollupBucket {
  return {
    periodKey,
    ordersCount: 0,
    grossCop: 0,
    protocolFeeCop: 0,
    sellerNetCop: 0,
    avgTicketCop: 0,
    celoOnchainOrders: 0,
    celoOnchainGrossCop: 0,
    pseColombiaOrders: 0,
    pseColombiaGrossCop: 0,
  }
}

function finalizeBucket(bucket: SalesRollupBucket): SalesRollupBucket {
  const grossCop = roundMoney(bucket.grossCop)
  const protocolFeeCop = roundMoney(bucket.protocolFeeCop)
  const sellerNetCop = roundMoney(bucket.sellerNetCop)
  return {
    ...bucket,
    grossCop,
    protocolFeeCop,
    sellerNetCop,
    avgTicketCop: bucket.ordersCount > 0 ? roundMoney(grossCop / bucket.ordersCount) : 0,
    celoOnchainGrossCop: roundMoney(bucket.celoOnchainGrossCop),
    pseColombiaGrossCop: roundMoney(bucket.pseColombiaGrossCop),
  }
}

function sumBuckets(buckets: SalesRollupBucket[]): SalesRollupTotals {
  const acc: SalesRollupTotals = {
    ordersCount: 0,
    grossCop: 0,
    protocolFeeCop: 0,
    sellerNetCop: 0,
    avgTicketCop: 0,
    celoOnchainOrders: 0,
    celoOnchainGrossCop: 0,
    pseColombiaOrders: 0,
    pseColombiaGrossCop: 0,
  }
  for (const b of buckets) {
    acc.ordersCount += b.ordersCount
    acc.grossCop += b.grossCop
    acc.protocolFeeCop += b.protocolFeeCop
    acc.sellerNetCop += b.sellerNetCop
    acc.celoOnchainOrders += b.celoOnchainOrders
    acc.celoOnchainGrossCop += b.celoOnchainGrossCop
    acc.pseColombiaOrders += b.pseColombiaOrders
    acc.pseColombiaGrossCop += b.pseColombiaGrossCop
  }
  acc.grossCop = roundMoney(acc.grossCop)
  acc.protocolFeeCop = roundMoney(acc.protocolFeeCop)
  acc.sellerNetCop = roundMoney(acc.sellerNetCop)
  acc.celoOnchainGrossCop = roundMoney(acc.celoOnchainGrossCop)
  acc.pseColombiaGrossCop = roundMoney(acc.pseColombiaGrossCop)
  acc.avgTicketCop = acc.ordersCount > 0 ? roundMoney(acc.grossCop / acc.ordersCount) : 0
  return acc
}

export function computeOrderSeparation(orders: Order[]): OrderSeparationSummary {
  const summary: OrderSeparationSummary = {
    verifiedSettledCount: 0,
    verifiedSettledGrossCop: 0,
    preinscribedCount: 0,
    preinscribedEstimatedCop: 0,
    pendingPaymentCount: 0,
    inEscrowCount: 0,
  }

  for (const order of Array.isArray(orders) ? orders : []) {
    if (VERIFIED_SETTLED_STATUSES.has(order.status)) {
      summary.verifiedSettledCount += 1
      summary.verifiedSettledGrossCop += orderGrossCop(order)
    } else if (order.status === "preinscribed") {
      summary.preinscribedCount += 1
      summary.preinscribedEstimatedCop += orderGrossCop(order)
    } else if (PENDING_PAYMENT_STATUSES.has(order.status)) {
      summary.pendingPaymentCount += 1
    } else if (order.status === "escrowed") {
      summary.inEscrowCount += 1
    }
  }

  summary.verifiedSettledGrossCop = roundMoney(summary.verifiedSettledGrossCop)
  summary.preinscribedEstimatedCop = roundMoney(summary.preinscribedEstimatedCop)
  return summary
}

/**
 * Pure deterministic rollup builder over an orders array.
 * Mirrors PostgreSQL `orders_accumulate_daily_sales_metrics` + weekly/monthly views:
 * ONLY verified settled/confirmed orders enter revenue rollups; `preinscribed`,
 * `pending`, `escrowed`, `failed`, `disputed`, and `cancelled` are excluded.
 */
export function buildRollupsFromOrders(
  orders: Order[],
  options?: BuildRollupsOptions,
): SalesPeriodRollups {
  const safeOrders = Array.isArray(orders) ? orders : []
  const defaultFeeBps = options?.feeBps ?? Number(DEFAULT_PROTOCOL_FEE_BPS)
  const { timeZone, toDateKey } = resolveDateKeyFn(options?.timeZone)

  const dailyMap = new Map<string, SalesRollupBucket>()
  const weeklyMap = new Map<string, SalesRollupBucket>()
  const monthlyMap = new Map<string, SalesRollupBucket>()

  const addInto = (
    map: Map<string, SalesRollupBucket>,
    key: string,
    grossCop: number,
    feeCop: number,
    netCop: number,
    rail: PaymentRail,
  ) => {
    const bucket = map.get(key) ?? emptyBucket(key)
    bucket.ordersCount += 1
    bucket.grossCop += grossCop
    bucket.protocolFeeCop += feeCop
    bucket.sellerNetCop += netCop
    if (rail === "pse_colombia") {
      bucket.pseColombiaOrders += 1
      bucket.pseColombiaGrossCop += grossCop
    } else {
      bucket.celoOnchainOrders += 1
      bucket.celoOnchainGrossCop += grossCop
    }
    map.set(key, bucket)
  }

  for (const order of safeOrders) {
    if (!VERIFIED_SETTLED_STATUSES.has(order.status)) continue

    const tsRaw = order.settled_at ?? order.confirmed_at ?? order.created_at
    const tsMs = Date.parse(tsRaw)
    if (Number.isNaN(tsMs)) continue

    const dayKey = toDateKey(tsMs)
    const weekKey = weekStartFromDateKey(dayKey)
    const monthKey = monthStartFromDateKey(dayKey)

    const grossCop = orderGrossCop(order)
    const feeBps =
      typeof order.protocol_fee_bps === "number" &&
      Number.isInteger(order.protocol_fee_bps) &&
      order.protocol_fee_bps >= 0 &&
      order.protocol_fee_bps <= 10000
        ? order.protocol_fee_bps
        : defaultFeeBps

    const computedSplit = calculateCopFeeSplit(grossCop, feeBps)
    const feeCop =
      order.protocol_fee_cop !== null && order.protocol_fee_cop !== undefined
        ? roundMoney(Math.max(0, toFiniteNumber(order.protocol_fee_cop)))
        : computedSplit.protocolFeeCop
    const netCop =
      order.seller_net_cop !== null && order.seller_net_cop !== undefined
        ? roundMoney(Math.max(0, toFiniteNumber(order.seller_net_cop)))
        : Math.max(0, roundMoney(grossCop - feeCop))

    const rail = resolveOrderRail(order)
    addInto(dailyMap, dayKey, grossCop, feeCop, netCop, rail)
    addInto(weeklyMap, weekKey, grossCop, feeCop, netCop, rail)
    addInto(monthlyMap, monthKey, grossCop, feeCop, netCop, rail)
  }

  const sortDescSlice = (map: Map<string, SalesRollupBucket>, limit: number): SalesRollupBucket[] =>
    [...map.values()]
      .sort((a, b) => b.periodKey.localeCompare(a.periodKey))
      .slice(0, limit)
      .map(finalizeBucket)

  const daily = sortDescSlice(dailyMap, DAILY_ROLLUP_LIMIT)
  const weekly = sortDescSlice(weeklyMap, WEEKLY_ROLLUP_LIMIT)
  const monthly = sortDescSlice(monthlyMap, MONTHLY_ROLLUP_LIMIT)

  return {
    source: "orders_fallback",
    feeBps: defaultFeeBps,
    timeZone,
    daily,
    weekly,
    monthly,
    totals: {
      daily: sumBuckets(daily),
      weekly: sumBuckets(weekly),
      monthly: sumBuckets(monthly),
    },
    orderSeparation: computeOrderSeparation(safeOrders),
  }
}

function normalizePgRows(
  rows: RawPgMetricRow[],
  periodField: "metric_date" | "week_start" | "month_start",
  limit: number,
): SalesRollupBucket[] {
  const byPeriod = new Map<string, SalesRollupBucket>()
  for (const row of rows) {
    const rawKey = row[periodField]
    if (!rawKey) continue
    const periodKey = String(rawKey).slice(0, 10)
    const bucket = byPeriod.get(periodKey) ?? emptyBucket(periodKey)
    bucket.ordersCount += Math.round(toFiniteNumber(row.orders_count))
    bucket.grossCop += toFiniteNumber(row.gross_cop)
    bucket.protocolFeeCop += toFiniteNumber(row.protocol_fee_cop)
    bucket.sellerNetCop += toFiniteNumber(row.seller_net_cop)
    bucket.celoOnchainOrders += Math.round(toFiniteNumber(row.celo_onchain_orders))
    bucket.celoOnchainGrossCop += toFiniteNumber(row.celo_onchain_gross_cop)
    bucket.pseColombiaOrders += Math.round(toFiniteNumber(row.pse_colombia_orders))
    bucket.pseColombiaGrossCop += toFiniteNumber(row.pse_colombia_gross_cop)
    byPeriod.set(periodKey, bucket)
  }
  return [...byPeriod.values()]
    .sort((a, b) => b.periodKey.localeCompare(a.periodKey))
    .slice(0, limit)
    .map(finalizeBucket)
}

/**
 * Loads daily (30d), weekly (12w), and monthly (12m) sales rollups directly from
 * PostgreSQL incremental metrics (`store_sales_metrics_daily`, `_weekly`, `_monthly`).
 * Zero Vercel cron jobs or client polling.
 *
 * Gracefully falls back to `buildRollupsFromOrders(fallbackOrders)` if the SQL
 * migration has not been executed yet on the connected database.
 */
export async function loadStoreSalesRollups(
  supabase: MetricsSupabaseClient,
  shopkeeperId: string,
  fallbackOrders: Order[] | Promise<Order[]> = [],
  options?: BuildRollupsOptions,
): Promise<SalesPeriodRollups> {
  const defaultFeeBps = options?.feeBps ?? Number(DEFAULT_PROTOCOL_FEE_BPS)
  const timeZone = options?.timeZone?.trim() || DEFAULT_METRICS_TIME_ZONE

  try {
    const [dailyRes, weeklyRes, monthlyRes, resolvedOrders] = await Promise.all([
      supabase
        .from("store_sales_metrics_daily")
        .select("*")
        .eq("shopkeeper_id", shopkeeperId)
        .order("metric_date", { ascending: false })
        .limit(DAILY_ROLLUP_LIMIT),
      supabase
        .from("store_sales_metrics_weekly")
        .select("*")
        .eq("shopkeeper_id", shopkeeperId)
        .order("week_start", { ascending: false })
        .limit(WEEKLY_ROLLUP_LIMIT),
      supabase
        .from("store_sales_metrics_monthly")
        .select("*")
        .eq("shopkeeper_id", shopkeeperId)
        .order("month_start", { ascending: false })
        .limit(MONTHLY_ROLLUP_LIMIT),
      Promise.resolve(fallbackOrders),
    ])

    if (dailyRes.error || weeklyRes.error || monthlyRes.error) {
      return buildRollupsFromOrders(resolvedOrders, options)
    }

    const daily = normalizePgRows(
      (dailyRes.data ?? []) as RawPgMetricRow[],
      "metric_date",
      DAILY_ROLLUP_LIMIT,
    )
    const weekly = normalizePgRows(
      (weeklyRes.data ?? []) as RawPgMetricRow[],
      "week_start",
      WEEKLY_ROLLUP_LIMIT,
    )
    const monthly = normalizePgRows(
      (monthlyRes.data ?? []) as RawPgMetricRow[],
      "month_start",
      MONTHLY_ROLLUP_LIMIT,
    )
    const orderSeparation = computeOrderSeparation(resolvedOrders)

    // If the incremental table is still empty while pre-migration settled orders exist,
    // fall back to computing from the fetched orders so historical settled sales remain visible.
    if (
      daily.length === 0 &&
      weekly.length === 0 &&
      monthly.length === 0 &&
      orderSeparation.verifiedSettledCount > 0
    ) {
      return buildRollupsFromOrders(resolvedOrders, options)
    }

    return {
      source: "postgres_metrics",
      feeBps: defaultFeeBps,
      timeZone,
      daily,
      weekly,
      monthly,
      totals: {
        daily: sumBuckets(daily),
        weekly: sumBuckets(weekly),
        monthly: sumBuckets(monthly),
      },
      orderSeparation,
    }
  } catch (err) {
    console.warn(
      "[metrics/daily-store-metrics] fallback to orders rollup:",
      err instanceof Error ? err.message : String(err),
    )
    const resolvedOrders = await Promise.resolve(fallbackOrders).catch(() => [] as Order[])
    return buildRollupsFromOrders(resolvedOrders, options)
  }
}
