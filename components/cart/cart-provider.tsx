"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { toast } from "sonner"
import {
  OPEN_AUTH_MODAL_EVENT,
  dispatchOptimisticCartDelta,
  saveCartIntent,
  type PendingCartIntent,
} from "@/hooks/use-cart-intent"
import {
  evaluateCartQuantity,
  normalizeAvailableStock,
} from "@/domain/value-objects/cart-quantity"
import { DeferredAuthModal } from "@/components/auth/deferred-auth-modal"

export interface CartEntry {
  itemId: string
  productId: string
  quantity: number
  availableStock: number | null
}

interface ShoppingListApiItem {
  id: string
  product_id: string
  quantity: number
  products?: {
    stock?: number | null
    active?: boolean | null
  } | null
}

export interface SetCartQuantityParams {
  productId: string
  productTitle?: string
  storeSlug?: string | null
  targetQuantity: number
  maxStock: number
}

interface CartContextValue {
  ready: boolean
  authenticated: boolean
  totalCount: number
  getQuantity: (productId: string) => number
  getAvailableStock: (productId: string, fallbackStock: number) => number
  isPending: (productId: string) => boolean
  setQuantity: (params: SetCartQuantityParams) => Promise<void>
  refresh: () => Promise<void>
}

const CartContext = React.createContext<CartContextValue | null>(null)

export function useCart(): CartContextValue | null {
  return React.useContext(CartContext)
}

/**
 * Loads the signed-in buyer's open cart once and shares live per-product
 * quantities across every product card, store grid, and PDP stepper without
 * per-card fetches or duplicate auth modals.
 */
export function CartProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = React.useState<Map<string, CartEntry>>(() => new Map())
  const [knownStocks, setKnownStocks] = React.useState<Map<string, number>>(() => new Map())
  const [pendingIds, setPendingIds] = React.useState<Set<string>>(() => new Set())
  const [authenticated, setAuthenticated] = React.useState(false)
  const [ready, setReady] = React.useState(false)
  const pathname = usePathname()
  const entriesRef = React.useRef(entries)
  entriesRef.current = entries
  const pendingRef = React.useRef<Set<string>>(new Set())

  const loadCart = React.useCallback(async () => {
    try {
      const res = await fetch("/api/shopping-list", { cache: "no-store" })
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean
        authenticated?: boolean
        items?: ShoppingListApiItem[]
      } | null
      if (!json?.ok) return

      setAuthenticated(Boolean(json.authenticated))
      const nextMap = new Map<string, CartEntry>()
      const nextStocks = new Map<string, number>()
      let count = 0

      for (const row of json.items ?? []) {
        if (!row?.product_id || !row?.id) continue
        const qty = Math.max(0, Math.floor(Number(row.quantity) || 0))
        if (qty <= 0) continue
        const stock =
          typeof row.products?.stock === "number"
            ? normalizeAvailableStock(row.products.stock)
            : null
        nextMap.set(row.product_id, {
          itemId: row.id,
          productId: row.product_id,
          quantity: qty,
          availableStock: stock,
        })
        if (stock !== null) {
          nextStocks.set(row.product_id, stock)
        }
        count += qty
      }

      setEntries(nextMap)
      if (nextStocks.size > 0) {
        setKnownStocks((prev) => {
          const merged = new Map(prev)
          for (const [k, v] of nextStocks) merged.set(k, v)
          return merged
        })
      }
      dispatchOptimisticCartDelta(0, count)
    } catch {
      // Keep UI usable if cart hydration is temporarily unavailable.
    } finally {
      setReady(true)
    }
  }, [])

  React.useEffect(() => {
    void loadCart()
  }, [loadCart])

  const totalCount = React.useMemo(() => {
    let sum = 0
    for (const entry of entries.values()) sum += entry.quantity
    return sum
  }, [entries])

  const getQuantity = React.useCallback(
    (productId: string): number => entries.get(productId)?.quantity ?? 0,
    [entries],
  )

  const getAvailableStock = React.useCallback(
    (productId: string, fallbackStock: number): number => {
      const known = knownStocks.get(productId)
      return known !== undefined ? known : normalizeAvailableStock(fallbackStock)
    },
    [knownStocks],
  )

  const isPending = React.useCallback(
    (productId: string): boolean => pendingIds.has(productId),
    [pendingIds],
  )

  const setQuantity = React.useCallback(
    async ({
      productId,
      productTitle,
      storeSlug,
      targetQuantity,
      maxStock,
    }: SetCartQuantityParams) => {
      if (pendingRef.current.has(productId)) return

      // Short-circuit unauthenticated visitors BEFORE mutating optimistic UI
      // so the button never flickers to "1" and rolls back on 401.
      if (ready && !authenticated && targetQuantity > 0) {
        const intent: PendingCartIntent = {
          action: "add_to_cart",
          productId,
          productTitle,
          quantity: Math.max(1, targetQuantity),
          storeSlug: storeSlug ?? null,
          timestamp: Date.now(),
        }
        saveCartIntent(intent)
        window.dispatchEvent(
          new CustomEvent<PendingCartIntent>(OPEN_AUTH_MODAL_EVENT, {
            detail: intent,
          }),
        )
        return
      }

      const current = entriesRef.current.get(productId)
      const prevQty = current?.quantity ?? 0
      const stockLimit = getAvailableStock(productId, maxStock)

      const decision = evaluateCartQuantity({
        requested: targetQuantity,
        availableStock: stockLimit,
        mode: "strict",
      })

      if (decision.kind === "rejected") {
        if (decision.reason === "out_of_stock") {
          toast.error("Este producto está agotado.")
        } else if (decision.reason === "exceeds_stock") {
          toast.error(
            `Máximo ${decision.availableStock} ${decision.availableStock === 1 ? "unidad disponible" : "unidades disponibles"}.`,
          )
        }
        return
      }

      const nextQty = decision.quantity
      if (nextQty === prevQty) return

      pendingRef.current.add(productId)
      setPendingIds((prev) => {
        const next = new Set(prev)
        next.add(productId)
        return next
      })

      const delta = nextQty - prevQty
      dispatchOptimisticCartDelta(delta)

      // Optimistic local state
      setEntries((prev) => {
        const next = new Map(prev)
        if (nextQty === 0) {
          next.delete(productId)
        } else {
          next.set(productId, {
            itemId: current?.itemId ?? `optimistic-${productId}`,
            productId,
            quantity: nextQty,
            availableStock: stockLimit,
          })
        }
        return next
      })

      const rollback = () => {
        dispatchOptimisticCartDelta(-delta)
        setEntries((prev) => {
          const next = new Map(prev)
          if (current) next.set(productId, current)
          else next.delete(productId)
          return next
        })
      }

      try {
        let res: Response
        if (nextQty === 0) {
          if (!current?.itemId || current.itemId.startsWith("optimistic-")) {
            await loadCart()
            return
          }
          res = await fetch("/api/shopping-list", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: current.itemId }),
          })
        } else if (!current?.itemId || current.itemId.startsWith("optimistic-")) {
          res = await fetch("/api/shopping-list", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ product_id: productId, quantity: nextQty }),
          })
        } else {
          res = await fetch("/api/shopping-list", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: current.itemId, quantity: nextQty }),
          })
        }

        if (res.status === 401) {
          rollback()
          const intent: PendingCartIntent = {
            action: "add_to_cart",
            productId,
            productTitle,
            quantity: Math.max(1, nextQty),
            storeSlug: storeSlug ?? null,
            timestamp: Date.now(),
          }
          saveCartIntent(intent)
          window.dispatchEvent(
            new CustomEvent<PendingCartIntent>(OPEN_AUTH_MODAL_EVENT, {
              detail: intent,
            }),
          )
          return
        }

        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          error?: string
          code?: string
          availableStock?: number
          item?: { id?: string; quantity?: number }
        }

        if (!res.ok || !json.ok) {
          rollback()
          if (typeof json.availableStock === "number") {
            const liveStock = normalizeAvailableStock(json.availableStock)
            setKnownStocks((prev) => {
              const next = new Map(prev)
              next.set(productId, liveStock)
              return next
            })
          }
          toast.error(json.error ?? "No pudimos actualizar tu carrito.")
          return
        }

        if (typeof json.availableStock === "number") {
          const liveStock = normalizeAvailableStock(json.availableStock)
          setKnownStocks((prev) => {
            const next = new Map(prev)
            next.set(productId, liveStock)
            return next
          })
        }

        if (nextQty > 0 && json.item?.id) {
          const serverQty =
            typeof json.item.quantity === "number" ? json.item.quantity : nextQty
          const qtyDiff = serverQty - nextQty
          if (qtyDiff !== 0) dispatchOptimisticCartDelta(qtyDiff)

          setEntries((prev) => {
            const next = new Map(prev)
            next.set(productId, {
              itemId: json.item!.id!,
              productId,
              quantity: serverQty,
              availableStock:
                typeof json.availableStock === "number"
                  ? normalizeAvailableStock(json.availableStock)
                  : stockLimit,
            })
            return next
          })
        }
      } catch {
        rollback()
        toast.error("Error de red al actualizar tu carrito.")
      } finally {
        pendingRef.current.delete(productId)
        setPendingIds((prev) => {
          const next = new Set(prev)
          next.delete(productId)
          return next
        })
      }
    },
    [authenticated, getAvailableStock, loadCart, ready],
  )

  return (
    <CartContext.Provider
      value={{
        ready,
        authenticated,
        totalCount,
        getQuantity,
        getAvailableStock,
        isPending,
        setQuantity,
        refresh: loadCart,
      }}
    >
      {children}
      {!pathname?.startsWith("/app") && <DeferredAuthModal />}
    </CartContext.Provider>
  )
}
