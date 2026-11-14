// Single source of truth for listing price math.
//
// Storage convention: `products.price_cents` holds MAJOR units × 100 in the
// listing's native currency (e.g. 1_200_000 = 12,000.00 COP, 999 = $9.99 USD).
// USDM is the on-chain settlement token; user-facing amounts display as USDm.
// COP is converted by COP_PER_USD.
//
// These helpers exist because the agent once returned raw `price_cents` to the
// model, which read 1_200_000 as "1,200,000 COP" — a 100x error. Always derive
// human/USDM amounts here instead of formatting cents ad hoc.

import { USDMToWei } from "./celo"

// Operational COP↔USD rate. Single source of truth; override per environment
// with NEXT_PUBLIC_COP_PER_USD so the peso (COPm) layer can be retuned without
// a code change. Falls back to 4000 when unset or invalid.
export const COP_PER_USD = (() => {
  const raw = Number(process.env.NEXT_PUBLIC_COP_PER_USD)
  return Number.isFinite(raw) && raw > 0 ? raw : 4000
})()

/** Major-unit amount in the listing currency (price_cents / 100). */
export function priceMajor(priceCents: number): number {
  return (Number(priceCents) || 0) / 100
}

/**
 * USDM value of a listing. Prefers an explicit `price_USDM`; otherwise derives
 * it from the native price (USD ≈ 1:1, COP ÷ COP_PER_USD).
 */
export function productUSDM(
  priceCents: number,
  currency: string,
  priceUSDM?: number | string | null,
): number {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    // Validate decimal format without using Number(), which silently truncates
    // large strings (>2^53) and can mislead downstream wei conversion.
    if (/^\d+(\.\d+)?$/.test(raw) && raw !== "0" && !raw.startsWith("0.0")) {
      return parseFloat(raw)
    }
    if (/^0\.0\d+/.test(raw)) {
      return parseFloat(raw)
    }
  }
  const major = priceMajor(priceCents)
  const rate = currency === "COP" ? COP_PER_USD : 1
  return major / rate
}

export const productCusd = productUSDM

/** Display-ready label, e.g. "12,000 COP (~3.00 USDM)". */
export function priceLabel(
  priceCents: number,
  currency: string,
  priceUSDM?: number | string | null,
): string {
  const major = priceMajor(priceCents)
  const USDM = productUSDM(priceCents, currency, priceUSDM)
  const majorStr = major.toLocaleString("es-CO", { maximumFractionDigits: 2 })
  return `${majorStr} ${currency} (~${USDM.toFixed(2)} USDm)`
}

/**
 * Canonical USDM wei for a product line. Prefers explicit `price_USDM` (full
 * decimal string, up to 18 places) and falls back to cents/currency conversion.
 * Never returns 0 for a product with a positive configured price.
 */
export function productUnitPriceWei(
  priceCents: number,
  currency: string,
  priceUSDM?: number | string | null,
): bigint {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      const wei = USDMToWei(raw)
      return wei > BigInt(0) ? wei : BigInt(1)
    }
  }
  const human = productUSDM(priceCents, currency, null)
  if (!Number.isFinite(human) || human < 0) throw new Error("invalid_price: human amount is negative or non-finite")
  if (human === 0) throw new Error("unpriced_product: cannot compute wei for zero-priced item")
  return USDMToWei(human)
}

export function productUnitPriceWeiStr(
  priceCents: number,
  currency: string,
  priceUSDM?: number | string | null,
): string {
  return productUnitPriceWei(priceCents, currency, priceUSDM).toString()
}

export const DEFAULT_PROTOCOL_FEE_BPS = BigInt(100) // 100 bps = 1.00% per settled sale, $0 monthly fee
export const BPS_DENOMINATOR = BigInt(10000)

export interface ProtocolFeeSplit {
  grossWei: bigint
  feeWei: bigint
  sellerNetWei: bigint
  netWei: bigint
  feeBps: bigint
}

/**
 * Pure bigint calculation for LANARK's Zero-Subscription Pay-As-You-Sell SaaS Fee.
 * Mirrors `_feeSplit` in `contracts/LanarkEscrow.sol`:
 *   feeWei = (grossWei * bps) / 10000
 *   sellerNetWei = grossWei - feeWei
 */
export function protocolFeeSplit(
  grossWei: bigint,
  protocolFeeBps: bigint | number = DEFAULT_PROTOCOL_FEE_BPS,
): ProtocolFeeSplit {
  if (typeof grossWei !== "bigint" || grossWei < BigInt(0)) {
    throw new Error("invalid_gross_wei: grossWei must be a non-negative bigint")
  }
  if (
    typeof protocolFeeBps === "number" &&
    (!Number.isFinite(protocolFeeBps) || !Number.isInteger(protocolFeeBps))
  ) {
    throw new Error("invalid_protocol_fee_bps: protocolFeeBps must be an integer between 0 and 10000")
  }
  const bps = typeof protocolFeeBps === "bigint" ? protocolFeeBps : BigInt(protocolFeeBps)
  if (bps < BigInt(0) || bps > BPS_DENOMINATOR) {
    throw new Error("invalid_protocol_fee_bps: protocolFeeBps must be between 0 and 10000")
  }
  const feeWei = (grossWei * bps) / BPS_DENOMINATOR
  const sellerNetWei = grossWei - feeWei
  return {
    grossWei,
    feeWei,
    sellerNetWei,
    netWei: sellerNetWei,
    feeBps: bps,
  }
}

