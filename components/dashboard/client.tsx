"use client"

import { useState } from "react"
import Link from "next/link"
import type { Offer, Order } from "@/lib/types"
import { formatPrice, shortAddress } from "@/lib/format"
import {
  USDMWeiToHuman,
  SETTLEMENT_SYMBOL,
  explorerTxUrl,
  explorerAddressUrl,
} from "@/lib/celo"
import { formatCopm } from "@/lib/currency"
import { Button } from "@/components/ui/button"
import { AuthorizeOrderButton } from "@/components/dashboard/authorize-order"
import { SettleOrderButton, ReleaseOrderButton } from "@/components/dashboard/settle-order"
import {
  ClientDeliveryCard,
  type ClientProfileWithDelivery,
} from "@/components/dashboard/client-delivery-card"
import { LanarkMonolith3D } from "@/components/lanark-monolith-3d"

export interface ClientOrderWithProduct extends Order {
  products?: { title: string; image_url?: string | null; currency?: string; price_cents?: number } | null
  total_cusd_wei?: string | number | bigint | null
  amount_cusd_wei?: string | number | bigint | null
  prep_time_minutes?: number | string | null
}

export interface ClientOfferWithProduct extends Offer {
  products?: { title: string; image_url?: string | null; currency?: string; price_cents?: number } | null
  amount_cusd_wei?: string | number | bigint | null
}

function safeWei(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return BigInt(0)
  if (typeof value === "bigint") return value
  const raw = String(value).split(".")[0]
  if (!/^-?\d+$/.test(raw)) return BigInt(0)
  try {
    return BigInt(raw)
  } catch {
    return BigInt(0)
  }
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
      dateStyle: "short",
      timeStyle: "short",
    })
  } catch {
    return parsed.toISOString().slice(0, 16).replace("T", " ")
  }
}

function resolvePrepTimeMinutes(o: ClientOrderWithProduct): number {
  const raw = o.prep_time_minutes
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw)
  }
  if (typeof raw === "string") {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed)
    }
  }
  return 30
}

function maskClientPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone || !rawPhone.trim()) return null
  const cleaned = rawPhone.trim().replace(/[\s\-()]/g, "")
  if (cleaned.length <= 6) return cleaned
  const prefix = cleaned.startsWith("+") ? cleaned.slice(0, 3) : "+57"
  const suffix = cleaned.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

const PREP_TIME_STATUSES = new Set<string>([
  "preinscribed",
  "pending",
  "awaiting_settlement",
  "escrowed",
  "confirmed",
  "preparing",
])

const PAYABLE_ORDER_STATUSES = new Set<string>([
  "preinscribed",
  "pending",
  "awaiting_settlement",
])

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
  const pending = offers.filter((o) => o.status === "pending").length
  const paidStates = ["escrowed", "settled", "confirmed"]
  const confirmedOrders = orders.filter((o) => paidStates.includes(o.status))
  const settled = confirmedOrders.length
  const totalSpent = confirmedOrders.reduce(
    (s, o) => s + resolveOrderWei(o),
    BigInt(0),
  )
  const maskedProfilePhone = maskClientPhone(profile?.phone)

  const [selectedOrderId, setSelectedOrderId] = useState<string | undefined>(
    () => confirmedOrders[0]?.id ?? orders[0]?.id,
  )
  const activeOrderId = selectedOrderId ?? confirmedOrders[0]?.id ?? orders[0]?.id

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-10">
      <header className="flex flex-wrap items-center justify-between gap-6 border-b border-border/60 pb-6">
        <div className="flex items-center gap-5">
          <div className="hidden sm:flex h-16 w-16 items-center justify-center rounded-2xl border border-border/80 bg-card/60 p-1">
            <LanarkMonolith3D size={56} showBadge={false} />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Cliente · {shortAddress(profile?.primary_address)}
              </span>
              <span className="rounded bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-accent">
                Cuenta de Cliente
              </span>
            </div>
            <h1 className="font-serif text-3xl font-medium tracking-tight text-foreground sm:text-4xl">
              Tus Compras & Pedidos
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <Button asChild variant="outline">
            <Link href="/app">Abrir Chat</Link>
          </Button>
          <Button asChild>
            <Link href="/">Explorar Tiendas</Link>
          </Button>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Ofertas activas" value={pending.toString()} accent />
        <Stat label="Pedidos completados" value={settled.toString()} />
        <Stat
          label={`Total comprado (${SETTLEMENT_SYMBOL})`}
          value={USDMWeiToHuman(totalSpent)}
          sub={formatCopm(totalSpent)}
          mono
        />
      </section>

      {/* MIS OFERTAS (OPEN OFFERS) */}
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-3 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            <span className="h-1 w-4 bg-accent" />
            Mis Ofertas
            <span className="font-mono text-[10px] text-muted-foreground/70">
              · OPEN OFFERS
            </span>
          </h2>
          <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            {offers.length} {offers.length === 1 ? "oferta" : "ofertas"}
          </span>
        </div>

        {error ? (
          <ErrorState message={error} />
        ) : isLoading ? (
          <LoadingState text="Cargando tus ofertas activas…" />
        ) : offers.length === 0 ? (
          <Empty
            href="/"
            cta="Explorar productos"
            text="Aún no tienes ofertas activas. Elige un producto del catálogo y negocia o compra con ayuda de tu agente."
          />
        ) : (
          <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
            {offers.map((o) => {
              const prod = o.products
              return (
                <li
                  key={o.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <Link
                    href={`/marketplace/${o.product_id}`}
                    className="flex min-w-0 flex-col gap-0.5 hover:text-accent"
                  >
                    <span className="truncate text-sm">
                      {prod?.title ?? "Listing"}
                    </span>
                    <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                      qty {o.qty} ·{" "}
                      {typeof prod?.price_cents === "number"
                        ? formatPrice(prod.price_cents, prod.currency ?? "COP")
                        : "—"}{" "}
                      · offer {USDMWeiToHuman(resolveOfferWei(o))} {SETTLEMENT_SYMBOL}
                    </span>
                  </Link>
                  <StatusPill status={o.status} />
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* TUS PEDIDOS (YOUR ORDERS) — Below MIS OFERTAS, integrating ClientDeliveryCard */}
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-3 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            <span className="h-1 w-4 bg-accent" />
            Tus Pedidos
            <span className="font-mono text-[10px] text-muted-foreground/70">
              · YOUR ORDERS
            </span>
          </h2>
          <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            {orders.length} {orders.length === 1 ? "pedido registrado" : "pedidos registrados"}
          </span>
        </div>

        <ClientDeliveryCard profile={profile} orderId={activeOrderId} orders={orders} />

        {error ? (
          <ErrorState message={error} />
        ) : isLoading ? (
          <LoadingState text="Sincronizando tus pedidos y recibos on-chain…" />
        ) : orders.length === 0 ? (
          <Empty
            href="/"
            cta="Explorar catálogo"
            text="Aún no tienes pedidos registrados. Cuando compres o cierres una oferta, verás aquí tu referencia LNK, enlaces a Celoscan y código PIN de recepción."
          />
        ) : (
          <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card/40">
            {orders.map((o) => {
              const depositTx = o.deposit_tx_hash ?? o.tx_hash
              const releaseTx = o.release_tx_hash
              const escrowAddr = o.escrow_address
              const orderRef = canonicalOrderRef(o)
              const isSelected = activeOrderId === o.id
              const orderWei = resolveOrderWei(o)
              const formattedDate = formatOrderDateTime(o.created_at)
              const showPrepTime =
                PREP_TIME_STATUSES.has(o.status) ||
                (o.fulfillment_status
                  ? PREP_TIME_STATUSES.has(o.fulfillment_status)
                  : false)
              const prepMinutes = resolvePrepTimeMinutes(o)
              const isPayableOrder = PAYABLE_ORDER_STATUSES.has(o.status)

              return (
                <li
                  key={o.id}
                  className={
                    "flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors " +
                    (isSelected ? "bg-accent/5" : "")
                  }
                >
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[11px] font-semibold tracking-wider text-accent">
                        {orderRef}
                      </span>
                      <span className="truncate text-sm font-medium text-foreground">
                        {o.products?.title ?? "Pedido"}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {formattedDate}
                      </span>
                      {o.fulfillment_status ? (
                        <FulfillmentPill status={o.fulfillment_status} />
                      ) : null}
                      {showPrepTime ? (
                        <span className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                          ⏱ Tiempo est.: ~{prepMinutes} min
                        </span>
                      ) : null}
                      {maskedProfilePhone ? (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                          📲 Aviso SMS/WhatsApp registrado ({maskedProfilePhone})
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                      <span>
                        {USDMWeiToHuman(orderWei)} {SETTLEMENT_SYMBOL}
                      </span>
                      <span className="normal-case text-muted-foreground/70">
                        · {formatCopm(orderWei)}
                      </span>
                      <span>·</span>
                      {escrowAddr ? (
                        <a
                          href={explorerAddressUrl(escrowAddr)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent normal-case underline-offset-2 hover:underline"
                        >
                          Contrato {shortAddress(escrowAddr)} ↗
                        </a>
                      ) : null}
                      {depositTx ? (
                        <a
                          href={explorerTxUrl(depositTx)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent normal-case underline-offset-2 hover:underline"
                        >
                          Depósito {shortAddress(depositTx)} ↗
                        </a>
                      ) : null}
                      {releaseTx ? (
                        <a
                          href={explorerTxUrl(releaseTx)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-emerald-400 normal-case underline-offset-2 hover:underline"
                        >
                          Liberación {shortAddress(releaseTx)} ↗
                        </a>
                      ) : null}
                      {!escrowAddr && !depositTx && !releaseTx ? (
                        <span className="text-muted-foreground/70 normal-case">
                          pendiente de firma
                        </span>
                      ) : null}
                    </div>
                    {isPayableOrder ? (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                          Orden liberada para pago · No se duplicará tu cobro
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {paidStates.includes(o.status) && (
                      <Button
                        type="button"
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        onClick={() => setSelectedOrderId(o.id)}
                        className="h-7 px-2.5 font-mono text-[10px] uppercase tracking-wider"
                      >
                        {isSelected ? "Recibo Activo" : "Ver Recibo & PIN"}
                      </Button>
                    )}
                    {o.status === "preinscribed" && (
                      <AuthorizeOrderButton orderId={o.id} />
                    )}
                    {isPayableOrder && (
                      <SettleOrderButton orderId={o.id} />
                    )}
                    {o.status === "escrowed" && (
                      <ReleaseOrderButton orderId={o.id} />
                    )}
                    <StatusPill status={o.status} />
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

function StatusPill({ status }: { status: string }) {
  const tone: Record<string, string> = {
    pending: "border-border/60 text-muted-foreground",
    accepted: "border-accent/40 text-accent",
    rejected: "border-destructive/40 text-destructive",
    expired: "border-border/60 text-muted-foreground",
    settled: "border-accent/40 text-accent",
    confirmed: "border-accent/40 text-accent",
    escrowed: "border-emerald-500/40 text-emerald-400",
    submitted: "border-border/60 text-muted-foreground",
    preinscribed: "border-amber-500/40 text-amber-400",
    awaiting_settlement: "border-amber-500/40 text-amber-400",
    disputed: "border-destructive/40 text-destructive",
    failed: "border-destructive/40 text-destructive",
  }
  const label: Record<string, string> = {
    preinscribed: "por autorizar",
    pending: "por pagar",
    awaiting_settlement: "por pagar",
    escrowed: "en garantía",
    settled: "pagada",
    confirmed: "pagada",
  }
  return (
    <span
      className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest ${tone[status] ?? ""}`}
    >
      {label[status] ?? status}
    </span>
  )
}

function FulfillmentPill({ status }: { status: string }) {
  const tone: Record<string, string> = {
    pending_review: "border-amber-500/40 text-amber-400",
    accepted: "border-accent/40 text-accent",
    preparing: "border-accent/40 text-accent",
    dispatched: "border-sky-500/40 text-sky-400",
    delivered: "border-emerald-500/40 text-emerald-400",
    rejected: "border-destructive/40 text-destructive",
    cancelled: "border-destructive/40 text-destructive",
  }
  const label: Record<string, string> = {
    pending_review: "por aprobar",
    accepted: "aceptada",
    preparing: "en preparación",
    dispatched: "en camino",
    delivered: "entregado ✓",
    rejected: "rechazada",
    cancelled: "cancelada",
  }
  return (
    <span
      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-widest ${tone[status] ?? "border-border/60 text-muted-foreground"}`}
    >
      {label[status] ?? status}
    </span>
  )
}

function LoadingState({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center rounded-xl border border-border/60 bg-card/30 px-6 py-8 font-mono text-xs text-muted-foreground">
      <span>{text}</span>
    </div>
  )
}

function ErrorState({ message }: { message: string }) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-destructive/40 bg-destructive/10 px-5 py-4 font-mono text-xs text-destructive">
      <span>{message}</span>
    </div>
  )
}

function Empty({ text, href, cta }: { text: string; href?: string; cta?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border/60 bg-card/30 px-6 py-10 text-center text-sm text-muted-foreground">
      <span>{text}</span>
      {href && (
        <Button asChild variant="outline" size="sm">
          <Link href={href}>{cta}</Link>
        </Button>
      )}
    </div>
  )
}
