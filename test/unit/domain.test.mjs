/**
 * Domain Value Objects Unit Test Suite (Node.js ESM)
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R1, § R3
 * - PROJECT.md § Architecture, § F1 (Hexagonal Ports & Value Objects)
 * - Domain Invariants: 82%–100% negotiation band, 18-decimal USDm math, Zero-PII role locking
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import createJiti from "jiti"
import { fileURLToPath } from "node:url"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
export const { NegotiationBand } = jiti("../../domain/value-objects/negotiation-band.ts")
export const { SettlementAmount } = jiti("../../domain/value-objects/settlement-amount.ts")
export const { LanarkRole } = jiti("../../domain/value-objects/lanark-role.ts")
export const { VaultHash } = jiti("../../domain/value-objects/vault-hash.ts")

// ============================================================================
// Test Suites
// ============================================================================

describe("Domain: NegotiationBand (82% - 100% Invariant)", () => {
  const listPriceWei = BigInt("1000000000000000000") // 1.00 USDm

  it("calculates exact 82% floor and 100% ceiling on 18-decimal wei amounts", () => {
    const band = NegotiationBand.fromWei(listPriceWei)
    assert.equal(band.listPriceWei, listPriceWei)
    assert.equal(band.floorWei, BigInt("820000000000000000")) // 0.82 USDm
    assert.equal(band.ceilingWei, listPriceWei)
  })

  it("accepts offers within the 82% - 100% band inclusive", () => {
    const band = NegotiationBand.fromWei(listPriceWei)

    // Exact 82% floor
    assert.equal(band.isWithinBand(BigInt("820000000000000000")), true)
    // 85% mid-band offer
    assert.equal(band.isWithinBand(BigInt("850000000000000000")), true)
    // 90% offer
    assert.equal(band.isWithinBand(BigInt("900000000000000000")), true)
    // Exact 100% ceiling
    assert.equal(band.isWithinBand(listPriceWei), true)
  })

  it("rejects predatory offers below 82% floor", () => {
    const band = NegotiationBand.fromWei(listPriceWei)
    const offer81 = BigInt("819999999999999999") // 81.999...%
    assert.equal(band.isWithinBand(offer81), false)

    const val = band.validate(offer81)
    assert.equal(val.valid, false)
    assert.match(val.reason ?? "", /below minimum 82% floor/)
  })

  it("rejects offers above 100% listing price", () => {
    const band = NegotiationBand.fromWei(listPriceWei)
    const offer101 = BigInt("1010000000000000000") // 1.01 USDm
    assert.equal(band.isWithinBand(offer101), false)

    const val = band.validate(offer101)
    assert.equal(val.valid, false)
    assert.match(val.reason ?? "", /exceeds 100% listing price/)
  })

  it("calculates offer ratio accurately", () => {
    const band = NegotiationBand.fromWei(listPriceWei)
    assert.equal(band.calculateOfferRatio(BigInt("820000000000000000")), 0.82)
    assert.equal(band.calculateOfferRatio(BigInt("900000000000000000")), 0.9)
    assert.equal(band.calculateOfferRatio(listPriceWei), 1.0)
  })

  it("throws on non-positive listing price", () => {
    assert.throws(() => NegotiationBand.fromWei(BigInt(0)), /strictly positive/)
    assert.throws(() => NegotiationBand.fromWei(BigInt("-1000")), /strictly positive/)
  })
})

describe("Domain: SettlementAmount (18-Decimal USDm Math)", () => {
  it("converts between wei, USDM, and cents without floating point precision loss", () => {
    const oneUsd = SettlementAmount.fromUSDM(1.0)
    assert.equal(oneUsd.toWeiString(), "1000000000000000000")
    assert.equal(oneUsd.toUSDMNumber(), 1.0)

    const subCent = SettlementAmount.fromUSDM("0.001") // 0.001 USDm
    assert.equal(subCent.toWeiString(), "1000000000000000")

    const fromCents = SettlementAmount.fromCents(1200) // $12.00
    assert.equal(fromCents.toUSDMNumber(), 12.0)
  })

  it("computes 100 bps protocol fee with seller net deduction", () => {
    const amount = SettlementAmount.fromUSDM(100.0) // 100 USDm
    const { feeWei, sellerNetWei } = amount.calculateFee(BigInt(100)) // 100 bps = 1%

    assert.equal(feeWei, BigInt("1000000000000000000")) // 1.00 USDm fee
    assert.equal(sellerNetWei, BigInt("99000000000000000000")) // 99.00 USDm net to seller
  })

  it("enforces MAX_FEE_BPS cap (1000 bps / 10%)", () => {
    const amount = SettlementAmount.fromUSDM(50.0)
    assert.throws(() => amount.calculateFee(BigInt(1001)), /exceeds maximum/)
  })

  it("supports immutable arithmetic operations (add, subtract, multiply)", () => {
    const a = SettlementAmount.fromUSDM(10.0)
    const b = SettlementAmount.fromUSDM(5.0)

    const sum = a.add(b)
    assert.equal(sum.toUSDMNumber(), 15.0)

    const diff = a.subtract(b)
    assert.equal(diff.toUSDMNumber(), 5.0)

    const mult = b.multiply(3)
    assert.equal(mult.toUSDMNumber(), 15.0)

    assert.throws(() => b.subtract(a), /cannot be negative/)
  })
})

describe("Domain: LanarkRole & Delivery Access Role-Locking", () => {
  it("normalizes canonical roles and aliases correctly", () => {
    assert.equal(LanarkRole.fromString("client").isClient(), true)
    assert.equal(LanarkRole.fromString("buyer").isClient(), true)
    assert.equal(LanarkRole.fromString("shopkeeper").isShopkeeper(), true)
    assert.equal(LanarkRole.fromString("seller").isShopkeeper(), true)
    assert.equal(LanarkRole.fromString("merchant").isShopkeeper(), true)
    assert.equal(LanarkRole.fromString("system_worker").isSystemWorker(), true)
    assert.equal(LanarkRole.fromString("SystemWorker").isSystemWorker(), true)
    assert.equal(LanarkRole.fromString("admin").isAdmin(), true)
    assert.equal(LanarkRole.fromString("arbiter").isAdmin(), true)
  })

  it("allows buyer to access their own delivery profile", () => {
    const role = LanarkRole.client()
    const access = role.canAccessDeliveryData({
      isBuyer: true,
      isSeller: false,
      orderStatus: "pending",
    })
    assert.equal(access.allowed, true)
  })

  it("denies shopkeeper access to delivery profile when order is unfunded", () => {
    const role = LanarkRole.shopkeeper()
    const access = role.canAccessDeliveryData({
      isBuyer: false,
      isSeller: true,
      orderStatus: "pending", // Unfunded
    })
    assert.equal(access.allowed, false)
    assert.match(access.reason ?? "", /no ha sido pagado/)
  })

  it("grants shopkeeper access when order is escrowed on-chain", () => {
    const role = LanarkRole.shopkeeper()
    const access = role.canAccessDeliveryData({
      isBuyer: false,
      isSeller: true,
      orderStatus: "escrowed", // Locked in escrow
    })
    assert.equal(access.allowed, true)
  })

  it("grants system worker and admin uninhibited operational access", () => {
    const worker = LanarkRole.systemWorker()
    assert.equal(
      worker.canAccessDeliveryData({
        isBuyer: false,
        isSeller: false,
        orderStatus: "pending",
      }).allowed,
      true,
    )

    const admin = LanarkRole.admin()
    assert.equal(
      admin.canAccessDeliveryData({
        isBuyer: false,
        isSeller: false,
        orderStatus: "pending",
      }).allowed,
      true,
    )
  })
})

describe("Domain: VaultHash (Salted Keccak256 Invariant)", () => {
  const userSalt = "e9a0c1b2d3f4e5a6b7c8d9e0f1a2b3c4"

  it("computes deterministic salted hash for normalized address", () => {
    const raw1 = "Calle 72 # 10-34, Apt 401"
    const raw2 = "  calle   72 # 10-34,   apt 401  "

    const norm1 = VaultHash.normalizeAddress(raw1)
    const norm2 = VaultHash.normalizeAddress(raw2)
    assert.equal(norm1, norm2)

    const h1 = VaultHash.compute(norm1, userSalt)
    const h2 = VaultHash.compute(norm2, userSalt)
    assert.equal(h1.value, h2.value)
    assert.match(h1.value, /^0x[0-9a-fA-F]{64}$/)
  })

  it("computes deterministic salted hash for E.164 phone", () => {
    const phone = "+57 300 123-4567"
    const norm = VaultHash.normalizePhone(phone)
    assert.equal(norm, "+573001234567")

    const h = VaultHash.compute(norm, userSalt)
    assert.match(h.value, /^0x[0-9a-fA-F]{64}$/)
    assert.equal(h.matches(norm, userSalt), true)
  })

  it("rejects weak salts and empty inputs", () => {
    assert.throws(() => VaultHash.compute("test", "short"), /invalid_salt/)
    assert.throws(() => VaultHash.compute("", userSalt), /invalid_input/)
  })
})
