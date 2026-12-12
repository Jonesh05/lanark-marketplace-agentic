import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  calculatePseGatewayFee,
  verifyPseGatewayGrossAmount,
  PSE_GATEWAY_IVA_RATE,
  PSE_GATEWAY_PERCENT_RATE,
  PSE_GATEWAY_FIXED_FEE_COP,
} = jiti("../domain/value-objects/pse-fee.ts")

describe("calculatePseGatewayFee — ePayco / Davipay PSE fee (2.99% + $900 COP + 19% IVA)", () => {
  it("computes exact integer COP rounding for a $12.000 COP order", () => {
    const result = calculatePseGatewayFee(12_000)
    assert.deepEqual(result, {
      netOrderCop: 12_000,
      gatewayFeeCop: 1_553,
      grossTotalCop: 13_553,
    })

    // Reverse check: gross minus ePayco fee (with 19% IVA) lands back on $12.000 within ±1 COP
    const gatewayDeduction =
      (result.grossTotalCop * PSE_GATEWAY_PERCENT_RATE + PSE_GATEWAY_FIXED_FEE_COP) *
      (1 + PSE_GATEWAY_IVA_RATE)
    assert.ok(Math.abs(result.grossTotalCop - gatewayDeduction - 12_000) <= 1)
  })

  it("computes exact integer COP rounding for a $100.000 COP order", () => {
    const result = calculatePseGatewayFee(100_000)
    assert.deepEqual(result, {
      netOrderCop: 100_000,
      gatewayFeeCop: 4_800,
      grossTotalCop: 104_800,
    })

    const gatewayDeduction =
      (result.grossTotalCop * PSE_GATEWAY_PERCENT_RATE + PSE_GATEWAY_FIXED_FEE_COP) *
      (1 + PSE_GATEWAY_IVA_RATE)
    assert.ok(Math.abs(result.grossTotalCop - gatewayDeduction - 100_000) <= 1)
  })

  it("handles zero, negative, and non-finite inputs safely", () => {
    for (const invalid of [0, -5000, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.deepEqual(calculatePseGatewayFee(invalid), {
        netOrderCop: 0,
        gatewayFeeCop: 0,
        grossTotalCop: 0,
      })
    }
  })

  it("validates webhook x_amount against grossTotalCop with tight tolerance", () => {
    assert.equal(verifyPseGatewayGrossAmount(12_000, 13_553), true)
    assert.equal(verifyPseGatewayGrossAmount(12_000, 13_554), true)
    assert.equal(verifyPseGatewayGrossAmount(100_000, 104_800), true)
    assert.equal(verifyPseGatewayGrossAmount(12_000, 12_000), false)
    assert.equal(verifyPseGatewayGrossAmount(100_000, 99_000), false)
    assert.equal(verifyPseGatewayGrossAmount(0, 1000), false)
  })
})
