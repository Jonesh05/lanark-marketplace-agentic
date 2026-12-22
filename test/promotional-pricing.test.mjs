import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  computePromotionalPrice,
  resolveProductDiscountDisplay,
  resolveEffectiveProductPricing,
  floorCopCentsToStep,
} = jiti("../domain/value-objects/promotional-pricing.ts")

describe("Domain: PromotionalPricing (Shopkeeper Discounts & Ley 1480 SIC)", () => {
  it("floors discounted COP prices down to $50 COP steps (pro-consumer rounding)", () => {
    // Huevos AA $18,500 COP (1_850_000 cents) with 15% off = $15,725 -> floors to $15,700 (1_570_000 cents)
    const computed = computePromotionalPrice({
      basePriceCents: 1_850_000,
      discountPercent: 15,
      currency: "COP",
    })
    assert.equal(computed.compareAtPriceCents, 1_850_000)
    assert.equal(computed.priceCents, 1_570_000)
    assert.equal(computed.discountPercentage, 15)

    // Exact multiple: $30,000 COP with 15% off = $25,500 COP
    const oil = computePromotionalPrice({
      basePriceCents: 3_000_000,
      discountPercent: 15,
      currency: "COP",
    })
    assert.equal(oil.priceCents, 2_550_000)
    assert.equal(oil.compareAtPriceCents, 3_000_000)
    assert.equal(oil.discountPercentage, 15)
  })

  it("clears promotion cleanly when discountPercent is 0", () => {
    assert.deepEqual(
      computePromotionalPrice({ basePriceCents: 1_000_000, discountPercent: 0, currency: "COP" }),
      { priceCents: 1_000_000, compareAtPriceCents: null, discountPercentage: null },
    )
  })

  it("rejects out-of-bounds shopkeeper discounts (<5% or >70%) and respects $50 COP floor", () => {
    assert.throws(() =>
      computePromotionalPrice({ basePriceCents: 1_000_000, discountPercent: 2, currency: "COP" }),
    )
    assert.throws(() =>
      computePromotionalPrice({ basePriceCents: 1_000_000, discountPercent: 75, currency: "COP" }),
    )
    assert.equal(floorCopCentsToStep(1000), 5_000)
  })

  it("evaluates display discount strictly from authoritative compare_at_price_cents and active window", () => {
    const active = resolveProductDiscountDisplay({
      priceCents: 2_550_000,
      compareAtPriceCents: 3_000_000,
      promoEndsAt: "2027-01-01T00:00:00Z",
      now: new Date("2026-12-20T00:00:00Z"),
    })
    assert.deepEqual(active, {
      hasDiscount: true,
      discountPct: 15,
      compareAtPriceCents: 3_000_000,
    })

    // Expired promo returns hasDiscount = false
    const expired = resolveProductDiscountDisplay({
      priceCents: 2_550_000,
      compareAtPriceCents: 3_000_000,
      promoEndsAt: "2026-12-19T00:00:00Z",
      now: new Date("2026-12-20T00:00:00Z"),
    })
    assert.equal(expired.hasDiscount, false)

    // Missing or <= compare_at never displays a fake discount
    assert.equal(
      resolveProductDiscountDisplay({ priceCents: 2_550_000, compareAtPriceCents: 2_550_000 }).hasDiscount,
      false,
    )
  })

  it("reverts expired promotions to anchor compare_at_price_cents and clears stale priceUSDM for checkout", () => {
    const active = resolveEffectiveProductPricing({
      priceCents: 2_550_000,
      compareAtPriceCents: 3_000_000,
      discountPercentage: 15,
      promoEndsAt: "2027-01-01T00:00:00Z",
      priceUSDM: "6.375",
      now: new Date("2026-12-20T00:00:00Z"),
    })
    assert.deepEqual(active, {
      priceCents: 2_550_000,
      compareAtPriceCents: 3_000_000,
      discountPercentage: 15,
      priceUSDM: "6.375",
      isExpiredPromo: false,
    })

    const expired = resolveEffectiveProductPricing({
      priceCents: 2_550_000,
      compareAtPriceCents: 3_000_000,
      discountPercentage: 15,
      promoEndsAt: "2026-12-19T00:00:00Z",
      priceUSDM: "6.375",
      now: new Date("2026-12-20T00:00:00Z"),
    })
    assert.deepEqual(expired, {
      priceCents: 3_000_000,
      compareAtPriceCents: null,
      discountPercentage: null,
      priceUSDM: null,
      isExpiredPromo: true,
    })
  })
})
