/**
 * LANARK Block 3B — x402 Express Checkout Unit & Static Security Tests
 *
 * Verifies:
 * 1. ExpressX402Schema validation (valid payload, UUID, quantity bounds, address/municipality)
 * 2. Static protocol & Zero-Trust guards on app/api/orders/express-x402/route.ts
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "@": process.cwd(),
    "server-only": path.resolve(process.cwd(), "node_modules/server-only/empty.js"),
  },
})

const { ExpressX402Schema } = jiti("../app/api/orders/express-x402/route.ts")

const ROUTE_PATH = path.resolve(
  process.cwd(),
  "app/api/orders/express-x402/route.ts",
)
const ROUTE_SOURCE = fs.readFileSync(ROUTE_PATH, "utf8")

describe("ExpressX402Schema validation", () => {
  const validPayload = {
    productId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
    quantity: 2,
    shippingAddress: "Carrera 43A # 1-50 Apto 402",
    municipality: "Medellín",
  }

  it("accepts a valid express checkout payload", () => {
    const res = ExpressX402Schema.safeParse(validPayload)
    assert.equal(res.success, true)
    if (res.success) {
      assert.equal(res.data.productId, validPayload.productId)
      assert.equal(res.data.quantity, 2)
      assert.equal(res.data.shippingAddress, validPayload.shippingAddress)
      assert.equal(res.data.municipality, validPayload.municipality)
    }
  })

  it("accepts boundary quantities 1 and 99", () => {
    assert.equal(
      ExpressX402Schema.safeParse({ ...validPayload, quantity: 1 }).success,
      true,
    )
    assert.equal(
      ExpressX402Schema.safeParse({ ...validPayload, quantity: 99 }).success,
      true,
    )
  })

  it("rejects an invalid productId UUID", () => {
    const res = ExpressX402Schema.safeParse({
      ...validPayload,
      productId: "not-a-valid-uuid",
    })
    assert.equal(res.success, false)
  })

  it("rejects out-of-bounds or non-integer quantities", () => {
    for (const badQty of [0, -1, 100, 1.5, NaN]) {
      const res = ExpressX402Schema.safeParse({
        ...validPayload,
        quantity: badQty,
      })
      assert.equal(res.success, false, `Expected quantity ${String(badQty)} to fail`)
    }
  })

  it("rejects short shippingAddress (< 5 chars) and short municipality (< 2 chars)", () => {
    const shortAddr = ExpressX402Schema.safeParse({
      ...validPayload,
      shippingAddress: "Cll1",
    })
    assert.equal(shortAddr.success, false)

    const shortMuni = ExpressX402Schema.safeParse({
      ...validPayload,
      municipality: "M",
    })
    assert.equal(shortMuni.success, false)
  })
})

describe("Static security & x402 protocol guards on express-x402 route", () => {
  it("validates incoming payload with ExpressX402Schema.safeParse", () => {
    assert.match(ROUTE_SOURCE, /ExpressX402Schema\.safeParse\(/)
  })

  it("enforces authentication and buyer role === 'client'", () => {
    assert.match(ROUTE_SOURCE, /auth\.getUser\(\)/)
    assert.match(ROUTE_SOURCE, /role\s*!==\s*["']client["']/)
    assert.match(ROUTE_SOURCE, /status:\s*401/)
    assert.match(ROUTE_SOURCE, /status:\s*403/)
  })

  it("prevents self-purchase and reserves stock atomically via reserve_stock RPC", () => {
    assert.match(ROUTE_SOURCE, /product\.owner_id\s*===\s*user\.id/)
    assert.match(ROUTE_SOURCE, /rpc\(["']reserve_stock["']/)
  })

  it("emits HTTP 402 Payment Required with x402 + MiniPay headers", () => {
    assert.match(ROUTE_SOURCE, /status:\s*402/)
    assert.match(ROUTE_SOURCE, /buildX402ChallengeHeaders\(/)
    assert.match(ROUTE_SOURCE, /buildMiniPayChallengeExtension\(/)
  })

  it("protects Ley 1581 PII via encrypted delivery_vault and never logs raw shipping addresses", () => {
    assert.match(ROUTE_SOURCE, /encryptVaultData\(/)
    assert.match(ROUTE_SOURCE, /computeSaltedHash\(/)
    assert.match(ROUTE_SOURCE, /maskAddress\(/)

    const consoleLines = ROUTE_SOURCE.split("\n").filter((line) =>
      /console\.(log|info|warn|error|debug)/.test(line),
    )
    for (const line of consoleLines) {
      assert.doesNotMatch(
        line,
        /shippingAddress|municipality|combinedAddress|normAddress/,
        `Raw PII must never appear in console logs: ${line}`,
      )
    }
  })
})
