"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import type { Offer, Order } from "@/lib/types"
import { formatPrice, shortAddress } from "@/lib/format"
import {
  USDMWeiToHuman,
  SETTLEMENT_SYMBOL,
  explorerTxUrl,
  explorerAddressUrl,
} from "@/lib/celo"
import { formatCopm, safeWei, USDMWeiToCop } from "@/lib/currency"
import { Button } from "@/components/ui/button"
import {
  SettleOrderButton,
  ReleaseOrderButton,
} from "@/components/dashboard/settle-order"
import { PseCheckoutPanel } from "@/components/checkout/pse-checkout-panel"
import {
  ClientDeliveryCard,
  type ClientProfileWithDelivery,
} from "@/components/dashboard/client-delivery-card"

export interface ClientOrderWithProduct extends Order {
  products?: {
    title: string
    image_url?: string | null
    currency?: string
    price_cents?: number
  } | null
  total_cusd_wei?: string | number | bigint | null
  amount_cusd_wei?: string | number | bigint | null
  prep_time_minutes?: number | string | null
}

export interface ClientOfferWithProduct extends Offer {
  products?: {
    title: string
    image_url?: string | null
    currency?: string
    price_cents?: number
  } | null
  amount_cusd_wei?: string | number | bigint | null
}

export function resolveOrderWei(o: ClientOrderWithProduct): bigint {
  return safeWei(
    o.total_USDM_wei ??
      o.total_cusd_wei ??
      o.amount_USDM_wei ??
      o.amount_cusd_wei,
  )
}

export function resolveOfferWei(o: ClientOfferWithProduct): bigint {
  return safeWei(o.amount_USDM_wei ?? o.amount_cusd_wei)
}

function canonicalOrderRef(order: Order): string {
  const ref = order.purchase_ref?.trim()
  if (ref && ref.length > 0) return ref
  const idPart =
    typeof order.id === "string" && order.id.length > 0
      ? order.id.slice(0, 8).toUpperCase()
      : "00000000"
  return `LNK-${idPart}`
}

function formatOrderDateTime(iso: string | null | undefined): string {
  if (!iso) return "Fecha reciente"
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return "Fecha reciente"
  try {
    return parsed.toLocaleString("es-CO", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    })
  } catch {
    return parsed.toISOString().slice(0, 16).replace("T", " ")
  }
}

function formatOrderCop(wei: bigint): string {
  if (wei <= BigInt(0)) return "$ 0"
  const copCents = Math.round(USDMWeiToCop(wei) * 100)
  return formatPrice(copCents, "COP")
}

const PAID_ORDER_STATES = new Set<string>(["escrowed", "settled", "confirmed"])

const PAYABLE_ORDER_STATUSES = new Set<string>([
  "preinscribed",
  "pending",
  "awaiting_settlement",
])

function isOrderPayable(
  order: ClientOrderWithProduct,
  orderWei: bigint,
): boolean {
  return (
    PAYABLE_ORDER_STATUSES.has(order.status) &&
    orderWei > BigInt(0) &&
    order.fulfillment_status !== "delivered" &&
    order.fulfillment_status !== "cancelled" &&
    order.fulfillment_status !== "rejected"
  )
}

type BadgeTone = "emerald" | "sky" | "amber" | "destructive" | "neutral"

interface UnifiedOrderBadge {
  label: string
  tone: BadgeTone
}

function resolveOrderBadge(
  order: ClientOrderWithProduct,
  orderWei: bigint,
): UnifiedOrderBadge {
  if (order.status === "disputed") {
    return { label: "En disputa", tone: "destructive" }
  }
  if (
    order.fulfillment_status === "cancelled" ||
    order.status === "cancelled"
  ) {
    return { label: "Cancelado", tone: "destructive" }
  }
  if (order.fulfillment_status === "rejected") {
    return { label: "Rechazado", tone: "destructive" }
  }
  if (order.status === "failed") {
    return { label: "Fallido", tone: "destructive" }
  }
  if (order.fulfillment_status === "delivered") {
    return { label: "Entregado", tone: "emerald" }
  }
  if (order.status === "settled") {
    return { label: "Pagado", tone: "emerald" }
  }
  if (order.fulfillment_status === "dispatched") {
    return { label: "En camino", tone: "sky" }
  }
  if (
    order.fulfillment_status === "preparing" ||
    order.fulfillment_status === "accepted"
  ) {
    return { label: "En preparación", tone: "sky" }
  }
  if (order.status === "escrowed" || order.status === "confirmed") {
    return { label: "Pago protegido", tone: "emerald" }
  }
  if (PAYABLE_ORDER_STATUSES.has(order.status)) {
    return orderWei > BigInt(0)
      ? { label: "Pendiente de pago", tone: "amber" }
      : { label: "Sin monto", tone: "neutral" }
  }
  if (order.status === "submitted") {
    return { label: "En proceso", tone: "neutral" }
  }
  return { label: order.status, tone: "neutral" }
}

export function ClientDashboard({
  profile,
  offers,
  orders,
  isLoading = false,
  error = null,
}: {
  profile: ClientProfileWithDelivery | null
  offers: ClientOfferWithProduct[]
  orders: ClientOrderWithProduct[]
  isLoading?: boolean
  error?: string | null
}) {
  const router = useRouter()
  const confirmedOrders = orders.filter((o) => PAID_ORDER_STATES.has(o.status))
  const [pseOrderId, setPseOrderId] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window === "undefined") return
    const params = new URLSearchParams(window.location.search)
    if (params.get("method") === "pse") {
      const payId = params.get("pay")
      const requested = payId ? orders.find((o) => o.id === payId) : undefined
      if (requested && isOrderPayable(requested, resolveOrderWei(requested))) {
        setPseOrderId(requested.id)
      } else {
        const firstPayable = orders.find((o) =>
          isOrderPayable(o, resolveOrderWei(o)),
        )
        if (firstPayable) setPseOrderId(firstPayable.id)
      }
    }
  }, [orders])

  const pseTargetOrder = pseOrderId
    ? orders.find((o) => o.id === pseOrderId) ?? null
    : null
  const pseTargetWei = pseTargetOrder
    ? resolveOrderWei(pseTargetOrder)
    : BigInt(0)

  const settled = confirmedOrders.length
  const totalSpent = confirmedOrders.reduce(
    (s, o) => s + resolveOrderWei(o),
    BigInt(0),
  )

  const [selectedOrderId, setSelectedOrderId] = useState<string | undefined>(
    () => confirmedOrders[0]?.id ?? orders[0]?.id,
  )
  const activeOrderId =
    selectedOrderId ?? confirmedOrders[0]?.id ?? orders[0]?.id
  const walletShort = shortAddress(profile?.primary_address)

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-10 font-sans">
      <header className="flex flex-wrap items-center justify-between gap-6 border-b border-border/60 pb-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            Mis compras
          </h1>
          {walletShort ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              Cuenta {walletShort}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2.5">
          <Button asChild variant="outline" className="min-h-10">
            <Link href="/app">Abrir Chat</Link>
          </Button>
          <Button asChild className="min-h-10">
            <Link href="/">Explorar Tiendas</Link>
          </Button>
        </div>
      </header>

      <section className="flex flex-wrap gap-x-12 gap-y-5 border-b border-border pb-6">
        <Stat
          label="Pedidos registrados"
          value={
            error
              ? "No disponible"
              : isLoading
                ? "Cargando…"
                : orders.length.toString()
          }
        />
        <Stat
          label="Pedidos pagados"
          value={
            error
              ? "No disponible"
              : isLoading
                ? "Cargando…"
                : settled.toString()
          }
        />
        <Stat
          label={`Total comprado (${SETTLEMENT_SYMBOL})`}
          value={
            error
              ? "No disponible"
              : isLoading
                ? "Cargando…"
                : USDMWeiToHuman(totalSpent)
          }
          sub={error || isLoading ? undefined : formatCopm(totalSpent)}
          mono
        />
      </section>

      {offers.length > 0 && !error && !isLoading && (
        <details className="order-last border-t border-border pt-4">
          <summary className="min-h-11 cursor-pointer py-3 text-sm text-muted-foreground hover:text-foreground">
            Archivo de ofertas anteriores · solo lectura ({offers.length})
          </summary>
          <p className="mb-4 text-sm text-muted-foreground">
            Este archivo conserva tus ofertas anteriores. Los pedidos ya creados se gestionan en Tus pedidos.
          </p>
          <ul className="divide-y divide-border">
            {offers.map((o) => {
              const prod = o.products
              return (
                <li
                  key={o.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-2 py-3"
                >
                  <Link
                    href={`/marketplace/${o.product_id}`}
                    className="flex min-h-10 min-w-0 flex-col justify-center gap-0.5 hover:text-foreground"
                  >
                    <span className="truncate text-sm font-medium text-foreground">
                      {prod?.title ?? "Producto"}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {o.qty} unidades ·{" "}
                      {typeof prod?.price_cents === "number"
                        ? formatPrice(prod.price_cents, prod.currency ?? "COP")
                        : "—"}{" "}
                      · oferta registrada {USDMWeiToHuman(resolveOfferWei(o))}{" "}
                      {SETTLEMENT_SYMBOL}
                    </span>
                  </Link>
                  <OfferStatusBadge status={o.status} />
                </li>
              )
            })}
          </ul>
        </details>
      )}

      <section className="flex flex-col gap-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">
            Tus pedidos
          </h2>
          <span className="text-xs text-muted-foreground tabular-nums">
            {orders.length} {orders.length === 1 ? "pedido" : "pedidos"}
          </span>
        </div>

        <ClientDeliveryCard
          profile={profile}
          orderId={activeOrderId}
          orders={orders}
        />

        {pseTargetOrder && (
          <PseCheckoutPanel
            asDialog
            open={Boolean(pseTargetOrder)}
            onOpenChange={(isOpen) => {
              if (!isOpen) setPseOrderId(null)
            }}
            orderId={pseTargetOrder.id}
            orderRef={canonicalOrderRef(pseTargetOrder)}
            copAmountLabel={`${formatOrderCop(pseTargetWei)} COP`}
            amountLabel={`${USDMWeiToHuman(pseTargetWei)} ${SETTLEMENT_SYMBOL}`}
            walletAddress={profile?.primary_address ?? null}
            defaultEmail={profile?.email ?? ""}
            onOrderUpdated={() => router.refresh()}
          />
        )}

        {error ? (
          <ErrorState message={error} />
        ) : isLoading ? (
          <LoadingState text="Sincronizando tus pedidos y recibos on-chain…" />
        ) : orders.length === 0 ? (
          <Empty
            href="/"
            cta="Explorar catálogo"
            text="Aún no tienes pedidos registrados. Cuando compres, verás aquí tu referencia, comprobantes de pago y código PIN de recepción."
          />
        ) : (
          <ul className="divide-y divide-border border-y border-border">
            {orders.map((o) => {
              const depositTx = o.deposit_tx_hash ?? o.tx_hash
              const releaseTx = o.release_tx_hash
              const escrowAddr = o.escrow_address
              const orderRef = canonicalOrderRef(o)
              const isSelected = activeOrderId === o.id
              const orderWei = resolveOrderWei(o)
              const formattedDate = formatOrderDateTime(o.created_at)
              const isPaid = PAID_ORDER_STATES.has(o.status)
              const canPay = isOrderPayable(o, orderWei)
              const badge = resolveOrderBadge(o, orderWei)
              const hasChainLinks = Boolean(escrowAddr || depositTx || releaseTx)

              return (
                <li
                  key={o.id}
                  className={
                    "flex flex-col justify-between gap-4 py-5 transition-colors sm:flex-row sm:items-center " +
                    (isSelected && isPaid ? "bg-muted/20 -mx-3 px-3 rounded-lg" : "")
                  }
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="truncate text-sm font-medium text-foreground">
                        {o.products?.title ?? "Pedido"}
                      </span>
                      <OrderStatusBadge badge={badge} />
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      <span>{orderRef}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formattedDate}</span>
                    </div>

                    {hasChainLinks && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs tabular-nums">
                        {escrowAddr ? (
                          <a
                            href={explorerAddressUrl(escrowAddr)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                          >
                            Contrato {shortAddress(escrowAddr)} ↗
                          </a>
                        ) : null}
                        {depositTx ? (
                          <a
                            href={explorerTxUrl(depositTx)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                          >
                            Depósito {shortAddress(depositTx)} ↗
                          </a>
                        ) : null}
                        {releaseTx ? (
                          <a
                            href={explorerTxUrl(releaseTx)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-emerald-400 underline-offset-2 hover:underline"
                          >
                            Liberación {shortAddress(releaseTx)} ↗
                          </a>
                        ) : null}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
                    <span
                      className={
                        orderWei > BigInt(0)
                          ? "text-sm font-semibold tabular-nums text-foreground"
                          : "text-sm tabular-nums text-muted-foreground"
                      }
                    >
                      {formatOrderCop(orderWei)}
                    </span>

                    {(canPay || isPaid) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {canPay && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => setPseOrderId(o.id)}
                            >
                              Pagar con PSE
                            </Button>
                            <SettleOrderButton orderId={o.id} variant="outline" />
                          </>
                        )}

                        {isPaid && (
                          <>
                            <Button
                              type="button"
                              variant={isSelected ? "secondary" : "outline"}
                              size="sm"
                              onClick={() => setSelectedOrderId(o.id)}
                            >
                              {isSelected ? "Recibo activo" : "Ver recibo"}
                            </Button>
                            {o.status === "escrowed" && (
                              <ReleaseOrderButton orderId={o.id} />
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}

function Stat({
  label,
  value,
  sub,
  accent,
}: {
  label: string
  value: string
  sub?: string
  accent?: boolean
  mono?: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span
        className={
          "font-sans text-2xl font-semibold tabular-nums " +
          (accent ? "text-accent" : "text-foreground")
        }
      >
        {value}
      </span>
      {sub ? (
        <span className="text-xs text-muted-foreground tabular-nums">{sub}</span>
      ) : null}
    </div>
  )
}

const BADGE_STYLES: Record<BadgeTone, { pill: string; dot: string }> = {
  emerald: {
    pill: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    dot: "bg-emerald-400",
  },
  sky: {
    pill: "border-sky-500/25 bg-sky-500/10 text-sky-300",
    dot: "bg-sky-400",
  },
  amber: {
    pill: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    dot: "bg-amber-400",
  },
  destructive: {
    pill: "border-destructive/30 bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
  neutral: {
    pill: "border-border bg-muted/40 text-muted-foreground",
    dot: "bg-muted-foreground/60",
  },
}

function OrderStatusBadge({ badge }: { badge: UnifiedOrderBadge }) {
  const styles = BADGE_STYLES[badge.tone]
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles.pill}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${styles.dot}`}
        aria-hidden="true"
      />
      <span>{badge.label}</span>
    </span>
  )
}

function OfferStatusBadge({ status }: { status: string }) {
  const map: Record<string, UnifiedOrderBadge> = {
    pending: { label: "Pendiente", tone: "amber" },
    accepted: { label: "Aceptada", tone: "emerald" },
    rejected: { label: "Rechazada", tone: "destructive" },
    expired: { label: "Expirada", tone: "neutral" },
    settled: { label: "Completada", tone: "emerald" },
  }
  const badge = map[status] ?? { label: status, tone: "neutral" as const }
  return <OrderStatusBadge badge={badge} />
}

function LoadingState({ text }: { text: string }) {
  return (
    <div
      role="status"
      className="flex items-center justify-center border-y border-border px-6 py-8 text-sm text-muted-foreground"
    >
      <span>{text}</span>
    </div>
  )
}

function ErrorState({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between border-l-2 border-destructive bg-destructive/10 px-5 py-4 text-sm text-destructive"
    >
      <span>{message}</span>
    </div>
  )
}

function Empty({
  text,
  href,
  cta,
}: {
  text: string
  href?: string
  cta?: string
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-10 text-center text-sm text-muted-foreground">
      <span>{text}</span>
      {href && (
        <Button asChild variant="outline" size="sm" className="min-h-10">
          <Link href={href}>{cta}</Link>
        </Button>
      )}
    </div>
  )
}
