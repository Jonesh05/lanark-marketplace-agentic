/**
 * Pure Domain Value Object: PromotionalPricing
 *
 * Shopkeeper-controlled promotional markdown math & Ley 1480/2011 (SIC Colombia)
 * consumer-protection invariants:
 * - Effective sale price is always stored in `products.price_cents` so cart,
 *   checkout, PSE, and Celo escrow never diverge.
 * - `compare_at_price_cents` stores the original anchor price.
 * - Discounted COP prices floor down to $50 COP steps (pro-consumer rounding).
 * - Display percentage uses Math.floor so badges never overstate savings.
 */

export const COP_STEP_CENTS = 5_000 // $50 COP
export const MIN_EFFECTIVE_PRICE_CENTS = 5_000 // $50 COP
export const MAX_CATALOG_PRICE_CENTS = 2_000_000_000 // $20,000,000 COP
export const MIN_DISPLAY_DISCOUNT_PCT = 5
export const MAX_SHOPKEEPER_DISCOUNT_PCT = 70
export const MAX_CLEARANCE_DISCOUNT_PCT = 90
export const MAX_PROMO_DURATION_DAYS = 30

export interface ComputePromotionalPriceInput {
  /** Regular/anchor price in integer cents (e.g. $30,000 COP = 3_000_000). */
  basePriceCents: number
  /** Percentage discount 0..70 (or 0 to remove promotion). */
  discountPercent: number
  currency?: string
}

export interface ComputedPromotionalPrice {
  readonly priceCents: number
  readonly compareAtPriceCents: number | null
  readonly discountPercentage: number | null
}

/**
 * Floors a COP cent amount down to the nearest $50 COP step (5,000 cents)
 * while enforcing the $50 COP platform floor.
 */
export function floorCopCentsToStep(cents: number): number {
  if (!Number.isFinite(cents) || cents <= MIN_EFFECTIVE_PRICE_CENTS) {
    return MIN_EFFECTIVE_PRICE_CENTS
  }
  const floored = Math.floor(cents / COP_STEP_CENTS) * COP_STEP_CENTS
  return Math.max(MIN_EFFECTIVE_PRICE_CENTS, floored)
}

/**
 * Computes authoritative effective price and compare-at anchor from a merchant's
 * normal price and chosen percentage markdown.
 */
export function computePromotionalPrice(
  input: ComputePromotionalPriceInput,
): ComputedPromotionalPrice {
  const base = Math.round(input.basePriceCents)
  const isCop = (input.currency ?? "COP").toUpperCase() === "COP"
  const minCents = isCop ? MIN_EFFECTIVE_PRICE_CENTS : 1
  if (!Number.isSafeInteger(base) || base < minCents || base > MAX_CATALOG_PRICE_CENTS) {
    throw new Error(
      isCop
        ? "El precio normal está fuera del rango permitido ($50 a $20.000.000 COP)."
        : "El precio normal debe ser mayor que cero.",
    )
  }

  const pct = input.discountPercent
  if (!Number.isFinite(pct) || pct < 0 || pct > MAX_CLEARANCE_DISCOUNT_PCT) {
    throw new Error("El porcentaje de descuento debe estar entre 0% y 90%.")
  }

  if (pct === 0) {
    return {
      priceCents: base,
      compareAtPriceCents: null,
      discountPercentage: null,
    }
  }

  if (pct < MIN_DISPLAY_DISCOUNT_PCT || pct > MAX_SHOPKEEPER_DISCOUNT_PCT) {
    throw new Error(
      `El porcentaje de descuento debe estar entre ${MIN_DISPLAY_DISCOUNT_PCT}% y ${MAX_SHOPKEEPER_DISCOUNT_PCT}%.`,
    )
  }

  const rawEffective = Math.floor((base * (100 - pct)) / 100)
  const effectiveCents = isCop
    ? floorCopCentsToStep(rawEffective)
    : Math.max(1, rawEffective)

  if (effectiveCents >= base) {
    return {
      priceCents: base,
      compareAtPriceCents: null,
      discountPercentage: null,
    }
  }

  const derivedPct = Math.floor(((base - effectiveCents) * 100) / base)
  if (derivedPct < MIN_DISPLAY_DISCOUNT_PCT) {
    return {
      priceCents: base,
      compareAtPriceCents: null,
      discountPercentage: null,
    }
  }

  return {
    priceCents: effectiveCents,
    compareAtPriceCents: base,
    discountPercentage: derivedPct,
  }
}

export interface ProductDiscountDisplay {
  readonly hasDiscount: boolean
  readonly discountPct: number
  readonly compareAtPriceCents: number | null
}

/**
 * Pure read-time evaluator for product tiles & PDPs.
 * Never displays fabricated or expired discounts: requires an authoritative
 * compare_at_price_cents strictly greater than price_cents and an active window.
 */
export function resolveProductDiscountDisplay(input: {
  priceCents: number | null | undefined
  compareAtPriceCents?: number | null
  promoEndsAt?: string | null
  now?: Date
}): ProductDiscountDisplay {
  const price = input.priceCents
  const compareAt = input.compareAtPriceCents

  if (
    typeof price !== "number" ||
    !Number.isFinite(price) ||
    price <= 0 ||
    typeof compareAt !== "number" ||
    !Number.isFinite(compareAt) ||
    compareAt <= price
  ) {
    return { hasDiscount: false, discountPct: 0, compareAtPriceCents: null }
  }

  if (input.promoEndsAt) {
    const endsMs = Date.parse(input.promoEndsAt)
    const nowMs = (input.now ?? new Date()).getTime()
    if (Number.isFinite(endsMs) && endsMs <= nowMs) {
      return { hasDiscount: false, discountPct: 0, compareAtPriceCents: null }
    }
  }

  const pct = Math.floor(((compareAt - price) * 100) / compareAt)
  if (pct < MIN_DISPLAY_DISCOUNT_PCT || pct > MAX_CLEARANCE_DISCOUNT_PCT) {
    return { hasDiscount: false, discountPct: 0, compareAtPriceCents: null }
  }

  return {
    hasDiscount: true,
    discountPct: pct,
    compareAtPriceCents: compareAt,
  }
}

export interface EffectiveProductPricing {
  readonly priceCents: number
  readonly compareAtPriceCents: number | null
  readonly discountPercentage: number | null
  readonly priceUSDM: number | string | null
  readonly isExpiredPromo: boolean
}

/**
 * Resolves the authoritative price to charge in cart/checkout/x402 at read time.
 * If `promoEndsAt` has expired and `compareAtPriceCents > priceCents`, reverts
 * `priceCents` to `compareAtPriceCents` and clears `priceUSDM` so callers derive
 * USDm wei from the reverted regular price instead of a stale discounted column.
 */
export function resolveEffectiveProductPricing(input: {
  priceCents: number
  compareAtPriceCents?: number | null
  discountPercentage?: number | null
  promoEndsAt?: string | null
  priceUSDM?: number | string | null
  now?: Date
}): EffectiveProductPricing {
  const { priceCents, compareAtPriceCents, discountPercentage, promoEndsAt, priceUSDM } = input
  const hasAnchor =
    typeof compareAtPriceCents === "number" &&
    Number.isFinite(compareAtPriceCents) &&
    compareAtPriceCents > priceCents

  if (promoEndsAt && hasAnchor) {
    const endsMs = Date.parse(promoEndsAt)
    const nowMs = (input.now ?? new Date()).getTime()
    if (Number.isFinite(endsMs) && endsMs <= nowMs) {
      return {
        priceCents: compareAtPriceCents,
        compareAtPriceCents: null,
        discountPercentage: null,
        priceUSDM: null,
        isExpiredPromo: true,
      }
    }
  }

  return {
    priceCents,
    compareAtPriceCents: hasAnchor ? compareAtPriceCents : null,
    discountPercentage: discountPercentage ?? null,
    priceUSDM: priceUSDM ?? null,
    isExpiredPromo: false,
  }
}
