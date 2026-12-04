import { formatPrice } from "@/lib/format"
import { COP_PER_USD } from "@/lib/pricing"

export const LOCAL_DISPLAY_CURRENCY = "COP" as const

/** Matches the listing currencies and integer-cents contract accepted by cart writes. */
export function hasCatalogPrice(cents: number, currency: string): boolean {
  return Number.isSafeInteger(cents) && cents > 0 && (currency === "COP" || currency === "USD")
}

/**
 * Convert any supported catalog listing price (COP or USD cents) into integer
 * local Colombian peso cents (COP × 100) so shopper-facing catalog cards,
 * favorites, product detail, and cart never mix USD and COP side-by-side.
 */
export function toLocalCopCents(
  cents: number,
  currency: string,
  priceCop?: number | null,
): number | null {
  if (!hasCatalogPrice(cents, currency)) return null
  if (currency === "COP") return cents
  if (typeof priceCop === "number" && Number.isFinite(priceCop) && priceCop > 0) {
    return Math.round(priceCop) * 100
  }
  const majorUsd = cents / 100
  const majorCop = Math.round(majorUsd * COP_PER_USD)
  return majorCop > 0 ? majorCop * 100 : null
}

/** Preserve centavos when present; whole-peso listings retain the existing format. */
export function formatCatalogPrice(cents: number, currency: string): string {
  if (!hasCatalogPrice(cents, currency)) return "Precio no disponible"
  if (currency === "COP" && cents % 100 !== 0) {
    return new Intl.NumberFormat("es-CO", {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(cents / 100)
  }
  return formatPrice(cents, currency)
}

/** Format any catalog listing price in local Colombian currency (COP). */
export function formatLocalCatalogPrice(
  cents: number,
  currency: string,
  priceCop?: number | null,
): string {
  const copCents = toLocalCopCents(cents, currency, priceCop)
  if (copCents === null) return "Precio no disponible"
  return formatCatalogPrice(copCents, LOCAL_DISPLAY_CURRENCY)
}
