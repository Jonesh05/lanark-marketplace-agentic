import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { buildTools, addProductToAgentCart, AgentCartInputSchema } = jiti("../lib/agent/tools.ts")
const { reviewDeliveryStructure, ROAD_TYPES } = jiti("../lib/address/structure.ts")
const BUYER = "11111111-1111-4111-8111-111111111111"
const SELLER = "22222222-2222-4222-8222-222222222222"
const PRODUCT = "33333333-3333-4333-8333-333333333333"
const CART = "44444444-4444-4444-8444-444444444444"
const ok = (data) => ({ data, error: null })
const failed = (code = "42501", message = "private diagnostic") => ({ data: null, error: { code, message } })
const operation = (call, name) => call.ops.find(([method]) => method === name)?.[1]?.[0]
const writes = (state, table = "cart_items") => state.calls.filter((call) =>
  call.table === table && call.ops.some(([method]) => ["insert", "update", "upsert", "delete"].includes(method)))

/** Recording double for the production tools, never a database or payment call. */
function recording(options = {}) {
  const calls = []
  let cartReads = 0
  const product = {
    id: PRODUCT, title: "Catalog item", price_cents: 1500, currency: "USD",
    price_USDM: "0.123456789012345678", shopkeeper_id: SELLER, stock: 10, active: true,
    ...options.product,
  }
  const answer = (call) => {
    if (call.table === "agent_actions") return ok(null)
    if (call.table === "profiles") return options.profileError ?? ok(options.profile === undefined ? { role: "client" } : options.profile)
    if (call.table === "products") return options.productError ?? ok(options.noProduct ? null : product)
    if (call.table === "public_catalog") return options.searchError ?? ok(options.catalog ?? [])
    if (call.table === "carts") {
      if (operation(call, "insert")) return options.cartRace ? failed("23505") : ok({ id: CART })
      cartReads++
      return options.cartError ?? ok(options.noCart && (!options.cartRace || cartReads === 1) ? null : { id: CART })
    }
    if (call.table === "cart_items") {
      const payload = operation(call, "insert") ?? operation(call, "update")
      if (!payload) return options.itemError ?? ok(operation(call, "select") === "*, products(title)" ? [] : options.existingItem ?? null)
      if (options.legacy && "unit_price_USDM_wei" in payload) return failed("PGRST204", "missing column unit_price_USDM_wei")
      if (options.missingBothPriceColumns && "unit_price_cusd_wei" in payload) return failed("42703", "missing column unit_price_cusd_wei")
      if (options.writeThrows) throw new Error("private diagnostic")
      if (options.writeError) return options.writeError
      return ok(options.unconfirmed ? null : { id: "item-1", quantity: payload.quantity })
    }
    throw new Error(`Unexpected table: ${call.table}`)
  }
  const supabase = {
    from(table) {
      const call = { table, ops: [] }
      calls.push(call)
      const query = new Proxy({}, { get(_target, method) {
        if (method === "then") return (resolve, reject) => Promise.resolve().then(() => answer(call)).then(resolve, reject)
        return (...args) => { call.ops.push([method, args]); return query }
      } })
      return query
    },
    rpc() { throw new Error("Unexpected mutation: checkout must be blocked") },
  }
  const deps = { supabase, userId: BUYER, role: "client", threadId: "cart-test", ...options.deps }
  return { calls, deps, tools: buildTools(deps) }
}

describe("production agent cart writes", () => {
  it("requires explicit valid quantities even when execute is called directly", async () => {
    for (const input of [{ productId: PRODUCT }, { productId: PRODUCT, quantity: 0 }, { productId: PRODUCT, quantity: 1.5 }, { productId: "invalid", quantity: 1 }]) {
      const state = recording()
      assert.equal(AgentCartInputSchema.safeParse(input).success, false)
      assert.equal((await addProductToAgentCart(state.deps, input)).error, "invalid_input")
      assert.equal(state.calls.length, 0)
    }
  })
  it("writes verified server price as exact wei, not model price", async () => {
    const state = recording({ noCart: true })
    const result = await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 2, price: 1 })
    assert.equal(result.ok, true)
    assert.equal(result.quantity, 2)
    const payload = operation(writes(state)[0], "insert")
    assert.equal(payload.unit_price_USDM_wei, "123456789012345678")
    assert.equal(payload.unit_price_cents, 1500)
    assert.equal(payload.shopkeeper_id, SELLER)
    assert.equal(payload.cart_id, CART)
    assert.equal(operation(writes(state, "carts")[0], "insert").user_id, BUYER)
  })
  it("supports both legacy product price and legacy cart price column, insert and update", async () => {
    for (const existingItem of [null, { id: "existing", quantity: 3 }]) {
      const state = recording({ legacy: true, existingItem, product: { price_USDM: null, price_cusd: "0.123456789012345678" } })
      const result = await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 2 })
      assert.equal(result.ok, true)
      assert.equal(result.quantity, existingItem ? 5 : 2)
      assert.equal(writes(state).length, 2)
      const payload = operation(writes(state)[1], existingItem ? "update" : "insert")
      assert.equal(payload.unit_price_cusd_wei, "123456789012345678")
      assert.equal("unit_price_USDM_wei" in payload, false)
      assert.equal(payload.unit_price_cents, 1500)
    }
  })
  it("re-reads a concurrent open cart instead of guessing an upsert target", async () => {
    const state = recording({ noCart: true, cartRace: true })
    assert.equal((await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })).ok, true)
    assert.equal(writes(state, "carts").length, 1)
    assert.equal(state.calls.some((call) => call.ops.some(([method]) => method === "upsert")), false)
  })
  it("does not replay the same mutation within one model turn", async () => {
    const state = recording()
    const input = { productId: PRODUCT, quantity: 2 }
    const first = await state.tools.addToCart.execute(input)
    assert.deepEqual(await state.tools.addToCart.execute(input), first)
    assert.equal(writes(state).length, 1)
  })
  it("coalesces simultaneous identical tool calls before either write finishes", async () => {
    const state = recording()
    const input = { productId: PRODUCT, quantity: 2 }
    const results = await Promise.all([state.tools.addToCart.execute(input), state.tools.addToCart.execute(input)])
    assert.deepEqual(results[0], results[1])
    assert.equal(writes(state).length, 1)
  })
})

describe("production agent denial and recovery", () => {
  it("denies guests, wrong roles, unknown profiles and self purchase before cart access", async () => {
    for (const options of [
      { deps: { userId: null, isGuest: true } }, { deps: { role: "shopkeeper" } },
      { profile: null }, { profile: { role: "admin" } }, { profileError: failed() },
      { product: { shopkeeper_id: BUYER } },
    ]) {
      const state = recording(options)
      const result = await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })
      assert.equal(result.ok, false)
      assert.equal(state.calls.some((call) => ["carts", "cart_items"].includes(call.table)), false)
    }
  })
  it("rejects invalid prices, unavailable products and stock without opening a cart", async () => {
    for (const product of [
      { price_cents: 0 }, { price_cents: -1 }, { price_cents: 1.5 }, { price_cents: Number.MAX_SAFE_INTEGER + 1 },
      { currency: "EUR" }, { stock: 0 }, { active: false },
    ]) {
      const state = recording({ product, noCart: true })
      assert.equal((await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })).ok, false)
      assert.equal(writes(state, "carts").length, 0)
      assert.equal(writes(state).length, 0)
    }
  })
  it("does not mistake failed cart/item reads for absence or create duplicate items", async () => {
    for (const options of [{ cartError: failed() }, { itemError: failed() }]) {
      const state = recording(options)
      const result = await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })
      assert.equal(result.ok, false)
      assert.equal(writes(state).length, 0)
      assert.equal(writes(state, "carts").length, 0)
      assert.doesNotMatch(JSON.stringify(result), /private diagnostic/)
    }
  })
  it("does not silently clamp the user's requested quantity", async () => {
    const state = recording({ existingItem: { id: "existing", quantity: 9 } })
    assert.equal((await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 2 })).error, "insufficient_stock")
    assert.equal(writes(state).length, 0)
  })
  it("stops uncertain writes, permits read-only recovery, blocks checkout and suppresses raw diagnostics", async () => {
    for (const options of [{ writeError: failed() }, { writeThrows: true }, { unconfirmed: true }]) {
      const state = recording(options)
      const input = { productId: PRODUCT, quantity: 2 }
      const result = await state.tools.addToCart.execute(input)
      assert.equal(result.ok, false)
      assert.equal(result.nextStep, "view_cart_before_retry")
      assert.deepEqual(await state.tools.addToCart.execute(input), result)
      assert.equal(writes(state).length, 1)
      const recovered = await state.tools.viewCart.execute({})
      assert.equal(recovered.ok, true)
      const checkout = await state.tools.checkoutCart.execute({ shippingAddress: "" })
      assert.equal(checkout.error, "cart_needs_review")
      assert.doesNotMatch(JSON.stringify([result, state.calls.filter((call) => call.table === "agent_actions")]), /private diagnostic/)
    }
  })
  it("does not use the legacy fallback for non-schema failures mentioning the column", async () => {
    const state = recording({ writeError: failed("42501", "permission denied for unit_price_USDM_wei") })
    assert.equal((await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })).ok, false)
    assert.equal(writes(state).length, 1)
  })
  it("identifies the external schema blocker without leaking column errors or retrying again", async () => {
    const state = recording({ legacy: true, missingBothPriceColumns: true })
    const result = await state.tools.addToCart.execute({ productId: PRODUCT, quantity: 1 })
    assert.equal(result.error, "cart_price_schema_unavailable")
    assert.equal(result.mutationState, "not_applied")
    assert.equal(writes(state).length, 2)
    assert.doesNotMatch(JSON.stringify(result), /42703|unit_price_cusd_wei/)
  })
  it("returns a lookup failure rather than an empty cart", async () => {
    const state = recording({ cartError: failed() })
    assert.equal((await state.tools.viewCart.execute({})).error, "cart_read_failed")
  })
})

describe("grounded catalog and private address guidance", () => {
  it("keeps same-title merchants distinct on the public projection", async () => {
    const rows = [
      { id: PRODUCT, title: "Catalog item", store_name: "Merchant A", price_cents: 1500, currency: "USD", stock: 2 },
      { id: SELLER, title: "Catalog item", store_name: "Merchant B", price_cents: 1900, currency: "USD", stock: 3 },
    ]
    const state = recording({ catalog: rows })
    const result = await state.tools.searchProducts.execute({ query: "Catalog item", category: null, brand: null, maxPrice: null, limit: 8 })
    assert.equal(result.items.length, 2)
    assert.deepEqual(result.items.map((item) => item.storeName), ["Merchant A", "Merchant B"])
    assert.equal(state.calls.some((call) => call.table === "products"), false)
  })
  it("does not substitute unrelated listings when catalog read fails", async () => {
    const state = recording({ searchError: failed() })
    const result = await state.tools.searchProducts.execute({ query: "Catalog item", category: null, brand: null, maxPrice: null, limit: 8 })
    assert.equal(result.ok, false)
    assert.equal(result.error, "catalog_read_failed")
    assert.equal(state.calls.filter((call) => call.table === "public_catalog").length, 1)
  })
  it("guides missing structure without returning or logging raw input", async () => {
    assert.deepEqual(ROAD_TYPES, ["Calle", "Carrera", "Avenida", "Diagonal", "Transversal", "Rural / otra"])
    const state = recording()
    const result = await state.tools.reviewDeliveryAddress.execute({ addressLine: "", municipality: null, roadType: null })
    assert.equal(result.readyForReview, false)
    assert.ok(result.missing.includes("municipality"))
    assert.ok(result.missing.includes("road_type"))
    assert.equal("addressLine" in result, false)
    assert.equal(state.calls.length, 0)
    const rural = reviewDeliveryStructure({ addressLine: "", municipality: null, roadType: "Rural / otra" })
    assert.ok(rural.missing.includes("rural_reference"))
    assert.equal(rural.missing.includes("number"), false)
    assert.match(rural.note, /No confirma/)
  })
  it("blocks incomplete delivery before checkout without address fixtures or RPC calls", async () => {
    const state = recording()
    const result = await state.tools.checkoutCart.execute({ shippingAddress: "", municipality: "" })
    assert.equal(result.error, "delivery_details_incomplete")
    assert.equal(state.calls.length, 0)
  })
  it("keeps purchase/privacy and honest-recovery directives in the production route", () => {
    const route = readFileSync(new URL("../app/api/chat/route.ts", import.meta.url), "utf8")
    assert.match(route, /Never merge them or silently select one/)
    assert.match(route, /Do not collect a street address before resolving the product/)
    assert.match(route, /viewCart to inspect current quantities/)
    assert.match(route, /ask only for missing city/)
    assert.doesNotMatch(route, /savedAddress|savedPhone|console\.error/)
  })
  it("keeps UI catalog links tool-grounded and removes fake fulfillment claims", () => {
    const ui = readFileSync(new URL("../components/chat-ui.tsx", import.meta.url), "utf8")
    assert.match(ui, /catalogChoices\(out\?\.items\)/)
    assert.match(ui, /UUID\.test\(row\.id\)/)
    assert.match(ui, /purchaseFailed/)
    assert.match(ui, /SafeAssistantText/)
    assert.doesNotMatch(ui, /dangerouslySetInnerHTML|lucide-react|Comercio Verificado|SMS \/ WhatsApp enviado|Tiempo estimado/)
  })
})
