"use client"

import * as React from "react"
import { Trash2 } from "lucide-react"
import { toast } from "sonner"
import { useCart } from "@/components/cart/cart-provider"
import { clampInputQuantity, normalizeAvailableStock } from "@/domain/value-objects/cart-quantity"
import { cn } from "@/lib/utils"

export interface CardQuantityControlProps {
  productId: string
  productTitle?: string
  storeSlug?: string | null
  stock: number
  unavailable?: boolean
  unavailableLabel?: string
  variant?: "card" | "pdp"
  className?: string
}

/**
 * Stock-safe retail (1-tap) & wholesale (direct numeric input) quantity control:
 * - Touch-safe min-h-10 (card) / min-h-11 (PDP).
 * - High-contrast clear CTA in qty===0 and distinct accent-tinted active state
 *   so in-cart products stand out immediately when scanning dense grids.
 * - Direct wholesale numeric editing selects all digits on focus, supports
 *   emptying with Backspace, shows live max-stock context, and explains clamps.
 * - Zero optimistic flicker for anonymous visitors (handled cleanly by CartProvider).
 */
export function CardQuantityControl({
  productId,
  productTitle,
  storeSlug,
  stock,
  unavailable = false,
  unavailableLabel = "Agotado",
  variant = "card",
  className,
}: CardQuantityControlProps) {
  const cart = useCart()
  const qty = cart?.getQuantity(productId) ?? 0
  const maxStock = cart
    ? cart.getAvailableStock(productId, stock)
    : normalizeAvailableStock(stock)
  const pending = cart?.isPending(productId) ?? false
  const isOut = unavailable || maxStock <= 0

  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(String(qty))
  const [pdpDraft, setPdpDraft] = React.useState("1")

  React.useEffect(() => {
    if (!editing) setDraft(String(qty))
  }, [qty, editing])

  const commitQuantity = React.useCallback(
    (target: number) => {
      if (!cart || isOut) return
      void cart.setQuantity({
        productId,
        productTitle,
        storeSlug,
        targetQuantity: target,
        maxStock,
      })
    },
    [cart, isOut, maxStock, productId, productTitle, storeSlug],
  )

  const handleDraftCommit = React.useCallback(() => {
    setEditing(false)
    const trimmed = draft.trim()
    if (!trimmed) {
      setDraft(String(qty))
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 0) {
      setDraft(String(qty))
      return
    }
    const clamped = clampInputQuantity(parsed, maxStock)
    if (parsed > maxStock) {
      toast.info(`Ajustado al máximo disponible: ${maxStock} ${maxStock === 1 ? "unidad" : "unidades"}.`)
    }
    setDraft(String(clamped))
    if (clamped !== qty) {
      commitQuantity(clamped)
    }
  }, [commitQuantity, draft, maxStock, qty])

  const stopLinkCapture = (e: React.SyntheticEvent) => {
    e.stopPropagation()
  }

  if (isOut) {
    return (
      <div
        onClick={stopLinkCapture}
        onPointerDown={stopLinkCapture}
        className={cn("relative z-20", className)}
      >
        <button
          type="button"
          disabled
          className={cn(
            "inline-flex w-full cursor-not-allowed items-center justify-center rounded-lg bg-secondary/30 font-sans font-medium text-muted-foreground",
            variant === "pdp" ? "min-h-11 px-4 text-sm" : "min-h-10 px-3 text-xs",
          )}
        >
          {unavailableLabel}
        </button>
      </div>
    )
  }

  // PDP variant when qty === 0: bulk pre-selector (Backspace-safe!) + primary CTA.
  if (variant === "pdp" && qty === 0) {
    const parsedPdp = Number.parseInt(pdpDraft, 10)
    const effectivePdpQty = Number.isFinite(parsedPdp) && parsedPdp >= 1
      ? Math.min(parsedPdp, maxStock)
      : 1

    return (
      <div
        onClick={stopLinkCapture}
        onPointerDown={stopLinkCapture}
        className={cn("relative z-20 flex flex-col gap-2", className)}
      >
        <div className="flex items-stretch gap-2.5">
          <div
            className="inline-flex min-h-11 shrink-0 items-center rounded-xl bg-secondary/70 ring-1 ring-white/10"
            aria-label="Selector de cantidad"
          >
            <button
              type="button"
              onClick={() => setPdpDraft(String(Math.max(1, effectivePdpQty - 1)))}
              disabled={effectivePdpQty <= 1 || pending}
              aria-label="Disminuir cantidad"
              className="inline-flex h-11 w-10 items-center justify-center text-base text-foreground transition-opacity hover:opacity-80 disabled:opacity-30"
            >
              −
            </button>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              aria-label="Cantidad a agregar"
              value={pdpDraft}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setPdpDraft(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
              onBlur={() => {
                const raw = Number.parseInt(pdpDraft, 10)
                if (!Number.isFinite(raw) || raw < 1) {
                  setPdpDraft("1")
                } else if (raw > maxStock) {
                  setPdpDraft(String(maxStock))
                  toast.info(`Máximo disponible: ${maxStock} ${maxStock === 1 ? "unidad" : "unidades"}.`)
                } else {
                  setPdpDraft(String(raw))
                }
              }}
              className="w-12 bg-transparent text-center font-sans text-sm font-semibold tabular-nums text-foreground focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setPdpDraft(String(Math.min(maxStock, effectivePdpQty + 1)))}
              disabled={effectivePdpQty >= maxStock || pending}
              aria-label="Aumentar cantidad"
              className="inline-flex h-11 w-10 items-center justify-center text-base text-foreground transition-opacity hover:opacity-80 disabled:opacity-30"
            >
              +
            </button>
          </div>

          <button
            type="button"
            disabled={pending}
            onClick={() => commitQuantity(effectivePdpQty)}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-accent px-5 font-sans text-sm font-semibold text-accent-foreground transition-colors hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {pending ? "Agregando…" : "Agregar al carrito"}
          </button>
        </div>

        <p className="text-[11px] tabular-nums text-muted-foreground">
          Hasta {maxStock} {maxStock === 1 ? "unidad disponible" : "unidades disponibles"}
        </p>
      </div>
    )
  }

  // Card variant when qty === 0: crisp, unmistakable action button (touch-safe 40px).
  if (qty === 0) {
    return (
      <div
        onClick={stopLinkCapture}
        onPointerDown={stopLinkCapture}
        className={cn("relative z-20", className)}
      >
        <button
          type="button"
          disabled={pending}
          aria-busy={pending}
          aria-label={productTitle ? `Agregar ${productTitle} al carrito` : "Agregar al carrito"}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            commitQuantity(1)
          }}
          className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-foreground px-3 font-sans text-xs font-semibold text-background transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
        >
          <span aria-hidden className="text-sm leading-none">+</span>
          <span>{pending ? "…" : "Agregar"}</span>
        </button>
      </div>
    )
  }

  // Active in-cart stepper (distinct accent tint + direct wholesale numeric edit + live stock cap).
  const atMax = qty >= maxStock

  return (
    <div
      onClick={stopLinkCapture}
      onPointerDown={stopLinkCapture}
      className={cn("relative z-20 flex flex-col gap-1", className)}
    >
      <div
        className={cn(
          "flex w-full items-center justify-between overflow-hidden rounded-lg bg-accent/15 text-foreground ring-1 ring-accent/55",
          variant === "pdp" ? "min-h-11" : "min-h-10",
        )}
        role="group"
        aria-label={`Cantidad en carrito${productTitle ? ` para ${productTitle}` : ""}`}
      >
        <button
          type="button"
          disabled={pending}
          aria-label={qty === 1 ? "Quitar del carrito" : "Disminuir cantidad"}
          onClick={(e) => {
            e.preventDefault()
            commitQuantity(qty - 1)
          }}
          className={cn(
            "inline-flex shrink-0 items-center justify-center text-foreground transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-40",
            variant === "pdp" ? "h-11 w-11 text-base" : "h-10 w-10 text-sm",
          )}
        >
          {qty === 1 ? <Trash2 aria-hidden className="h-3.5 w-3.5" /> : "−"}
        </button>

        {editing ? (
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoFocus
            aria-label={`Editar cantidad, máximo ${maxStock}`}
            value={draft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
            onBlur={handleDraftCommit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur()
              } else if (e.key === "Escape") {
                setDraft(String(qty))
                setEditing(false)
              }
            }}
            className={cn(
              "min-w-0 flex-1 rounded bg-background/85 text-center font-sans font-semibold tabular-nums text-foreground focus:outline-none",
              variant === "pdp" ? "mx-1 h-8 text-sm" : "mx-0.5 h-7 text-xs",
            )}
          />
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault()
              setDraft(String(qty))
              setEditing(true)
            }}
            title={`Toca para escribir cantidad (máx. ${maxStock})`}
            aria-label={`${qty} en carrito, máximo ${maxStock}. Toca para escribir cantidad`}
            className={cn(
              "mx-0.5 flex min-w-0 flex-1 items-center justify-center rounded bg-background/45 font-sans font-semibold tabular-nums text-foreground transition-colors hover:bg-background/75",
              variant === "pdp" ? "h-8 text-sm" : "h-7 text-xs",
            )}
          >
            {pending ? "…" : qty}
          </button>
        )}

        <button
          type="button"
          disabled={pending || atMax}
          aria-label="Aumentar cantidad"
          title={atMax ? `Máximo disponible: ${maxStock}` : "Agregar una unidad más"}
          onClick={(e) => {
            e.preventDefault()
            commitQuantity(qty + 1)
          }}
          className={cn(
            "inline-flex shrink-0 items-center justify-center text-foreground transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-30",
            variant === "pdp" ? "h-11 w-11 text-base" : "h-10 w-10 text-sm",
          )}
        >
          +
        </button>
      </div>

      {(editing || atMax) && (
        <p className="text-center text-[10px] tabular-nums text-muted-foreground">
          {atMax ? `Máx. ${maxStock} disp.` : `Disp: ${maxStock}`}
        </p>
      )}
    </div>
  )
}
