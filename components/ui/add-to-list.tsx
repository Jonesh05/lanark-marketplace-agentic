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
import { DeferredAuthModal } from "@/components/auth/wallet-sign-in"

export interface AddToListButtonProps {
  productId: string
  productTitle?: string
  storeSlug?: string | null
  className?: string
}

export default function AddToListButton({
  productId,
  productTitle,
  storeSlug,
  className,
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
        console.error("Add to list failed", json)
        toast.error(json.error ?? copy.addToList.addFailed)
      } else {
        toast.success("Producto agregado a tu carrito ✓")
        // Refresh the server-rendered header badge + cart so the count is in
        // sync with what was just added (Next Router Cache otherwise lags).
        router.refresh()
      }
    } catch (err) {
      dispatchOptimisticCartDelta(-1)
      console.error(err)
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
          "inline-flex items-center justify-center rounded border border-accent/40 bg-accent/10 px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-widest text-accent transition-colors hover:bg-accent/20 disabled:opacity-50 " +
          (className ?? "")
        }
        aria-label={copy.addToList.ariaLabel}
        type="button"
      >
        {loading ? "Agregando..." : "Agregar"}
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

export function NegotiateButton({
  productId,
  productTitle,
  storeSlug,
  className,
}: NegotiateButtonProps) {
  const [checking, setChecking] = useState(false)
  const router = useRouter()

  async function handleNegotiate(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation()
    if (checking) return
    setChecking(true)
    try {
      const res = await fetch("/api/shopping-list", {
        method: "GET",
      })
      if (res.status === 401) {
        const intent: PendingCartIntent = {
          action: "negotiate",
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
      router.push(`/marketplace/${productId}?negotiate=1`)
    } catch {
      router.push(`/marketplace/${productId}?negotiate=1`)
    } finally {
      setChecking(false)
    }
  }

  return (
    <button
      onClick={handleNegotiate}
      disabled={checking}
      className={
        "inline-flex items-center justify-center rounded border border-border/50 bg-card/30 px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-foreground/90 transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-50 " +
        (className ?? "")
      }
      aria-label={`Negociar ${productTitle ?? "producto"}`}
      type="button"
    >
      {checking ? "..." : "Negociar"}
    </button>
  )
}
