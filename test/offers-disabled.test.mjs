import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { buildTools } = jiti("../lib/agent/tools.ts")
const { placeOffer, decideOffer } = jiti("../app/actions/offers.ts")
const productId = "44444444-4444-4444-8444-444444444444"

describe("retired offer entrypoints", () => {
  it("server actions refuse without inspecting even malformed legacy input", async () => {
    const form = new Proxy({}, { get() { throw new Error("Disabled actions must not inspect input") } })
    assert.deepEqual(await placeOffer(form), { ok: false, error: "offers_disabled" })
    assert.deepEqual(await decideOffer("", "accepted"), { ok: false, error: "offers_disabled" })
    assert.deepEqual(await decideOffer(productId, "rejected"), { ok: false, error: "offers_disabled" })
  })

  for (const [role, isGuest] of [["client", true], ["client", false], ["shopkeeper", false]]) {
    it(`legacy agent offer tools refuse with no database/log/order access (${role}, guest=${isGuest})`, async () => {
      const supabase = new Proxy({}, { get() { throw new Error("Disabled tools must not access database") } })
      const tools = buildTools({ supabase, userId: "test-user", threadId: "test", role, isGuest })
      for (const [name, input] of [
        ["placeOffer", { productId, qty: 1, amountUSDM: 1 }],
        ["decideOffer", { offerId: productId, decision: "accepted" }],
        ["decideOffer", { offerId: productId, decision: "rejected" }],
      ]) {
        assert.equal(tools[name].inputSchema.safeParse(input).success, true)
        const result = await tools[name].execute(input)
        assert.equal(result.ok, false)
        assert.equal(result.error, "offers_disabled")
      }
      const advice = await tools.getPricingBandAdvice.execute({ productId, currentPriceUSDM: 10 })
      assert.equal(advice.ok, false)
      assert.equal(advice.expectedLiftPct, null)
    })
  }

  it("history remains read-only and scoped to the authenticated role/owner", async () => {
    for (const role of ["client", "shopkeeper"]) {
      const calls = []
      const history = [{ id: "old", status: "accepted", amount_USDM_wei: "100" }]
      const query = {
        select(value) { calls.push(["select", value]); return query },
        order() { return query },
        limit() { return query },
        eq(key, value) { calls.push(["eq", key, value]); return query },
        then(resolve) { return Promise.resolve({ data: history, error: null }).then(resolve) },
      }
      const supabase = {
        from(table) { assert.equal(table, "offers"); return query },
      }
      const tools = buildTools({ supabase, userId: "test-owner", threadId: "test", role, isGuest: false })
      assert.deepEqual(await tools.getMyOffers.execute({ status: "accepted", limit: 10 }), { items: history })
      assert.ok(calls.some((call) => call[1] === (role === "client" ? "client_id" : "products.shopkeeper_id") && call[2] === "test-owner"))
      assert.ok(calls.some((call) => call[1] === "status" && call[2] === "accepted"))
    }
  })

  it("guests cannot read historical offers", async () => {
    const supabase = new Proxy({}, { get() { throw new Error("Guest cannot query history") } })
    const tools = buildTools({ supabase, userId: "guest", threadId: "test", role: "client", isGuest: true })
    const result = await tools.getMyOffers.execute({ status: "any", limit: 10 })
    assert.equal(result.requiresAuth, true)
    assert.deepEqual(result.items, [])
  })
})

describe("retirement deployment guards (static; SQL is not executed)", () => {
  it("retains compatibility validation but omits retired tools from advertised chat tools", () => {
    const source = readFileSync(new URL("../app/api/chat/route.ts", import.meta.url), "utf8")
    assert.match(source, /tools: allTools/)
    assert.match(source, /const \{ placeOffer, decideOffer, getPricingBandAdvice, \.\.\.shopkeeperTools \} = allTools/)
    assert.match(source, /role === "shopkeeper" \? shopkeeperTools : clientTools/)
    assert.doesNotMatch(source.slice(source.indexOf("const clientTools"), source.indexOf("// Keep legacy tools")), /placeOffer:|decideOffer:|getPricingBandAdvice:/)
    assert.doesNotMatch(source, /82%|18\.5|OFFERS ARE EXCEPTIONAL/)
    assert.match(source, /BUYER OFFERS ARE DISABLED, without exceptions/)
  })

  it("adds a guarded final-row trigger without destructive data operations or order changes", () => {
    const source = readFileSync(new URL("../sql/2026_11_14_offers_disabled.sql", import.meta.url), "utf8")
    const sql = source.replace(/--[^\n]*/g, "")
    assert.match(sql, /IF TG_OP = 'INSERT' THEN/)
    assert.match(sql, /NEW\.status::text = 'accepted'\s+AND NEW\.status IS DISTINCT FROM OLD\.status/)
    assert.match(sql, /AFTER INSERT OR UPDATE ON public\.offers/)
    assert.match(sql, /IF NOT EXISTS[\s\S]*pg_trigger/)
    assert.match(sql, /RAISE EXCEPTION 'offers_disabled'/)
    assert.doesNotMatch(sql, /\b(?:DROP|DELETE|TRUNCATE)\b|UPDATE\s+(?:public\.)?(?:orders|offers)\s+SET|\borders\b/i)
  })
})
