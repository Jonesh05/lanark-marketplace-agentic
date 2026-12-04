/**
 * Standalone amount conversion tests (no Next.js path aliases).
 * Validates wei math for sub-cent USDm purchases.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseUnits } from "viem"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { formatCatalogPrice, hasCatalogPrice } = jiti("./catalog-price.ts")

describe("catalog display agrees with integer cents", () => {
  it("preserves fractional pesos instead of displaying a positive price as free", () => {
    assert.match(formatCatalogPrice(1, "COP"), /0,01/)
    assert.match(formatCatalogPrice(1250050, "COP"), /12\.500,50/)
    assert.match(formatCatalogPrice(1250000, "COP"), /12\.500/)
    assert.equal(formatCatalogPrice(4999, "USD"), "$49.99")
  })
  it("does not make unavailable or unsupported prices purchasable", () => {
    for (const cents of [0, -1, NaN, Infinity, 1.5]) {
      assert.equal(hasCatalogPrice(cents, "COP"), false)
      assert.equal(formatCatalogPrice(cents, "COP"), "Precio no disponible")
    }
    assert.equal(hasCatalogPrice(100, "EUR"), false)
  })
})

const USDM_DECIMALS = 18

function USDMToWei(amount) {
  const s = typeof amount === "number" ? amount.toFixed(18) : amount
  return parseUnits(s, USDM_DECIMALS)
}

function productUSDM(priceCents, currency, priceUSDM) {
  if (priceUSDM !== null && priceUSDM !== undefined && priceUSDM !== "") {
    const n = Number(priceUSDM)
    if (Number.isFinite(n) && n > 0) return n
  }
  const major = (Number(priceCents) || 0) / 100
  const rate = currency === "COP" ? 4000 : 1
  return major / rate
}

function productUnitPriceWei(priceCents, currency, priceUSDM) {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) return USDMToWei(raw)
  }
  const human = productUSDM(priceCents, currency, null)
  if (!Number.isFinite(human) || human <= 0) return BigInt(0)
  return USDMToWei(human)
}

function orderAmountWei(row) {
  return BigInt(String(row.total_USDM_wei ?? row.amount_USDM_wei ?? "0"))
}

export const productCusd = productUSDM

export const DEFAULT_PROTOCOL_FEE_BPS = BigInt(100)
export const BPS_DENOMINATOR = BigInt(10000)

export function protocolFeeSplit(
  grossWei,
  protocolFeeBps = DEFAULT_PROTOCOL_FEE_BPS,
) {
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

describe("productUnitPriceWei", () => {
  const pass = [
    ["0.001 USDm", 0, "USD", "0.001", parseUnits("0.001", 18)],
    ["0.01 USDm", 0, "USD", "0.01", parseUnits("0.01", 18)],
    ["0.02 USDm", 0, "USD", "0.02", parseUnits("0.02", 18)],
    ["0.10 USDm", 0, "USD", "0.10", parseUnits("0.10", 18)],
    ["1 USDm", 0, "USD", "1", parseUnits("1", 18)],
    ["0.01 USD via cents", 1, "USD", null, parseUnits("0.01", 18)],
  ]

  for (const [label, cents, cur, pc, expected] of pass) {
    it(`PASS ${label}`, () => {
      const wei = productUnitPriceWei(cents, cur, pc)
      assert.ok(wei > BigInt(0))
      assert.equal(wei, expected)
    })
  }

  it("FAIL zero", () => {
    assert.equal(productUnitPriceWei(0, "USD", null), BigInt(0))
  })

  it("FAIL negative", () => {
    assert.equal(productUnitPriceWei(0, "USD", "-1"), BigInt(0))
  })

  it("FAIL NaN", () => {
    assert.equal(productUnitPriceWei(0, "USD", "bad"), BigInt(0))
  })
})

describe("prepareSettlement gate", () => {
  it("PASS 0.001 order total", () => {
    const wei = parseUnits("0.001", 18)
    assert.ok(orderAmountWei({ total_USDM_wei: wei.toString() }) > BigInt(0))
  })

  it("FAIL zero total (El total de la orden no es valido)", () => {
    assert.equal(orderAmountWei({ total_USDM_wei: "0" }), BigInt(0))
  })
})

describe("protocolFeeSplit (Pay-As-You-Sell Micro-Fee)", () => {
  it("exports productCusd as an exact alias of productUSDM", () => {
    assert.equal(productCusd, productUSDM)
    assert.equal(productCusd(1200000, "COP", null), 3)
  })

  it("handles 0 wei gross amount with 0 fee and 0 net", () => {
    const res = protocolFeeSplit(BigInt(0))
    assert.equal(res.grossWei, BigInt(0))
    assert.equal(res.feeWei, BigInt(0))
    assert.equal(res.sellerNetWei, BigInt(0))
    assert.equal(res.netWei, BigInt(0))
    assert.equal(res.feeBps, BigInt(100))
  })

  it("splits standard 18-decimal USDm amounts at default 100 bps (1.00%)", () => {
    const gross = parseUnits("100", 18)
    const res = protocolFeeSplit(gross)
    assert.equal(res.grossWei, gross)
    assert.equal(res.feeWei, parseUnits("1", 18))
    assert.equal(res.sellerNetWei, parseUnits("99", 18))
    assert.equal(res.netWei, parseUnits("99", 18))
    assert.equal(res.feeWei + res.sellerNetWei, res.grossWei)
    assert.equal(res.feeBps, DEFAULT_PROTOCOL_FEE_BPS)
  })

  it("supports custom bps passed as bigint or number (0 bps, 250 bps, 10000 bps)", () => {
    const gross = parseUnits("200", 18)

    const zeroFee = protocolFeeSplit(gross, 0)
    assert.equal(zeroFee.feeWei, BigInt(0))
    assert.equal(zeroFee.sellerNetWei, gross)
    assert.equal(zeroFee.netWei, gross)
    assert.equal(zeroFee.feeBps, BigInt(0))

    const customNum = protocolFeeSplit(gross, 250) // 2.50%
    assert.equal(customNum.feeWei, parseUnits("5", 18))
    assert.equal(customNum.sellerNetWei, parseUnits("195", 18))
    assert.equal(customNum.netWei, parseUnits("195", 18))
    assert.equal(customNum.feeBps, BigInt(250))

    const customBig = protocolFeeSplit(gross, BigInt(10000)) // 100%
    assert.equal(customBig.feeWei, gross)
    assert.equal(customBig.sellerNetWei, BigInt(0))
    assert.equal(customBig.netWei, BigInt(0))
    assert.equal(customBig.feeBps, BPS_DENOMINATOR)
  })

  it("floors fractional wei matching LanarkEscrow._feeSplit integer division", () => {
    const sub100 = protocolFeeSplit(BigInt(99), BigInt(100))
    assert.equal(sub100.feeWei, BigInt(0))
    assert.equal(sub100.sellerNetWei, BigInt(99))
    assert.equal(sub100.netWei, BigInt(99))

    const step199 = protocolFeeSplit(BigInt(199), BigInt(100))
    assert.equal(step199.feeWei, BigInt(1))
    assert.equal(step199.sellerNetWei, BigInt(198))
    assert.equal(step199.netWei, BigInt(198))
  })

  it("throws on negative grossWei or out-of-range / non-integer bps", () => {
    assert.throws(() => protocolFeeSplit(BigInt(-1)), /invalid_gross_wei/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), BigInt(-1)), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), -10), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), BigInt(10001)), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), 10001), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), 12.5), /invalid_protocol_fee_bps/)
    assert.throws(() => protocolFeeSplit(BigInt(1000), Number.NaN), /invalid_protocol_fee_bps/)
  })
})
