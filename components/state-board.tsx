"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Boxes, Coins, Loader2, ScrollText, ShieldCheck } from "lucide-react"
import { formatPrice, shortAddress } from "@/lib/format"
import {
  USDMWeiToHuman,
  explorerTxUrl,
  explorerAddressUrl,
  SETTLEMENT_SYMBOL,
} from "@/lib/celo"
import { fulfillmentBadge, paymentBadge } from "@/lib/orders/status-presenter"

type SnapshotProduct = { id?: string; title: string }

type SnapshotOrderItem = {
  title_snapshot?: string | null
  quantity?: number | null
}

type SnapshotOrder = {
  id: string
  purchase_ref?: string | null
  qty?: number | null
  amount_USDM_wei?: string | null
  total_USDM_wei?: string | null
  amount_cusd_wei?: string | null
  total_cusd_wei?: string | null
  status: string
  fulfillment_status?: string | null
  payment_rail?: string | null
  tx_hash: string | null
  deposit_tx_hash?: string | null
  release_tx_hash?: string | null
  escrow_address?: string | null
  products?: SnapshotProduct | SnapshotProduct[] | null
  order_items?: SnapshotOrderItem[] | null
  created_at: string
}

type Snapshot = {
  role: "client" | "shopkeeper"
  isGuest?: boolean
  primaryAddress: string | null
  offers: Array<{
    id: string
    qty: number
    amount_USDM_wei?: string | null
    amount_cusd_wei?: string | null
    status: string
    created_at: string
    products: SnapshotProduct | SnapshotProduct[]
  }>
  orders: SnapshotOrder[]
  products: Array<{
    id: string
    title: string
    price_cents: number
    currency?: string | null
    stock: number
    active: boolean
    category?: string | null
    rating?: number | null
  }>
  reputation: { score: number; events: number }
}

function pickTitle(rel: SnapshotProduct | SnapshotProduct[] | null | undefined): string {
  if (Array.isArray(rel)) return rel[0]?.title ?? ""
  return rel?.title ?? ""
}

function formatOrderRef(o: SnapshotOrder): string {
  if (o.purchase_ref && o.purchase_ref.trim().length > 0) {
    return o.purchase_ref.trim()
  }
  return `#${o.id.slice(0, 6).toUpperCase()}`
}

function resolveOrderTitle(o: SnapshotOrder): string {
  const fromProduct = pickTitle(o.products).trim()
  if (fromProduct) return fromProduct
  const firstItem = o.order_items?.[0]?.title_snapshot?.trim()
  if (firstItem) {
    const extraCount = (o.order_items?.length ?? 1) - 1
    return extraCount > 0 ? `${firstItem} (+${extraCount})` : firstItem
  }
  return `Pedido ${formatOrderRef(o)}`
}

// Payment and fulfillment are independent axes: always show both.
function orderStatusLabel(o: SnapshotOrder): string {
  const payment = paymentBadge(o.status, o.payment_rail).label
  if (!o.fulfillment_status || o.fulfillment_status === "pending_review") {
    return payment.toUpperCase()
  }
  return `${payment} · ${fulfillmentBadge(o.fulfillment_status).label}`.toUpperCase()
}

export function StateBoard({ refreshKey }: { refreshKey: number }) {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setError(null)
        const res = await fetch("/api/state", { cache: "no-store" })
        if (!res.ok) {
          if (!cancelled) {
            setError(
              res.status === 401
                ? "Inicia sesión para ver tu actividad en vivo."
                : "No pudimos actualizar tu actividad. Intenta de nuevo en unos segundos.",
            )
          }
          return
        }
        const json = (await res.json()) as Snapshot
        if (!cancelled) setSnap(json)
      } catch (e: unknown) {
        if (!cancelled) {
          console.warn("[state-board] load failed:", e instanceof Error ? e.message : e)
          setError("Sin conexión. Mostraremos tu actividad cuando vuelva la red.")
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  if (loading && !snap) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        <Loader2 className="mr-2 h-3 w-3 animate-spin" /> Cargando estado…
      </div>
    )
  }
  if (!snap) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <ShieldCheck className="h-4 w-4 text-muted-foreground" />
        <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          Estado no disponible
        </div>
        <div className="text-xs text-muted-foreground">
          {error ?? "Inicia sesión para ver tu actividad en vivo."}
        </div>
      </div>
    )
  }

  const isShop = snap.role === "shopkeeper"
  const activeOrders = snap.orders.filter(
    (o) => !["cancelled", "failed"].includes(o.status),
  ).length

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      {error && (
        <div role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          {error} Mostrando la última información cargada.
        </div>
      )}
      <div className="flex items-center justify-between rounded-lg border border-border/60 bg-card/50 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 text-accent" />
          <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
            Identidad
          </div>
        </div>
        <div className="text-right">
          <div className="font-mono text-[10px] uppercase tracking-widest text-foreground">
            {snap.isGuest ? "visitante · comprador" : isShop ? "comercio" : "comprador"}
          </div>
          <div className="font-mono text-[10px] text-muted-foreground">
            {snap.isGuest ? (
              <Link href="/auth/login?next=/app" className="text-accent hover:underline">
                Iniciar sesión ↗
              </Link>
            ) : snap.primaryAddress ? (
              shortAddress(snap.primaryAddress)
            ) : (
              "sin billetera"
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Stat
          label="Reputación"
          value={String(snap.reputation.score ?? 0)}
          sub={`${snap.reputation.events ?? 0} ${snap.reputation.events === 1 ? "evento" : "eventos"}`}
        />
        <Stat
          label="Pedidos"
          value={String(activeOrders)}
          sub={`${snap.orders.length} ${snap.orders.length === 1 ? "reciente" : "recientes"}`}
        />
      </div>

      <Section icon={Coins} label="Pedidos">
        {snap.orders.length === 0 && (
          <div className="px-3 py-3 text-xs text-muted-foreground">Aún no tienes pedidos.</div>
        )}
        {snap.orders.map((o) => {
          const activeTx = o.deposit_tx_hash ?? o.tx_hash ?? o.release_tx_hash
          const orderWei =
            o.total_USDM_wei ??
            o.amount_USDM_wei ??
            o.total_cusd_wei ??
            o.amount_cusd_wei ??
            "0"
          const title = resolveOrderTitle(o)
          const refLabel = formatOrderRef(o)

          return (
            <Row
              key={o.id}
              primary={`${title} · ${refLabel}`}
              secondary={
                <>
                  {USDMWeiToHuman(orderWei)} {SETTLEMENT_SYMBOL}
                  {activeTx ? (
                    <>
                      {" · "}
                      <a
                        href={explorerTxUrl(activeTx)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent hover:underline"
                      >
                        tx {activeTx.slice(0, 8)} ↗
                      </a>
                    </>
                  ) : (
                    " · pendiente de firma"
                  )}
                  {o.escrow_address && (
                    <>
                      {" · "}
                      <a
                        href={explorerAddressUrl(o.escrow_address)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent hover:underline"
                      >
                        escrow {shortAddress(o.escrow_address)} ↗
                      </a>
                    </>
                  )}
                </>
              }
              badge={orderStatusLabel(o)}
            />
          )
        })}
      </Section>

      <Section icon={Boxes} label={isShop ? "Mi inventario" : "Productos disponibles"}>
        {snap.products.length === 0 && (
          <div className="px-3 py-3 text-xs text-muted-foreground">Sin productos aún.</div>
        )}
        {snap.products.map((p) => (
          <Row
            key={p.id}
            primary={p.title}
            secondary={`${formatPrice(p.price_cents, p.currency ?? "COP")} · stock ${p.stock}${p.category ? ` · ${p.category}` : ""}`}
            badge={p.active ? "activo" : "pausa"}
          />
        ))}
      </Section>

      {snap.offers.length > 0 && (
        <details className="rounded-lg border border-border/50 bg-card/30">
          <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground hover:text-foreground">
            <span className="inline-flex items-center gap-2">
              <ScrollText className="h-3 w-3" />
              Historial previo ({snap.offers.length})
            </span>
            <span>solo lectura</span>
          </summary>
          <div className="divide-y divide-border/40 border-t border-border/40">
            {snap.offers.map((o) => {
              const offerWei = o.amount_USDM_wei ?? o.amount_cusd_wei ?? "0"
              const title = pickTitle(o.products) || `Oferta #${o.id.slice(0, 6).toUpperCase()}`
              return (
                <Row
                  key={o.id}
                  primary={title}
                  secondary={`${o.qty} × · ${USDMWeiToHuman(offerWei)} ${SETTLEMENT_SYMBOL}`}
                  badge={o.status}
                />
              )
            })}
          </div>
        </details>
      )}
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-card/40 px-3 py-2.5">
      <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 font-serif text-2xl tracking-tight">{value}</div>
      <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">{sub}</div>
    </div>
  )
}

function Section({
  icon: Icon,
  label,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-card/40">
      <div className="flex items-center gap-2 border-b border-border/40 px-3 py-2">
        <Icon className="h-3 w-3 text-accent" />
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          {label}
        </span>
      </div>
      <div className="divide-y divide-border/40">{children}</div>
    </div>
  )
}

function Row({
  primary,
  secondary,
  badge,
}: {
  primary: string
  secondary: React.ReactNode
  badge: string
}) {
  return (
    <div className="flex items-center gap-3 px-3 py-2 text-xs">
      <div className="min-w-0 flex-1">
        <div className="truncate text-foreground">{primary}</div>
        <div className="truncate font-mono text-[10px] text-muted-foreground">
          {secondary}
        </div>
      </div>
      <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
        {badge}
      </span>
    </div>
  )
}
