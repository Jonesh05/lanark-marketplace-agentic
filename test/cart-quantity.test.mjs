import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  evaluateCartQuantity,
  clampInputQuantity,
  normalizeAvailableStock,
  MAX_CART_LINE_QUANTITY,
} = jiti("../domain/value-objects/cart-quantity.ts")

describe("Domain: CartQuantity stock-safe retail & wholesale invariants", () => {
  it("rejects negative, NaN, Infinity, float, and oversized quantities", () => {
    for (const bad of [-1, -100, NaN, Infinity, 1.5, MAX_CART_LINE_QUANTITY + 1, "5", null]) {
      const strict = evaluateCartQuantity({ requested: bad, availableStock: 20, mode: "strict" })
      assert.equal(strict.kind, "rejected")
      assert.equal(strict.reason, "invalid_quantity")

      const clamped = evaluateCartQuantity({ requested: bad, availableStock: 20, mode: "clamp" })
      assert.equal(clamped.kind, "rejected")
      assert.equal(clamped.reason, "invalid_quantity")
    }
  })

  it("maps quantity 0 to explicit remove decision regardless of stock", () => {
    assert.deepEqual(
      evaluateCartQuantity({ requested: 0, availableStock: 10, mode: "strict" }),
      { kind: "remove", quantity: 0 },
    )
    assert.deepEqual(
      evaluateCartQuantity({ requested: 0, availableStock: 0, mode: "strict" }),
      { kind: "remove", quantity: 0 },
    )
  })

  it("rejects any positive quantity when stock is 0 or negative", () => {
    assert.deepEqual(
      evaluateCartQuantity({ requested: 1, availableStock: 0, mode: "strict" }),
      { kind: "rejected", reason: "out_of_stock", availableStock: 0 },
    )
    assert.deepEqual(
      evaluateCartQuantity({ requested: 1, availableStock: -5, mode: "clamp" }),
      { kind: "rejected", reason: "out_of_stock", availableStock: 0 },
    )
  })

  it("rejects exceeding stock in strict mode and clamps cleanly in clamp mode", () => {
    assert.deepEqual(
      evaluateCartQuantity({ requested: 12, availableStock: 5, mode: "strict" }),
      { kind: "rejected", reason: "exceeds_stock", availableStock: 5 },
    )
    assert.deepEqual(
      evaluateCartQuantity({ requested: 12, availableStock: 5, mode: "clamp" }),
      { kind: "set", quantity: 5, clamped: true, availableStock: 5 },
    )
  })

  it("allows exact wholesale boundary quantities within stock", () => {
    assert.deepEqual(
      evaluateCartQuantity({ requested: 50, availableStock: 50, mode: "strict" }),
      { kind: "set", quantity: 50, clamped: false, availableStock: 50 },
    )
    assert.equal(clampInputQuantity(75, 40), 40)
    assert.equal(clampInputQuantity(-3, 40), 0)
    assert.equal(normalizeAvailableStock(12.9), 12)
  })
})
