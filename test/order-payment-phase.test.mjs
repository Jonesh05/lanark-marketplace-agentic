/**
 * Order payment phase: Celo escrow and PSE/ePayco gateway must never be
 * presented as the same thing, and fulfillment must not hide payment state.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const ROOT = process.cwd()
const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": ROOT } })

const { resolvePaymentPhase, isPaymentFinal, isPaymentSecured, canReleaseEscrow } = jiti(
  "../domain/value-objects/order-payment-phase.ts",
)
const { paymentBadge, fulfillmentBadge } = jiti("../lib/orders/status-presenter.ts")

describe("order payment phase", () => {
  it("separates settled on-chain release from PSE gateway payment", () => {
    assert.equal(resolvePaymentPhase("settled", "celo_onchain"), "released_onchain")
    assert.equal(resolvePaymentPhase("settled", null), "released_onchain")
    assert.equal(resolvePaymentPhase("settled", "pse_colombia"), "paid_gateway")
    assert.match(paymentBadge("settled", "pse_colombia").label, /PSE/)
    assert.doesNotMatch(paymentBadge("settled", "pse_colombia").label, /on-chain|garant/i)
  })

  it("awaiting_settlement is not reported as funds reserved", () => {
    const phase = resolvePaymentPhase("awaiting_settlement", "celo_onchain")
    assert.equal(phase, "awaiting_deposit")
    assert.equal(isPaymentSecured(phase), false)
  })

  it("escrowed is secured but not final; confirmed is final, not escrow", () => {
    assert.equal(isPaymentSecured(resolvePaymentPhase("escrowed")), true)
    assert.equal(isPaymentFinal(resolvePaymentPhase("escrowed")), false)
    assert.equal(isPaymentFinal(resolvePaymentPhase("confirmed")), true)
    assert.doesNotMatch(paymentBadge("confirmed").label, /garant/i)
  })

  it("only escrowed Celo orders can be released", () => {
    assert.equal(canReleaseEscrow("escrowed", "celo_onchain"), true)
    for (const status of ["confirmed", "settled", "awaiting_settlement", "pending"]) {
      assert.equal(canReleaseEscrow(status, "celo_onchain"), false, status)
    }
    assert.equal(canReleaseEscrow("escrowed", "pse_colombia"), false)
  })

  it("fulfillment labels are independent of payment labels", () => {
    assert.equal(fulfillmentBadge("delivered").label, "Entregado")
    assert.equal(fulfillmentBadge(null).label, "Por aprobar")
    assert.equal(paymentBadge("weird_status").label, "weird_status")
  })
})
