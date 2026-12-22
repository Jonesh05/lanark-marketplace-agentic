"use client"

import React, { useMemo, useState } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { AlertTriangle, ArrowRight, Check, CheckCircle2, Copy, ExternalLink, Search, X } from "lucide-react"
import { resolveStoreVisibilityStatus } from "@/domain/value-objects/seller-onboarding"
import { resolveProductDiscountDisplay } from "@/domain/value-objects/promotional-pricing"
import type { Product, Offer, Order, OrderItem, Profile, Store } from "@/lib/types"
import type { MoneyBucket, SellerMetrics } from "@/lib/metrics/seller"
import {
  buildRollupsFromOrders,
  formatCopCurrency,
  type SalesPeriodRollups,
  type SalesRollupGranularity,
} from "@/lib/metrics/daily-store-metrics"
import { formatPrice, shortAddress } from "@/lib/format"
import { USDMWeiToHuman, SETTLEMENT_SYMBOL, explorerTxUrl } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import { NewProductDialog } from "@/components/dashboard/new-product-dialog"
import { ImportCatalogDialog } from "@/components/dashboard/import-catalog-dialog"
import { EditProductDialog } from "@/components/dashboard/edit-product-dialog"
import { ProductActions } from "@/components/dashboard/product-actions"
import { OrderFulfillmentActions } from "@/components/dashboard/order-fulfillment"
import { ReleaseOrderButton } from "@/components/dashboard/settle-order"
import { OrderDeliveryDrawer } from "@/components/dashboard/order-delivery-drawer"
import { paymentBadge, paymentRailLabel } from "@/lib/orders/status-presenter"
import { SalesSeriesChart } from "@/components/dashboard/sales-series-chart"
import {
  BiCopilot,
  type BiProductMargin,
  type BiStockVelocityItem,
  type BiSettlementFunnel,
} from "@/components/dashboard/bi-copilot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export interface ShopkeeperOfferWithProduct extends Offer {
  products?: {
    title: string
    image_url?: string | null
    currency?: string
    price_cents?: number
    price_USDM?: number | null
  } | null
}

export interface ShopkeeperWorkspaceProps {
  profile: Profile | null
  store: Store | null
  products: Product[]
  offers: ShopkeeperOfferWithProduct[]
  orders: Order[]
  orderItems: OrderItem[]
  metrics: SellerMetrics
  salesRollups?: SalesPeriodRollups
  biProducts: BiProductMargin[]
  biVelocity: BiStockVelocityItem[]
  biFunnel: BiSettlementFunnel
  justOnboarded?: boolean
}

type WorkspaceTab = "caja" | "pedidos" | "inventario" | "clientes" | "copiloto"
type OrderFilter =
  | "activos"
  | "por_aprobar"
  | "en_camino"
  | "liquidadas"
  | "preinscritas"
  | "historial"
type InventoryFilter = "todos" | "activos" | "critico" | "sin_movimiento" | "pausados"

const FULFILLMENT_LABEL: Record<string, string> = {
  pending_review: "Por aprobar", accepted: "Aceptado", preparing: "En preparación",
  dispatched: "Despachado", delivered: "Entregado", rejected: "Rechazado", cancelled: "Cancelado",
}
const ACTIVE_FULFILLMENT = new Set(["pending_review", "accepted", "preparing", "dispatched"])
const TABS: { id: WorkspaceTab; label: string }[] = [
  { id: "caja", label: "Diario" }, { id: "pedidos", label: "Pedidos" },
  { id: "inventario", label: "Inventario" }, { id: "clientes", label: "Clientes" },
  { id: "copiloto", label: "Análisis" },
]

export function ShopkeeperWorkspace({
  profile, store, products, offers, orders, orderItems, metrics, salesRollups, biProducts, biVelocity, biFunnel, justOnboarded,
}: ShopkeeperWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("caja")
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("activos")
  const [rollupGranularity, setRollupGranularity] = useState<SalesRollupGranularity>("daily")
  const [inventoryFilter, setInventoryFilter] = useState<InventoryFilter>("todos")
  const [inventorySearch, setInventorySearch] = useState("")
  const [copiedStoreLink, setCopiedStoreLink] = useState(false)
  const [dismissedOnboarded, setDismissedOnboarded] = useState(false)
  const visibilityStatus = store
    ? resolveStoreVisibilityStatus(store.kyc_status, {
        precheckApproved: store.onboarding_stage === "live",
      })
    : null
  const unavailable = metrics.dataStatus === "error"
  const partial = metrics.dataStatus === "partial"
  const live = products.filter((p) => p.active).length
  const lowStock = products.filter((p) => p.active && p.stock <= 5)
  const activeOrders = orders.filter((o) => ACTIVE_FULFILLMENT.has(o.fulfillment_status ?? "pending_review"))
  const reviewOrders = activeOrders.filter((o) => (o.fulfillment_status ?? "pending_review") === "pending_review")
  const inTransit = activeOrders.filter((o) => o.fulfillment_status !== "pending_review" && o.fulfillment_status != null)
  const verifiedSettledOrders = orders.filter((o) => o.status === "settled" || o.status === "confirmed")
  const preinscribedOrders = orders.filter((o) => o.status === "preinscribed")
  const resolvedRollups = useMemo(
    () => salesRollups ?? buildRollupsFromOrders(orders),
    [salesRollups, orders],
  )
  const activeRollupTotals = resolvedRollups.totals[rollupGranularity]
  const activeRollupBuckets = resolvedRollups[rollupGranularity]
  const titleByOrder = useMemo(() => {
    const titles = new Map<string, string>()
    for (const item of orderItems) if (!titles.has(item.order_id)) titles.set(item.order_id, item.title_snapshot)
    return titles
  }, [orderItems])
  const filteredOrders = orderFilter === "activos" ? activeOrders
    : orderFilter === "por_aprobar" ? reviewOrders
      : orderFilter === "en_camino" ? inTransit
        : orderFilter === "liquidadas" ? verifiedSettledOrders
          : orderFilter === "preinscritas" ? preinscribedOrders
            : orders
  const noMovementIds = new Set(metrics.noMovement.map((p) => p.id))
  const filteredProducts = products.filter((p) => {
    if (inventoryFilter === "activos" && !p.active) return false
    if (inventoryFilter === "pausados" && p.active) return false
    if (inventoryFilter === "critico" && (!p.active || p.stock > 5)) return false
    if (inventoryFilter === "sin_movimiento" && !noMovementIds.has(p.id)) return false
    return `${p.title} ${p.category ?? ""}`.toLowerCase().includes(inventorySearch.trim().toLowerCase())
  })
  const customers = useMemo(() => {
    const result = new Map<string, { count: number; last: string }>()
    for (const order of orders) {
      if (!order.client_id) continue
      const previous = result.get(order.client_id)
      result.set(order.client_id, {
        count: (previous?.count ?? 0) + 1,
        last: previous && previous.last > order.created_at ? previous.last : order.created_at,
      })
    }
    return [...result.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last))
  }, [orders])
  const storeName = store?.name?.trim() || profile?.display_name?.trim() || "Tu comercio"

  function showOrders(filter: OrderFilter) {
    setOrderFilter(filter)
    setActiveTab("pedidos")
  }
  function showInventory(filter: InventoryFilter) {
    setInventoryFilter(filter)
    setActiveTab("inventario")
  }
  async function copyStoreLink() {
    if (!store?.slug) return
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/store/${store.slug}`)
      setCopiedStoreLink(true)
      toast.success("Enlace de tu comercio copiado")
      setTimeout(() => setCopiedStoreLink(false), 2500)
    } catch {
      toast.error("No se pudo copiar el enlace. Abre tu tienda para compartir su dirección.")
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-8 px-4 py-8 font-sans text-foreground sm:px-8 sm:py-12 [&_button]:min-h-11 [&_button]:min-w-11">
      <header className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="mb-3 font-mono text-xs uppercase tracking-[0.2em] text-accent">LANARK / Tu comercio</p>
          <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">{storeName}</h1>
          <p className="mt-3 text-sm text-muted-foreground">Pedidos, inventario y dinero. Cada cosa en su momento.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {store?.slug && <Link href={`/store/${store.slug}`} className="inline-flex min-h-11 items-center gap-2 text-sm text-accent hover:underline">Ver tienda <ExternalLink className="h-4 w-4" /></Link>}
          <Button asChild variant="outline" className="min-h-11 text-sm"><Link href="/profile/seller">Configurar comercio</Link></Button>
          <Button asChild variant="outline" className="min-h-11 text-sm"><Link href="/app">Abrir chat</Link></Button>
        </div>
      </header>

      {!store && (
        <section
          aria-labelledby="onboarding-cta-title"
          className="flex flex-wrap items-center justify-between gap-6"
        >
          <div className="max-w-2xl space-y-2">
            <h2 id="onboarding-cta-title" className="font-serif text-2xl text-foreground sm:text-3xl">
              Activa tu comercio
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Completa tus datos, valida tu identidad y publica tus primeros productos para aparecer en el catálogo de LANARK.
            </p>
          </div>
          <Button
            asChild
            className="min-h-11 shrink-0 bg-accent px-5 text-sm font-medium text-accent-foreground hover:bg-accent/90"
          >
            <Link href="/profile/seller?onboarding=1">
              Comenzar registro
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        </section>
      )}

      {justOnboarded && store && !dismissedOnboarded && (
        <div
          role="status"
          className={
            visibilityStatus?.isPubliclyVisible
              ? "flex flex-wrap items-start justify-between gap-4 border-l-2 border-emerald-400 pl-4"
              : "flex flex-wrap items-start justify-between gap-4 border-l-2 border-amber-400 pl-4"
          }
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {visibilityStatus?.isPubliclyVisible ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
            )}
            <div className="min-w-0 space-y-1">
              <p
                className={
                  visibilityStatus?.isPubliclyVisible
                    ? "text-sm font-medium text-emerald-300"
                    : "text-sm font-medium text-amber-300"
                }
              >
                {visibilityStatus?.badgeLabel ?? "Registro recibido"}
              </p>
              <p className="text-sm leading-relaxed text-foreground">
                {visibilityStatus?.isPubliclyVisible
                  ? `¡Bienvenido a LANARK! ${storeName} pasó la validación KYC simple y ya está visible en el catálogo con ${live} ${live === 1 ? "producto" : "productos"}.`
                  : `Registro recibido para ${storeName}. Estado actual: ${visibilityStatus?.badgeLabel ?? "Pendiente de verificación"}.`}
              </p>
              {!visibilityStatus?.isPubliclyVisible && visibilityStatus?.description && (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {visibilityStatus.description}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {visibilityStatus?.isPubliclyVisible ? (
              store.slug && (
                <Button
                  asChild
                  className="min-h-11 bg-accent px-4 text-sm font-medium text-accent-foreground hover:bg-accent/90"
                >
                  <Link href={`/store/${store.slug}`}>
                    Ver mi tienda
                    <ExternalLink className="h-4 w-4" />
                  </Link>
                </Button>
              )
            ) : (
              <Button asChild variant="outline" className="min-h-11 border-amber-400/40 text-sm hover:bg-amber-400/10">
                <Link href="/profile/seller?onboarding=1">Revisar registro</Link>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setDismissedOnboarded(true)}
              aria-label="Cerrar notificación de registro"
              className="min-h-11 min-w-11 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {store && visibilityStatus && !visibilityStatus.isPubliclyVisible && !justOnboarded && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-4 border-l-2 border-amber-400 pl-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-amber-300">
                {visibilityStatus.badgeLabel}
              </p>
              <p className="text-sm leading-relaxed text-foreground">
                {visibilityStatus.description}
              </p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Tu tienda aún no es visible en el catálogo público ni acepta checkout hasta completar la validación KYC simple.
              </p>
            </div>
          </div>
          <Button asChild variant="outline" className="min-h-11 shrink-0 border-amber-400/40 text-sm hover:bg-amber-400/10">
            <Link href="/profile/seller?onboarding=1">
              Continuar registro
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        </div>
      )}

      <nav aria-label="Secciones del comercio" className="flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" aria-current={activeTab === tab.id ? "page" : undefined}
            onClick={() => setActiveTab(tab.id)}
            className={`shrink-0 border-b-2 px-4 py-3 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${activeTab === tab.id ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            {tab.label}
            {tab.id === "pedidos" && reviewOrders.length > 0 && <span className="ml-2 text-accent">{reviewOrders.length}</span>}
          </button>
        ))}
      </nav>

      {(unavailable || partial) && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-amber-400 bg-amber-400/5 p-4 text-sm">
          <p>{unavailable
            ? "No pudimos cargar todos los datos. Las cifras no están disponibles; los registros visibles pueden estar incompletos."
            : "Vista parcial: estas cifras corresponden solo a los registros cargados, no a todo tu historial."}</p>
          <Button variant="outline" onClick={() => window.location.reload()}>Volver a cargar</Button>
        </div>
      )}

      {activeTab === "caja" && (
        <div className="space-y-12">
          <section aria-labelledby="daybook-title" className="grid gap-8 border-b border-border pb-10 lg:grid-cols-[1.3fr_1fr]">
            <div>
              <h2 id="daybook-title" className="font-serif text-3xl">El diario de tu comercio</h2>
              <p className="mt-6 text-sm text-muted-foreground">Ventas pagadas por clientes · Hoy{metrics.todayKey ? `, ${metrics.todayKey}` : ""}</p>
              <p className="mt-2 break-words text-4xl font-medium tracking-tight tabular-nums sm:text-6xl">
                {unavailable ? "No disponible" : formatCopm(metrics.salesTodayWei)}
              </p>
              {!unavailable && <p className="mt-3 text-base tabular-nums text-muted-foreground">{USDMWeiToHuman(metrics.salesTodayWei)} {SETTLEMENT_SYMBOL} · {metrics.salesTodayCount} {metrics.salesTodayCount === 1 ? "pedido pagado" : "pedidos pagados"}</p>}
              <p className="mt-5 max-w-lg text-sm leading-relaxed text-muted-foreground">Incluye pagos en garantía y recibidos, agrupados por la fecha de creación del pedido. No equivale al dinero liberado a tu comercio. {metrics.timeZone ? `Horario: ${metrics.timeZone}.` : "Zona horaria no disponible."}</p>
            </div>
            <dl className="self-end divide-y divide-border text-sm">
              <SummaryRow label="Ayer" value={unavailable || !metrics.yesterday ? "No disponible" : formatCopm(metrics.yesterday.wei)} />
              <SummaryRow label="Últimos 7 días, incluido hoy" value={unavailable ? "No disponible" : formatCopm(metrics.salesWeekWei)} />
              <SummaryRow label="Esta semana · desde el lunes" value={unavailable || !metrics.weekToDate ? "No disponible" : formatCopm(metrics.weekToDate.wei)} />
              <SummaryRow label="Semana anterior · mismos días" value={unavailable || !metrics.prevWeekToDate ? "No disponible" : formatCopm(metrics.prevWeekToDate.wei)} />
            </dl>
          </section>

          <section aria-labelledby="money-title">
            <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="money-title" className="font-serif text-2xl">Dónde está tu dinero</h2>
              <span className="text-sm text-muted-foreground">Estado actual · pedidos cargados</span>
            </div>
            <ol className="flex overflow-x-auto border-y border-border py-6">
              <MoneyStage number="01" label="Por cobrar" bucket={unavailable ? undefined : metrics.pendingCollect} note="El cliente aún no ha pagado." />
              <MoneyStage number="02" label="En garantía" bucket={unavailable ? undefined : metrics.inGuarantee} note="Pagado; pendiente de liberación." />
              <MoneyStage number="03" label="Recibido" bucket={unavailable ? undefined : metrics.received} note="Liberación registrada al comercio." received />
            </ol>
          </section>

          <section aria-labelledby="rollups-title" className="space-y-6 border-b border-border pb-10">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 id="rollups-title" className="font-serif text-2xl">Ventas liquidadas por periodo</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Solo ventas liquidadas verificadas · tarifa de plataforma {(resolvedRollups.feeBps / 100).toFixed(0)}% ·{" "}
                  {resolvedRollups.source === "postgres_metrics" ? "Registro contable verificado" : "Consolidado de pedidos"}
                </p>
              </div>
              <div role="group" aria-label="Periodicidad de ventas liquidadas" className="flex flex-wrap gap-2">
                {([
                  ["daily", "Diario"],
                  ["weekly", "Semanal"],
                  ["monthly", "Mensual"],
                ] as [SalesRollupGranularity, string][]).map(([key, label]) => (
                  <FilterButton
                    key={key}
                    active={rollupGranularity === key}
                    onClick={() => setRollupGranularity(key)}
                    label={label}
                  />
                ))}
              </div>
            </div>

            <dl className="grid gap-6 border-y border-border py-6 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">Ventas brutas COP</dt>
                <dd className="mt-2 text-2xl font-medium tabular-nums">
                  {unavailable ? "No disponible" : formatCopCurrency(activeRollupTotals.grossCop)}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">Tarifa protocolo (1%)</dt>
                <dd className="mt-2 text-2xl font-medium tabular-nums text-muted-foreground">
                  {unavailable ? "No disponible" : formatCopCurrency(activeRollupTotals.protocolFeeCop)}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">Ventas netas comercio</dt>
                <dd className="mt-2 text-2xl font-medium tabular-nums text-accent">
                  {unavailable ? "No disponible" : formatCopCurrency(activeRollupTotals.sellerNetCop)}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">Órdenes liquidadas</dt>
                <dd className="mt-2 text-2xl font-medium tabular-nums">
                  {unavailable ? "—" : activeRollupTotals.ordersCount}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wider text-muted-foreground">Ticket promedio</dt>
                <dd className="mt-2 text-2xl font-medium tabular-nums">
                  {unavailable ? "No disponible" : formatCopCurrency(activeRollupTotals.avgTicketCop)}
                </dd>
              </div>
            </dl>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-3 border border-border/80 bg-card/40 p-5">
                <p className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">Desglose por riel de pago</p>
                <dl className="divide-y divide-border text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <dt className="text-foreground">Celo On-Chain</dt>
                    <dd className="tabular-nums text-muted-foreground">
                      <span className="font-medium text-foreground">{formatCopCurrency(activeRollupTotals.celoOnchainGrossCop)}</span>
                      {" · "}
                      {activeRollupTotals.celoOnchainOrders} {activeRollupTotals.celoOnchainOrders === 1 ? "orden" : "órdenes"}
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <dt className="text-foreground">PSE Colombia</dt>
                    <dd className="tabular-nums text-muted-foreground">
                      <span className="font-medium text-foreground">{formatCopCurrency(activeRollupTotals.pseColombiaGrossCop)}</span>
                      {" · "}
                      {activeRollupTotals.pseColombiaOrders} {activeRollupTotals.pseColombiaOrders === 1 ? "orden" : "órdenes"}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-3 border border-border/80 bg-card/40 p-5">
                <p className="font-mono text-xs uppercase tracking-[0.16em] text-muted-foreground">Separación contable de órdenes</p>
                <dl className="divide-y divide-border text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <dt className="border-l-2 border-emerald-400 pl-2 text-foreground">Ventas liquidadas verificadas</dt>
                    <dd className="tabular-nums">
                      <button type="button" className="min-h-0 min-w-0 text-right hover:text-accent" onClick={() => showOrders("liquidadas")}>
                        <span className="font-medium text-emerald-300">{resolvedRollups.orderSeparation.verifiedSettledCount}</span>
                        {" · "}
                        <span className="text-muted-foreground">{formatCopCurrency(resolvedRollups.orderSeparation.verifiedSettledGrossCop)}</span>
                      </button>
                    </dd>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <dt className="border-l-2 border-amber-400/80 pl-2 text-muted-foreground">Órdenes preinscritas / pendientes</dt>
                    <dd className="tabular-nums">
                      <button type="button" className="min-h-0 min-w-0 text-right hover:text-accent" onClick={() => showOrders("preinscritas")}>
                        <span className="font-medium text-amber-300">{resolvedRollups.orderSeparation.preinscribedCount}</span>
                        {" · "}
                        <span className="text-muted-foreground">{formatCopCurrency(resolvedRollups.orderSeparation.preinscribedEstimatedCop)} (excluidas)</span>
                      </button>
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {activeRollupBuckets.length > 0 && (
              <details className="border-t border-border pt-2">
                <summary className="min-h-11 cursor-pointer py-3 text-sm text-accent">
                  Ver detalle {rollupGranularity === "daily" ? "diario" : rollupGranularity === "weekly" ? "semanal" : "mensual"} ({activeRollupBuckets.length})
                </summary>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm tabular-nums">
                    <caption className="sr-only">Detalle de ventas liquidadas por periodo y riel</caption>
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th scope="col" className="py-3 font-normal">Periodo</th>
                        <th scope="col" className="px-3 font-normal">Órdenes</th>
                        <th scope="col" className="px-3 text-right font-normal">Bruto COP</th>
                        <th scope="col" className="px-3 text-right font-normal">Tarifa 1%</th>
                        <th scope="col" className="px-3 text-right font-normal">Neto comercio</th>
                        <th scope="col" className="px-3 text-right font-normal">Celo</th>
                        <th scope="col" className="text-right font-normal">PSE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRollupBuckets.map((row) => (
                        <tr key={row.periodKey} className="border-b border-border/50">
                          <th scope="row" className="py-3 font-mono text-xs font-normal">{row.periodKey}</th>
                          <td className="px-3">{row.ordersCount}</td>
                          <td className="px-3 text-right">{formatCopCurrency(row.grossCop)}</td>
                          <td className="px-3 text-right text-muted-foreground">{formatCopCurrency(row.protocolFeeCop)}</td>
                          <td className="px-3 text-right text-accent">{formatCopCurrency(row.sellerNetCop)}</td>
                          <td className="px-3 text-right text-muted-foreground">{formatCopCurrency(row.celoOnchainGrossCop)}</td>
                          <td className="text-right text-muted-foreground">{formatCopCurrency(row.pseColombiaGrossCop)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </section>

          <div className="grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <section className="min-w-0" aria-labelledby="sales-title">
              <h2 id="sales-title" className="mb-5 font-serif text-2xl">El ritmo de tus ventas</h2>
              {unavailable ? <EmptyRow text="La serie de ventas no está disponible. Vuelve a cargar para consultarla." /> : <SalesSeriesChart series={metrics.dailySeries ?? []} todayKey={metrics.todayKey} />}
            </section>
            <section aria-labelledby="queue-title" className="lg:border-l lg:border-border lg:pl-8">
              <div className="flex items-baseline justify-between gap-2">
                <h2 id="queue-title" className="font-serif text-2xl">Para atender</h2>
                <span className="text-sm text-muted-foreground">Pedidos y existencias</span>
              </div>
              {unavailable && <p className="mt-4 text-sm text-muted-foreground">Solo se muestran los registros que lograron cargar.</p>}
              {activeOrders.length === 0 && lowStock.length === 0 ? (
                <p className="py-6 text-sm leading-relaxed text-muted-foreground">{unavailable ? "No es posible confirmar si hay tareas pendientes." : "Sin pedidos activos ni alertas de stock en los registros cargados. Puedes revisar tu catálogo."}</p>
              ) : (
                <ul className="mt-4 divide-y divide-border">
                  {activeOrders.slice(0, 3).map((order) => (
                    <li key={order.id} className="py-4">
                      <button className="flex w-full items-center justify-between gap-3 text-left" onClick={() => showOrders((order.fulfillment_status ?? "pending_review") === "pending_review" ? "por_aprobar" : "en_camino")}>
                        <span className="min-w-0"><span className="block truncate text-sm font-medium">{titleByOrder.get(order.id) ?? order.purchase_ref ?? "Pedido"}</span><span className="text-sm text-muted-foreground">{FULFILLMENT_LABEL[order.fulfillment_status ?? "pending_review"]} · {order.purchase_ref ?? order.id.slice(0, 8)}</span></span>
                        <ArrowRight className="h-4 w-4 shrink-0 text-accent" />
                      </button>
                    </li>
                  ))}
                  {lowStock.slice(0, 3).map((product) => (
                    <li key={product.id} className="flex items-center justify-between gap-3 py-4">
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{product.title}</p><p className="text-sm text-amber-300">{product.stock <= 0 ? "Agotado" : `${product.stock} unidades disponibles`}</p></div>
                      <EditProductDialog product={product} />
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-3 border-t border-border pt-4">
                <Button variant="outline" onClick={() => showOrders("activos")}>Pedidos ({activeOrders.length})</Button>
                <Button variant="ghost" onClick={() => showInventory("critico")}>Revisar stock ({lowStock.length})</Button>
              </div>
            </section>
          </div>

          <section className="flex flex-wrap items-center justify-between gap-6 border-t border-border pt-8">
            <div><h2 className="font-serif text-2xl">Tu catálogo, listo para vender</h2><p className="mt-2 text-sm text-muted-foreground">{unavailable ? "Disponibilidad del catálogo por verificar." : `${live} productos publicados de ${products.length} cargados.`} Agrega productos o revisa un archivo antes de publicarlo.</p></div>
            <CatalogEntry />
          </section>
        </div>
      )}

      {activeTab === "pedidos" && (
        <section className="space-y-6">
          <div><h2 className="font-serif text-3xl">Pedidos y entregas</h2><p className="mt-2 text-sm text-muted-foreground">Revisa cada pedido y continúa su preparación. Los datos de entrega siguen protegidos.</p></div>
          <div className="grid gap-4 border-y border-border py-4 sm:grid-cols-2">
            <div className="border-l-2 border-emerald-400 pl-4">
              <p className="text-xs uppercase tracking-wider text-emerald-300">Ventas liquidadas verificadas</p>
              <p className="mt-1 text-lg font-medium tabular-nums">
                {resolvedRollups.orderSeparation.verifiedSettledCount} órdenes · {formatCopCurrency(resolvedRollups.orderSeparation.verifiedSettledGrossCop)}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">Pagos confirmados incluidos en tus reportes contables.</p>
            </div>
            <div className="border-l-2 border-amber-400/80 pl-4">
              <p className="text-xs uppercase tracking-wider text-amber-300">Órdenes preinscritas / pendientes</p>
              <p className="mt-1 text-lg font-medium tabular-nums">
                {resolvedRollups.orderSeparation.preinscribedCount} órdenes · {formatCopCurrency(resolvedRollups.orderSeparation.preinscribedEstimatedCop)}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">Órdenes iniciadas sin pago confirmado; no cuentan como ventas.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <FilterButton active={orderFilter === "activos"} onClick={() => setOrderFilter("activos")} label={`Activos (${activeOrders.length})`} />
            <FilterButton active={orderFilter === "por_aprobar"} onClick={() => setOrderFilter("por_aprobar")} label={`Por aprobar (${reviewOrders.length})`} />
            <FilterButton active={orderFilter === "en_camino"} onClick={() => setOrderFilter("en_camino")} label={`En preparación / camino (${inTransit.length})`} />
            <FilterButton active={orderFilter === "liquidadas"} onClick={() => setOrderFilter("liquidadas")} label={`Liquidadas (${verifiedSettledOrders.length})`} />
            <FilterButton active={orderFilter === "preinscritas"} onClick={() => setOrderFilter("preinscritas")} label={`Preinscritas (${preinscribedOrders.length})`} />
            <FilterButton active={orderFilter === "historial"} onClick={() => setOrderFilter("historial")} label={`Historial (${orders.length})`} />
          </div>
          {filteredOrders.length === 0 ? <EmptyRow text={unavailable ? "Los pedidos no están disponibles. Vuelve a cargar para consultar su estado." : "No hay pedidos en esta vista. Cuando llegue una compra, podrás gestionar aquí su entrega."} /> : (
            <ul className="divide-y divide-border border-y border-border">
              {filteredOrders.map((order) => {
                const fulfillment = order.fulfillment_status ?? "pending_review"
                const isVerifiedSettled = order.status === "settled" || order.status === "confirmed"
                const isPreinscribed = order.status === "preinscribed"
                const railLabel = paymentRailLabel(order.payment_rail)
                const payment = paymentBadge(order.status, order.payment_rail)
                return (
                  <li key={order.id} className="space-y-4 py-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <p className="text-base font-medium">{titleByOrder.get(order.id) ?? "Pedido"}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{order.purchase_ref ?? order.id.slice(0, 8)} · Cliente {shortAddress(order.client_id)} · {railLabel}</p>
                      </div>
                      <div className="text-right tabular-nums"><p>{formatCopm(order.total_USDM_wei ?? order.amount_USDM_wei)}</p><p className="text-sm text-muted-foreground">{USDMWeiToHuman(order.total_USDM_wei ?? order.amount_USDM_wei)} {SETTLEMENT_SYMBOL}</p></div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-3 text-sm">
                        <span className={`border-l-2 pl-2 ${isVerifiedSettled ? "border-emerald-400 text-emerald-300" : isPreinscribed ? "border-amber-400 text-amber-300" : "border-accent"}`}>
                          {isVerifiedSettled
                            ? `Venta verificada · ${payment.label}`
                            : isPreinscribed
                              ? "Preinscrita · pendiente de pago"
                              : payment.label}
                        </span>
                        <span className="text-muted-foreground">{FULFILLMENT_LABEL[fulfillment] ?? fulfillment}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-sm">
                        {(order.deposit_tx_hash || order.tx_hash) && <a className="inline-flex min-h-11 items-center text-accent hover:underline" href={explorerTxUrl((order.deposit_tx_hash ?? order.tx_hash) as string)} target="_blank" rel="noopener noreferrer">Ver depósito ↗</a>}
                        {order.release_tx_hash && <a className="inline-flex min-h-11 items-center text-accent hover:underline" href={explorerTxUrl(order.release_tx_hash)} target="_blank" rel="noopener noreferrer">Ver liberación ↗</a>}
                        <OrderDeliveryDrawer orderId={order.id} orderStatus={order.status} paymentRail={order.payment_rail} purchaseRef={order.purchase_ref} />
                        {order.status === "escrowed" && <ReleaseOrderButton orderId={order.id} label="Liberar pago" />}
                        <OrderFulfillmentActions orderId={order.id} status={fulfillment} />
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {offers.length > 0 && (
            <details className="border-t border-border pt-4">
              <summary className="min-h-11 cursor-pointer py-3 text-sm">Archivo de ofertas anteriores · solo lectura ({offers.length})</summary>
              <p className="mb-4 text-sm text-muted-foreground">Las ofertas ya no admiten decisiones. Los pedidos creados anteriormente conservan sus controles arriba.</p>
              <ul className="divide-y divide-border">{offers.map((offer) => <li key={offer.id} className="flex flex-wrap justify-between gap-3 py-4 text-sm"><span>{offer.products?.title ?? "Producto"} · {offer.qty} unidades</span><span>{USDMWeiToHuman(offer.amount_USDM_wei)} {SETTLEMENT_SYMBOL} · {offer.status}</span></li>)}</ul>
            </details>
          )}
        </section>
      )}

      {activeTab === "inventario" && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-5"><div><h2 className="font-serif text-3xl">Tu inventario</h2><p className="mt-2 text-sm text-muted-foreground">Precios y existencias reales. Edita, publica o pausa cada producto.</p></div><CatalogEntry /></div>
          <label className="flex max-w-lg items-center gap-3"><Search className="h-5 w-5 text-muted-foreground" /><span className="sr-only">Buscar producto o categoría</span><Input className="min-h-11 text-base" value={inventorySearch} onChange={(event) => setInventorySearch(event.target.value)} placeholder="Buscar producto o categoría" /></label>
          <div className="flex flex-wrap gap-2">
            {([
              ["todos", `Todos (${products.length})`], ["activos", `Publicados (${live})`],
              ["critico", `5 unidades o menos (${lowStock.length})`],
              ["sin_movimiento", "Sin ventas registradas"], ["pausados", `Pausados (${products.length - live})`],
            ] as [InventoryFilter, string][]).map(([id, label]) => <FilterButton key={id} active={inventoryFilter === id} onClick={() => setInventoryFilter(id)} label={label} />)}
          </div>
          {filteredProducts.length === 0 ? <EmptyRow text={unavailable ? "El catálogo no está disponible por completo. Vuelve a cargar para revisarlo." : "No hay productos en esta vista. Prueba otro filtro, crea un producto o importa tu catálogo."} /> : (
            <ul className="divide-y divide-border border-y border-border">
              {filteredProducts.map((product) => {
                const discount = resolveProductDiscountDisplay({
                  priceCents: product.price_cents,
                  compareAtPriceCents: product.compare_at_price_cents,
                  promoEndsAt: product.promo_ends_at,
                })
                return (
                <li key={product.id} className="flex flex-wrap items-center justify-between gap-5 py-5">
                  <Link href={`/marketplace/${product.id}`} className="flex min-h-11 min-w-0 flex-1 items-center gap-4 hover:text-accent">
                    {product.image_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={product.image_url} alt="" className="h-16 w-16 shrink-0 rounded object-cover" />
                    ) : <span aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center border border-border font-serif text-2xl text-muted-foreground">{product.title.slice(0, 1)}</span>}
                    <span className="min-w-0"><span className="block truncate text-base font-medium">{product.title}</span><span className="block text-sm text-muted-foreground">{product.category ?? "Sin categoría"} · {product.active ? "Publicado" : "Pausado"}</span></span>
                  </Link>
                  <div className="tabular-nums sm:text-right">
                    <div className="flex items-baseline gap-2 sm:justify-end">
                      <p className="text-base font-medium">{formatPrice(product.price_cents, product.currency)}</p>
                      {discount.hasDiscount && discount.compareAtPriceCents && (
                        <>
                          <span className="text-xs text-muted-foreground line-through">
                            {formatPrice(discount.compareAtPriceCents, product.currency)}
                          </span>
                          <span className="rounded bg-foreground px-1.5 py-0.5 font-mono text-[10px] font-semibold text-background">
                            -{discount.discountPct}%
                          </span>
                        </>
                      )}
                    </div>
                    <p className={`text-sm ${product.stock <= 5 ? "text-amber-300" : "text-muted-foreground"}`}>{product.stock <= 0 ? "Agotado" : `${product.stock} unidades`}</p>
                  </div>
                  <div className="flex items-center gap-2"><EditProductDialog product={product} /><ProductActions product={product} /></div>
                </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {activeTab === "clientes" && (
        <section className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div><h2 className="font-serif text-3xl">Quienes te compran</h2><p className="mt-2 text-sm text-muted-foreground">Actividad de los pedidos cargados, sin exponer datos de contacto.</p>{!unavailable && <p className="mt-3 text-sm">{metrics.newCustomers} clientes con una compra pagada · {metrics.recurringCustomers} con compras pagadas recurrentes</p>}</div>
            {store?.slug && <Button variant="outline" onClick={copyStoreLink}>{copiedStoreLink ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}{copiedStoreLink ? "Enlace copiado" : "Compartir mi tienda"}</Button>}
          </div>
          {customers.length === 0 ? <EmptyRow text={unavailable ? "El historial de clientes no está disponible." : "Tu historial de clientes se construye con cada pedido. Comparte tu tienda para recibir compras."} /> : (
            <ul className="divide-y divide-border border-y border-border">{customers.map(([id, customer]) => <li key={id} className="flex flex-wrap justify-between gap-4 py-5 text-sm"><span>Cliente {shortAddress(id)}</span><span className="text-muted-foreground">{customer.count} pedidos · Último: {new Date(customer.last).toLocaleDateString("es-CO")}</span></li>)}</ul>
          )}
        </section>
      )}

      {activeTab === "copiloto" && <BiCopilot storeId={store?.id} ciiuCode={store?.internal_tax_code ?? store?.ciiu_code ?? null} initialGmvUsdm={Number(USDMWeiToHuman(metrics.revenueWei))} initialGmvCopm={formatCopm(metrics.revenueWei)} initialOrdersCount={metrics.ordersSale} initialConversionPct={metrics.conversionPct} initialAovUsdm={Number(USDMWeiToHuman(metrics.avgTicketWei))} sampleProducts={biProducts} sampleVelocity={metrics.stockRunway ? biVelocity : undefined} settlementFunnel={biFunnel} metrics={metrics} />}
    </main>
  )
}

function CatalogEntry() {
  return <div className="flex flex-wrap items-center gap-3"><NewProductDialog /><ImportCatalogDialog /></div>
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-3 py-4"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>
}

function MoneyStage({ number, label, bucket, note, received }: { number: string; label: string; bucket?: MoneyBucket; note: string; received?: boolean }) {
  return (
    <li className={`min-w-[230px] flex-1 px-5 first:pl-0 last:pr-0 [&+li]:border-l [&+li]:border-border ${received ? "text-accent" : ""}`}>
      <p className="flex items-center gap-3 text-sm"><span className="font-mono text-xs text-muted-foreground">{number}</span>{label}{!received && <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground" />}</p>
      <p className="mt-4 text-2xl font-medium tabular-nums">{bucket ? formatCopm(bucket.wei) : "No disponible"}</p>
      {bucket && <p className="mt-1 text-sm tabular-nums text-muted-foreground">{USDMWeiToHuman(bucket.wei)} {SETTLEMENT_SYMBOL} · {bucket.count} pedidos</p>}
      <p className="mt-3 text-sm text-muted-foreground">{note}</p>
    </li>
  )
}

function FilterButton({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return <button type="button" aria-pressed={active} onClick={onClick} className={`rounded-full border px-4 py-2 text-sm transition-colors ${active ? "border-accent text-accent" : "border-border text-muted-foreground hover:text-foreground"}`}>{label}</button>
}

function EmptyRow({ text }: { text: string }) {
  return <p className="border-y border-dashed border-border py-8 text-sm leading-relaxed text-muted-foreground">{text}</p>
}
