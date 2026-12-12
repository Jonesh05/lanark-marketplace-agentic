import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const { buildPseReturnUrl, readPseReturn } = jiti("../lib/pse-return.ts")

const ORDER_ID = "00000000-0000-4000-8000-000000000042"

describe("PSE dashboard return contract", () => {
  it("keeps the order and PSE method in the provider return URL", () => {
    const url = new URL(buildPseReturnUrl("https://lanark.test", ORDER_ID))

    assert.equal(url.pathname, "/dashboard")
    assert.equal(url.searchParams.get("pay"), ORDER_ID)
    assert.equal(url.searchParams.get("method"), "pse")
    assert.equal(url.searchParams.get("pse"), "returned")
  })

  it("recognizes the current return contract", () => {
    const context = readPseReturn(
      new URLSearchParams(`pay=${ORDER_ID}&method=pse&pse=returned`),
    )

    assert.deepEqual(context, {
      isPseFlow: true,
      isPseReturn: true,
      orderId: ORDER_ID,
      sandboxOutcome: null,
    })
  })

  it("keeps legacy provider returns out of the on-chain auto-pay flow", () => {
    const context = readPseReturn(
      new URLSearchParams(`pay=${ORDER_ID}&pse=returned`),
    )

    assert.equal(context.isPseFlow, true)
    assert.equal(context.isPseReturn, true)
  })

  it("does not treat an on-chain checkout as a PSE return", () => {
    const context = readPseReturn(new URLSearchParams(`pay=${ORDER_ID}`))

    assert.equal(context.isPseFlow, false)
    assert.equal(context.isPseReturn, false)
  })

  it("reads sandbox outcomes without trusting them as payment proof", () => {
    const failed = readPseReturn(
      new URLSearchParams(`pay=${ORDER_ID}&pse=returned&sandbox_result=failed`),
    )
    const unknown = readPseReturn(
      new URLSearchParams(`pay=${ORDER_ID}&pse=returned&sandbox_result=other`),
    )

    assert.equal(failed.sandboxOutcome, "failed")
    assert.equal(unknown.sandboxOutcome, null)
  })
})

describe("PSE return consumers", () => {
  it("uses the shared contract in the PSE API and AutoPay", () => {
    const routeSource = readFileSync(
      new URL("../app/api/payments/pse/route.ts", import.meta.url),
      "utf8",
    )
    const autoPaySource = readFileSync(
      new URL("../components/dashboard/auto-pay.tsx", import.meta.url),
      "utf8",
    )

    assert.match(routeSource, /buildPseReturnUrl\(origin, order\.id\)/)
    assert.match(autoPaySource, /readPseReturn\(params\)/)
    assert.match(autoPaySource, /pse\.isPseFlow/)
  })
})
