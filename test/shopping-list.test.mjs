import { after, describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

// Production GET/POST, with only framework/session boundaries doubled.
const productionJiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { productUnitPriceWeiStr } = productionJiti("../lib/pricing.ts")
const doubles = mkdtempSync(join(tmpdir(), "lanark-shopping-list-"))
writeFileSync(join(doubles, "next-server.cjs"), "module.exports = { NextResponse: { json: (body, init) => Response.json(body, init) } }\n")
writeFileSync(join(doubles, "route-client.cjs"), "module.exports = { createRouteHandlerClient: async () => ({ supabase: globalThis.__shoppingListTest.client, createResponse: (body, init) => Response.json(body, init) }) }\n")
writeFileSync(join(doubles, "pricing.cjs"), `
module.exports = { productUnitPriceWeiStr: (...args) => {
  globalThis.__shoppingListTest.priceCalls.push(args)
  if (globalThis.__shoppingListTest.priceError) throw new Error("conversion unavailable")
  return globalThis.__shoppingListTest.priceHelper(...args)
} }
`)
after(() => {
  rmSync(doubles, { recursive: true, force: true })
  delete globalThis.__shoppingListTest
})
const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "next/server": join(doubles, "next-server.cjs"),
    "@/lib/supabase/route": join(doubles, "route-client.cjs"),
    "@/lib/pricing": join(doubles, "pricing.cjs"),
    "@": process.cwd(),
  },
})
const { GET, POST, PUT } = jiti("../app/api/shopping-list/route.ts")

const BUYER = "11111111-1111-4111-8111-111111111111"
const SELLER = "22222222-2222-4222-8222-222222222222"
const PRODUCT = "33333333-3333-4333-8333-333333333333"
const listing = (overrides = {}) => ({
  id: PRODUCT, shopkeeper_id: SELLER, price_cents: 1_250_000, currency: "COP",
  price_USDM: null, stock: 10, active: true, ...overrides,
})
const ok = (data) => ({ data, error: null })
const failure = () => ({ data: null, error: { code: "42501", message: "private database details" } })

function install({
  user = { id: BUYER }, authError = null, profile = ok({ role: "client" }),
  product = ok(listing()), existingCart = null, existingItem = null, cartItems = ok([]), priceError = false,
} = {}) {
  const calls = []
  const answer = (call) => {
    const operation = (name) => call.ops.find(([method]) => method === name)
    if (call.table === "profiles") return profile
    if (call.table === "products") return product
    if (call.table === "carts") return ok(operation("insert") ? { id: "cart-1" } : existingCart)
    if (call.table === "cart_items") {
      const del = operation("delete")
      if (del) return ok(null)
      const write = operation("insert") ?? operation("update")
      if (write) return ok({ id: "item-1", ...write[1][0] })
      return operation("maybeSingle") ? ok(existingItem) : cartItems
    }
    throw new Error(`Unexpected table: ${call.table}`)
  }
  const client = {
    auth: { getUser: async () => ({ data: { user }, error: authError }) },
    from(table) {
      const call = { table, ops: [] }
      calls.push(call)
      const query = new Proxy({}, {
        get(_target, method) {
          if (method === "then") return (resolve, reject) => Promise.resolve().then(() => answer(call)).then(resolve, reject)
          return (...args) => { call.ops.push([method, args]); return query }
        },
      })
      return query
    },
  }
  const state = { client, calls, priceCalls: [], priceError, priceHelper: productUnitPriceWeiStr }
  globalThis.__shoppingListTest = state
  return state
}

const writes = (state) => state.calls.filter((call) => call.ops.some(([method]) => ["insert", "update", "upsert", "delete"].includes(method)))
const argsOf = (call, method) => call.ops.find(([name]) => name === method)[1]
const post = (extra = {}) => POST(new Request("http://localhost/api/shopping-list", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ product_id: PRODUCT, quantity: 2, ...extra }),
}))
const noCartAccess = (state) => {
  assert.equal(writes(state).length, 0)
  assert.equal(state.calls.some((call) => ["carts", "cart_items"].includes(call.table)), false)
}

describe("shopping-list GET read-only behavior", () => {
  it("returns 200 empty unauthenticated payload with zero DB calls when unauthenticated", async () => {
    for (const session of [{ user: null }, { authError: { message: "expired" } }]) {
      const state = install(session)
      const response = await GET()
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { ok: true, authenticated: false, items: [] })
      assert.equal(state.calls.length, 0)
      assert.equal(writes(state).length, 0)
    }
  })

  it("returns 200 empty authenticated payload with zero writes when user has no open cart", async () => {
    const state = install({ existingCart: null })
    const response = await GET()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, authenticated: true, items: [] })
    assert.deepEqual(state.calls.map((call) => call.table), ["carts"])
    assert.equal(writes(state).length, 0)
  })

  it("returns existing open cart items for an authenticated user without creating or modifying rows", async () => {
    const items = [
      {
        id: "item-1",
        cart_id: "cart-1",
        product_id: PRODUCT,
        quantity: 3,
        products: { title: "Café", image_url: null, thumbnail_url: null, price_cop: 12500 },
      },
    ]
    const state = install({ existingCart: { id: "cart-1" }, cartItems: ok(items) })
    const response = await GET()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, authenticated: true, items })
    assert.deepEqual(state.calls.map((call) => call.table), ["carts", "cart_items"])
    assert.deepEqual(argsOf(state.calls[1], "eq"), ["cart_id", "cart-1"])
    assert.equal(writes(state).length, 0)
  })
})

describe("shopping-list POST authorization and pre-write validation", () => {
  it("denies unauthenticated or failed sessions without querying a cart", async () => {
    for (const session of [{ user: null }, { authError: { message: "expired" } }]) {
      const state = install(session)
      assert.equal((await post()).status, 401)
      assert.equal(state.calls.length, 0)
      assert.equal(state.priceCalls.length, 0)
    }
  })

  it("denies sellers, unknown roles, and missing profiles before product/pricing/cart access", async () => {
    for (const profile of [null, {}, { role: "shopkeeper" }, { role: "trader" }, { role: "admin" }]) {
      const state = install({ profile: ok(profile) })
      const response = await post({ role: "client", buyer_id: "forged" })
      assert.equal(response.status, 403)
      assert.equal((await response.json()).ok, false)
      assert.deepEqual(state.calls.map((call) => call.table), ["profiles"])
      assert.deepEqual(argsOf(state.calls[0], "eq"), ["id", BUYER])
      assert.equal(state.priceCalls.length, 0)
      noCartAccess(state)
    }
  })

  it("fails closed on profile lookup errors without leaking database messages", async () => {
    const state = install({ profile: failure() })
    const response = await post()
    assert.equal(response.status, 500)
    assert.doesNotMatch(JSON.stringify(await response.json()), /private database|42501/)
    assert.equal(state.priceCalls.length, 0)
    noCartAccess(state)
  })

  it("denies self-purchase even for a client profile before invoking pricing", async () => {
    const state = install({ product: ok(listing({ shopkeeper_id: BUYER })) })
    const response = await post()
    assert.equal(response.status, 403)
    assert.match((await response.json()).error, /propios productos/)
    assert.equal(state.priceCalls.length, 0)
    noCartAccess(state)
  })

  it("rejects invalid cents/currencies even with a positive explicit price override, before the amount helper", async () => {
    const invalid = [
      ...[0, -1, null, undefined, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, "12500"].map((price_cents) => ({ price_cents })),
      ...["EUR", "cop", "", null, undefined].map((currency) => ({ currency })),
    ]
    for (const fields of invalid) {
      const state = install({ product: ok(listing({ ...fields, price_USDM: "10" })) })
      assert.equal((await post()).status, 409)
      assert.equal(state.priceCalls.length, 0)
      noCartAccess(state)
    }
  })

  it("does not create a cart if canonical amount calculation fails", async () => {
    const state = install({ priceError: true })
    assert.equal((await post()).status, 409)
    assert.equal(state.priceCalls.length, 1)
    noCartAccess(state)
  })

  it("allows a verified client to create a cart and add another merchant's valid listing", async () => {
    const state = install()
    const response = await post({ shopkeeper_id: BUYER, unit_price_USDM_wei: "1" })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).ok, true)
    const mutations = writes(state)
    assert.deepEqual(mutations.map((call) => call.table), ["carts", "cart_items"])
    assert.deepEqual(argsOf(mutations[0], "insert")[0], { user_id: BUYER, status: "open" })
    assert.deepEqual(argsOf(mutations[1], "insert")[0], {
      cart_id: "cart-1", product_id: PRODUCT, shopkeeper_id: SELLER, quantity: 2,
      unit_price_cents: 1_250_000, currency: "COP",
      unit_price_USDM_wei: productUnitPriceWeiStr(1_250_000, "COP", null),
    })
    assert.equal(state.priceCalls.length, 1)
  })

  it("retains valid client quantity increments on an existing item", async () => {
    const state = install({
      existingCart: { id: "cart-1" }, existingItem: { id: "item-1", quantity: 2 },
      product: ok(listing({ currency: "USD", price_cents: 1250 })),
    })
    assert.equal((await post()).status, 200)
    const update = state.calls.find((call) => call.ops.some(([method]) => method === "update"))
    assert.equal(argsOf(update, "update")[0].quantity, 4)
    assert.equal(argsOf(update, "update")[0].unit_price_USDM_wei, productUnitPriceWeiStr(1250, "USD", null))
    assert.deepEqual(writes(state).map((call) => call.table), ["cart_items"])
  })
})

describe("shopping-list PUT stock-safe validation", () => {
  const ITEM_ID = "44444444-4444-4444-8444-444444444444"
  const put = (quantity) => PUT(new Request("http://localhost/api/shopping-list", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: ITEM_ID, quantity }),
  }))

  it("rejects negative quantities with HTTP 400 before DB access", async () => {
    const state = install()
    const res = await put(-2)
    assert.equal(res.status, 400)
    assert.equal(state.calls.length, 0)
  })

  it("deletes the cart row cleanly when quantity is set to 0", async () => {
    const state = install({ existingItem: { id: ITEM_ID, product_id: PRODUCT } })
    const res = await put(0)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true, removed: true })
    assert.equal(writes(state).length, 1)
  })

  it("rejects quantities exceeding live product stock with HTTP 409 and availableStock", async () => {
    const state = install({
      existingItem: { id: ITEM_ID, product_id: PRODUCT },
      product: ok(listing({ stock: 5 })),
    })
    const res = await put(9)
    assert.equal(res.status, 409)
    const body = await res.json()
    assert.equal(body.ok, false)
    assert.equal(body.code, "insufficient_stock")
    assert.equal(body.availableStock, 5)
    assert.equal(writes(state).length, 0)
  })

  it("updates quantity and authoritative price when within live stock", async () => {
    const state = install({
      existingItem: { id: ITEM_ID, product_id: PRODUCT },
      product: ok(listing({ stock: 10, price_cents: 1_250_000, currency: "COP" })),
    })
    const res = await put(7)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.availableStock, 10)
    const update = state.calls.find((call) => call.ops.some(([method]) => method === "update"))
    assert.equal(argsOf(update, "update")[0].quantity, 7)
  })
})
