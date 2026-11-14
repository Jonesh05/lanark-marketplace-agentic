"use client"

import React, { useState, useMemo } from "react"
import Link from "next/link"
import { toast } from "sonner"
import {
  Wallet,
  PackageCheck,
  Boxes,
  Handshake,
  Users,
  Sparkles,
  ExternalLink,
  Search,
  Copy,
  Check,
  AlertTriangle,
  ArrowRight,
  Store as StoreIcon,
  Link2,
  CheckCircle2,
} from "lucide-react"
import type { Product, Offer, Order, OrderItem, Profile, Store } from "@/lib/types"
import type { SellerMetrics } from "@/lib/metrics/seller"
import { formatPrice, shortAddress } from "@/lib/format"
import { USDMWeiToHuman, SETTLEMENT_SYMBOL, explorerTxUrl } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import { productUSDM } from "@/lib/pricing"
import { NewProductDialog } from "@/components/dashboard/new-product-dialog"
import { OfferDecisionButtons } from "@/components/dashboard/offer-decision"
import { EditProductDialog } from "@/components/dashboard/edit-product-dialog"
import { ProductActions } from "@/components/dashboard/product-actions"
import { OrderFulfillmentActions } from "@/components/dashboard/order-fulfillment"
import { ReleaseOrderButton } from "@/components/dashboard/settle-order"
import { OrderDeliveryDrawer } from "@/components/dashboard/order-delivery-drawer"
import {
  BiCopilot,
  type BiProductMargin,
  type BiStockVelocityItem,
  type BiSettlementFunnel,
} from "@/components/dashboard/bi-copilot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { LanarkMonolith3D } from "@/components/lanark-monolith-3d"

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
  biProducts: BiProductMargin[]
  biVelocity: BiStockVelocityItem[]
  biFunnel: BiSettlementFunnel
}

type WorkspaceTab =
  | "caja"
  | "pedidos"
  | "inventario"
  | "negociaciones"
  | "clientes"
  | "copiloto"

type OrderFilter = "activos" | "por_aprobar" | "en_camino" | "historial"
type InventoryFilter = "todos" | "activos" | "critico" | "sin_movimiento" | "pausados"

const FULFILLMENT_LABEL: Record<string, string> = {
  pending_review: "por aprobar",
  accepted: "aceptada",
  preparing: "en preparación",
  dispatched: "despachada",
  delivered: "entregada",
  rejected: "rechazada",
  cancelled: "cancelada",
}

const FULFILLMENT_TONE: Record<string, string> = {
  pending_review: "border-amber-500/40 text-amber-400",
  accepted: "border-accent/40 text-accent",
  preparing: "border-accent/40 text-accent",
  dispatched: "border-sky-500/40 text-sky-400",
  delivered: "border-emerald-500/40 text-emerald-400",
  rejected: "border-destructive/40 text-destructive",
  cancelled: "border-destructive/40 text-destructive",
}

const PAYMENT_LABEL: Record<string, string> = {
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

const ACTIVE_FULFILLMENT = new Set([
  "pending_review",
  "accepted",
  "preparing",
  "dispatched",
])

const SALE_STATUSES = new Set([
  "pending",
  "submitted",
  "escrowed",
  "awaiting_settlement",
  "settled",
  "confirmed",
])

function safeWei(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return BigInt(0)
  if (typeof value === "bigint") return value
  const raw = String(value).split(".")[0].replace(/[^0-9-]/g, "")
  if (!raw || raw === "-") return BigInt(0)
  try {
    return BigInt(raw)
  } catch {
    return BigInt(0)
  }
}

export function ShopkeeperWorkspace({
  profile,
  store,
  products,
  offers,
  orders,
  orderItems,
  metrics,
  biProducts,
  biVelocity,
  biFunnel,
}: ShopkeeperWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("caja")
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("activos")
  const [inventoryFilter, setInventoryFilter] = useState<InventoryFilter>("todos")
  const [inventorySearch, setInventorySearch] = useState("")
  const [copiedStoreLink, setCopiedStoreLink] = useState(false)
  const [copiedPayboxEndpoint, setCopiedPayboxEndpoint] = useState(false)

  const live = products.filter((p) => p.active).length
  const pausedCount = products.filter((p) => !p.active).length
  const pendingOffers = offers.filter((o) => o.status === "pending").length

  const titleByOrder = useMemo(() => {
    const map = new Map<string, string>()
    for (const it of orderItems) {
      if (!map.has(it.order_id)) map.set(it.order_id, it.title_snapshot)
    }
    return map
  }, [orderItems])

  const productById = useMemo(() => {
    const map = new Map<string, Product>()
    for (const p of products) {
      map.set(p.id, p)
    }
    return map
  }, [products])

  const activeOrders = useMemo(
    () =>
      orders.filter((o) =>
        ACTIVE_FULFILLMENT.has(o.fulfillment_status ?? "pending_review"),
      ),
    [orders],
  )

  const toReview = useMemo(
    () =>
      activeOrders.filter(
        (o) => (o.fulfillment_status ?? "pending_review") === "pending_review",
      ).length,
    [activeOrders],
  )

  const inTransitCount = useMemo(
    () =>
      orders.filter((o) => {
        const f = o.fulfillment_status ?? "pending_review"
        return f === "accepted" || f === "preparing" || f === "dispatched"
      }).length,
    [orders],
  )

  const filteredOrders = useMemo(() => {
    if (orderFilter === "activos") return activeOrders
    if (orderFilter === "por_aprobar") {
      return orders.filter(
        (o) => (o.fulfillment_status ?? "pending_review") === "pending_review",
      )
    }
    if (orderFilter === "en_camino") {
      return orders.filter((o) => {
        const f = o.fulfillment_status ?? "pending_review"
        return f === "accepted" || f === "preparing" || f === "dispatched"
      })
    }
    return orders
  }, [orders, activeOrders, orderFilter])

  const noMovementIds = useMemo(
    () => new Set(metrics.noMovement.map((p) => p.id)),
    [metrics.noMovement],
  )
  const criticalIds = useMemo(
    () => new Set(metrics.criticalInventory.map((p) => p.id)),
    [metrics.criticalInventory],
  )

  const filteredProducts = useMemo(() => {
    const q = inventorySearch.trim().toLowerCase()
    return products.filter((p) => {
      if (inventoryFilter === "activos" && !p.active) return false
      if (inventoryFilter === "pausados" && p.active) return false
      if (inventoryFilter === "critico" && !criticalIds.has(p.id)) return false
      if (inventoryFilter === "sin_movimiento" && !noMovementIds.has(p.id)) return false

      if (!q) return true
      const titleMatch = p.title.toLowerCase().includes(q)
      const catMatch = (p.category ?? "").toLowerCase().includes(q)
      return titleMatch || catMatch
    })
  }, [products, inventoryFilter, inventorySearch, criticalIds, noMovementIds])

  const customerList = useMemo(() => {
    const map = new Map<
      string,
      {
        clientId: string
        ordersCount: number
        spentWei: bigint
        lastOrderAt: string
      }
    >()

    for (const o of orders) {
      if (!o.client_id) continue
      const existing = map.get(o.client_id) ?? {
        clientId: o.client_id,
        ordersCount: 0,
        spentWei: BigInt(0),
        lastOrderAt: o.created_at,
      }
      existing.ordersCount += 1
      if (SALE_STATUSES.has(o.status)) {
        existing.spentWei += safeWei(o.total_USDM_wei ?? o.amount_USDM_wei)
      }
      if (o.created_at > existing.lastOrderAt) {
        existing.lastOrderAt = o.created_at
      }
      map.set(o.client_id, existing)
    }

    return [...map.values()].sort((a, b) => {
      const diff = b.spentWei - a.spentWei
      return diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : b.ordersCount - a.ordersCount
    })
  }, [orders])

  function copyStoreLink() {
    if (typeof window === "undefined") return
    const slugPath = store?.slug ? `/store/${store.slug}` : "/dashboard"
    const url = `${window.location.origin}${slugPath}`
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopiedStoreLink(true)
        toast.success("Enlace de tu comercio copiado")
        setTimeout(() => setCopiedStoreLink(false), 2500)
      })
      .catch(() => toast.error("No se pudo copiar el enlace"))
  }

  function copyPayBoxEndpoint() {
    if (typeof window === "undefined") return
    const firstOrder = orders[0]?.id
    const path = firstOrder
      ? `/api/x402/settle?orderId=${firstOrder}`
      : `/api/x402/settle?orderId=ID_DEL_PEDIDO`
    const url = `${window.location.origin}${path}`
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopiedPayboxEndpoint(true)
        toast.success("Link de cobro PayBox copiado")
        setTimeout(() => setCopiedPayboxEndpoint(false), 2500)
      })
      .catch(() => toast.error("No se pudo copiar el enlace"))
  }

  const resolvedStoreName =
    (store?.name && store.name.trim().toLowerCase() !== "tienda"
      ? store.name.trim()
      : null) ??
    (profile?.display_name &&
    profile.display_name.trim().toLowerCase() !== "tienda"
      ? profile.display_name.trim()
      : null) ??
    "Comercio Verificado"

  const storeRubroLabel =
    store?.business_rubro?.trim() ||
    store?.business_category?.trim() ||
    null

  const storeLocationLabel = store?.city?.trim()
    ? `${store.city.trim()}${store?.neighborhood?.trim() ? ` (${store.neighborhood.trim()})` : ""} · ${(store?.country ?? "CO").toUpperCase()}`
    : `País: ${(store?.country ?? "CO").toUpperCase()}`

  const storePrepLabel =
    store?.prep_time_minutes === 45
      ? "Estándar 45-60 min"
      : store?.prep_time_minutes === 180
        ? "Mismo día"
        : "Express 20-35 min"

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-10">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-6 border-b border-border/60 pb-6">
        <div className="flex items-center gap-5">
          <div className="hidden sm:flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border border-border/80 bg-card/60 p-1">
            {store?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={store.logo_url}
                alt={resolvedStoreName}
                className="h-full w-full rounded-xl object-cover"
              />
            ) : (
              <LanarkMonolith3D size={56} showBadge={false} />
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Comercio · {shortAddress(profile?.primary_address)}
              </span>
              <span className="rounded bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-emerald-400">
                Comercio Activo
              </span>
              {storeRubroLabel && (
                <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-accent">
                  {storeRubroLabel}
                </span>
              )}
              <span className="rounded border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
                {storeLocationLabel}
              </span>
              <span className="rounded border border-border/70 bg-card px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-foreground">
                ⏱ {storePrepLabel}
              </span>
            </div>
            <h1 className="font-serif text-3xl font-medium tracking-tight text-foreground sm:text-4xl">
              {resolvedStoreName}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              {store?.slug ? (
                <>
                  <Link
                    href={`/store/${store.slug}`}
                    className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-widest text-accent hover:underline"
                  >
                    <StoreIcon className="h-3 w-3" />
                    <span>Ver {resolvedStoreName} ↗</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </Link>
                  <button
                    type="button"
                    onClick={copyStoreLink}
                    className="inline-flex items-center gap-1 rounded border border-border/60 bg-card/50 px-2 py-0.5 font-mono text-[10px] text-muted-foreground transition hover:border-accent/40 hover:text-foreground"
                  >
                    {copiedStoreLink ? (
                      <Check className="h-2.5 w-2.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-2.5 w-2.5" />
                    )}
                    <span>{copiedStoreLink ? "Copiado" : "Copiar link"}</span>
                  </button>
                </>
              ) : null}
              <Link
                href="/profile/seller"
                className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground hover:text-accent hover:underline"
              >
                Configurar perfil & rubro comercial →
              </Link>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <Button asChild variant="outline">
            <Link href="/profile/seller">Perfil Comercial</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/app">Abrir Chat</Link>
          </Button>
          <NewProductDialog />
        </div>
      </header>

      {/* 6-Module Operational Navigation Bar */}
      <nav
        aria-label="Módulos del sistema operativo comercial"
        className="flex flex-wrap gap-1.5 rounded-2xl border border-border/70 bg-card/40 p-1.5"
      >
        <WorkspaceTabButton
          active={activeTab === "caja"}
          onClick={() => setActiveTab("caja")}
          icon={Wallet}
          label="Caja & Resumen"
        />
        <WorkspaceTabButton
          active={activeTab === "pedidos"}
          onClick={() => setActiveTab("pedidos")}
          icon={PackageCheck}
          label="Pedidos & Despachos"
          badge={toReview > 0 ? toReview : activeOrders.length > 0 ? activeOrders.length : undefined}
          badgeTone={toReview > 0 ? "amber" : "accent"}
        />
        <WorkspaceTabButton
          active={activeTab === "inventario"}
          onClick={() => setActiveTab("inventario")}
          icon={Boxes}
          label="Inventario & Catálogo"
          badge={metrics.criticalInventory.length > 0 ? metrics.criticalInventory.length : undefined}
          badgeTone="amber"
        />
        <WorkspaceTabButton
          active={activeTab === "negociaciones"}
          onClick={() => setActiveTab("negociaciones")}
          icon={Handshake}
          label="Negociaciones"
          badge={pendingOffers > 0 ? pendingOffers : undefined}
          badgeTone="accent"
        />
        <WorkspaceTabButton
          active={activeTab === "clientes"}
          onClick={() => setActiveTab("clientes")}
          icon={Users}
          label="Clientes & PayBox"
          badge={customerList.length > 0 ? customerList.length : undefined}
        />
        <WorkspaceTabButton
          active={activeTab === "copiloto"}
          onClick={() => setActiveTab("copiloto")}
          icon={Sparkles}
          label="Copiloto de Negocio"
        />
      </nav>

      {/* =====================================================================
          TAB 1: CAJA & RESUMEN (Libro Diario)
      ===================================================================== */}
      {activeTab === "caja" && (
        <div className="flex flex-col gap-8">
          {/* Primary KPIs */}
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label={`Ventas Acumuladas (${SETTLEMENT_SYMBOL})`}
              value={USDMWeiToHuman(metrics.revenueWei)}
              sub={formatCopm(metrics.revenueWei)}
              mono
            />
            <Stat
              label="Ventas de Hoy"
              value={`${metrics.salesTodayCount}`}
              sub={`${USDMWeiToHuman(metrics.salesTodayWei)} ${SETTLEMENT_SYMBOL}`}
              accent
            />
            <Stat
              label="Ventas 7 Días"
              value={`${metrics.salesWeekCount}`}
              sub={`${USDMWeiToHuman(metrics.salesWeekWei)} ${SETTLEMENT_SYMBOL}`}
            />
            <Stat
              label="Ticket Promedio"
              value={USDMWeiToHuman(metrics.avgTicketWei)}
              sub={formatCopm(metrics.avgTicketWei)}
              mono
            />
            <Stat
              label="Conversión de Pedidos"
              value={`${metrics.ordersSale}`}
              sub={`de ${metrics.ordersTotal} · ${metrics.conversionPct}% conv.`}
            />
            <Stat
              label="Clientes Activos"
              value={`${metrics.recurringCustomers + metrics.newCustomers}`}
              sub={`${metrics.recurringCustomers} recurrentes · ${metrics.newCustomers} nuevos`}
            />
          </section>

          {/* Centro de Acción Inmediata */}
          <section className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-card/50 p-5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                Centro de Acción Inmediata
              </span>
              <span className="font-mono text-[11px] text-accent">
                {live} productos publicados
              </span>
            </div>

            {toReview === 0 && pendingOffers === 0 && metrics.criticalInventory.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-sm">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span className="text-foreground">
                    Tu operación está al día: no tienes pedidos pendientes por aprobar, ofertas sin responder ni alertas de agotados.
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveTab("pedidos")}
                    className="h-8 font-mono text-xs"
                  >
                    Ver pedidos ({activeOrders.length})
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setActiveTab("clientes")}
                    className="h-8 font-mono text-xs"
                  >
                    Compartir links PayBox
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3">
                <div
                  className={
                    "flex flex-col justify-between gap-3 rounded-xl border p-4 " +
                    (toReview > 0
                      ? "border-amber-500/40 bg-amber-500/5"
                      : "border-border/60 bg-card/30")
                  }
                >
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Pedidos por aprobar
                    </span>
                    <div className="mt-1 font-serif text-2xl font-medium text-foreground">
                      {toReview} {toReview === 1 ? "pedido" : "pedidos"}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Revisa datos de entrega y confirma preparación.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={toReview > 0 ? "default" : "outline"}
                    onClick={() => {
                      setOrderFilter("por_aprobar")
                      setActiveTab("pedidos")
                    }}
                    className="w-full justify-between font-mono text-xs"
                  >
                    <span>Ir a Pedidos</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <div
                  className={
                    "flex flex-col justify-between gap-3 rounded-xl border p-4 " +
                    (pendingOffers > 0
                      ? "border-accent/40 bg-accent/5"
                      : "border-border/60 bg-card/30")
                  }
                >
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Ofertas de clientes
                    </span>
                    <div className="mt-1 font-serif text-2xl font-medium text-foreground">
                      {pendingOffers} {pendingOffers === 1 ? "oferta" : "ofertas"}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Contraofertas dentro de tu banda comercial.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={pendingOffers > 0 ? "default" : "outline"}
                    onClick={() => setActiveTab("negociaciones")}
                    className="w-full justify-between font-mono text-xs"
                  >
                    <span>Responder Ofertas</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <div
                  className={
                    "flex flex-col justify-between gap-3 rounded-xl border p-4 " +
                    (metrics.criticalInventory.length > 0
                      ? "border-amber-500/40 bg-amber-500/5"
                      : "border-border/60 bg-card/30")
                  }
                >
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Stock crítico
                    </span>
                    <div className="mt-1 font-serif text-2xl font-medium text-foreground">
                      {metrics.criticalInventory.length}{" "}
                      {metrics.criticalInventory.length === 1 ? "producto" : "productos"}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Referencias con 5 unidades o menos disponibles.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={metrics.criticalInventory.length > 0 ? "default" : "outline"}
                    onClick={() => {
                      setInventoryFilter("critico")
                      setActiveTab("inventario")
                    }}
                    className="w-full justify-between font-mono text-xs"
                  >
                    <span>Ajustar Stock</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* 3 Operational Panels */}
          <section className="grid gap-6 lg:grid-cols-3">
            <Panel title="Productos más vendidos">
              {metrics.topProducts.length === 0 ? (
                <PanelEmpty text="Aún sin ventas registradas." />
              ) : (
                <ul className="flex flex-col gap-2">
                  {metrics.topProducts.map((p) => (
                    <li
                      key={p.productId}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="min-w-0 truncate">{p.title}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                        {p.units}u · {USDMWeiToHuman(p.revenueWei)} {SETTLEMENT_SYMBOL}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Inventario crítico (por agotar)">
              {metrics.criticalInventory.length === 0 ? (
                <PanelEmpty text="Sin productos en nivel crítico." />
              ) : (
                <ul className="flex flex-col gap-2">
                  {metrics.criticalInventory.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="min-w-0 truncate">{p.title}</span>
                      <span
                        className={
                          "shrink-0 font-mono text-[11px] " +
                          (p.stock <= 0 ? "text-destructive" : "text-amber-400")
                        }
                      >
                        stock {p.stock}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Productos sin movimiento">
              {metrics.noMovement.length === 0 ? (
                <PanelEmpty text="Todos tus productos activos han vendido." />
              ) : (
                <ul className="flex flex-col gap-2">
                  {metrics.noMovement.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="min-w-0 truncate">{p.title}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                        stock {p.stock}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </section>
        </div>
      )}

      {/* =====================================================================
          TAB 2: PEDIDOS & DESPACHOS (Con Bóveda de Domicilio & Cobros)
      ===================================================================== */}
      {activeTab === "pedidos" && (
        <section className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionTitle>Pedidos & Despachos · Bóveda de Domicilio</SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              <FilterPill
                active={orderFilter === "activos"}
                onClick={() => setOrderFilter("activos")}
                label={`Activos (${activeOrders.length})`}
              />
              <FilterPill
                active={orderFilter === "por_aprobar"}
                onClick={() => setOrderFilter("por_aprobar")}
                label={`Por aprobar (${toReview})`}
              />
              <FilterPill
                active={orderFilter === "en_camino"}
                onClick={() => setOrderFilter("en_camino")}
                label={`En camino (${inTransitCount})`}
              />
              <FilterPill
                active={orderFilter === "historial"}
                onClick={() => setOrderFilter("historial")}
                label={`Historial completo (${orders.length})`}
              />
            </div>
          </div>

          {filteredOrders.length === 0 ? (
            <EmptyRow text="No hay pedidos en esta vista. Cuando un cliente compre o negocie, podrás ver su dirección protegida y gestionar el despacho desde aquí." />
          ) : (
            <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
              {filteredOrders.map((o) => {
                const f = o.fulfillment_status ?? "pending_review"
                return (
                  <li
                    key={o.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-4"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-sm text-foreground">
                          {titleByOrder.get(o.id) ?? "Pedido"}
                        </span>
                        {o.purchase_ref ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {o.purchase_ref}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                        {USDMWeiToHuman(o.total_USDM_wei ?? o.amount_USDM_wei)} {SETTLEMENT_SYMBOL} ·{" "}
                        {formatCopm(o.total_USDM_wei ?? o.amount_USDM_wei)} · cliente{" "}
                        {shortAddress(o.client_id)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Pill
                        tone={PAYMENT_TONE(o.status)}
                        text={PAYMENT_LABEL[o.status] ?? o.status}
                      />
                      <Pill
                        tone={FULFILLMENT_TONE[f] ?? ""}
                        text={FULFILLMENT_LABEL[f] ?? f}
                      />

                      {(o.deposit_tx_hash || o.tx_hash) && (
                        <a
                          href={explorerTxUrl((o.deposit_tx_hash ?? o.tx_hash) as string)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-widest text-accent hover:underline"
                        >
                          depósito ↗
                        </a>
                      )}
                      {o.release_tx_hash && (
                        <a
                          href={explorerTxUrl(o.release_tx_hash)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-widest text-emerald-400 hover:underline"
                        >
                          liberado <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}

                      <OrderDeliveryDrawer
                        orderId={o.id}
                        orderStatus={o.status}
                        purchaseRef={o.purchase_ref}
                      />

                      {o.status === "escrowed" && (
                        <ReleaseOrderButton orderId={o.id} label="Liberar pago" />
                      )}
                      <OrderFulfillmentActions orderId={o.id} status={f} />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {/* =====================================================================
          TAB 3: INVENTARIO & CATÁLOGO (Control de Stock y Precios)
      ===================================================================== */}
      {activeTab === "inventario" && (
        <section className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionTitle>Inventario & Catálogo · Control de Stock y Precios</SectionTitle>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={inventorySearch}
                onChange={(e) => setInventorySearch(e.target.value)}
                placeholder="Buscar por nombre o categoría…"
                className="h-8 pl-8 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <FilterPill
              active={inventoryFilter === "todos"}
              onClick={() => setInventoryFilter("todos")}
              label={`Todos (${products.length})`}
            />
            <FilterPill
              active={inventoryFilter === "activos"}
              onClick={() => setInventoryFilter("activos")}
              label={`Activos (${live})`}
            />
            <FilterPill
              active={inventoryFilter === "critico"}
              onClick={() => setInventoryFilter("critico")}
              label={`Stock Crítico (${metrics.criticalInventory.length})`}
            />
            <FilterPill
              active={inventoryFilter === "sin_movimiento"}
              onClick={() => setInventoryFilter("sin_movimiento")}
              label={`Sin Movimiento (${metrics.noMovement.length})`}
            />
            <FilterPill
              active={inventoryFilter === "pausados"}
              onClick={() => setInventoryFilter("pausados")}
              label={`Pausados (${pausedCount})`}
            />
          </div>

          {filteredProducts.length === 0 ? (
            <EmptyRow text="No se encontraron productos con este filtro. Agrega o actualiza tus productos con el botón superior." />
          ) : (
            <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
              {filteredProducts.map((p) => {
                const usdmPrice = productUSDM(p.price_cents, p.currency, p.price_USDM)
                const stockTone =
                  p.stock <= 0
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : p.stock <= 5
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
                      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"

                return (
                  <li
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <Link
                      href={`/marketplace/${p.id}`}
                      className="flex min-w-0 flex-1 flex-col gap-0.5 hover:text-accent"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-sm">{p.title}</span>
                        {p.category ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                            {p.category}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                        {formatPrice(p.price_cents, p.currency)} · {usdmPrice.toFixed(2)}{" "}
                        {SETTLEMENT_SYMBOL}
                      </span>
                    </Link>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest ${stockTone}`}
                      >
                        {p.stock <= 0 ? "Agotado (0)" : `stock ${p.stock}`}
                      </span>
                      <EditProductDialog product={p} />
                      <ProductActions product={p} />
                      <span
                        className={
                          "rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest " +
                          (p.active
                            ? "border-accent/40 text-accent"
                            : "border-border/60 text-muted-foreground")
                        }
                      >
                        {p.active ? "activo" : "pausado"}
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {/* =====================================================================
          TAB 4: NEGOCIACIONES (Ofertas de Clientes)
      ===================================================================== */}
      {activeTab === "negociaciones" && (
        <section className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionTitle>Negociaciones & Ofertas de Clientes</SectionTitle>
            <span className="font-mono text-[11px] text-muted-foreground">
              Banda comercial protegida: mínimo 82% del precio de lista
            </span>
          </div>

          {offers.length === 0 ? (
            <EmptyRow text="Aún no tienes ofertas de clientes. Cuando un comprador proponga un precio sobre tus productos, aparecerá aquí." />
          ) : (
            <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
              {offers.map((o) => {
                const catalogProduct = productById.get(o.product_id)
                const listPriceCents =
                  o.products?.price_cents ?? catalogProduct?.price_cents ?? 0
                const listCurrency =
                  o.products?.currency ?? catalogProduct?.currency ?? "COP"
                const listPriceUSDM = productUSDM(
                  listPriceCents,
                  listCurrency,
                  o.products?.price_USDM ?? catalogProduct?.price_USDM,
                )
                const totalListUSDM = listPriceUSDM * (o.qty || 1)
                const offeredUSDM = Number(USDMWeiToHuman(o.amount_USDM_wei)) || 0
                const pctOfList =
                  totalListUSDM > 0
                    ? Math.round((offeredUSDM / totalListUSDM) * 100)
                    : 100
                const withinSafeBand = pctOfList >= 82

                return (
                  <li
                    key={o.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="truncate font-medium text-sm text-foreground">
                        {o.products?.title ?? catalogProduct?.title ?? "Producto"}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                        <span>
                          cant. {o.qty} · oferta {USDMWeiToHuman(o.amount_USDM_wei)}{" "}
                          {SETTLEMENT_SYMBOL} ({formatCopm(o.amount_USDM_wei)})
                        </span>
                        {totalListUSDM > 0 && (
                          <span
                            className={
                              "rounded border px-1.5 py-0.5 text-[10px] " +
                              (withinSafeBand
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                : "border-amber-500/40 bg-amber-500/10 text-amber-400")
                            }
                          >
                            {pctOfList}% del precio de lista ·{" "}
                            {withinSafeBand ? "Dentro de banda segura" : "Revisión manual"}
                          </span>
                        )}
                      </div>
                    </div>

                    {o.status === "pending" ? (
                      <OfferDecisionButtons offerId={o.id} />
                    ) : (
                      <span className="rounded border border-border/60 px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                        {o.status}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {/* =====================================================================
          TAB 5: CLIENTES & PAYBOX (CRM Local & Links de Cobro)
      ===================================================================== */}
      {activeTab === "clientes" && (
        <div className="flex flex-col gap-6">
          {/* Direct Sales & PayBox x402 Tools */}
          <section className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-border/70 bg-card/40 p-5">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-accent">
                    Catálogo Directo
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    Comparte por WhatsApp o redes
                  </span>
                </div>
                <h3 className="font-serif text-lg font-medium text-foreground">
                  Enlace de tu Comercio
                </h3>
                <p className="text-xs text-muted-foreground">
                  Tus clientes entran directamente a tu vitrina digital sin distracciones y pueden comprar o negociar con tu agente.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                <code className="truncate font-mono text-xs text-foreground">
                  /?store={store?.slug ?? "mi-comercio"}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={copyStoreLink}
                  className="h-7 gap-1.5 font-mono text-xs"
                >
                  {copiedStoreLink ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-accent" />
                  )}
                  <span>{copiedStoreLink ? "Copiado" : "Copiar enlace"}</span>
                </Button>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-4 rounded-xl border border-accent/40 bg-accent/5 p-5">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-accent">
                    Conector MoonPay PayBox (x402)
                  </span>
                  <span className="rounded bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 font-mono text-[9px] uppercase text-emerald-400">
                    0% Comisión
                  </span>
                </div>
                <h3 className="font-serif text-lg font-medium text-foreground">
                  Links de Cobro Instantáneo
                </h3>
                <p className="text-xs text-muted-foreground">
                  Permite que compradores y agentes de IA liquiden pedidos directamente en{" "}
                  <code className="font-mono text-foreground">/api/x402/settle</code> con verificación automática de pago y desbloqueo de domicilio.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
                <code className="truncate font-mono text-xs text-foreground">
                  /api/x402/settle?orderId={orders[0]?.id ? `${orders[0].id.slice(0, 8)}…` : "ID"}
                </code>
                <Button
                  type="button"
                  size="sm"
                  onClick={copyPayBoxEndpoint}
                  className="h-7 gap-1.5 font-mono text-xs"
                >
                  {copiedPayboxEndpoint ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedPayboxEndpoint ? "Link copiado" : "Copiar Link PayBox"}</span>
                </Button>
              </div>
            </div>
          </section>

          {/* CRM Local: Clientes del Comercio */}
          <section className="flex flex-col gap-4">
            <SectionTitle>Clientes del Comercio ({customerList.length})</SectionTitle>
            {customerList.length === 0 ? (
              <EmptyRow text="Aún no tienes clientes registrados. Tu directorio de clientes se construye automáticamente con cada pedido." />
            ) : (
              <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
                {customerList.map((c) => {
                  const isRecurring = c.ordersCount >= 2
                  const dateFormatted = (() => {
                    const d = new Date(c.lastOrderAt)
                    return Number.isNaN(d.getTime())
                      ? "—"
                      : d.toLocaleDateString("es-CO", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })
                  })()

                  return (
                    <li
                      key={c.clientId}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-medium text-foreground">
                            Cliente {shortAddress(c.clientId)}
                          </span>
                          <span
                            className={
                              "rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest " +
                              (isRecurring
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                : "border-accent/40 bg-accent/10 text-accent")
                            }
                          >
                            {isRecurring ? "Cliente Recurrente" : "Nuevo Cliente"}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {c.ordersCount} {c.ordersCount === 1 ? "pedido" : "pedidos"} · Última compra:{" "}
                          {dateFormatted}
                        </span>
                      </div>

                      <div className="flex flex-col items-end font-mono">
                        <span className="text-sm font-medium text-foreground">
                          {USDMWeiToHuman(c.spentWei)} {SETTLEMENT_SYMBOL}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {formatCopm(c.spentWei)}
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
          TAB 6: COPILOTO DE NEGOCIO (Inteligencia Comercial Conectada)
      ===================================================================== */}
      {activeTab === "copiloto" && (
        <section>
          <BiCopilot
            storeId={store?.id}
            ciiuCode={store?.internal_tax_code ?? store?.ciiu_code ?? null}
            initialGmvUsdm={Number(USDMWeiToHuman(metrics.revenueWei)) || 0}
            initialGmvCopm={formatCopm(metrics.revenueWei)}
            initialOrdersCount={metrics.ordersSale}
            initialConversionPct={metrics.conversionPct}
            initialAovUsdm={Number(USDMWeiToHuman(metrics.avgTicketWei)) || 0}
            sampleProducts={biProducts}
            sampleVelocity={biVelocity}
            settlementFunnel={biFunnel}
          />
        </section>
      )}
    </main>
  )
}

function WorkspaceTabButton({
  active,
  onClick,
  icon: Icon,
  label,
  badge,
  badgeTone = "muted",
}: {
  active: boolean
  onClick: () => void
  icon: React.ComponentType<{ className?: string }>
  label: string
  badge?: number
  badgeTone?: "amber" | "accent" | "muted"
}) {
  const badgeClasses =
    badgeTone === "amber"
      ? "bg-amber-500/20 text-amber-400 border-amber-500/40"
      : badgeTone === "accent"
        ? "bg-accent/20 text-accent border-accent/40"
        : "bg-muted text-muted-foreground border-border/60"

  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2 rounded-xl px-3.5 py-2 font-mono text-xs transition-all ${active
          ? "border border-border/80 bg-card text-foreground shadow-sm font-medium"
          : "text-muted-foreground hover:bg-muted/30 hover:text-foreground"
        }`}
    >
      <Icon className={`h-3.5 w-3.5 ${active ? "text-accent" : ""}`} />
      <span>{label}</span>
      {badge !== undefined && badge > 0 && (
        <span
          className={`rounded-full border px-1.5 py-0.2 font-mono text-[10px] leading-tight ${badgeClasses}`}
        >
          {badge}
        </span>
      )}
    </button>
  )
}

function FilterPill({
  active,
  onClick,
  label,
}: {
  active: boolean
  onClick: () => void
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1 font-mono text-[10px] uppercase tracking-widest transition ${active
          ? "border-accent bg-accent/15 text-accent font-medium"
          : "border-border/60 bg-card/40 text-muted-foreground hover:border-border hover:text-foreground"
        }`}
    >
      {label}
    </button>
  )
}

function PAYMENT_TONE(status: string): string {
  if (status === "settled" || status === "confirmed" || status === "escrowed")
    return "border-emerald-500/40 text-emerald-400"
  if (status === "failed" || status === "disputed" || status === "cancelled")
    return "border-destructive/40 text-destructive"
  if (status === "preinscribed" || status === "awaiting_settlement")
    return "border-amber-500/40 text-amber-400"
  return "border-border/60 text-muted-foreground"
}

function Pill({ tone, text }: { tone: string; text: string }) {
  return (
    <span
      className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest ${tone}`}
    >
      {text}
    </span>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-3 text-xs font-medium uppercase tracking-widest text-muted-foreground">
      <span className="h-1 w-4 bg-accent" />
      {children}
    </h2>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/40 p-4">
      <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        {title}
      </span>
      {children}
    </div>
  )
}

function PanelEmpty({ text }: { text: string }) {
  return <span className="text-sm text-muted-foreground">{text}</span>
}

function Stat({
  label,
  value,
  sub,
  accent,
  mono,
}: {
  label: string
  value: string
  sub?: string
  accent?: boolean
  mono?: boolean
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-4">
      <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
        {label}
      </span>
      <span
        className={
          "text-2xl tabular-nums " +
          (mono ? "font-mono " : "font-serif ") +
          (accent ? "text-accent" : "")
        }
      >
        {value}
      </span>
      {sub ? (
        <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground/70">
          {sub}
        </span>
      ) : null}
    </div>
  )
}

function EmptyRow({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-10 text-center text-sm text-muted-foreground">
      {text}
    </div>
  )
}
