/**
 * Pure Domain Value Object: CartQuantity
 *
 * Enforces retail & wholesale cart quantity invariants so neither UI steppers
 * nor direct API calls can store negative quantities, non-integers, or counts
 * exceeding live inventory.
 */

export const MAX_CART_LINE_QUANTITY = 100_000

export type CartQuantityMode = "strict" | "clamp"

export type CartQuantityDecision =
  | { readonly kind: "remove"; readonly quantity: 0 }
  | {
      readonly kind: "set"
      readonly quantity: number
      readonly clamped: boolean
      readonly availableStock: number
    }
  | {
      readonly kind: "rejected"
      readonly reason: "invalid_quantity" | "out_of_stock" | "exceeds_stock"
      readonly availableStock: number
    }

export function normalizeAvailableStock(stock: unknown): number {
  if (typeof stock !== "number" || !Number.isFinite(stock)) {
    return 0
  }
  return Math.max(0, Math.floor(stock))
}

export function evaluateCartQuantity(input: {
  requested: unknown
  availableStock: unknown
  mode: CartQuantityMode
}): CartQuantityDecision {
  const availableStock = normalizeAvailableStock(input.availableStock)
  const requested = input.requested

  if (
    typeof requested !== "number" ||
    !Number.isInteger(requested) ||
    requested < 0 ||
    requested > MAX_CART_LINE_QUANTITY
  ) {
    return {
      kind: "rejected",
      reason: "invalid_quantity",
      availableStock,
    }
  }

  if (requested === 0) {
    return { kind: "remove", quantity: 0 }
  }

  if (availableStock <= 0) {
    return {
      kind: "rejected",
      reason: "out_of_stock",
      availableStock: 0,
    }
  }

  if (requested > availableStock) {
    if (input.mode === "clamp") {
      return {
        kind: "set",
        quantity: availableStock,
        clamped: true,
        availableStock,
      }
    }
    return {
      kind: "rejected",
      reason: "exceeds_stock",
      availableStock,
    }
  }

  return {
    kind: "set",
    quantity: requested,
    clamped: false,
    availableStock,
  }
}

export function clampInputQuantity(requested: number, availableStock: number): number {
  const safeStock = normalizeAvailableStock(availableStock)
  if (!Number.isFinite(requested) || requested <= 0 || safeStock <= 0) {
    return 0
  }
  return Math.min(Math.floor(requested), Math.min(safeStock, MAX_CART_LINE_QUANTITY))
}
