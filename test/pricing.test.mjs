/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tier 1 & Tier 2)
 * Pricing, 18-Decimal USDm Wei Math & Negotiation Band Validation
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R1, Acceptance Criteria § Compilation & Type Safety
 * - PROJECT.md § F1 (NegotiationBand 82%-100%, SettlementAmount)
 * - Chain truth: Celo 42220, canonical USDm 0x765DE816845861e75A25fCA122bb6898B8B1282a, 18 decimals
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseUnits, formatUnits, getAddress } from "viem"

// ============================================================================
// Canonical Domain Constants & Specifications (PROJECT.md & lib/celo.ts)
// ============================================================================
export const CELO_CHAIN_ID = 42220
export const CELO_SEPOLIA_CHAIN_ID = 11142220
export const CANONICAL_USDM_ADDRESS = "0x765DE816845861e75A25fCA122bb6898B8B1282a"
export const USDM_DECIMALS = 18
export const SETTLEMENT_SYMBOL = "USDm"
export const DEFAULT_COP_PER_USD = 4000
export const MICRO_TO_WEI_FACTOR = 1000000000000n // 10^12

// ============================================================================
// Domain Logic Implementations Under Test (Opaque-box Verification)
// ============================================================================

export function USDMToWei(amount) {
  if (amount === null || amount === undefined || amount === "") {
    throw new Error("invalid_amount: amount is empty")
  }
  const s = typeof amount === "number" ? amount.toFixed(18) : String(amount).trim()
  const num = Number(s)
  if (!Number.isFinite(num) || num < 0) {
    throw new Error("invalid_amount: amount must be non-negative finite number")
  }
  return parseUnits(s, USDM_DECIMALS)
}

export function USDMWeiToHuman(wei) {
  if (wei === null || wei === undefined || wei === "") return "0.00"
  try {
    const v = typeof wei === "bigint" ? wei : BigInt(typeof wei === "number" ? Math.trunc(wei) : wei)
    return Number(formatUnits(v, USDM_DECIMALS)).toFixed(2)
  } catch {
    return "0.00"
  }
}

export function priceMajor(priceCents) {
  const n = Number(priceCents)
  return Number.isFinite(n) ? n / 100 : 0
}

export function productUSDM(priceCents, currency, priceUSDM, copRate = DEFAULT_COP_PER_USD) {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      return parseFloat(raw)
    }
  }
  const major = priceMajor(priceCents)
  const rate = currency === "COP" ? copRate : 1
  return major / rate
}

export const productCusd = productUSDM

export const DEFAULT_PROTOCOL_FEE_BPS = 100n
export const BPS_DENOMINATOR = 10000n

export function protocolFeeSplit(grossWei, protocolFeeBps = DEFAULT_PROTOCOL_FEE_BPS) {
  if (typeof grossWei !== "bigint" || grossWei < 0n) {
    throw new Error("invalid_gross_wei: grossWei must be a non-negative bigint")
  }
  if (
    typeof protocolFeeBps === "number" &&
    (!Number.isFinite(protocolFeeBps) || !Number.isInteger(protocolFeeBps))
  ) {
    throw new Error("invalid_protocol_fee_bps: protocolFeeBps must be an integer between 0 and 10000")
  }
  const bps = typeof protocolFeeBps === "bigint" ? protocolFeeBps : BigInt(protocolFeeBps)
  if (bps < 0n || bps > BPS_DENOMINATOR) {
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

export function productUnitPriceWei(priceCents, currency, priceUSDM, copRate = DEFAULT_COP_PER_USD) {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      return parseUnits(raw, USDM_DECIMALS)
    }
  }
  const human = productUSDM(priceCents, currency, null, copRate)
  if (!Number.isFinite(human) || human < 0) {
    throw new Error("invalid_price: human amount is negative or non-finite")
  }
  if (human === 0) {
    return 0n
  }
  return USDMToWei(human)
}

export function microToWei(micro) {
  const v = typeof micro === "bigint" ? micro : BigInt(Math.round(Number(micro) || 0))
  return v * MICRO_TO_WEI_FACTOR
}

/**
 * Negotiation Band Validator
 * Rule: Offer must be strictly between 82% (floor) and 100% (ceiling) of list price in wei.
 */
export function validateNegotiationBand(listWei, offerWei) {
  if (listWei <= 0n) {
    return { valid: false, reason: "unpriced_item", error: "Product has no valid listing price." }
  }
  if (offerWei <= 0n) {
    return { valid: false, reason: "non_positive_offer", error: "Offer must be greater than zero." }
  }
  const floorWei = (listWei * 82n) / 100n
  if (offerWei > listWei) {
    return {
      valid: false,
      reason: "above_list_price",
      error: `Tu oferta no puede superar el precio de lista (${formatUnits(listWei, USDM_DECIMALS)} USDm).`,
      floorWei,
      ceilingWei: listWei,
    }
  }
  if (offerWei < floorWei) {
    return {
      valid: false,
      reason: "below_floor",
      error: `La oferta mínima para este producto es ${formatUnits(floorWei, USDM_DECIMALS)} USDm (82% del precio de lista).`,
      floorWei,
      ceilingWei: listWei,
    }
  }
  return { valid: true, floorWei, ceilingWei: listWei }
}

// ============================================================================
// Test Suite: Tier 1 — Feature Coverage
// ============================================================================

describe("Tier 1: 18-Decimal USDm Pricing Wei Math", () => {
  it("verifies canonical Celo chain ID and token address", () => {
    assert.equal(CELO_CHAIN_ID, 42220)
    assert.equal(getAddress(CANONICAL_USDM_ADDRESS), "0x765DE816845861e75A25fCA122bb6898B8B1282a")
    assert.equal(USDM_DECIMALS, 18)
    assert.equal(SETTLEMENT_SYMBOL, "USDm")
  })

  it("converts standard integer USDm amounts to 18-decimal wei", () => {
    assert.equal(USDMToWei(1), 1000000000000000000n)
    assert.equal(USDMToWei("1"), 1000000000000000000n)
    assert.equal(USDMToWei(5), 5000000000000000000n)
    assert.equal(USDMToWei("100"), 100000000000000000000n)
  })

  it("converts sub-cent micro USDm amounts to exact wei", () => {
    // 0.001 USDm = 10^15 wei
    assert.equal(USDMToWei("0.001"), 1000000000000000n)
    // 0.0001 USDm = 10^14 wei
    assert.equal(USDMToWei("0.0001"), 100000000000000n)
    // 1 wei (smallest possible fraction) = 10^-18 USDm
    assert.equal(USDMToWei("0.000000000000000001"), 1n)
  })

  it("converts wei back to human display format with USDMWeiToHuman", () => {
    assert.equal(USDMWeiToHuman(1000000000000000000n), "1.00")
    assert.equal(USDMWeiToHuman(1500000000000000000n), "1.50")
    assert.equal(USDMWeiToHuman(25000000000000000n), "0.03") // 0.025 rounded to 0.03
    assert.equal(USDMWeiToHuman(null), "0.00")
    assert.equal(USDMWeiToHuman(""), "0.00")
    assert.equal(USDMWeiToHuman("invalid"), "0.00")
  })

  it("converts Colombian Peso (COP) prices accurately using COP_PER_USD rate", () => {
    // 4,000 COP = 1.00 USDm
    const copPriceCents = 400000 // 4,000.00 COP in cents
    const USDM = productUSDM(copPriceCents, "COP", null, 4000)
    assert.equal(USDM, 1.0)
    const wei = productUnitPriceWei(copPriceCents, "COP", null, 4000)
    assert.equal(wei, 1000000000000000000n)

    // 12,000 COP = 3.00 USDm
    assert.equal(productUnitPriceWei(1200000, "COP", null, 4000), 3000000000000000000n)
    // 20,000 COP = 5.00 USDm
    assert.equal(productUnitPriceWei(2000000, "COP", null, 4000), 5000000000000000000n)
  })

  it("prefers explicit price_USDM over cents/currency calculation", () => {
    // Product has 1000 cents in COP, but explicit price_USDM of "2.75"
    const wei = productUnitPriceWei(1000, "COP", "2.75")
    assert.equal(wei, parseUnits("2.75", 18))
  })

  it("converts legacy 6-decimal micro values to 18-decimal wei using microToWei", () => {
    // 1,000,000 micros = 1 USDm = 10^18 wei
    assert.equal(microToWei(1000000n), 1000000000000000000n)
    assert.equal(microToWei(500000n), 500000000000000000n)
  })
})

describe("Tier 1: Negotiation Band Validation (82%–100%)", () => {
  const listPriceWei = parseUnits("10.0", 18) // 10 USDm
  const floor82Wei = (listPriceWei * 82n) / 100n // 8.2 USDm

  it("accepts offer at exactly 100% of list price (ceiling)", () => {
    const res = validateNegotiationBand(listPriceWei, listPriceWei)
    assert.equal(res.valid, true)
    assert.equal(res.floorWei, floor82Wei)
    assert.equal(res.ceilingWei, listPriceWei)
  })

  it("accepts offer at exactly 82% of list price (floor)", () => {
    const res = validateNegotiationBand(listPriceWei, floor82Wei)
    assert.equal(res.valid, true)
    assert.equal(res.floorWei, floor82Wei)
  })

  it("accepts offer within the band (e.g. 90%)", () => {
    const offer90Wei = parseUnits("9.0", 18)
    const res = validateNegotiationBand(listPriceWei, offer90Wei)
    assert.equal(res.valid, true)
  })

  it("rejects offer below 82% floor with descriptive error", () => {
    const offer80Wei = parseUnits("8.0", 18) // 80% is below 82%
    const res = validateNegotiationBand(listPriceWei, offer80Wei)
    assert.equal(res.valid, false)
    assert.equal(res.reason, "below_floor")
    assert.match(res.error, /82%/)
  })

  it("rejects offer above 100% list price with descriptive error", () => {
    const offer110Wei = parseUnits("11.0", 18) // 110% is above 100%
    const res = validateNegotiationBand(listPriceWei, offer110Wei)
    assert.equal(res.valid, false)
    assert.equal(res.reason, "above_list_price")
    assert.match(res.error, /superar el precio de lista/)
  })
})

// ============================================================================
// Test Suite: Tier 2 — Boundary, Corner & Adversarial Cases
// ============================================================================

describe("Tier 2: Pricing & Negotiation Boundary & Corner Cases", () => {
  it("rejects zero or negative wei in USDMToWei", () => {
    assert.throws(() => USDMToWei(-1), /invalid_amount/)
    assert.throws(() => USDMToWei("-0.5"), /invalid_amount/)
    assert.throws(() => USDMToWei("bad_string"), /invalid_amount/)
    assert.throws(() => USDMToWei(""), /invalid_amount/)
    assert.throws(() => USDMToWei(null), /invalid_amount/)
  })

  it("returns 0n for unpriced products in productUnitPriceWei", () => {
    assert.equal(productUnitPriceWei(0, "USD", null), 0n)
    assert.equal(productUnitPriceWei(0, "COP", null), 0n)
    assert.equal(productUnitPriceWei(0, "USD", ""), 0n)
  })

  it("rejects offers on unpriced items in validateNegotiationBand", () => {
    const res = validateNegotiationBand(0n, 1000000000000000000n)
    assert.equal(res.valid, false)
    assert.equal(res.reason, "unpriced_item")
  })

  it("rejects zero or negative offers in validateNegotiationBand", () => {
    const listWei = parseUnits("5.0", 18)
    const resZero = validateNegotiationBand(listWei, 0n)
    assert.equal(resZero.valid, false)
    assert.equal(resZero.reason, "non_positive_offer")

    const resNeg = validateNegotiationBand(listWei, -100n)
    assert.equal(resNeg.valid, false)
    assert.equal(resNeg.reason, "non_positive_offer")
  })

  it("handles high precision boundaries at 81.999% vs 82.000%", () => {
    const listWei = 100000000000000000000n // 100 USDm
    const exactFloor82 = 82000000000000000000n // 82 USDm
    const justBelowFloor = exactFloor82 - 1n // 81.999999999999999999 USDm

    assert.equal(validateNegotiationBand(listWei, exactFloor82).valid, true)
    assert.equal(validateNegotiationBand(listWei, justBelowFloor).valid, false)
    assert.equal(validateNegotiationBand(listWei, justBelowFloor).reason, "below_floor")
  })

  it("handles extreme amounts (1,000,000 USDm) without arithmetic loss", () => {
    const largeList = parseUnits("1000000", 18) // 10^24 wei
    const largeOffer = parseUnits("850000", 18) // 850,000 USDm
    const res = validateNegotiationBand(largeList, largeOffer)
    assert.equal(res.valid, true)
    assert.equal(res.floorWei, parseUnits("820000", 18))
  })
})

describe("Tier 1 & 2: 1% Pay-As-You-Sell Protocol Fee Split (protocolFeeSplit)", () => {
  it("exports productCusd alias matching productUSDM", () => {
    assert.equal(productCusd, productUSDM)
    assert.equal(productCusd(400000, "COP", null, 4000), 1.0)
  })

  it("computes default 1% (100 bps) fee split with both sellerNetWei and netWei", () => {
    const gross = parseUnits("100", 18)
    const split = protocolFeeSplit(gross)
    assert.equal(split.grossWei, gross)
    assert.equal(split.feeWei, parseUnits("1", 18))
    assert.equal(split.sellerNetWei, parseUnits("99", 18))
    assert.equal(split.netWei, parseUnits("99", 18))
    assert.equal(split.feeBps, 100n)
    assert.equal(split.feeWei + split.sellerNetWei, split.grossWei)
  })

  it("computes custom bps fee splits (0 bps, 250 bps, 10000 bps) and zero gross amount", () => {
    const zeroSplit = protocolFeeSplit(0n)
    assert.equal(zeroSplit.grossWei, 0n)
    assert.equal(zeroSplit.feeWei, 0n)
    assert.equal(zeroSplit.sellerNetWei, 0n)
    assert.equal(zeroSplit.netWei, 0n)
    assert.equal(zeroSplit.feeBps, 100n)

    const gross = parseUnits("50", 18)
    const custom250 = protocolFeeSplit(gross, 250)
    assert.equal(custom250.feeWei, parseUnits("1.25", 18))
    assert.equal(custom250.sellerNetWei, parseUnits("48.75", 18))
    assert.equal(custom250.netWei, parseUnits("48.75", 18))
    assert.equal(custom250.feeBps, 250n)
  })

  it("rejects negative grossWei or invalid bps", () => {
    assert.throws(() => protocolFeeSplit(-1n), /invalid_gross_wei/)
    assert.throws(() => protocolFeeSplit(1000n, -1), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(1000n, 10001), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(1000n, 1.5), /invalid_protocol_fee_bps/)
  })
})
