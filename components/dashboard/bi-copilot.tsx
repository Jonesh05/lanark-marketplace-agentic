"use client"

import React, { useState } from "react"
import Link from "next/link"
import {
  TrendingUp,
  Percent,
  Zap,
  Clock,
  Sparkles,
  AlertTriangle,
  Receipt,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { SETTLEMENT_SYMBOL, USDMWeiToHuman } from "@/lib/celo"
import { OPERATIONAL_SYMBOL, formatCopm, USDMWeiToCop } from "@/lib/currency"
import { COP_PER_USD, DEFAULT_PROTOCOL_FEE_BPS, protocolFeeSplit } from "@/lib/pricing"
import { parseWei, type SellerMetrics } from "@/lib/metrics/seller"
import { LanarkLogo } from "@/components/lanark-logo"
import { SalesSeriesChart } from "@/components/dashboard/sales-series-chart"

/** UVT (DIAN) in COP. This is the 2025 value; DIAN publishes a new one every year. */
export const DIAN_UVT_COP = 49799
/** Year the DIAN_UVT_COP value belongs to. */
export const DIAN_UVT_REFERENCE_YEAR = 2025
/** Reference yearly gross-income cap for "no responsables de IVA / INC" (3.500 UVT). */
export const DIAN_SIMPLIFIED_LIMIT_UVT = 3500

export interface RubroTaxRule {
  code: string
  rubroLabel: string
  taxLabel: string
  ratePct: number
}

export const RUBRO_TAX_MAP: Record<string, RubroTaxRule> = {
  "5611": {
    code: "5611",
    rubroLabel: "Restaurante, Cafetería o Comidas Preparadas",
    taxLabel: "Impoconsumo 8% · Estimación",
    ratePct: 8,
  },
  "5630": {
    code: "5630",
    rubroLabel: "Gastrobar, Cervecería o Licores",
    taxLabel: "Impoconsumo 8% · Estimación",
    ratePct: 8,
  },
  "4711": {
    code: "4711",
    rubroLabel: "Tienda de Barrio, Minimercado o Supermercado",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  },
  "4761": {
    code: "4761",
    rubroLabel: "Papelería, Librería o Miscelánea",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  },
  "9602": {
    code: "9602",
    rubroLabel: "Peluquería, Barbería o Cuidado Personal",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  },
  "4741": {
    code: "4741",
    rubroLabel: "Tecnología, Audio y Computación",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  },
  "4771": {
    code: "4771",
    rubroLabel: "Moda, Ropa y Calzado",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  },
}

export function resolveRubroTaxRule(
  rawCode?: string | null,
  businessCategory?: string | null,
): RubroTaxRule | null {
  const candidate = (rawCode ?? businessCategory ?? "").trim()
  if (!candidate) return null
  if (RUBRO_TAX_MAP[candidate]) {
    return RUBRO_TAX_MAP[candidate]
  }
  if (/5611|restauran|cafeter|comida/i.test(candidate)) return RUBRO_TAX_MAP["5611"]
  if (/5630|gastrobar|cervecer|licor|\bbar\b/i.test(candidate)) return RUBRO_TAX_MAP["5630"]
  if (/4711|tienda|minimercado|supermercado|abarrote/i.test(candidate)) return RUBRO_TAX_MAP["4711"]
  if (/4761|papeler|librer|miscel/i.test(candidate)) return RUBRO_TAX_MAP["4761"]
  if (/9602|barber|peluquer|cuidado personal|est[eé]tica/i.test(candidate)) return RUBRO_TAX_MAP["9602"]
  if (/4741|tecnolog|audio|computa|electr[oó]n/i.test(candidate)) return RUBRO_TAX_MAP["4741"]
  if (/4771|moda|ropa|calzado|vestuario/i.test(candidate)) return RUBRO_TAX_MAP["4771"]

  return {
    code: candidate,
    rubroLabel: "Comercio General y Servicios",
    taxLabel: "IVA 19% · Estimación",
    ratePct: 19,
  }
}

export interface BiProductMargin {
  id: string
  title: string
  priceUsdm: number
  priceCop: number
  /** Cost-derived fields are null: the platform stores no purchase cost yet. */
  costUSDM: number | null
  grossProfit: number | null
  grossMarginPct: number | null
  isHealthy: boolean | null
  suggestedPriceUSDM: number | null
}

export interface BiStockVelocityItem {
  id: string
  title: string
  currentStock: number
  /** Units per day from paid orders in the last 30 days; null when nothing sold. */
  dailyRunRate: number | null
  /** Whole days the stock lasts at that pace; null when nothing sold. */
  runoutDays: number | null
  unitsSold30d?: number
  reorderUrgency: "critical_out_of_stock" | "high" | "medium" | "low"
}

export interface BiSettlementFunnel {
  awaitingCount: number
  escrowedCount: number
  settledCount: number
  disputedCount: number
  escrowedUsdm: number
  escrowedCopm: string
  /** Orders the buyer prepared but has not authorized yet. */
  notAuthorizedCount?: number
  /** Cancelled or failed orders. */
  closedCount?: number
  /** Orders in a status this screen does not know. */
  unclassifiedCount?: number
}

export interface BiCopilotProps {
  storeId?: string
  initialGmvUsdm?: number
  initialGmvCopm?: string
  initialOrdersCount?: number
  initialConversionPct?: number
  initialAovUsdm?: number
  sampleProducts?: BiProductMargin[]
  sampleVelocity?: BiStockVelocityItem[]
  settlementFunnel?: BiSettlementFunnel
  ciiuCode?: string | null
  businessCategory?: string | null
  protocolFeeBps?: number
  /** Server-computed seller metrics. Sections that need them are not rendered without them. */
  metrics?: SellerMetrics
}

type TabId = "performance" | "margins" | "velocity" | "settlement"
type RangeId = "today" | "7d" | "14d"

interface RangeDef {
  id: RangeId
  label: string
  days: number
  period: string
}

// Windows are cut from metrics.dailySeries, so none can be longer than it.
const RANGES: ReadonlyArray<RangeDef> = [
  { id: "today", label: "Hoy", days: 1, period: "Hoy" },
  { id: "7d", label: "7 días", days: 7, period: "Últimos 7 días" },
  { id: "14d", label: "14 días", days: 14, period: "Últimos 14 días" },
]

const LIST_PREVIEW = 12
const ZERO = BigInt(0)
const WEEKDAY_NAMES = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
] as const

const MICRO_LABEL = "text-sm text-muted-foreground"

function formatUsdm(wei: bigint | string): string {
  return `${USDMWeiToHuman(wei)} ${SETTLEMENT_SYMBOL}`
}

function formatNumber(n: number, maxDecimals = 0): string {
  return n.toLocaleString("es-CO", { maximumFractionDigits: maxDecimals })
}

function formatPesos(cop: number, symbol: string = OPERATIONAL_SYMBOL): string {
  return `${symbol} ${formatNumber(Number.isFinite(cop) ? Math.round(cop) : 0)}`
}

function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`
}

function validBps(bps: number | undefined): number | undefined {
  return typeof bps === "number" && Number.isInteger(bps) && bps >= 0 && bps <= 10000
    ? bps
    : undefined
}

/** 0 = Sunday ... 6 = Saturday for a YYYY-MM-DD key; null when the key is not a date. */
function weekdayIndex(dateKey: string | undefined): number | null {
  const match = dateKey ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey) : null
  if (!match) return null
  const idx = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  ).getUTCDay()
  return Number.isNaN(idx) ? null : idx
}

function urgencyLabel(v: BiStockVelocityItem): string {
  if (v.reorderUrgency === "critical_out_of_stock") return "Agotado"
  if (v.reorderUrgency === "high") return "Surtir pronto"
  if (v.reorderUrgency === "medium") {
    return v.runoutDays === null ? "Quedan pocas" : "Para vigilar"
  }
  return "Con inventario"
}

function urgencyTone(urgency: BiStockVelocityItem["reorderUrgency"]): string {
  if (urgency === "critical_out_of_stock") {
    return "border border-destructive/40 bg-destructive/10 text-destructive"
  }
  if (urgency === "high") return "border border-amber-500/40 bg-amber-500/10 text-amber-400"
  if (urgency === "medium") return "border border-border/60 text-foreground"
  return "border border-border/60 text-muted-foreground"
}

function soldLine(v: BiStockVelocityItem): string {
  if (v.dailyRunRate === null) return "Sin ventas cobradas en los últimos 30 días"
  if (v.unitsSold30d !== undefined) {
    return `Vendiste ${plural(v.unitsSold30d, "unidad", "unidades")} en los últimos 30 días`
  }
  return `Ritmo de venta: ${formatNumber(v.dailyRunRate, 2)} unidades por día`
}

function runwayLine(v: BiStockVelocityItem): string {
  if (v.currentStock === 0) return "Sin existencias"
  if (v.runoutDays === null) return "Sin ventas recientes no podemos calcular cuánto te dura"
  if (v.runoutDays < 1) return "A este ritmo te alcanza para menos de un día"
  return `A este ritmo te alcanza para unos ${plural(v.runoutDays, "día", "días")}`
}

export function BiCopilot({
  initialGmvUsdm,
  initialGmvCopm,
  initialOrdersCount,
  initialConversionPct,
  initialAovUsdm,
  sampleProducts,
  sampleVelocity,
  settlementFunnel,
  ciiuCode,
  businessCategory,
  protocolFeeBps,
  metrics,
}: BiCopilotProps) {
  const activeProducts = sampleProducts ?? []
  const activeVelocity = sampleVelocity ?? []
  const usingRealCatalog = activeProducts.length > 0
  const dataStatus = metrics?.dataStatus ?? "ok"

  const [activeTab, setActiveTab] = useState<TabId>("performance")
  const [rangeId, setRangeId] = useState<RangeId>("7d")

  const outOfStockCount = activeVelocity.filter(
    (v) => v.reorderUrgency === "critical_out_of_stock",
  ).length
  const highRiskCount = activeVelocity.filter((v) => v.reorderUrgency === "high").length

  // One fee statement for the whole panel, derived from the fee in basis points.
  const effectiveFeeBps =
    validBps(protocolFeeBps) ?? validBps(metrics?.feeBps) ?? Number(DEFAULT_PROTOCOL_FEE_BPS)
  const feePctLabel = `${formatNumber(effectiveFeeBps / 100, 2)}%`
  const feeStatement = `${feePctLabel} por venta cobrada, sin mensualidad`

  // Period totals come from the real daily series (paid orders per local day).
  const series = metrics?.dailySeries ?? []
  const ranges = RANGES.filter((r) => r.days <= series.length)
  const range: RangeDef | undefined =
    ranges.find((r) => r.id === rangeId) ?? ranges[ranges.length - 1]
  let windowWei = ZERO
  let windowCount = 0
  if (range) {
    for (const point of series.slice(-range.days)) {
      windowWei += parseWei(point.wei)
      windowCount += point.count
    }
  }
  const windowAvgWei = windowCount > 0 ? windowWei / BigInt(windowCount) : null

  // Whole-history figures: from metrics when present, else from the legacy props.
  const safeGmvUsdm = typeof initialGmvUsdm === "number" && Number.isFinite(initialGmvUsdm)
    ? initialGmvUsdm : null
  const safeAovUsdm = typeof initialAovUsdm === "number" && Number.isFinite(initialAovUsdm)
    ? initialAovUsdm : null
  const hasOrderHistory = metrics !== undefined || initialOrdersCount !== undefined
  const paidOrdersAll = metrics ? metrics.ordersSale : initialOrdersCount ?? 0
  const conversionAll = metrics ? metrics.conversionPct : initialConversionPct
  const conversionBase = metrics
    ? metrics.ordersTotal - (metrics.byPaymentStatus.preinscribed ?? 0)
    : null
  const revenueCop = metrics ? formatCopm(metrics.revenueWei) : initialGmvCopm ?? "No disponible"
  const revenueUsdm = metrics
    ? formatUsdm(metrics.revenueWei)
    : safeGmvUsdm !== null ? `${safeGmvUsdm.toFixed(2)} ${SETTLEMENT_SYMBOL}` : "Dato no disponible"
  const avgTicketCop = metrics
    ? formatCopm(metrics.avgTicketWei)
    : safeAovUsdm !== null ? formatPesos(safeAovUsdm * COP_PER_USD) : "No disponible"
  const avgTicketUsdm = metrics
    ? formatUsdm(metrics.avgTicketWei)
    : safeAovUsdm !== null ? `${safeAovUsdm.toFixed(2)} ${SETTLEMENT_SYMBOL}` : "Dato no disponible"
  const historyLabel = dataStatus === "partial" ? "pedidos cargados" : "todo el historial"
  const historyLabelCap = dataStatus === "partial" ? "Pedidos cargados" : "Todo el historial"
  const periodLabel = range ? range.period : historyLabelCap

  // Net earnings: money already released to the merchant, minus the fee.
  const received = metrics?.received
  const inGuarantee = metrics?.inGuarantee
  const pendingCollect = metrics?.pendingCollect
  const receivedWei = received ? parseWei(received.wei) : null
  const feeSplit =
    receivedWei !== null && receivedWei >= ZERO
      ? protocolFeeSplit(receivedWei, effectiveFeeBps)
      : null

  // Calendar week so far against the same weekdays of the previous week.
  const weekToDate = metrics?.weekToDate
  const prevWeekToDate = metrics?.prevWeekToDate
  const prevWeekTotal = metrics?.prevWeekTotal
  const weekDeltaPct = metrics?.weekDeltaPct ?? null
  const todayWeekday = weekdayIndex(metrics?.todayKey)
  const prevWeekSpan =
    todayWeekday === null
      ? "en los mismos días"
      : todayWeekday === 1
        ? "el lunes"
        : `de lunes a ${WEEKDAY_NAMES[todayWeekday]}`

  // Tax reference: paid sales of the current calendar year in the store time zone.
  const yearToDate = metrics?.yearToDate
  const fiscalYear = metrics?.todayKey ? metrics.todayKey.slice(0, 4) : null
  const ytdCop = yearToDate ? Math.round(USDMWeiToCop(yearToDate.wei)) : null
  const accumulatedUvt = ytdCop !== null ? ytdCop / DIAN_UVT_COP : null
  const uvtLimitCop = DIAN_SIMPLIFIED_LIMIT_UVT * DIAN_UVT_COP
  const uvtProgressPct =
    accumulatedUvt !== null
      ? Math.min(100, Math.max(0, (accumulatedUvt / DIAN_SIMPLIFIED_LIMIT_UVT) * 100))
      : 0
  const rubroRule = resolveRubroTaxRule(ciiuCode, businessCategory)
  const referenceTaxCop =
    rubroRule && ytdCop !== null ? Math.round(ytdCop * (rubroRule.ratePct / 100)) : null

  const funnel: BiSettlementFunnel | null =
    settlementFunnel ??
    (metrics && pendingCollect && inGuarantee && received
      ? {
          awaitingCount: pendingCollect.count,
          escrowedCount: inGuarantee.count,
          settledCount: received.count,
          disputedCount: metrics.byPaymentStatus.disputed ?? 0,
          escrowedUsdm: Number(USDMWeiToHuman(inGuarantee.wei)) || 0,
          escrowedCopm: formatCopm(inGuarantee.wei),
        }
      : null)
  const funnelOrders = funnel
    ? funnel.awaitingCount +
      funnel.escrowedCount +
      funnel.settledCount +
      funnel.disputedCount +
      (funnel.notAuthorizedCount ?? 0) +
      (funnel.closedCount ?? 0) +
      (funnel.unclassifiedCount ?? 0)
    : 0
  const otherOrders: string[] = []
  if (funnel?.notAuthorizedCount) {
    otherOrders.push(
      plural(
        funnel.notAuthorizedCount,
        "pedido que el cliente armó y aún no autoriza",
        "pedidos que los clientes armaron y aún no autorizan",
      ),
    )
  }
  if (funnel?.closedCount) {
    otherOrders.push(
      plural(
        funnel.closedCount,
        "cancelado o con pago fallido",
        "cancelados o con pago fallido",
      ),
    )
  }
  if (funnel?.unclassifiedCount) {
    otherOrders.push(
      plural(
        funnel.unclassifiedCount,
        "con un estado que esta pantalla no reconoce",
        "con un estado que esta pantalla no reconoce",
      ),
    )
  }

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-5">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-accent/40 bg-accent/10 text-accent">
          <LanarkLogo size={20} className="text-accent" />
        </div>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-serif text-3xl tracking-tight text-foreground">
              Lee tu negocio
            </span>
            {dataStatus !== "error" && (
              <span className="text-sm text-accent">
                {sampleProducts === undefined ? "Catálogo no disponible" : usingRealCatalog ? "Conectado a tu catálogo" : "Sin productos cargados"}
              </span>
            )}
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            Ventas pagadas, duración del inventario, tarifa de la plataforma y tu
            resumen anual de ventas.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button asChild size="sm" variant="outline" className="min-h-11 gap-2 text-sm">
          <Link href="/app">
            <Sparkles className="h-3 w-3 text-accent" />
            Consultar Copiloto en Chat
          </Link>
        </Button>
      </div>
    </div>
  )

  // A failed load is never shown as zero sales: no figures at all until it reloads.
  if (dataStatus === "error") {
    return (
      <div className="flex flex-col gap-8 font-sans [&_button]:min-h-11">
        {header}
        <div role="alert" className="flex items-start gap-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div>
            <p className="font-medium text-foreground">
              No pudimos cargar la información de tu tienda.
            </p>
            <p className="mt-1 text-muted-foreground">
              Por eso no mostramos ventas ni inventario: cualquier cifra saldría incompleta y un
              cero aquí no querría decir que no vendiste. Es un problema al traer los datos; tus
              pedidos y tu dinero siguen igual. Vuelve a cargar la página en unos minutos.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-3 min-h-11 text-sm"
              onClick={() => window.location.reload()}
            >
              Volver a cargar
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-8 font-sans [&_button]:min-h-11">
      {header}

      {dataStatus === "partial" && (
        <p role="status" className="flex items-start gap-2 text-sm text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Tu tienda tiene más pedidos de los que cargamos en esta pantalla. Las cifras salen solo
            de los más recientes, así que los totales del historial y del año pueden quedar por
            debajo de lo real.
          </span>
        </p>
      )}

      {/* Module Navigation Tabs */}
      <div aria-label="Secciones del análisis" className="flex gap-2 overflow-x-auto border-b border-border">
        <TabButton
          active={activeTab === "performance"}
          onClick={() => setActiveTab("performance")}
          icon={TrendingUp}
          label="Resumen de ventas"
        />
        <TabButton
          active={activeTab === "margins"}
          onClick={() => setActiveTab("margins")}
          icon={Percent}
          label="Precios del catálogo"
        />
        <TabButton
          active={activeTab === "velocity"}
          onClick={() => setActiveTab("velocity")}
          icon={Zap}
          label="Duración del inventario"
        />
        <TabButton
          active={activeTab === "settlement"}
          onClick={() => setActiveTab("settlement")}
          icon={Clock}
          label="Cobros y entregas"
        />
      </div>

      {/* Tab 1: Sales summary */}
      {activeTab === "performance" && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">
              Ventas pagadas · {periodLabel}
            </span>
            {range && ranges.length > 1 && (
              <div role="group" aria-label="Periodo de las cifras" className="flex gap-1">
                {ranges.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={range.id === r.id}
                    onClick={() => setRangeId(r.id)}
                    className={`min-h-11 rounded-md px-4 py-2 text-sm transition-colors ${
                      range.id === r.id
                        ? "bg-accent text-accent-foreground font-semibold"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-x-10 gap-y-6 border-b border-border pb-6">
            <BiKpiCard
              label="Pagado por clientes"
              value={range ? formatCopm(windowWei) : revenueCop}
              sub={range ? formatUsdm(windowWei) : revenueUsdm}
              accent
            />
            <BiKpiCard
              label="Pedidos pagados"
              value={range ? formatNumber(windowCount) : hasOrderHistory ? formatNumber(paidOrdersAll) : "No disponible"}
              sub={periodLabel}
            />
            {range ? (
              <BiKpiCard
                label="Venta promedio"
                value={windowAvgWei !== null ? formatCopm(windowAvgWei) : "—"}
                sub={
                  windowAvgWei !== null
                    ? `${formatUsdm(windowAvgWei)} por pedido`
                    : "Sin ventas en este periodo"
                }
              />
            ) : (
              <BiKpiCard
                label="Venta promedio"
                value={!hasOrderHistory ? "No disponible" : paidOrdersAll > 0 ? avgTicketCop : "—"}
                sub={!hasOrderHistory ? "Falta el historial de pedidos" : paidOrdersAll > 0 ? `${avgTicketUsdm} por pedido` : "Sin ventas todavía"}
              />
            )}
            <BiKpiCard
              label="Pedidos que se pagan"
              value={conversionAll === undefined ? "No disponible" : conversionBase === 0 ? "—" : `${conversionAll}%`}
              sub={
                conversionBase === null
                  ? historyLabelCap
                  : conversionBase === 0
                    ? "Aún no hay pedidos"
                    : `${formatNumber(paidOrdersAll)} de ${plural(conversionBase, "pedido", "pedidos")} · ${historyLabel}`
              }
            />
          </div>

          <SalesSeriesChart series={series} todayKey={metrics?.todayKey} />

          {metrics && (
            <section className="border-t border-border pt-6">
              <h3 className="font-serif text-2xl">Productos con más ventas</h3>
              <p className="mt-2 text-sm text-muted-foreground">Por valor pagado · {historyLabel}. No es una recomendación de precio ni una estimación de ganancia.</p>
              {metrics.topProducts.length === 0 ? (
                <p className="py-5 text-sm text-muted-foreground">Aún no hay ventas con detalle de producto para ordenar este listado.</p>
              ) : (
                <ol className="mt-4 divide-y divide-border">
                  {metrics.topProducts.map((product, index) => (
                    <li key={product.productId} className="flex flex-wrap items-center justify-between gap-4 py-4 text-sm">
                      <span><span className="mr-4 font-mono text-muted-foreground">{String(index + 1).padStart(2, "0")}</span>{product.title}</span>
                      <span className="tabular-nums">{product.units} unidades · {formatCopm(product.revenueWei)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}

          {weekToDate &&
            prevWeekToDate &&
            (weekToDate.count > 0 ||
              prevWeekToDate.count > 0 ||
              (prevWeekTotal ? prevWeekTotal.count > 0 : false)) && (
            <p className="border-t border-border/60 pt-4 text-sm text-muted-foreground">
              Desde el lunes llevas{" "}
              <strong className="text-foreground">{formatCopm(weekToDate.wei)}</strong> en{" "}
              {plural(weekToDate.count, "venta cobrada", "ventas cobradas")}. La semana pasada,{" "}
              {prevWeekSpan}, fueron{" "}
              <strong className="text-foreground">{formatCopm(prevWeekToDate.wei)}</strong> en{" "}
              {plural(prevWeekToDate.count, "venta", "ventas")}.{" "}
              {weekDeltaPct !== null
                ? weekDeltaPct > 0
                  ? `Vas ${formatNumber(weekDeltaPct, 1)}% por encima.`
                  : weekDeltaPct < 0
                    ? `Vas ${formatNumber(Math.abs(weekDeltaPct), 1)}% por debajo.`
                    : "Vas igual que la semana pasada."
                : weekToDate.count > 0
                  ? "No hay porcentaje para comparar porque en esos días de la semana pasada no hubo ventas cobradas."
                  : ""}
              {prevWeekTotal
                ? ` La semana pasada completa cerró en ${formatCopm(prevWeekTotal.wei)} (${plural(prevWeekTotal.count, "venta", "ventas")}).`
                : ""}
            </p>
          )}

          <div className="grid gap-10 lg:grid-cols-2">
            {/* Net earnings estimate: received money minus the per-sale fee */}
            <div className="flex flex-col gap-4 border-t border-border pt-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className={MICRO_LABEL}>Lo que te queda · estimado</span>
                  <h3 className="font-serif text-2xl text-foreground">
                    Dinero recibido menos la tarifa
                  </h3>
                </div>
                <span className="text-sm text-accent">
                  Tarifa: {feeStatement}
                </span>
              </div>

              {feeSplit && received && received.count > 0 ? (
                <>
                  <dl className="divide-y divide-border/60 text-sm">
                    <MoneyRow
                      label={`Dinero recibido (${plural(received.count, "pedido", "pedidos")})`}
                      wei={feeSplit.grossWei}
                    />
                    <MoneyRow
                      label={`Tarifa de la plataforma (${feePctLabel})`}
                      wei={feeSplit.feeWei}
                      tone="fee"
                    />
                    <MoneyRow label="Te queda (estimado)" wei={feeSplit.sellerNetWei} tone="net" />
                  </dl>
                  <p className="text-sm text-muted-foreground">
                    Es un estimado: aplicamos el {feePctLabel} a lo recibido, porque todavía no
                    guardamos la tarifa exacta de cada pedido.
                    {inGuarantee && inGuarantee.count > 0
                      ? ` Aparte tienes ${formatCopm(inGuarantee.wei)} en garantía por ${plural(inGuarantee.count, "pedido pagado", "pedidos pagados")} sin entregar: se libera cuando se confirme la entrega y no está sumado arriba.`
                      : ""}
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {received
                    ? `Todavía no has recibido dinero por pedidos.${
                        inGuarantee && inGuarantee.count > 0
                          ? ` Tienes ${formatCopm(inGuarantee.wei)} en garantía por ${plural(inGuarantee.count, "pedido pagado", "pedidos pagados")} sin entregar: se libera cuando se confirme la entrega.`
                          : ""
                      }`
                    : "Todavía no tenemos el detalle de tu dinero recibido para calcular cuánto te queda."}
                </p>
              )}

              {metrics && (
                <p className="border-t border-border/60 pt-3 text-sm text-muted-foreground">
                  Cierre de ventas del día:{" "}
                  {metrics.salesTodayCount > 0 ? (
                    <>
                      <strong className="text-foreground">
                        {formatCopm(metrics.salesTodayWei)}
                      </strong>{" "}
                      en {plural(metrics.salesTodayCount, "venta cobrada", "ventas cobradas")}
                    </>
                  ) : (
                    "hoy aún no tienes ventas cobradas"
                  )}
                  {metrics.yesterday
                    ? metrics.yesterday.count > 0
                      ? ` · Ayer: ${formatCopm(metrics.yesterday.wei)} en ${plural(metrics.yesterday.count, "venta", "ventas")}`
                      : " · Ayer: sin ventas cobradas"
                    : ""}
                </p>
              )}
            </div>

            {/* Annual sales volume reference: informational estimate only */}
            <div className="flex flex-col gap-4 border-t border-border pt-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Receipt className="h-4 w-4 shrink-0 text-accent" />
                  <div>
                    <span className={MICRO_LABEL}>
                      Referencia de volumen anual{fiscalYear ? ` ${fiscalYear}` : ""} · estimado
                    </span>
                    <h3 className="font-serif text-2xl text-foreground">
                      Resumen anual de ventas
                    </h3>
                  </div>
                </div>
                {rubroRule && (
                  <span className="text-sm text-amber-400">
                    {rubroRule.rubroLabel} · {rubroRule.taxLabel}
                  </span>
                )}
              </div>

              {yearToDate &&
              yearToDate.count > 0 &&
              ytdCop !== null &&
              accumulatedUvt !== null &&
              fiscalYear ? (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="text-muted-foreground">
                      Ventas cobradas en {fiscalYear}
                      {dataStatus === "partial" ? " (cifra parcial)" : ""}
                    </span>
                    <span className="font-sans font-semibold tabular-nums text-foreground">
                      {formatCopm(yearToDate.wei)}
                    </span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={`${formatNumber(accumulatedUvt, 1)} de ${formatNumber(DIAN_SIMPLIFIED_LIMIT_UVT)} UVT`}
                  >
                    <div
                      className="h-full bg-accent transition-all"
                      style={{ width: `${uvtProgressPct.toFixed(1)}%` }}
                    />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Equivale a {formatNumber(accumulatedUvt, 1)} de{" "}
                    {formatNumber(DIAN_SIMPLIFIED_LIMIT_UVT)} UVT de referencia (
                    {formatPesos(uvtLimitCop, "COP")}, base {DIAN_UVT_REFERENCE_YEAR}).
                    {fiscalYear !== String(DIAN_UVT_REFERENCE_YEAR)
                      ? ` El valor de referencia cambia cada año, así que para ${fiscalYear} el cálculo es aproximado.`
                      : ""}
                    {referenceTaxCop !== null && rubroRule
                      ? ` Como guía (${rubroRule.ratePct}%), corresponderían cerca de ${formatPesos(referenceTaxCop, "COP")} sobre lo vendido este año.`
                      : ""}
                    {dataStatus === "partial"
                      ? " Cifra parcial: no se cargaron todos los pedidos del año."
                      : ""}
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {yearToDate && fiscalYear
                    ? `Aún no tienes ventas cobradas en ${fiscalYear}${dataStatus === "partial" ? " entre los pedidos cargados" : ""}. Cuando registres ventas, aquí verás tu avance anual frente a la referencia de ${formatNumber(DIAN_SIMPLIFIED_LIMIT_UVT)} UVT.`
                    : "Aún no tenemos tus ventas del año para mostrar este resumen."}
                </p>
              )}

              <p className="border-t border-border/60 pt-2 text-sm text-muted-foreground">
                Estimado informativo de referencia. Consulta con tu contador para confirmar tu
                situación.
              </p>
            </div>
          </div>

          {/* Restock: real counts from the stock list, no supplier claims */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Surtido: </span>
              {activeVelocity.length === 0
                ? sampleVelocity === undefined ? "datos de inventario no disponibles." : "todavía no hay productos activos para revisar."
                : outOfStockCount > 0 || highRiskCount > 0
                  ? `tienes ${plural(outOfStockCount, "producto agotado", "productos agotados")} y ${plural(highRiskCount, "producto por agotarse", "productos por agotarse")}.`
                  : "ningún producto está agotado ni por agotarse."}
            </p>
            {activeVelocity.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11 text-sm"
                onClick={() => setActiveTab("velocity")}
              >
                Ver cuánto te dura el inventario
              </Button>
            )}
          </div>

          <p className="border-t border-border/60 pt-4 text-sm text-muted-foreground">
            {!hasOrderHistory ? "El historial de ventas no está disponible. Vuelve a cargar para consultar tus cifras." : paidOrdersAll > 0 ? (
              <>
                {dataStatus === "partial" ? "En los pedidos cargados" : "En todo tu historial"}, tu
                venta promedio es de{" "}
                <strong className="text-foreground">{avgTicketCop}</strong> ({avgTicketUsdm}) y de
                cada 100 pedidos se pagan{" "}
                <strong className="text-foreground">{conversionAll ?? "dato no disponible"}</strong>.
                {metrics && metrics.topProducts.length > 0
                  ? ` El producto con mayor valor de ventas registrado es ${metrics.topProducts[0].title}.`
                  : ""}
              </>
            ) : (
              <>
                Todavía no tienes ventas cobradas. Comparte el enlace de tu tienda con tus clientes
                por WhatsApp o redes para recibir tus primeros pedidos.
              </>
            )}
          </p>
        </div>
      )}

      {/* Tab 2: Prices (no profit: purchase cost is unknown) */}
      {activeTab === "margins" && (
        <div className="flex flex-col gap-4">
          <div>
            <span className="text-sm text-muted-foreground">
              Precios del catálogo
            </span>
            <p className="mt-1 text-sm text-muted-foreground">
              Todavía no sabemos cuánto te cuesta comprar o producir cada producto, así que no
              podemos calcular cuánto ganas en cada venta. Por ahora ves solo el precio al que
              vendes.
            </p>
          </div>

          {activeProducts.length === 0 ? (
            <div className="border-y border-dashed border-border py-8 text-sm text-muted-foreground">
              {sampleProducts === undefined ? "El catálogo no está disponible. Vuelve a cargar para consultarlo." : "Aún no tienes productos cargados. Agrégalos en la pestaña Inventario."}
            </div>
          ) : (
            <>
              <div className="overflow-x-auto border-y border-border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border text-sm text-muted-foreground">
                    <tr>
                      <th scope="col" className="p-3">
                        Producto
                      </th>
                      <th scope="col" className="p-3">
                        Precio de venta
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {activeProducts.slice(0, LIST_PREVIEW).map((p) => (
                      <tr key={p.id} className="hover:bg-muted/10">
                        <td className="p-3 font-medium text-foreground">{p.title}</td>
                        <td className="p-3 font-sans tabular-nums">
                          {formatPesos(p.priceCop)}
                          <span className="block text-sm text-muted-foreground">
                            {p.priceUsdm.toFixed(2)} {SETTLEMENT_SYMBOL}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {activeProducts.length > LIST_PREVIEW && (
                <p className="text-sm text-muted-foreground">
                  Mostrando {LIST_PREVIEW} de {formatNumber(activeProducts.length)} productos. El
                  resto está en la pestaña Inventario.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Tab 3: Stock runway from real sales */}
      {activeTab === "velocity" && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground">
              Cuánto te dura el inventario
            </span>
            <span
              className={
                "text-sm " +
                (outOfStockCount > 0
                  ? "text-destructive"
                  : highRiskCount > 0
                    ? "text-amber-400"
                    : "text-emerald-400")
              }
            >
              {plural(outOfStockCount, "agotado", "agotados")} ·{" "}
              {plural(highRiskCount, "por agotarse", "por agotarse")}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            El ritmo sale de tus ventas cobradas de los últimos 30 días. Si un producto no vendió en
            ese tiempo, lo decimos tal cual en vez de suponer un ritmo.
          </p>

          {activeVelocity.length === 0 ? (
            <div className="border-y border-dashed border-border py-8 text-sm text-muted-foreground">
              {sampleVelocity === undefined ? "Los datos de rotación no están disponibles." : "Aún no tienes productos activos con datos de rotación para mostrar."}
            </div>
          ) : (
            <>
              <div className="divide-y divide-border border-y border-border">
                {activeVelocity.slice(0, LIST_PREVIEW).map((v) => (
                  <div
                    key={v.id}
                    className="grid gap-5 py-5 sm:grid-cols-2"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-base font-medium text-foreground">{v.title}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-1 text-sm ${urgencyTone(v.reorderUrgency)}`}
                        >
                          {urgencyLabel(v)}
                        </span>
                      </div>
                      <div className="mt-3 flex items-baseline gap-2">
                        <span className="font-sans text-2xl tabular-nums">
                          {formatNumber(v.currentStock)}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {v.currentStock === 1 ? "unidad disponible" : "unidades disponibles"}
                        </span>
                      </div>
                    </div>

                    <div className="self-center text-sm leading-relaxed text-muted-foreground">
                      <div>{soldLine(v)}</div>
                      <div
                        className={
                          v.currentStock === 0 || (v.runoutDays !== null && v.runoutDays <= 3)
                            ? "font-semibold text-amber-400"
                            : ""
                        }
                      >
                        {runwayLine(v)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {activeVelocity.length > LIST_PREVIEW && (
                <p className="text-sm text-muted-foreground">
                  Mostrando los {LIST_PREVIEW} más urgentes de {formatNumber(activeVelocity.length)}{" "}
                  productos activos.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Tab 5: Collections and deliveries */}
      {activeTab === "settlement" && (
        <div className="flex flex-col gap-4">
          <div>
            <span className="text-sm text-muted-foreground">
              Cobros y entregas
            </span>
            <p className="mt-1 text-sm text-muted-foreground">
              Así van tus pedidos, desde que el cliente confirma la compra hasta que recibes el
              dinero.
            </p>
          </div>

          {funnel === null || funnelOrders === 0 ? (
            <div className="border-y border-dashed border-border py-8 text-sm text-muted-foreground">
              {funnel === null
                ? "Todavía no tenemos el detalle de tus cobros para mostrarlo aquí."
                : `Todavía no tienes pedidos. Cuando un cliente compre, aquí verás en qué va cada cobro. Tarifa: ${feeStatement}.`}
            </div>
          ) : (
            <>
              <div className="flex gap-6 overflow-x-auto border-y border-border py-6">
                <BiFunnelStep
                  step="1. Por cobrar"
                  count={formatNumber(funnel.awaitingCount)}
                  sub={
                    pendingCollect
                      ? `${formatCopm(pendingCollect.wei)} · el cliente aún no paga`
                      : "El cliente aún no paga"
                  }
                  status="awaiting"
                />
                <BiFunnelStep
                  step="2. En garantía"
                  count={formatNumber(funnel.escrowedCount)}
                  sub={`${funnel.escrowedCopm} · se libera al confirmar la entrega`}
                  status="escrowed"
                />
                <BiFunnelStep
                  step="3. Recibido"
                  count={formatNumber(funnel.settledCount)}
                  sub={received ? `${formatCopm(received.wei)} · ya es tuyo` : "Ya es tuyo"}
                  status="settled"
                />
                <BiFunnelStep
                  step="4. Novedades"
                  count={formatNumber(funnel.disputedCount)}
                  sub={funnel.disputedCount === 0 ? "Sin reclamos activos" : "Reclamos en revisión"}
                  status="safe"
                />
              </div>

              <div className="flex flex-col divide-y divide-border/60 text-sm text-muted-foreground">
                <p className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span>Dinero en garantía por pedidos sin entregar</span>
                  <span className="font-sans font-semibold tabular-nums text-accent">
                    {funnel.escrowedCopm}{" "}
                    <span className="text-sm font-normal text-muted-foreground">
                      ({funnel.escrowedUsdm.toFixed(2)} {SETTLEMENT_SYMBOL})
                    </span>
                  </span>
                </p>
                <p className="py-2">
                  Tarifa de referencia: {feeStatement}. El estimado no reemplaza el comprobante de cada pedido.
                </p>
                {otherOrders.length > 0 && (
                  <p className="py-2">Fuera de estas cuentas: {otherOrders.join(" · ")}.</p>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function TabButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean
  onClick: () => void
  icon: React.ComponentType<{ className?: string }>
  label: string
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-sm transition-colors ${active
          ? "border-accent text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
        }`}
    >
      <Icon className={`h-3.5 w-3.5 ${active ? "text-accent" : ""}`} />
      <span>{label}</span>
    </button>
  )
}

function BiKpiCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string
  value: string
  sub: string
  accent?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="text-sm text-muted-foreground">
        {label}
      </span>
      <span
        className={`break-words font-sans text-2xl font-medium tabular-nums tracking-tight ${accent ? "text-accent sm:text-4xl" : "text-foreground"
          }`}
      >
        {value}
      </span>
      <span className="text-sm text-muted-foreground">{sub}</span>
    </div>
  )
}

function MoneyRow({
  label,
  wei,
  tone,
}: {
  label: string
  wei: bigint
  tone?: "fee" | "net"
}) {
  const amountTone =
    tone === "net"
      ? "font-bold text-emerald-400"
      : tone === "fee"
        ? "font-semibold text-amber-400"
        : "font-semibold text-foreground"
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className={tone === "net" ? "font-medium text-foreground" : "text-muted-foreground"}>
        {label}
      </dt>
      <dd className="text-right font-sans tabular-nums">
        <span className={`whitespace-nowrap ${amountTone}`}>
          {tone === "fee" ? "− " : ""}
          {formatCopm(wei)}
        </span>
        <span className="block text-sm text-muted-foreground">{formatUsdm(wei)}</span>
      </dd>
    </div>
  )
}

function BiFunnelStep({
  step,
  count,
  sub,
  status,
}: {
  step: string
  count: string
  sub: string
  status: "awaiting" | "escrowed" | "settled" | "safe"
}) {
  const tones = {
    awaiting: "border-amber-500/40 text-amber-400",
    escrowed: "border-sky-500/40 text-sky-400",
    settled: "border-emerald-500/40 text-emerald-400",
    safe: "border-border/60 text-muted-foreground",
  }

  return (
    <div className="flex min-w-[190px] flex-1 flex-col gap-2">
      <span className="text-sm text-muted-foreground">
        {step}
      </span>
      <span className={`font-sans text-2xl tabular-nums ${tones[status]}`}>{count}</span>
      <span className="text-sm text-muted-foreground">{sub}</span>
    </div>
  )
}

export default BiCopilot
