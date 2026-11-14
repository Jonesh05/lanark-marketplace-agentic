"use client"

import { useCallback, useEffect, useState } from "react"

export const CART_INTENT_STORAGE_KEY = "lanark_pending_cart_intent"
export const OPEN_AUTH_MODAL_EVENT = "lanark:open-auth-modal"
export const CART_UPDATED_EVENT = "lanark:cart-updated"

const INTENT_MAX_AGE_MS = 30 * 60 * 1000 // 30 minutes

export interface PendingCartIntent {
  action: "add_to_cart" | "negotiate"
  productId: string
  productTitle?: string
  quantity: number
  storeSlug?: string | null
  timestamp: number
}

export interface CartUpdatedDetail {
  delta: number
  totalCount?: number
}

function isValidIntent(value: unknown): value is PendingCartIntent {
  if (!value || typeof value !== "object") return false
  const record = value as Record<string, unknown>
  if (record.action !== "add_to_cart" && record.action !== "negotiate") {
    return false
  }
  if (typeof record.productId !== "string" || record.productId.trim() === "") {
    return false
  }
  if (
    typeof record.quantity !== "number" ||
    !Number.isFinite(record.quantity) ||
    record.quantity < 1
  ) {
    return false
  }
  if (
    typeof record.timestamp !== "number" ||
    !Number.isFinite(record.timestamp)
  ) {
    return false
  }
  return true
}

export function saveCartIntent(intent: PendingCartIntent): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.setItem(
      CART_INTENT_STORAGE_KEY,
      JSON.stringify(intent),
    )
  } catch (err) {
    console.warn("[cart-intent] Could not persist cart intent:", err)
  }
}

export function peekCartIntent(): PendingCartIntent | null {
  if (typeof window === "undefined") return null
  try {
    const raw = window.sessionStorage.getItem(CART_INTENT_STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isValidIntent(parsed)) {
      window.sessionStorage.removeItem(CART_INTENT_STORAGE_KEY)
      return null
    }
    if (Date.now() - parsed.timestamp > INTENT_MAX_AGE_MS) {
      window.sessionStorage.removeItem(CART_INTENT_STORAGE_KEY)
      return null
    }
    return parsed
  } catch (err) {
    console.warn("[cart-intent] Could not read cart intent:", err)
    return null
  }
}

export function clearCartIntent(): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.removeItem(CART_INTENT_STORAGE_KEY)
  } catch (err) {
    console.warn("[cart-intent] Could not clear cart intent:", err)
  }
}

export function consumeCartIntent(): PendingCartIntent | null {
  const intent = peekCartIntent()
  if (intent) {
    clearCartIntent()
  }
  return intent
}

export function dispatchOptimisticCartDelta(
  delta: number,
  totalCount?: number,
): void {
  if (typeof window === "undefined") return
  const detail: CartUpdatedDetail =
    typeof totalCount === "number" ? { delta, totalCount } : { delta }
  window.dispatchEvent(
    new CustomEvent<CartUpdatedDetail>(CART_UPDATED_EVENT, { detail }),
  )
}

export function openDeferredAuthModal(intent: PendingCartIntent): void {
  saveCartIntent(intent)
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent<PendingCartIntent>(OPEN_AUTH_MODAL_EVENT, {
      detail: intent,
    }),
  )
}

export function useCartIntent() {
  const [pendingIntent, setPendingIntent] = useState<PendingCartIntent | null>(
    null,
  )

  useEffect(() => {
    setPendingIntent(peekCartIntent())

    const handleOpenModal = (event: Event) => {
      const custom = event as CustomEvent<PendingCartIntent | undefined>
      const next = custom.detail ?? peekCartIntent()
      if (next) {
        setPendingIntent(next)
      }
    }

    window.addEventListener(OPEN_AUTH_MODAL_EVENT, handleOpenModal)
    return () => {
      window.removeEventListener(OPEN_AUTH_MODAL_EVENT, handleOpenModal)
    }
  }, [])

  const save = useCallback((intent: PendingCartIntent) => {
    saveCartIntent(intent)
    setPendingIntent(intent)
  }, [])

  const consume = useCallback((): PendingCartIntent | null => {
    const intent = consumeCartIntent()
    setPendingIntent(null)
    return intent
  }, [])

  const clear = useCallback(() => {
    clearCartIntent()
    setPendingIntent(null)
  }, [])

  const openAuthModal = useCallback((intent: PendingCartIntent) => {
    openDeferredAuthModal(intent)
    setPendingIntent(intent)
  }, [])

  return {
    pendingIntent,
    saveCartIntent: save,
    consumeCartIntent: consume,
    peekCartIntent,
    clearCartIntent: clear,
    dispatchOptimisticCartDelta,
    openAuthModal,
  }
}
