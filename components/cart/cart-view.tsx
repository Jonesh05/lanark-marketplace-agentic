"use client"

import * as React from "react"
import { useRef, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { formatPrice } from "@/lib/format"
import { formatCatalogPrice, toLocalCopCents } from "@/lib/catalog-price"
import { productUSDM, COP_PER_USD } from "@/lib/pricing"
import { checkoutCart, authorizeOrder } from "@/app/actions/checkout"
import { useSettleOrder } from "@/hooks/use-settle-order"
import { useCart } from "@/components/cart/cart-provider"
import copy from "@/lib/copy/en"

type Line = {
  id: string
  title: string
  image_url: string | null
  quantity: number
  unit_price_cents: number
  currency: string
  price_USDM?: number | string | null
}

type Group = {
  shopkeeper_id: string
  store_name: string
  store_slug: string | null
  prep_time_minutes?: number
  lines: Line[]
}

function lineTotal(l: Line) {
  const cents = l.unit_price_cents ?? 0
  return cents * l.quantity
}

export default function CartView({
  groups: initial,
  defaultAddress = "",
  savedPhone = null,
}: {
  groups: Group[]
  defaultAddress?: string
  savedPhone?: string | null
}) {
  const cart = useCart()
  const router = useRouter()
  const [groups, setGroups] = React.useState<Group[]>(initial)
  const [shipping, setShipping] = React.useState(defaultAddress)
  const [placing, setPlacing] = React.useState(false)
  const [isPending, startTransition] = useTransition()
  const submittingRef = useRef(false)
  const [pendingId, setPendingId] = React.useState<string | null>(null)
  const { settle, isMiniPay } = useSettleOrder(() => {
    router.push("/dashboard")
  })

  const empty = groups.every((g) => g.lines.length === 0)

  function patchLine(id: string, next: Partial<Line> | null) {
    setGroups((gs) =>
      gs
        .map((g) => ({
          ...g,
          lines:
            next === null
              ? g.lines.filter((l) => l.id !== id)
              : g.lines.map((l) => (l.id === id ? { ...l, ...next } : l)),
        }))
        .filter((g) => g.lines.length > 0),
    )
  }

  async function setQty(id: string, q: number) {
    if (q < 1 || pendingId) return
    setPendingId(id)
    const prev = groups
    patchLine(id, { quantity: q })
    try {
      const res = await fetch("/api/shopping-list", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, quantity: q }),
      })
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) {
        setGroups(prev)
        toast.error(json.error || copy.cart.orderError)
      } else {
        void cart?.refresh()
        router.refresh()
      }
    } catch {
      setGroups(prev)
      toast.error(copy.cart.orderError)
    } finally {
      setPendingId(null)
    }
  }

  async function removeLine(id: string) {
    if (pendingId) return
    setPendingId(id)
    const prev = groups
    patchLine(id, null)
    try {
      const res = await fetch("/api/shopping-list", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      })
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) {
        setGroups(prev)
        toast.error(json.error || copy.cart.orderError)
      } else {
        void cart?.refresh()
        router.refresh()
      }
    } catch {
      setGroups(prev)
      toast.error(copy.cart.orderError)
    } finally {
      setPendingId(null)
    }
  }

  async function placeOrder(mode: "x402" | "pse_manual" = "x402") {
    if (submittingRef.current) return
    if (!shipping.trim()) {
      toast.error(copy.cart.needAddress)
      return
    }
    submittingRef.current = true
    setPlacing(true)

    let res: Awaited<ReturnType<typeof checkoutCart>>
    try {
      res = await checkoutCart(shipping.trim())
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "checkout_action_failed"
      console.warn("[cart] checkoutCart invocation failed:", reason)
      toast.error(copy.cart.orderError)
      submittingRef.current = false
      setPlacing(false)
      return
    }

    if (!res.ok) {
      toast.error(res.error || copy.cart.orderError)
      submittingRef.current = false
      setPlacing(false)
      return
    }

    // Order is now durably created in the database. Never show an order-creation
    // failure from this point onward; fall back cleanly to /dashboard if needed.
    const firstOrderId = res.orders?.[0]?.order_id
    const targetUrl =
      mode === "pse_manual"
        ? firstOrderId
          ? `/dashboard?pay=${firstOrderId}&method=pse`
          : "/dashboard?method=pse"
        : firstOrderId
          ? `/dashboard?pay=${firstOrderId}`
          : "/dashboard"

    try {
      // Move each freshly created (preinscribed) order to "pending" so it is
      // ready for the on-chain balance gate / x402 / PSE checkout.
      await Promise.allSettled(
        (res.orders ?? []).map((o) => authorizeOrder(o.order_id)),
      )
      toast.success(copy.cart.orderOk)
      if (mode === "x402" && firstOrderId && isMiniPay) {
        submittingRef.current = false
        setPlacing(false)
        await settle(firstOrderId)
        return
      }
      router.push(targetUrl)
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "post_checkout_handoff_failed"
      console.warn("[cart] post-checkout handoff fallback:", reason)
      router.push(targetUrl)
    }
  }

  if (empty) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed border-border/60 bg-card/40 px-6 py-20 text-center">
        <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
          {copy.cart.empty}
        </span>
        <Link
          href="/"
          className="inline-flex items-center rounded-full border border-accent bg-accent/10 px-4 py-2 text-xs text-accent transition hover:bg-accent/20"
        >
          {copy.cart.emptyCta}
        </Link>
      </div>
    )
  }

  function lineLocalUnitCopCents(l: Line): number {
    const converted = toLocalCopCents(l.unit_price_cents, l.currency || "COP")
    if (converted !== null) return converted
    return Math.round(
      productUSDM(l.unit_price_cents, l.currency || "COP", l.price_USDM) *
        COP_PER_USD *
        100,
    )
  }

  function lineLocalTotalCopCents(l: Line): number {
    return lineLocalUnitCopCents(l) * l.quantity
  }

  // Unified local COP grand total across all cart lines.
  const settlementUSDM = groups.reduce(
    (s, g) =>
      s +
      g.lines.reduce(
        (ls, l) =>
          ls +
          productUSDM(l.unit_price_cents, l.currency || "COP", l.price_USDM) *
            l.quantity,
        0,
      ),
    0,
  )
  const settlementCopCents = Math.round(settlementUSDM * COP_PER_USD * 100)

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
      {/* Items grouped by seller (single-vendor settlement) */}
      <div className="flex flex-col gap-6">
        {groups.map((g) => {
          const subCopCents = g.lines.reduce(
            (s, l) => s + lineLocalTotalCopCents(l),
            0,
          )
          return (
            <section
              key={g.shopkeeper_id}
              className="overflow-hidden rounded-xl border border-border/60 bg-card"
            >
              <header className="flex items-center justify-between gap-3 border-b border-border/50 bg-secondary/20 px-4 py-3">
                <div className="flex flex-col gap-0.5">
                  <span className="font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
                    {copy.cart.byStore}
                  </span>
                  {g.store_slug ? (
                    <Link
                      href={`/store/${g.store_slug}`}
                      className="font-serif text-lg leading-tight transition-colors hover:text-accent"
                    >
                      {g.store_name}
                    </Link>
                  ) : (
                    <span className="font-serif text-lg leading-tight">
                      {g.store_name}
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {formatCatalogPrice(subCopCents, "COP")} COP
                </span>
              </header>

              <ul className="divide-y divide-border/40">
                {g.lines.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-md bg-muted">
                      {l.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={l.image_url}
                          alt={l.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center px-1 text-center font-serif text-[10px] leading-tight text-muted-foreground">
                          {l.title}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{l.title}</p>
                      <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {formatCatalogPrice(lineLocalUnitCopCents(l), "COP")} ·{" "}
                        {copy.cart.unit}
                      </p>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setQty(l.id, l.quantity - 1)}
                        disabled={l.quantity <= 1 || pendingId === l.id}
                        className="flex h-7 w-7 items-center justify-center rounded border border-border/50 text-sm hover:bg-accent/10 disabled:opacity-40"
                        aria-label="−"
                      >
                        −
                      </button>
                      <span className="w-7 text-center font-mono text-sm tabular-nums">
                        {l.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => setQty(l.id, l.quantity + 1)}
                        disabled={pendingId === l.id}
                        className="flex h-7 w-7 items-center justify-center rounded border border-border/50 text-sm hover:bg-accent/10 disabled:opacity-40"
                        aria-label="+"
                      >
                        +
                      </button>
                    </div>

                    <div className="w-24 shrink-0 text-right font-mono text-sm tabular-nums">
                      {formatCatalogPrice(lineLocalTotalCopCents(l), "COP")}
                    </div>

                    <button
                      type="button"
                      onClick={() => removeLine(l.id)}
                      disabled={pendingId === l.id}
                      className="shrink-0 font-mono text-[10px] uppercase tracking-widest text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                    >
                      {copy.cart.remove}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>

      {/* Checkout summary */}
      <aside className="flex h-fit flex-col gap-4 rounded-xl border border-border/60 bg-card p-5 lg:sticky lg:top-20">
        <h2 className="font-serif text-xl">{copy.cart.grandTotal}</h2>
        <div className="flex flex-col gap-1 border-b border-border/40 pb-4">
          <div className="flex items-center justify-between text-sm font-semibold">
            <span className="text-muted-foreground">Total estimado (COP)</span>
            <span className="font-mono tabular-nums">
              {formatPrice(settlementCopCents, "COP")}
            </span>
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            {copy.cart.shippingLabel}
          </span>
          <textarea
            value={shipping}
            onChange={(e) => setShipping(e.target.value)}
            placeholder={copy.cart.shippingPlaceholder}
            rows={3}
            className="resize-none rounded-md border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-accent/60"
          />
        </label>

        <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">
          {copy.cart.singleVendorNote}
        </p>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void placeOrder("x402")}
            disabled={placing}
            className="inline-flex items-center justify-center rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-accent-foreground transition hover:bg-accent/90 disabled:opacity-50"
          >
            {placing
              ? copy.cart.placing
              : isMiniPay
                ? "Pagar ahora con MiniPay"
                : copy.cart.checkout}
          </button>

          <button
            type="button"
            onClick={() => void placeOrder("pse_manual")}
            disabled={placing}
            className="inline-flex items-center justify-center rounded-md border border-border/70 bg-background px-4 py-2 text-xs font-medium text-foreground transition hover:bg-muted/50 disabled:opacity-50"
          >
            Pagar con cuenta bancaria (PSE Colombia)
          </button>

          <Link
            href="/app"
            className="mt-1 text-center font-mono text-[10px] uppercase tracking-wider text-accent/90 hover:underline"
          >
            ¿Prefieres comprar con el asistente IA? →
          </Link>
        </div>
      </aside>
    </div>
  )
}
