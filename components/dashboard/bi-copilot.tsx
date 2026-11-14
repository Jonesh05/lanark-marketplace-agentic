"use client"

import React, { useState } from "react"
import Link from "next/link"
import {
  TrendingUp,
  Percent,
  Zap,
  ShieldCheck,
  Clock,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  Receipt,
  Building2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { SETTLEMENT_SYMBOL, USDMToWei, USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import {
  COP_PER_USD,
  DEFAULT_PROTOCOL_FEE_BPS,
  protocolFeeSplit,
} from "@/lib/pricing"
import { LanarkLogo } from "@/components/lanark-logo"

/** Referencia UVT Colombia (DIAN) en COP para cálculo informativo de topes fiscales. */
export const DIAN_UVT_COP = 49799
/** Tope anual referencial de ingresos brutos para No Responsables de IVA / INC (3.500 UVT). */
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

function formatUSDM(wei: bigint): string {
  return `${USDMWeiToHuman(wei)} ${SETTLEMENT_SYMBOL}`
}

export interface BiProductMargin {
  id: string
  title: string
  priceUsdm: number
  priceCop: number
  costUSDM: number
  grossProfit: number
  grossMarginPct: number
  isHealthy: boolean
  suggestedPriceUSDM: number
}

export interface BiStockVelocityItem {
  id: string
  title: string
  currentStock: number
  dailyRunRate: number
  runoutDays: number
  reorderUrgency: "critical_out_of_stock" | "high" | "medium" | "low"
}

export interface BiSettlementFunnel {
  awaitingCount: number
  escrowedCount: number
  settledCount: number
  disputedCount: number
  escrowedUsdm: number
  escrowedCopm: string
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
}

export function BiCopilot({
  initialGmvUsdm = 0,
  initialGmvCopm = "COPm 0",
  initialOrdersCount = 0,
  initialConversionPct = 0,
  initialAovUsdm = 0,
  sampleProducts,
  sampleVelocity,
  settlementFunnel,
  ciiuCode,
  businessCategory,
  protocolFeeBps,
}: BiCopilotProps) {
  const activeProducts = sampleProducts ?? []
  const activeVelocity = sampleVelocity ?? []
  const usingRealCatalog = activeProducts.length > 0

  const defaultSimPrice =
    activeProducts[0]?.priceUsdm && activeProducts[0].priceUsdm > 0
      ? Number(activeProducts[0].priceUsdm.toFixed(2))
      : 10
  const defaultCompetitorPrice = Number((defaultSimPrice * 0.92).toFixed(2))

  const [activeTab, setActiveTab] = useState<
    "performance" | "margins" | "velocity" | "pricing" | "settlement"
  >("performance")
  const [timeRange, setTimeRange] = useState<"24h" | "7d" | "30d" | "all">("7d")
  const [simulatedPrice, setSimulatedPrice] = useState<number>(defaultSimPrice)
  const [simulatedCompetitor, setSimulatedCompetitor] = useState<number>(defaultCompetitorPrice)

  // Simulation calculations
  const floor82 = Number((simulatedPrice * 0.82).toFixed(2))
  const ceiling100 = simulatedPrice
  const suggestedNegotiation =
    simulatedCompetitor && simulatedCompetitor < simulatedPrice
      ? Number(Math.max(floor82 * 1.05, simulatedCompetitor).toFixed(2))
      : simulatedPrice

  const outOfStockCount = activeVelocity.filter(
    (v) => v.reorderUrgency === "critical_out_of_stock",
  ).length
  const highRiskCount = activeVelocity.filter((v) => v.reorderUrgency === "high").length

  const safeGmvUsdm =
    Number.isFinite(initialGmvUsdm) && initialGmvUsdm > 0 ? initialGmvUsdm : 0
  const safeAovUsdm =
    Number.isFinite(initialAovUsdm) && initialAovUsdm > 0 ? initialAovUsdm : 0
  const aovCopFormatted = `~COPm ${Math.round(safeAovUsdm * COP_PER_USD).toLocaleString("es-CO")}`

  // Pay-As-You-Sell Micro-Fee Breakdown (pure bigint wei math)
  const effectiveFeeBps =
    typeof protocolFeeBps === "number" &&
    Number.isFinite(protocolFeeBps) &&
    Number.isInteger(protocolFeeBps) &&
    protocolFeeBps >= 0 &&
    protocolFeeBps <= 10000
      ? protocolFeeBps
      : Number(DEFAULT_PROTOCOL_FEE_BPS)
  const grossWei = USDMToWei(safeGmvUsdm)
  const feeSplit = protocolFeeSplit(grossWei, effectiveFeeBps)
  const feePctLabel = `${(effectiveFeeBps / 100).toFixed(2).replace(/\.00$/, "")}%`

  // Daily Sales Close & Weekly Comparison derived strictly from passed props
  const dailyAvgUsdm = safeGmvUsdm / 7
  const dailyAvgCop = Math.round(dailyAvgUsdm * COP_PER_USD)
  const totalDailyRunRate = activeVelocity.reduce(
    (sum, item) => sum + (Number.isFinite(item.dailyRunRate) ? item.dailyRunRate : 0),
    0,
  )

  // DIAN / UVT Annual Fiscal Accumulator (Estimación)
  const grossAnnualCop = Math.round(safeGmvUsdm * COP_PER_USD)
  const accumulatedUvt = grossAnnualCop / DIAN_UVT_COP
  const uvtLimitCop = DIAN_SIMPLIFIED_LIMIT_UVT * DIAN_UVT_COP
  const uvtProgressPct = Math.min(
    100,
    Math.max(0, (accumulatedUvt / DIAN_SIMPLIFIED_LIMIT_UVT) * 100),
  )
  const rubroRule = resolveRubroTaxRule(ciiuCode, businessCategory)
  const estimatedTaxCop = rubroRule
    ? Math.round(grossAnnualCop * (rubroRule.ratePct / 100))
    : 0

  const funnel = settlementFunnel ?? {
    awaitingCount: 0,
    escrowedCount: 0,
    settledCount: initialOrdersCount,
    disputedCount: 0,
    escrowedUsdm: 0,
    escrowedCopm: "COPm 0",
  }

  return (
    <div className="flex flex-col gap-6 rounded-2xl border border-border/80 bg-card/60 p-6 backdrop-blur-md">
      {/* Copilot Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-accent/40 bg-accent/10 text-accent">
            <LanarkLogo size={20} className="text-accent" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-serif text-lg font-medium tracking-tight text-foreground">
                Copiloto de Inteligencia Comercial
              </span>
              <span className="rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-accent">
                {usingRealCatalog ? "Conectado a tu catálogo" : "Sin catálogo activo"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Análisis de rentabilidad, rotación de inventario, micro-comisión Pay-As-You-Sell y resumen fiscal DIAN
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 font-mono text-xs">
            <Link href="/app">
              <Sparkles className="h-3 w-3 text-accent" />
              Consultar Copiloto en Chat
            </Link>
          </Button>
        </div>
      </div>

      {/* Module Navigation Tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-border/60 bg-muted/20 p-1">
        <TabButton
          active={activeTab === "performance"}
          onClick={() => setActiveTab("performance")}
          icon={TrendingUp}
          label="Rendimiento de Ventas"
        />
        <TabButton
          active={activeTab === "margins"}
          onClick={() => setActiveTab("margins")}
          icon={Percent}
          label="Márgenes por Producto"
        />
        <TabButton
          active={activeTab === "velocity"}
          onClick={() => setActiveTab("velocity")}
          icon={Zap}
          label="Rotación de Inventario"
        />
        <TabButton
          active={activeTab === "pricing"}
          onClick={() => setActiveTab("pricing")}
          icon={ShieldCheck}
          label="Simulador 82%–100%"
        />
        <TabButton
          active={activeTab === "settlement"}
          onClick={() => setActiveTab("settlement")}
          icon={Clock}
          label="Embudo de Cobros"
        />
      </div>

      {/* Tab 1: Performance */}
      {activeTab === "performance" && (
        <div className="flex flex-col gap-6">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Volumen Acumulado de Ventas
            </span>
            <div className="flex gap-1">
              {(["24h", "7d", "30d", "all"] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setTimeRange(r)}
                  className={`rounded-md px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors ${
                    timeRange === r
                      ? "bg-accent text-accent-foreground font-semibold"
                      : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <BiKpiCard
              label="Ventas Totales"
              value={`${safeGmvUsdm.toFixed(2)} ${SETTLEMENT_SYMBOL}`}
              sub={initialGmvCopm}
              accent
            />
            <BiKpiCard
              label="Pedidos Confirmados"
              value={String(initialOrdersCount)}
              sub="Pagos verificados"
            />
            <BiKpiCard
              label="Ticket Promedio"
              value={`${safeAovUsdm.toFixed(2)} ${SETTLEMENT_SYMBOL}`}
              sub={aovCopFormatted}
            />
            <BiKpiCard
              label="Conversión de Ventas"
              value={`${initialConversionPct}%`}
              sub="De pedidos a cobros efectivos"
            />
          </div>

          {/* Pay-As-You-Sell Micro-Fee Breakdown & Net Earnings */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-border/60 bg-card/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                    Modelo Pay-As-You-Sell · Sin Suscripción
                  </span>
                  <h3 className="font-serif text-base font-medium text-foreground">
                    Desglose de Ganancia Neta
                  </h3>
                </div>
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] text-emerald-400">
                  $0 mensualidad · {feePctLabel} por venta
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-lg border border-border/60 bg-muted/10 p-3 font-mono text-xs">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase text-muted-foreground">Ventas Brutas</span>
                  <span className="font-semibold text-foreground">{formatUSDM(feeSplit.grossWei)}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {formatCopm(feeSplit.grossWei)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase text-muted-foreground">
                    Micro-comisión ({feePctLabel})
                  </span>
                  <span className="font-semibold text-amber-400">-{formatUSDM(feeSplit.feeWei)}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {formatCopm(feeSplit.feeWei)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-[10px] uppercase text-emerald-400">Ganancia Neta</span>
                  <span className="font-bold text-emerald-400">{formatUSDM(feeSplit.sellerNetWei)}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {formatCopm(feeSplit.sellerNetWei)}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 font-mono text-[11px] text-muted-foreground">
                <span>
                  Cierre de Ventas del Día:{" "}
                  <strong className="text-foreground">
                    {dailyAvgUsdm.toFixed(2)} {SETTLEMENT_SYMBOL}/día
                  </strong>{" "}
                  (~COPm {dailyAvgCop.toLocaleString("es-CO")}/día)
                </span>
                <span>
                  Comparativa semanal (7d):{" "}
                  <strong className="text-foreground">
                    {initialOrdersCount} {initialOrdersCount === 1 ? "venta" : "ventas"}
                  </strong>{" "}
                  · {totalDailyRunRate.toFixed(1)} u/día
                </span>
              </div>
            </div>

            {/* Annual UVT / DIAN Fiscal Accumulator (Estimación) */}
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-border/60 bg-card/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Receipt className="h-4 w-4 text-accent" />
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Acumulador Fiscal Anual DIAN / UVT
                    </span>
                    <h3 className="font-serif text-base font-medium text-foreground">
                      {rubroRule
                        ? `Rubro Comercial: ${rubroRule.rubroLabel}`
                        : "Configura el rubro de tu negocio en tu perfil"}
                    </h3>
                  </div>
                </div>
                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 font-mono text-[10px] text-amber-400">
                  {rubroRule ? rubroRule.taxLabel : "Régimen por definir · Estimación"}
                </span>
              </div>

              <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/10 p-3 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    Acumulado anual en UVT (1 UVT = COP {DIAN_UVT_COP.toLocaleString("es-CO")}):
                  </span>
                  <span className="font-bold text-foreground">
                    {accumulatedUvt.toFixed(2)} / {DIAN_SIMPLIFIED_LIMIT_UVT.toLocaleString("es-CO")} UVT
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${uvtProgressPct.toFixed(1)}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span>
                    Tope No Responsable (3.500 UVT): COPm {uvtLimitCop.toLocaleString("es-CO")}
                  </span>
                  <span>
                    Impuesto ref. ({rubroRule ? `${rubroRule.ratePct}%` : "0%"}): COPm{" "}
                    {estimatedTaxCop.toLocaleString("es-CO")} · Estimación
                  </span>
                </div>
              </div>

              <p className="border-t border-border/60 pt-2 font-mono text-[10px] text-muted-foreground">
                Estimación informativa · No constituye asesoría contable. Configura el rubro de tu negocio en tu perfil para ajustar la referencia tributaria.
              </p>
            </div>
          </div>

          {/* Honest B2B Partner / Supplier Restock Link */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/60 bg-muted/10 p-4">
            <div className="flex items-start gap-3">
              <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
              <div className="text-xs">
                <p className="font-medium text-foreground">
                  Proveedores y Reabastecimiento B2B
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  Aún no tienes proveedores B2B vinculados en tu directorio.{" "}
                  {outOfStockCount > 0 || highRiskCount > 0
                    ? `Detectamos ${outOfStockCount} agotados y ${highRiskCount} productos por agotar pronto en tu inventario real.`
                    : "Consulta al Copiloto para planificar reposiciones según la rotación real de tu catálogo."}
                </p>
              </div>
            </div>
            <Button asChild size="sm" variant="outline" className="h-8 font-mono text-xs">
              <Link href="/app">Planificar reabastecimiento B2B</Link>
            </Button>
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/10 p-4 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">💡 Recomendación del Copiloto Comercial:</p>
            <p className="mt-1">
              {initialOrdersCount > 0 ? (
                <>
                  Tu ticket promedio actual es de{" "}
                  <strong className="text-foreground">
                    {safeAovUsdm.toFixed(2)} {SETTLEMENT_SYMBOL} ({aovCopFormatted})
                  </strong>{" "}
                  con una tasa de efectividad del <strong className="text-foreground">{initialConversionPct}%</strong>.
                  Te sugerimos armar combos con tus productos de mayor rotación para incrementar el valor por pedido sin sacrificar margen.
                </>
              ) : (
                <>
                  Aún no registras pedidos cobrados. Comparte el enlace de tu tienda o tus links de cobro directo PayBox con tus clientes para activar las métricas en tiempo real.
                </>
              )}
            </p>
          </div>
        </div>
      )}

      {/* Tab 2: Margins */}
      {activeTab === "margins" && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Rentabilidad por Producto (Meta recomendada: ≥ 35% Margen)
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {activeProducts.length} {activeProducts.length === 1 ? "producto analizado" : "productos analizados"}
            </span>
          </div>

          {activeProducts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-8 text-center font-mono text-xs text-muted-foreground">
              Aún no hay productos en tu catálogo para analizar márgenes. Agrega productos en la pestaña Inventario.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border/60 bg-muted/30 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                  <tr>
                    <th className="p-3">Producto</th>
                    <th className="p-3">Precio Lista</th>
                    <th className="p-3">Costo Base Est.</th>
                    <th className="p-3">Margen %</th>
                    <th className="p-3">Estado</th>
                    <th className="p-3">Sugerencia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {activeProducts.map((p) => (
                    <tr key={p.id} className="hover:bg-muted/10">
                      <td className="p-3 font-medium text-foreground">{p.title}</td>
                      <td className="p-3 font-mono">
                        {p.priceUsdm.toFixed(2)} {SETTLEMENT_SYMBOL}
                        <span className="block text-[10px] text-muted-foreground">
                          COPm {Math.round(p.priceCop).toLocaleString("es-CO")}
                        </span>
                      </td>
                      <td className="p-3 font-mono text-muted-foreground">
                        {p.costUSDM.toFixed(2)} {SETTLEMENT_SYMBOL}
                      </td>
                      <td className="p-3 font-mono font-medium">
                        <span className={p.isHealthy ? "text-emerald-400" : "text-amber-400"}>
                          {p.grossMarginPct}%
                        </span>
                      </td>
                      <td className="p-3">
                        {p.isHealthy ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-emerald-400">
                            <CheckCircle2 className="h-2.5 w-2.5" /> Saludable
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-amber-400">
                            <AlertTriangle className="h-2.5 w-2.5" /> Margen Bajo
                          </span>
                        )}
                      </td>
                      <td className="p-3 font-mono text-[11px] text-accent">
                        {!p.isHealthy
                          ? `Ajustar a ${p.suggestedPriceUSDM.toFixed(2)} ${SETTLEMENT_SYMBOL}`
                          : "Precio saludable"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Velocity */}
      {activeTab === "velocity" && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Velocidad de Rotación y Proyección de Inventario
            </span>
            <span
              className={
                "font-mono text-[11px] " +
                (outOfStockCount > 0
                  ? "text-destructive"
                  : highRiskCount > 0
                    ? "text-amber-400"
                    : "text-emerald-400")
              }
            >
              {outOfStockCount} agotados · {highRiskCount} por agotar pronto
            </span>
          </div>

          {activeVelocity.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-8 text-center font-mono text-xs text-muted-foreground">
              Aún no hay inventario activo para proyectar rotación.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              {activeVelocity.map((v) => (
                <div
                  key={v.id}
                  className="flex flex-col justify-between rounded-xl border border-border/60 bg-muted/10 p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">{v.title}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest ${
                          v.reorderUrgency === "critical_out_of_stock"
                            ? "border border-destructive/40 bg-destructive/10 text-destructive"
                            : v.reorderUrgency === "high"
                              ? "border border-amber-500/40 bg-amber-500/10 text-amber-400"
                              : "border border-border/60 text-muted-foreground"
                        }`}
                      >
                        {v.reorderUrgency === "critical_out_of_stock"
                          ? "Agotado"
                          : v.reorderUrgency === "high"
                            ? "Surtir < 7d"
                            : "Abastecido"}
                      </span>
                    </div>
                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="font-mono text-2xl font-bold">{v.currentStock}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        unidades disponibles
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 border-t border-border/60 pt-3 font-mono text-[11px] text-muted-foreground">
                    <div>Ritmo de venta: {v.dailyRunRate} u/día</div>
                    <div>
                      Duración estimada:{" "}
                      <span className={v.runoutDays <= 3 ? "text-amber-400 font-bold" : ""}>
                        {v.runoutDays === 0
                          ? "Sin existencias"
                          : v.runoutDays >= 900
                            ? "Stock holgado"
                            : `${v.runoutDays} días`}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Pricing Band Simulator */}
      {activeTab === "pricing" && (
        <div className="flex flex-col gap-6">
          <div>
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Simulador de Descuentos y Contraofertas (Banda Segura 82%–100%)
            </span>
            <p className="mt-1 text-xs text-muted-foreground">
              Tu comercio está protegido automáticamente: ninguna oferta por debajo del 82% de tu precio de lista puede ser aprobada.
            </p>
          </div>

          <div className="grid gap-6 sm:grid-cols-2">
            <div className="flex flex-col gap-4 rounded-xl border border-border/60 bg-muted/10 p-4">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-mono text-muted-foreground">Tu Precio de Lista ({SETTLEMENT_SYMBOL}):</span>
                <input
                  type="number"
                  step="0.5"
                  value={simulatedPrice}
                  onChange={(e) => setSimulatedPrice(parseFloat(e.target.value) || 1)}
                  className="rounded-lg border border-border/80 bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </label>

              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-mono text-muted-foreground">Precio de Referencia en la Zona ({SETTLEMENT_SYMBOL}):</span>
                <input
                  type="number"
                  step="0.1"
                  value={simulatedCompetitor}
                  onChange={(e) => setSimulatedCompetitor(parseFloat(e.target.value) || 1)}
                  className="rounded-lg border border-border/80 bg-background px-3 py-1.5 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </label>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-border/80 bg-card p-4">
              <div className="flex flex-col gap-2">
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                  Banda Comercial Autorizada
                </span>
                <div className="flex items-center justify-between font-mono text-xs">
                  <span>Precio Mínimo Protegido (82%):</span>
                  <span className="font-bold text-destructive">{floor82} {SETTLEMENT_SYMBOL}</span>
                </div>
                <div className="flex items-center justify-between font-mono text-xs">
                  <span>Precio de Lista (100%):</span>
                  <span className="font-bold text-foreground">{ceiling100} {SETTLEMENT_SYMBOL}</span>
                </div>
                <div className="my-2 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-gradient-to-r from-amber-500 via-accent to-emerald-400" />
                </div>
                <div className="flex items-center justify-between font-mono text-xs">
                  <span>Cierre Recomendado:</span>
                  <span className="font-bold text-accent">{suggestedNegotiation} {SETTLEMENT_SYMBOL}</span>
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-accent/30 bg-accent/5 p-2 font-mono text-[10px] text-accent">
                Cierre ágil de ventas cuidando la utilidad de tu negocio.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 5: Settlement Funnel */}
      {activeTab === "settlement" && (
        <div className="flex flex-col gap-4">
          <div>
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Seguimiento de Cobros y Entregas
            </span>
            <p className="mt-1 text-xs text-muted-foreground">
              Estado real de tus pedidos desde que el cliente confirma su compra hasta que el dinero queda liberado en tu cuenta.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <BiFunnelStep
              step="1. Por Pagar"
              count={String(funnel.awaitingCount)}
              sub="Pendientes de pago"
              status="awaiting"
            />
            <BiFunnelStep
              step="2. En Garantía"
              count={String(funnel.escrowedCount)}
              sub="Pago asegurado"
              status="escrowed"
            />
            <BiFunnelStep
              step="3. Liberadas"
              count={String(funnel.settledCount)}
              sub="Dinero recibido"
              status="settled"
            />
            <BiFunnelStep
              step="4. Novedades"
              count={String(funnel.disputedCount)}
              sub={funnel.disputedCount === 0 ? "Sin reclamos activos" : "En revisión"}
              status="safe"
            />
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/10 p-4 font-mono text-xs text-muted-foreground">
            <div className="flex items-center justify-between">
              <span>Saldo asegurado en pedidos por entregar:</span>
              <span className="font-bold text-accent">
                {funnel.escrowedUsdm.toFixed(2)} {SETTLEMENT_SYMBOL} ({funnel.escrowedCopm})
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span>Comisión por cobros directos PayBox (x402):</span>
              <span className="font-bold text-emerald-400">0% para tu comercio</span>
            </div>
          </div>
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
      onClick={onClick}
      className={`flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-xs transition-all ${active
          ? "bg-card text-foreground shadow-sm font-medium border border-border/80"
          : "text-muted-foreground hover:text-foreground hover:bg-muted/40"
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
    <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-3">
      <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        {label}
      </span>
      <span
        className={`font-mono text-xl font-bold tracking-tight ${accent ? "text-accent" : "text-foreground"
          }`}
      >
        {value}
      </span>
      <span className="font-mono text-[10px] text-muted-foreground">{sub}</span>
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
    <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-muted/10 p-3">
      <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        {step}
      </span>
      <span className={`font-mono text-2xl font-bold ${tones[status]}`}>{count}</span>
      <span className="font-mono text-[10px] text-muted-foreground">{sub}</span>
    </div>
  )
}

export default BiCopilot
