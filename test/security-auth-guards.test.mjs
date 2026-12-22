import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { LanarkRole } = jiti("../domain/value-objects/lanark-role.ts")
const { buildEpaycoSplitPayload } = jiti("../infrastructure/adapters/pse-ramp/index.ts")

describe("Security & Governance Guards (Fase 0)", () => {
  it("enforces shopkeeper-only store management in LanarkRole.canManageStore()", () => {
    assert.equal(LanarkRole.shopkeeper().canManageStore(), true)
    assert.equal(LanarkRole.admin().canManageStore(), false)
    assert.equal(LanarkRole.client().canManageStore(), false)
    assert.equal(LanarkRole.systemWorker().canManageStore(), false)
  })

  it("calculates ePayco Split platform fee strictly over netOrderCop when provided", () => {
    // Net order $50,000 COP + $2,955 PSE network fee = $52,955 gross
    const payload = buildEpaycoSplitPayload({
      grossCopAmount: 52_955,
      netOrderCop: 50_000,
      primaryMerchantId: "123456",
      receiverMerchantId: "987654",
      feeBps: 100,
      enabled: true,
    })
    assert.ok(payload)
    // 1% of net $50,000 = $500 (NOT $530 from gross $52,955)
    assert.equal(payload.split_primary_receiver_fee, "500")
    assert.equal(payload.split_receivers[0].fee, "500")
    assert.equal(payload.split_receivers[0].total, String(52_955 - 500))
  })

  it("verifies static security invariants on auth, x402, pef, and pse routes", () => {
    const authSrc = readFileSync("app/actions/auth.ts", "utf8")
    assert.match(authSrc, /z\.enum\(\["client",\s*"shopkeeper"\]\)/)

    const verifySrc = readFileSync("app/api/x402/verify/route.ts", "utf8")
    assert.match(verifySrc, /order\.client_id !== user\.id && order\.shopkeeper_id !== user\.id/)
    assert.doesNotMatch(verifySrc, /details:\s*err instanceof Error/)

    const settleSrc = readFileSync("app/api/x402/settle/route.ts", "utf8")
    assert.match(settleSrc, /if \(!callerUserId\)/)
    assert.doesNotMatch(settleSrc, /details:\s*err instanceof Error/)

    const pefSrc = readFileSync("app/api/pef/route.ts", "utf8")
    assert.match(pefSrc, /productUnitPriceWeiStr/)
    assert.match(pefSrc, /product\.shopkeeper_id === user\.id/)

    const pseSrc = readFileSync("app/api/payments/pse/route.ts", "utf8")
    assert.match(pseSrc, /epayco_merchant_id/)
    assert.match(pseSrc, /splitReceiverMerchantId/)
    assert.match(pseSrc, /netOrderCop:\s*feeBreakdown\.netOrderCop/)
  })
})
