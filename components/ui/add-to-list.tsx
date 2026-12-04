"use client"

import React, { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import copy from "@/lib/copy/en"
import {
  OPEN_AUTH_MODAL_EVENT,
  dispatchOptimisticCartDelta,
  saveCartIntent,
  type PendingCartIntent,
} from "@/hooks/use-cart-intent"
import { DeferredAuthModal } from "@/components/auth/deferred-auth-modal"

export interface AddToListButtonProps {
  productId: string
  productTitle?: string
  storeSlug?: string | null
  className?: string
  label?: string
}

export default function AddToListButton({
  productId,
  productTitle,
  storeSlug,
  className,
  label = "Agregar",
}: AddToListButtonProps) {
  const [loading, setLoading] = useState(false)
  const router = useRouter()

  async function handleAdd(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation()
    if (loading) return
    setLoading(true)

    // 0ms optimistic cart badge increment
    dispatchOptimisticCartDelta(1)

    try {
      const res = await fetch("/api/shopping-list", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ product_id: productId, quantity: 1 }),
      })

      if (res.status === 401) {
        dispatchOptimisticCartDelta(-1)
        const intent: PendingCartIntent = {
          action: "add_to_cart",
          productId,
          productTitle,
          quantity: 1,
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
      }

      if (!res.ok || !json.ok) {
        dispatchOptimisticCartDelta(-1)
        toast.error(json.error ?? copy.addToList.addFailed)
      } else {
        toast.success("Producto agregado a tu carrito", {
          action: { label: "Ver carrito", onClick: () => router.push("/cart") },
        })
        // Refresh the server-rendered header badge + cart so the count is in
        // sync with what was just added (Next Router Cache otherwise lags).
        router.refresh()
      }
    } catch {
      dispatchOptimisticCartDelta(-1)
      toast.error(copy.addToList.networkError)
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <button
        onClick={handleAdd}
        disabled={loading}
        className={
          "inline-flex min-h-11 items-center justify-center rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 font-sans text-sm font-medium text-accent transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 " +
          (className ?? "")
        }
        aria-label={productTitle ? `Agregar ${productTitle} al carrito` : copy.addToList.ariaLabel}
        aria-busy={loading}
        type="button"
      >
        {loading ? "Agregando…" : label}
      </button>
      <DeferredAuthModal />
    </>
  )
}

export interface NegotiateButtonProps {
  productId: string
  productTitle?: string
  storeSlug?: string | null
  className?: string
}

/** @deprecated Buyer negotiations are disabled; keep imports compatible. */
export function NegotiateButton(_props: NegotiateButtonProps) {
  return null
}
