import { describe, it, beforeEach, afterEach, after } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import createJiti from "jiti"

// ============================================================================
// Shared jiti Loader & Framework Test Doubles
// ============================================================================

const doublesDir = mkdtempSync(join(tmpdir(), "lanark-product-write-idempotency-"))
writeFileSync(
  join(doublesDir, "next-cache.cjs"),
  "module.exports = { revalidatePath: (path) => { globalThis.__productWriteIdemTest?.revalidated.push(path) } }\n",
)
writeFileSync(
  join(doublesDir, "next-navigation.cjs"),
  "module.exports = { redirect: (to) => { throw new Error(`redirect:${to}`) } }\n",
)
writeFileSync(
  join(doublesDir, "supabase-server.cjs"),
  "module.exports = { createClient: async () => globalThis.__productWriteIdemTest.client }\n",
)
after(() => rmSync(doublesDir, { recursive: true, force: true }))

// Use a single jiti loader so module-level singletons (e.g., D6 audit sink)
// are shared identically between production actions, agent tools, and tests.
const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "next/cache": join(doublesDir, "next-cache.cjs"),
    "next/navigation": join(doublesDir, "next-navigation.cjs"),
    "@/lib/supabase/server": join(doublesDir, "supabase-server.cjs"),
    "@": process.cwd(),
  },
})

const {
  PRODUCT_SKU_PATTERN,
  PRODUCT_IDEMPOTENCY_KEY_PATTERN,
  MAX_PRODUCT_VARIANT_LENGTH,
  normalizeProductSku,
  normalizeProductVariant,
  normalizeIdempotencyKey,
  buildSkuVariantIdentityKey,
  buildIdempotencyScopeKey,
  buildConcurrentCreateLockKey,
  matchesSkuVariantIdentity,
  computeCreatePayloadFingerprint,
} = jiti("../domain/value-objects/product-write-identity.ts")

const {
  executeProtectedProductCreate,
  isMissingColumnError,
  isUniqueViolationError,
  resetProductWriteGuardStateForTesting,
} = jiti("../application/catalog/product-write-guard.ts")

const {
  setDefaultPublicationAuditSinkForTesting,
} = jiti("../application/catalog/publication-completeness-audit.ts")

const { createProduct } = jiti("../app/actions/products.ts")
const { buildTools } = jiti("../lib/agent/tools.ts")

// ============================================================================
// Constants & Helpers
// ============================================================================

const MERCHANT_A = "11111111-1111-4111-8111-111111111111"
const MERCHANT_B = "22222222-2222-4222-8222-222222222222"
const STORE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const STORE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function matchesPostgresIlike(candidate, pattern) {
  if (typeof candidate !== "string") return false
  let regexSource = "^"
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === "%") regexSource += ".*"
    else if (ch === "_") regexSource += "."
    else regexSource += escapeRegex(ch)
  }
  regexSource += "$"
  return new RegExp(regexSource, "i").test(candidate)
}

function projectRow(row, columns) {
  if (!columns || columns.trim() === "*") {
    return { ...row }
  }
  const out = {}
  for (const rawCol of columns.split(",")) {
    const col = rawCol.trim()
    if (col.length > 0 && col in row) {
      out[col] = row[col]
    }
  }
  return out
}

function missingColumnError(column, code = "42703") {
  if (code === "PGRST204") {
    return {
      code: "PGRST204",
      message: `Could not find the '${column}' column of 'products' in the schema cache`,
      details: null,
      hint: null,
    }
  }
  return {
    code: "42703",
    message: `column products.${column} does not exist`,
    details: null,
    hint: null,
  }
}

/**
 * In-memory stateful Supabase double for zero-DB, zero-network verification.
 * Supports:
 * - `.from("products").select().eq().ilike().limit()`
 * - `.from("products").insert(record)` and `.insert(record).select(cols).single()`
 * - `profiles`, `stores`, `audit_log`, `agent_actions`
 * - Latency hooks for real `Promise.all` concurrency tests
 * - Simulated `23505` unique constraint races
 * - Simulated `42703` / `PGRST204` missing-column schema-cache errors
 * - Multi-merchant isolation via `db.clientFor(merchantId)`
 */
function createStatefulSupabaseDb(options = {}) {
  const state = {
    products: (options.initialProducts ?? []).map((row) => ({ ...row })),
    auditLog: [],
    agentActions: [],
    profiles: new Map([
      [MERCHANT_A, { id: MERCHANT_A, role: "shopkeeper" }],
      [MERCHANT_B, { id: MERCHANT_B, role: "shopkeeper" }],
      ...(options.profiles ?? []),
    ]),
    stores: new Map([
      [MERCHANT_A, [{ id: STORE_A, owner_id: MERCHANT_A }]],
      [MERCHANT_B, [{ id: STORE_B, owner_id: MERCHANT_B }]],
      ...(options.stores ?? []),
    ]),
    calls: [],
    revalidated: [],
    nextId: 1,
    missingColumns: new Set(options.missingColumns ?? []),
    missingColumnErrorCode: options.missingColumnErrorCode ?? "42703",
    insertDelayMs: options.insertDelayMs ?? 0,
    onBeforeInsert: options.onBeforeInsert ?? null,
    onBeforeProductSelect: options.onBeforeProductSelect ?? null,
  }

  function findMissingColumnInList(columns) {
    // Report idempotency_key first if both are missing so error is deterministic,
    // unless caller specifically ordered otherwise.
    for (const col of columns) {
      if (state.missingColumns.has(col)) {
        return col
      }
    }
    return null
  }

  function nextProductId() {
    const num = String(state.nextId++).padStart(12, "0")
    return `00000000-0000-4000-8000-${num}`
  }

  async function executeCall(call) {
    const getOp = (name) => call.ops.find(([op]) => op === name)
    const getOps = (name) => call.ops.filter(([op]) => op === name)
    const hasOp = (name) => call.ops.some(([op]) => op === name)

    if (call.table === "profiles") {
      const eqId = getOps("eq").find(([, args]) => args[0] === "id")?.[1]?.[1]
      const profile = eqId ? (state.profiles.get(eqId) ?? null) : null
      return { data: profile, error: null }
    }

    if (call.table === "stores") {
      const eqOwner = getOps("eq").find(([, args]) => args[0] === "owner_id")?.[1]?.[1]
      const rows = eqOwner ? (state.stores.get(eqOwner) ?? []) : []
      const limitOp = getOp("limit")
      const limited = limitOp ? rows.slice(0, limitOp[1][0]) : rows
      return { data: limited, error: null }
    }

    if (call.table === "audit_log") {
      const insertOp = getOp("insert")
      if (insertOp) {
        state.auditLog.push({ ...insertOp[1][0] })
      }
      return { data: null, error: null }
    }

    if (call.table === "agent_actions") {
      const insertOp = getOp("insert")
      if (insertOp) {
        state.agentActions.push({ ...insertOp[1][0] })
      }
      return { data: null, error: null }
    }

    if (call.table === "products") {
      const insertOp = getOp("insert")
      if (insertOp) {
        const record = { ...insertOp[1][0] }
        const selectOp = getOp("select")
        const selectColumns = selectOp?.[1]?.[0] ?? null
        const wantsSingle = hasOp("single")

        if (state.insertDelayMs > 0) {
          await sleep(state.insertDelayMs)
        }

        if (state.onBeforeInsert) {
          const override = await state.onBeforeInsert(record, state)
          if (override !== undefined) {
            return override
          }
        }

        // Check missing columns on insert payload
        const missingWriteCol = findMissingColumnInList(Object.keys(record))
        if (missingWriteCol) {
          return {
            data: null,
            error: missingColumnError(missingWriteCol, state.missingColumnErrorCode),
          }
        }

        // Check missing columns on chained select
        if (selectColumns && selectColumns.trim() !== "*") {
          const requested = selectColumns.split(",").map((c) => c.trim()).filter(Boolean)
          const missingSelectCol = findMissingColumnInList(requested)
          if (missingSelectCol) {
            return {
              data: null,
              error: missingColumnError(missingSelectCol, state.missingColumnErrorCode),
            }
          }
        }

        // Enforce DB partial unique index: products_owner_idempotency_key_uq
        if (record.idempotency_key !== undefined && record.idempotency_key !== null) {
          const dupIdem = state.products.find(
            (row) =>
              row.shopkeeper_id === record.shopkeeper_id &&
              row.idempotency_key === record.idempotency_key,
          )
          if (dupIdem) {
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "products_owner_idempotency_key_uq"',
              },
            }
          }
        }

        // Enforce DB case-insensitive partial unique index: products_owner_sku_variant_ci_uq
        if (record.sku !== undefined && record.sku !== null) {
          const normSku = String(record.sku).trim().toLowerCase()
          const normVariant = String(record.variant ?? "").trim().toLowerCase()
          const dupSku = state.products.find(
            (row) =>
              row.shopkeeper_id === record.shopkeeper_id &&
              row.sku !== undefined &&
              row.sku !== null &&
              String(row.sku).trim().toLowerCase() === normSku &&
              String(row.variant ?? "").trim().toLowerCase() === normVariant,
          )
          if (dupSku) {
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "products_owner_sku_variant_ci_uq"',
              },
            }
          }
        }

        const stored = {
          id: nextProductId(),
          sku: null,
          variant: null,
          idempotency_key: null,
          ...record,
        }
        state.products.push(stored)

        if (!selectOp) {
          return { data: null, error: null }
        }
        const projected = projectRow(stored, selectColumns)
        return { data: wantsSingle ? projected : [projected], error: null }
      }

      // SELECT on products
      const selectOp = getOp("select")
      const selectColumns = selectOp?.[1]?.[0] ?? "*"
      const eqOps = getOps("eq")
      const ilikeOps = getOps("ilike")
      const limitOp = getOp("limit")

      if (state.onBeforeProductSelect) {
        const override = await state.onBeforeProductSelect({ call, selectColumns, eqOps, ilikeOps }, state)
        if (override !== undefined) {
          return override
        }
      }

      // Check missing columns in filters first, then select list
      const filterCols = [...eqOps.map(([, args]) => args[0]), ...ilikeOps.map(([, args]) => args[0])]
      const missingFilterCol = findMissingColumnInList(filterCols)
      if (missingFilterCol) {
        return {
          data: null,
          error: missingColumnError(missingFilterCol, state.missingColumnErrorCode),
        }
      }
      if (selectColumns && selectColumns.trim() !== "*") {
        const requested = selectColumns.split(",").map((c) => c.trim()).filter(Boolean)
        const missingSelectCol = findMissingColumnInList(requested)
        if (missingSelectCol) {
          return {
            data: null,
            error: missingColumnError(missingSelectCol, state.missingColumnErrorCode),
          }
        }
      }

      let rows = state.products.filter((row) => {
        for (const [, [col, val]] of eqOps) {
          if (row[col] !== val) return false
        }
        for (const [, [col, pattern]] of ilikeOps) {
          if (!matchesPostgresIlike(row[col], pattern)) return false
        }
        return true
      })

      if (limitOp) {
        rows = rows.slice(0, limitOp[1][0])
      }

      const projected = rows.map((row) => projectRow(row, selectColumns))
      if (hasOp("single")) {
        return { data: projected[0] ?? null, error: null }
      }
      return { data: projected, error: null }
    }

    throw new Error(`Unexpected table query: ${call.table}`)
  }

  function clientFor(userId = MERCHANT_A) {
    return {
      auth: {
        getUser: async () => ({
          data: { user: userId ? { id: userId } : null },
          error: null,
        }),
      },
      from(table) {
        const call = { table, ops: [] }
        state.calls.push(call)
        const builder = new Proxy(
          {},
          {
            get(_target, prop) {
              if (prop === "then") {
                return (resolve, reject) =>
                  Promise.resolve()
                    .then(() => executeCall(call))
                    .then(resolve, reject)
              }
              return (...args) => {
                call.ops.push([String(prop), args])
                return builder
              }
            },
          },
        )
        return builder
      },
    }
  }

  function installForAction(userId = MERCHANT_A) {
    const client = clientFor(userId)
    globalThis.__productWriteIdemTest = {
      client,
      revalidated: state.revalidated,
    }
    return client
  }

  function productSelectCalls() {
    return state.calls.filter(
      (c) =>
        c.table === "products" &&
        c.ops.some(([op]) => op === "select") &&
        !c.ops.some(([op]) => op === "insert"),
    )
  }

  function productInsertCalls() {
    return state.calls.filter(
      (c) => c.table === "products" && c.ops.some(([op]) => op === "insert"),
    )
  }

  return {
    state,
    clientFor,
    installForAction,
    productSelectCalls,
    productInsertCalls,
  }
}

function makeProductFormData(overrides = {}) {
  const fd = new FormData()
  const fields = {
    title: "Café Huila 500g",
    description: "Café especial de origen Huila",
    image_url: "https://example.com/cafe-huila.jpg",
    price: "25000",
    stock: "12",
    currency: "COP",
    ...overrides,
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      fd.set(key, String(value))
    }
  }
  return fd
}

function makeAgentCreateInput(overrides = {}) {
  return {
    title: "Café Huila 500g",
    description: "Café especial tostado artesanal",
    priceCents: 2500000,
    currency: "COP",
    stock: 10,
    imageUrl: "https://example.com/cafe-huila.jpg",
    category: "alimentos",
    brand: "Lanark Roasters",
    settleToken: "USDM",
    ...overrides,
  }
}

// ============================================================================
// Global Test Isolation Hooks
// ============================================================================

let d6AuditEvents = []

beforeEach(() => {
  resetProductWriteGuardStateForTesting()
  d6AuditEvents = []
  setDefaultPublicationAuditSinkForTesting({
    record(event) {
      d6AuditEvents.push(event)
    },
  })
})

afterEach(() => {
  resetProductWriteGuardStateForTesting()
  setDefaultPublicationAuditSinkForTesting(null)
  delete globalThis.__productWriteIdemTest
})

// ============================================================================
// 1. Domain Identity Rules (domain/value-objects/product-write-identity.ts)
// ============================================================================

describe("D5 Domain Identity Rules (product-write-identity.ts)", () => {
  it("normalizeProductSku accepts valid SKUs, trims whitespace, returns null on blank, and rejects invalid SKUs in Spanish", () => {
    assert.deepEqual(normalizeProductSku(null), { ok: true, value: null })
    assert.deepEqual(normalizeProductSku(undefined), { ok: true, value: null })
    assert.deepEqual(normalizeProductSku(""), { ok: true, value: null })
    assert.deepEqual(normalizeProductSku("   \t  "), { ok: true, value: null })

    assert.deepEqual(normalizeProductSku("  CAFE-01_A.2  "), {
      ok: true,
      value: "CAFE-01_A.2",
    })
    assert.deepEqual(normalizeProductSku("A".repeat(40)), {
      ok: true,
      value: "A".repeat(40),
    })
    assert.equal(PRODUCT_SKU_PATTERN.test("SKU-99.1_x"), true)

    for (const invalid of ["CAFE 01", "SKU@123", "café-01", "A".repeat(41), "sku/1"]) {
      const result = normalizeProductSku(invalid)
      assert.equal(result.ok, false, `Expected invalid SKU to fail: ${invalid}`)
      assert.match(result.error, /SKU/i)
      assert.match(result.error, /40/)
    }
  })

  it("normalizeProductVariant trims, collapses internal whitespace, returns null on blank, and enforces max 80 chars in Spanish", () => {
    assert.deepEqual(normalizeProductVariant(null), { ok: true, value: null })
    assert.deepEqual(normalizeProductVariant(undefined), { ok: true, value: null })
    assert.deepEqual(normalizeProductVariant(""), { ok: true, value: null })
    assert.deepEqual(normalizeProductVariant("  \n\t "), { ok: true, value: null })

    assert.deepEqual(normalizeProductVariant("   Bolsa   500\tg   Molido  "), {
      ok: true,
      value: "Bolsa 500 g Molido",
    })

    const maxValid = "V".repeat(MAX_PRODUCT_VARIANT_LENGTH)
    assert.deepEqual(normalizeProductVariant(`  ${maxValid}  `), {
      ok: true,
      value: maxValid,
    })

    const tooLong = normalizeProductVariant("V".repeat(MAX_PRODUCT_VARIANT_LENGTH + 1))
    assert.equal(tooLong.ok, false)
    assert.equal(tooLong.error, "La variante puede tener máximo 80 caracteres.")
  })

  it("normalizeIdempotencyKey accepts valid 8..128 keys, trims, returns null on blank, and rejects malformed values in Spanish", () => {
    assert.deepEqual(normalizeIdempotencyKey(null), { ok: true, value: null })
    assert.deepEqual(normalizeIdempotencyKey(undefined), { ok: true, value: null })
    assert.deepEqual(normalizeIdempotencyKey(""), { ok: true, value: null })
    assert.deepEqual(normalizeIdempotencyKey("    "), { ok: true, value: null })

    assert.deepEqual(normalizeIdempotencyKey("  req:2026.12_07-abcd  "), {
      ok: true,
      value: "req:2026.12_07-abcd",
    })
    assert.deepEqual(normalizeIdempotencyKey("k".repeat(8)), {
      ok: true,
      value: "k".repeat(8),
    })
    assert.deepEqual(normalizeIdempotencyKey("k".repeat(128)), {
      ok: true,
      value: "k".repeat(128),
    })
    assert.equal(PRODUCT_IDEMPOTENCY_KEY_PATTERN.test("req:12345678"), true)

    for (const invalid of ["short77", "k".repeat(129), "has space 1234", "bad/slash-123", "bad?query=1"]) {
      const result = normalizeIdempotencyKey(invalid)
      assert.equal(result.ok, false, `Expected invalid idempotency key to fail: ${invalid}`)
      assert.equal(result.error, "La clave de idempotencia no es válida.")
    }
  })

  it("matchesSkuVariantIdentity compares (sku, variant) case-insensitively and distinguishes different variants under the same SKU", () => {
    assert.equal(
      matchesSkuVariantIdentity({ sku: "CAFE-01", variant: "500G" }, "cafe-01", " 500g "),
      true,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: "cafe-01", variant: null }, "CAFE-01", null),
      true,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: "cafe-01", variant: "" }, "CAFE-01", null),
      true,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: "CAFE-01", variant: "250g" }, "CAFE-01", "500g"),
      false,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: "CAFE-01", variant: "250g" }, "CAFE-01", null),
      false,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: null, variant: "250g" }, "CAFE-01", "250g"),
      false,
    )
    assert.equal(
      matchesSkuVariantIdentity({ sku: "CAFE-01", variant: "250g" }, "   ", "250g"),
      false,
    )
  })

  it("never uses normalized title as a unique key and respects merchant scoping + lock priority", () => {
    // SKU+variant identity key is merchant-scoped and never incorporates title
    const keyA = buildSkuVariantIdentityKey(MERCHANT_A, "CAFE-01", "500g")
    const keyACase = buildSkuVariantIdentityKey(MERCHANT_A, "cafe-01", "500G")
    const keyADiffVariant = buildSkuVariantIdentityKey(MERCHANT_A, "CAFE-01", "250g")
    const keyB = buildSkuVariantIdentityKey(MERCHANT_B, "CAFE-01", "500g")
    assert.equal(keyA, keyACase)
    assert.notEqual(keyA, keyADiffVariant)
    assert.notEqual(keyA, keyB)

    // Idempotency scope key is merchant-scoped
    assert.notEqual(
      buildIdempotencyScopeKey(MERCHANT_A, "idem-key-0001"),
      buildIdempotencyScopeKey(MERCHANT_B, "idem-key-0001"),
    )

    // Two distinct offers with the EXACT SAME title produce distinct payload fingerprints
    const offer1Fp = computeCreatePayloadFingerprint({
      title: "Café Huila 500g",
      priceCents: 2500000,
      currency: "COP",
      stock: 10,
    })
    const offer2Fp = computeCreatePayloadFingerprint({
      title: "Café Huila 500g",
      priceCents: 3200000,
      currency: "COP",
      stock: 5,
    })
    assert.notEqual(offer1Fp, offer2Fp)

    // Lock key precedence: idempotencyKey > sku+variant > inflight fingerprint
    assert.match(
      buildConcurrentCreateLockKey({
        shopkeeperId: MERCHANT_A,
        idempotencyKey: "idem-key-0001",
        sku: "CAFE-01",
        variant: "500g",
        payloadFingerprint: offer1Fp,
      }),
      /^idem:/,
    )
    assert.match(
      buildConcurrentCreateLockKey({
        shopkeeperId: MERCHANT_A,
        idempotencyKey: null,
        sku: "CAFE-01",
        variant: "500g",
        payloadFingerprint: offer1Fp,
      }),
      /^sku:/,
    )
    assert.match(
      buildConcurrentCreateLockKey({
        shopkeeperId: MERCHANT_A,
        idempotencyKey: null,
        sku: null,
        variant: null,
        payloadFingerprint: offer1Fp,
      }),
      /^inflight:/,
    )
  })
})

// ============================================================================
// 2. Manual createProduct (app/actions/products.ts)
// ============================================================================

describe("D5 Manual createProduct (app/actions/products.ts)", () => {
  it("backward compatibility: without sku, variant, or idempotency_key runs only the duplicate-identity pre-flight SELECT and returns exact { ok: true }", async () => {
    const db = createStatefulSupabaseDb()
    db.installForAction(MERCHANT_A)

    const result = await createProduct(makeProductFormData())

    assert.deepEqual(result, { ok: true })
    assert.equal(
      db.productSelectCalls().length,
      1,
      "Expected 1 duplicate-identity pre-flight SELECT on products before insert",
    )
    const preflightSelect = db.productSelectCalls()[0]
    assert.equal(
      preflightSelect.ops.some(([op, args]) => op === "eq" && args[0] === "store_id" && args[1] === STORE_A),
      true,
    )
    assert.equal(
      preflightSelect.ops.some(([op, args]) => op === "eq" && args[0] === "active" && args[1] === true),
      true,
    )
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(db.state.products.length, 1)
    assert.deepEqual(db.state.revalidated, ["/", "/dashboard"])
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(d6AuditEvents[0].workflow, "manual_create")

    // Verify optional columns were NOT injected into insert payload
    const insertPayload = db.productInsertCalls()[0].ops.find(([op]) => op === "insert")[1][0]
    assert.equal("sku" in insertPayload, false)
    assert.equal("variant" in insertPayload, false)
    assert.equal("idempotency_key" in insertPayload, false)
  })

  it("rejects malformed sku, variant, and idempotency_key in Spanish without touching products table", async () => {
    const db = createStatefulSupabaseDb()
    db.installForAction(MERCHANT_A)

    const badSku = await createProduct(makeProductFormData({ sku: "INVALID SKU!" }))
    assert.equal(badSku.ok, false)
    assert.match(badSku.error, /SKU/i)

    const badVariant = await createProduct(makeProductFormData({ variant: "x".repeat(81) }))
    assert.equal(badVariant.ok, false)
    assert.equal(badVariant.error, "La variante puede tener máximo 80 caracteres.")

    const badKey = await createProduct(makeProductFormData({ idempotency_key: "short" }))
    assert.equal(badKey.ok, false)
    assert.equal(badKey.error, "La clave de idempotencia no es válida.")

    assert.equal(db.state.products.length, 0)
    assert.equal(db.productInsertCalls().length, 0)
    assert.equal(db.productSelectCalls().length, 0)
    assert.equal(d6AuditEvents.length, 0)
  })

  it("blocks sequential duplicate (title, empty variant) while allowing sequential same title with distinct variants (2 distinct rows)", async () => {
    const db = createStatefulSupabaseDb()
    db.installForAction(MERCHANT_A)

    const first = await createProduct(
      makeProductFormData({
        title: "Café Huila 500g",
        price: "25000",
        stock: "10",
      }),
    )
    assert.deepEqual(first, { ok: true })
    assert.equal(db.state.products.length, 1)
    const firstId = db.state.products[0].id

    const duplicateNoVariant = await createProduct(
      makeProductFormData({
        title: "Café Huila 500g",
        price: "32000",
        stock: "4",
        description: "Edición reserva cosecha tardía",
      }),
    )
    assert.equal(duplicateNoVariant.ok, false)
    assert.equal(duplicateNoVariant.duplicate, true)
    assert.equal(duplicateNoVariant.existingProductId, firstId)
    assert.match(duplicateNoVariant.error, /Ya existe un producto activo/i)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Same title with distinct variants ("Rojo" vs "Azul") creates 2 distinct rows
    const variantRed = await createProduct(
      makeProductFormData({
        title: "Camiseta Lanark",
        variant: "Rojo",
        price: "45000",
        stock: "10",
      }),
    )
    const variantBlue = await createProduct(
      makeProductFormData({
        title: "Camiseta Lanark",
        variant: "Azul",
        price: "48000",
        stock: "6",
      }),
    )

    assert.deepEqual(variantRed, { ok: true })
    assert.deepEqual(variantBlue, { ok: true })
    assert.equal(db.state.products.length, 3)
    assert.notEqual(db.state.products[1].id, db.state.products[2].id)
    assert.equal(db.state.products[1].title, "Camiseta Lanark")
    assert.equal(db.state.products[2].title, "Camiseta Lanark")
    assert.equal(db.state.products[1].variant, "Rojo")
    assert.equal(db.state.products[2].variant, "Azul")
    assert.equal(db.state.products[1].price_cents, 4500000)
    assert.equal(db.state.products[2].price_cents, 4800000)
    assert.equal(d6AuditEvents.length, 3)
  })

  it("persistent idempotency_key creates once and replays idempotently with zero duplicate inserts or D6 audit events", async () => {
    const db = createStatefulSupabaseDb()
    db.installForAction(MERCHANT_A)

    const key = "manual-create-req-0001"
    const first = await createProduct(makeProductFormData({ idempotency_key: key }))
    assert.equal(first.ok, true)
    assert.equal(first.idempotent, false)
    assert.equal(typeof first.productId, "string")
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.products[0].idempotency_key, key)
    assert.equal(d6AuditEvents.length, 1)

    // Replay 1: warm fallback cache hit
    const replayWarm = await createProduct(makeProductFormData({ idempotency_key: key }))
    assert.deepEqual(replayWarm, {
      ok: true,
      idempotent: true,
      productId: first.productId,
    })
    assert.equal(db.state.products.length, 1)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Replay 2: simulate cold server instance (empty memory cache -> persistent DB lookup)
    resetProductWriteGuardStateForTesting()
    const replayCold = await createProduct(makeProductFormData({ idempotency_key: key }))
    assert.deepEqual(replayCold, {
      ok: true,
      idempotent: true,
      productId: first.productId,
    })
    assert.equal(db.state.products.length, 1)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Different merchant using the exact same idempotency_key is isolated and allowed
    db.installForAction(MERCHANT_B)
    const merchantBResult = await createProduct(makeProductFormData({ idempotency_key: key }))
    assert.equal(merchantBResult.ok, true)
    assert.equal(merchantBResult.idempotent, false)
    assert.notEqual(merchantBResult.productId, first.productId)
    assert.equal(db.state.products.length, 2)
    assert.equal(d6AuditEvents.length, 2)
  })

  it("merchant-scoped pre-flight SKU + variant duplicate check blocks case-insensitive collisions, allows distinct variants, and isolates merchants", async () => {
    const db = createStatefulSupabaseDb()
    db.installForAction(MERCHANT_A)

    // Create initial product with SKU "CAFE-01" and variant "250g"
    const created250 = await createProduct(
      makeProductFormData({ sku: "CAFE-01", variant: "250g", price: "18000" }),
    )
    assert.deepEqual(created250, { ok: true })
    assert.equal(db.state.products.length, 1)
    const existing250Id = db.state.products[0].id

    // Same merchant, same SKU (different casing "cafe-01"), same variant ("250G") -> blocked!
    const dupSameVariant = await createProduct(
      makeProductFormData({ sku: "cafe-01", variant: "  250G ", price: "19000" }),
    )
    assert.equal(dupSameVariant.ok, false)
    assert.equal(dupSameVariant.duplicate, true)
    assert.equal(dupSameVariant.existingProductId, existing250Id)
    assert.match(dupSameVariant.error, /SKU/i)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Same merchant, same SKU, DIFFERENT variant ("500g") -> allowed by pre-flight!
    const created500 = await createProduct(
      makeProductFormData({ sku: "CAFE-01", variant: "500g", price: "34000" }),
    )
    assert.deepEqual(created500, { ok: true })
    assert.equal(db.state.products.length, 2)
    assert.equal(db.state.products[1].sku, "CAFE-01")
    assert.equal(db.state.products[1].variant, "500g")
    assert.equal(d6AuditEvents.length, 2)

    // Different merchant, same SKU + same variant ("CAFE-01" / "250g") -> allowed!
    db.installForAction(MERCHANT_B)
    const merchantBCreate = await createProduct(
      makeProductFormData({ sku: "CAFE-01", variant: "250g", price: "20000" }),
    )
    assert.deepEqual(merchantBCreate, { ok: true })
    assert.equal(db.state.products.length, 3)
    assert.equal(db.state.products[2].shopkeeper_id, MERCHANT_B)
    assert.equal(d6AuditEvents.length, 3)
  })

  it("simultaneous concurrency protection: Promise.all with same idempotency_key executes ONLY 1 DB insert", async () => {
    const db = createStatefulSupabaseDb({ insertDelayMs: 30 })
    db.installForAction(MERCHANT_A)

    const key = "concurrent-manual-key-01"
    const [r1, r2] = await Promise.all([
      createProduct(makeProductFormData({ idempotency_key: key })),
      createProduct(makeProductFormData({ idempotency_key: key })),
    ])

    assert.equal(db.productInsertCalls().length, 1, "Expected exactly 1 DB insert")
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    assert.equal(r1.productId, db.state.products[0].id)
    assert.equal(r2.productId, db.state.products[0].id)
    assert.deepEqual([r1.idempotent, r2.idempotent].sort(), [false, true])
  })

  it("simultaneous concurrency protection: Promise.all with exact same payload WITHOUT key executes ONLY 1 DB insert, sequential duplicate is blocked, and distinct variant creates a new row", async () => {
    const db = createStatefulSupabaseDb({ insertDelayMs: 30 })
    db.installForAction(MERCHANT_A)

    const [r1, r2] = await Promise.all([
      createProduct(makeProductFormData({ title: "Café Doble Clic", price: "28000" })),
      createProduct(makeProductFormData({ title: "Café Doble Clic", price: "28000" })),
    ])

    assert.equal(db.productInsertCalls().length, 1, "Expected singleflight coalescing to execute only 1 insert")
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)

    // Sequential follow-up with the exact same (title, empty variant) is blocked as duplicate
    const r3Dup = await createProduct(makeProductFormData({ title: "Café Doble Clic", price: "28000" }))
    assert.equal(r3Dup.ok, false)
    assert.equal(r3Dup.duplicate, true)
    assert.equal(r3Dup.existingProductId, db.state.products[0].id)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Sequential follow-up with a distinct variant succeeds and creates a new row
    const r4Variant = await createProduct(
      makeProductFormData({ title: "Café Doble Clic", variant: "Rojo", price: "28000" }),
    )
    assert.deepEqual(r4Variant, { ok: true })
    assert.equal(db.productInsertCalls().length, 2)
    assert.equal(db.state.products.length, 2)
    assert.equal(db.state.products[1].variant, "Rojo")
    assert.equal(d6AuditEvents.length, 2)
  })

  it("simultaneous concurrency protection: Promise.all with same SKU + variant executes ONLY 1 DB insert and flags sibling as duplicate", async () => {
    const db = createStatefulSupabaseDb({ insertDelayMs: 30 })
    db.installForAction(MERCHANT_A)

    const [r1, r2] = await Promise.all([
      createProduct(makeProductFormData({ sku: "CONC-SKU-01", variant: "500g" })),
      createProduct(makeProductFormData({ sku: "conc-sku-01", variant: "500G" })),
    ])

    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    const results = [r1, r2]
    const winner = results.find((r) => r.ok === true)
    const blocked = results.find((r) => r.ok === false)
    assert.deepEqual(winner, { ok: true })
    assert.equal(blocked.duplicate, true)
    assert.equal(blocked.existingProductId, db.state.products[0].id)
  })

  it("DB 23505 race recovery: recovers as idempotent_replay for idempotency_key race", async () => {
    const racedRow = {
      id: "99999999-9999-4999-8999-999999999999",
      shopkeeper_id: MERCHANT_A,
      store_id: STORE_A,
      title: "Café Carrera",
      price_cents: 2500000,
      currency: "COP",
      stock: 12,
      active: true,
      sku: null,
      variant: null,
      idempotency_key: "race-idem-key-0001",
    }

    let injected = false
    const db = createStatefulSupabaseDb({
      onBeforeInsert(_record, state) {
        if (!injected) {
          injected = true
          // Simulate another server instance committing right after pre-flight passed
          state.products.push({ ...racedRow })
          return {
            data: null,
            error: {
              code: "23505",
              message: 'duplicate key value violates unique constraint "products_owner_idempotency_key_uq"',
            },
          }
        }
        return undefined
      },
    })
    db.installForAction(MERCHANT_A)

    const result = await createProduct(
      makeProductFormData({ title: "Café Carrera", idempotency_key: "race-idem-key-0001" }),
    )

    assert.deepEqual(result, {
      ok: true,
      idempotent: true,
      productId: racedRow.id,
    })
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 0)
  })

  it("DB 23505 race recovery: recovers as duplicate_conflict for SKU race", async () => {
    const racedRow = {
      id: "88888888-8888-4888-8888-888888888888",
      shopkeeper_id: MERCHANT_A,
      store_id: STORE_A,
      title: "Café SKU Carrera",
      price_cents: 2500000,
      currency: "COP",
      stock: 12,
      active: true,
      sku: "RACE-SKU-01",
      variant: "500g",
      idempotency_key: null,
    }

    let injected = false
    const db = createStatefulSupabaseDb({
      onBeforeInsert(_record, state) {
        if (!injected) {
          injected = true
          state.products.push({ ...racedRow })
          return {
            data: null,
            error: {
              code: "23505",
              message: 'duplicate key value violates unique constraint "products_owner_sku_variant_ci_uq"',
            },
          }
        }
        return undefined
      },
    })
    db.installForAction(MERCHANT_A)

    const result = await createProduct(
      makeProductFormData({ title: "Café SKU Carrera", sku: "race-sku-01", variant: "500G" }),
    )

    assert.equal(result.ok, false)
    assert.equal(result.duplicate, true)
    assert.equal(result.existingProductId, racedRow.id)
    assert.equal(db.state.products.length, 1)
    assert.equal(d6AuditEvents.length, 0)
  })

  it("migration-pending fallback (42703 & PGRST204): strips optional columns, retries once cleanly, succeeds, and STILL replays idempotently via fallback cache", async () => {
    for (const errorCode of ["42703", "PGRST204"]) {
      resetProductWriteGuardStateForTesting()
      d6AuditEvents = []

      const db = createStatefulSupabaseDb({
        missingColumns: ["idempotency_key", "variant"],
        missingColumnErrorCode: errorCode,
      })
      db.installForAction(MERCHANT_A)

      const key = `pending-mig-${errorCode.toLowerCase()}-001`
      const first = await createProduct(
        makeProductFormData({
          sku: "MIG-SKU-01",
          variant: "500g",
          idempotency_key: key,
        }),
      )

      assert.equal(first.ok, true, `Expected fallback create to succeed for ${errorCode}`)
      assert.equal(first.idempotent, false)
      assert.equal(typeof first.productId, "string")
      assert.equal(db.state.products.length, 1)
      assert.equal(db.state.products[0].sku, "MIG-SKU-01")
      assert.equal(d6AuditEvents.length, 1)

      // Verify the winning insert stripped ONLY variant & idempotency_key while keeping sku + core fields
      const lastInsertPayload = db
        .productInsertCalls()
        .at(-1)
        .ops.find(([op]) => op === "insert")[1][0]
      assert.equal("idempotency_key" in lastInsertPayload, false)
      assert.equal("variant" in lastInsertPayload, false)
      assert.equal(lastInsertPayload.sku, "MIG-SKU-01")
      assert.equal(lastInsertPayload.title, "Café Huila 500g")

      const insertsAfterFirst = db.productInsertCalls().length

      // Repeated call with same idempotency_key STILL replays via bounded fallback cache!
      const replay = await createProduct(
        makeProductFormData({
          sku: "MIG-SKU-01",
          variant: "500g",
          idempotency_key: key,
        }),
      )
      assert.deepEqual(replay, {
        ok: true,
        idempotent: true,
        productId: first.productId,
      })
      assert.equal(db.productInsertCalls().length, insertsAfterFirst, "Expected zero extra inserts on fallback cache replay")
      assert.equal(db.state.products.length, 1)
      assert.equal(d6AuditEvents.length, 1)

      // Also verify fallback when ONLY idempotency_key + variant are supplied (no SKU):
      // pre-flight misses idempotency_key, initial insert hits missing variant, single retry strips both!
      const keyNoSku = `pending-mig-nosku-${errorCode.toLowerCase()}-002`
      const createdNoSku = await createProduct(
        makeProductFormData({
          variant: "250g",
          idempotency_key: keyNoSku,
        }),
      )
      assert.equal(createdNoSku.ok, true)
      assert.equal(createdNoSku.idempotent, false)
      assert.equal(db.state.products.length, 2)

      const replayNoSku = await createProduct(
        makeProductFormData({
          variant: "250g",
          idempotency_key: keyNoSku,
        }),
      )
      assert.deepEqual(replayNoSku, {
        ok: true,
        idempotent: true,
        productId: createdNoSku.productId,
      })
      assert.equal(db.state.products.length, 2)
    }
  })

  it("migration-pending insert retry (PGRST204 on variant): pre-flight falls back cleanly, insert strips variant and retries once cleanly", async () => {
    const db = createStatefulSupabaseDb({
      missingColumns: ["variant"],
      missingColumnErrorCode: "PGRST204",
    })
    db.installForAction(MERCHANT_A)

    const result = await createProduct(makeProductFormData({ variant: "Roast Oscuro" }))

    assert.deepEqual(result, { ok: true })
    assert.equal(
      db.productSelectCalls().length,
      2,
      "Expected pre-flight duplicate check to fall back cleanly from missing variant column to id,title",
    )
    assert.equal(db.productInsertCalls().length, 2, "Expected 1 failed attempt + 1 stripped fallback retry")
    assert.equal(db.state.products.length, 1)

    const firstPayload = db.productInsertCalls()[0].ops.find(([op]) => op === "insert")[1][0]
    const retryPayload = db.productInsertCalls()[1].ops.find(([op]) => op === "insert")[1][0]
    assert.equal(firstPayload.variant, "Roast Oscuro")
    assert.equal("variant" in retryPayload, false)
    assert.equal(retryPayload.title, "Café Huila 500g")
  })
})

// ============================================================================
// 3. Agent createProduct (lib/agent/tools.ts)
// ============================================================================

describe("D5 Agent createProduct (lib/agent/tools.ts)", () => {
  it("historical tool payload omitting sku, variant, and idempotencyKey validates against inputSchema and returns { ok: true, product }", async () => {
    const db = createStatefulSupabaseDb()
    const tools = buildTools({
      supabase: db.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-legacy",
    })

    const legacyPayload = makeAgentCreateInput()
    const parsed = tools.createProduct.inputSchema.safeParse(legacyPayload)
    assert.equal(parsed.success, true)

    const result = await tools.createProduct.execute(parsed.data)

    assert.equal(result.ok, true)
    assert.equal("idempotent" in result, false)
    assert.equal(result.product.id, db.state.products[0].id)
    assert.equal(result.product.title, "Café Huila 500g")
    assert.equal(db.productSelectCalls().length, 0)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(d6AuditEvents[0].workflow, "agent_create")
  })

  it("rejects invalid sku, variant, and idempotencyKey with clean { error } without touching products or audit_log", async () => {
    const db = createStatefulSupabaseDb()
    const tools = buildTools({
      supabase: db.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-invalid",
    })

    const badSku = await tools.createProduct.execute(makeAgentCreateInput({ sku: "BAD SKU$" }))
    assert.equal(typeof badSku.error, "string")
    assert.match(badSku.error, /SKU/i)

    const badVariant = await tools.createProduct.execute(
      makeAgentCreateInput({ variant: "V".repeat(81) }),
    )
    assert.equal(badVariant.error, "La variante puede tener máximo 80 caracteres.")

    const badKey = await tools.createProduct.execute(
      makeAgentCreateInput({ idempotencyKey: "too-sh" }),
    )
    assert.equal(badKey.error, "La clave de idempotencia no es válida.")

    assert.equal(db.state.products.length, 0)
    assert.equal(db.productInsertCalls().length, 0)
    assert.equal(db.productSelectCalls().length, 0)
    assert.equal(db.state.auditLog.length, 0)
    assert.equal(d6AuditEvents.length, 0)
  })

  it("persistent idempotencyKey replay returns { ok: true, idempotent: true, product } without duplicating rows, audit_log, or D6 events", async () => {
    const db = createStatefulSupabaseDb()
    const tools = buildTools({
      supabase: db.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-idem",
    })

    const key = "agent-create-idem-0001"
    const first = await tools.createProduct.execute(makeAgentCreateInput({ idempotencyKey: key }))
    assert.equal(first.ok, true)
    assert.equal(first.idempotent, false)
    assert.equal(typeof first.product.id, "string")
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Warm replay
    const replayWarm = await tools.createProduct.execute(makeAgentCreateInput({ idempotencyKey: key }))
    assert.equal(replayWarm.ok, true)
    assert.equal(replayWarm.idempotent, true)
    assert.equal(replayWarm.product.id, first.product.id)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Cold replay (clear in-memory cache -> hits persistent DB row)
    resetProductWriteGuardStateForTesting()
    const replayCold = await tools.createProduct.execute(makeAgentCreateInput({ idempotencyKey: key }))
    assert.equal(replayCold.ok, true)
    assert.equal(replayCold.idempotent, true)
    assert.equal(replayCold.product.id, first.product.id)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.productInsertCalls().length, 1)
    assert.equal(db.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)
  })

  it("pre-flight merchant-scoped SKU + variant conflict returns { error, duplicate: true, existingProductId } while allowing distinct variants and other merchants", async () => {
    const db = createStatefulSupabaseDb()
    const toolsA = buildTools({
      supabase: db.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-sku-a",
    })
    const toolsB = buildTools({
      supabase: db.clientFor(MERCHANT_B),
      userId: MERCHANT_B,
      role: "shopkeeper",
      threadId: "thread-d5-sku-b",
    })

    const created = await toolsA.createProduct.execute(
      makeAgentCreateInput({ sku: "AGENT-SKU-1", variant: "250g" }),
    )
    assert.equal(created.ok, true)
    assert.equal(db.state.products.length, 1)

    // Same merchant, same SKU (different case), same variant -> duplicate conflict
    const dup = await toolsA.createProduct.execute(
      makeAgentCreateInput({ sku: "agent-sku-1", variant: "250G" }),
    )
    assert.equal(dup.duplicate, true)
    assert.equal(dup.existingProductId, created.product.id)
    assert.match(dup.error, /SKU/i)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)

    // Same merchant, same SKU, different variant -> allowed
    const diffVariant = await toolsA.createProduct.execute(
      makeAgentCreateInput({ sku: "AGENT-SKU-1", variant: "500g", priceCents: 4500000 }),
    )
    assert.equal(diffVariant.ok, true)
    assert.equal(db.state.products.length, 2)

    // Different merchant, same SKU + same variant -> allowed
    const otherMerchant = await toolsB.createProduct.execute(
      makeAgentCreateInput({ sku: "AGENT-SKU-1", variant: "250g" }),
    )
    assert.equal(otherMerchant.ok, true)
    assert.equal(db.state.products.length, 3)
  })

  it("concurrent parallel LLM createProduct calls coalesce cleanly into 1 DB insert, 1 audit_log entry, and 1 D6 event", async () => {
    // Case A: parallel calls with explicit idempotencyKey
    const dbWithKey = createStatefulSupabaseDb({ insertDelayMs: 30 })
    const toolsWithKey = buildTools({
      supabase: dbWithKey.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-parallel-key",
    })

    const [k1, k2] = await Promise.all([
      toolsWithKey.createProduct.execute(
        makeAgentCreateInput({ idempotencyKey: "llm-parallel-key-01" }),
      ),
      toolsWithKey.createProduct.execute(
        makeAgentCreateInput({ idempotencyKey: "llm-parallel-key-01" }),
      ),
    ])

    assert.equal(dbWithKey.productInsertCalls().length, 1)
    assert.equal(dbWithKey.state.products.length, 1)
    assert.equal(dbWithKey.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(k1.ok, true)
    assert.equal(k2.ok, true)
    assert.equal(k1.product.id, k2.product.id)
    assert.deepEqual([k1.idempotent, k2.idempotent].sort(), [false, true])

    // Case B: parallel duplicate LLM tool calls WITHOUT idempotencyKey (identical payload)
    resetProductWriteGuardStateForTesting()
    d6AuditEvents = []
    const dbNoKey = createStatefulSupabaseDb({ insertDelayMs: 30 })
    const toolsNoKey = buildTools({
      supabase: dbNoKey.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-parallel-nokey",
    })

    const [n1, n2] = await Promise.all([
      toolsNoKey.createProduct.execute(makeAgentCreateInput({ title: "Café Paralelo LLM" })),
      toolsNoKey.createProduct.execute(makeAgentCreateInput({ title: "Café Paralelo LLM" })),
    ])

    assert.equal(dbNoKey.productInsertCalls().length, 1)
    assert.equal(dbNoKey.state.products.length, 1)
    assert.equal(dbNoKey.state.auditLog.length, 1)
    assert.equal(d6AuditEvents.length, 1)
    assert.equal(n1.ok, true)
    assert.equal(n2.ok, true)
    assert.equal(n1.product.id, n2.product.id)
  })

  it("sequential agent createProduct calls with the same title (different offers) BOTH succeed", async () => {
    const db = createStatefulSupabaseDb()
    const tools = buildTools({
      supabase: db.clientFor(MERCHANT_A),
      userId: MERCHANT_A,
      role: "shopkeeper",
      threadId: "thread-d5-same-title",
    })

    const offer1 = await tools.createProduct.execute(
      makeAgentCreateInput({
        title: "Café Huila 500g",
        priceCents: 2500000,
        stock: 15,
      }),
    )
    const offer2 = await tools.createProduct.execute(
      makeAgentCreateInput({
        title: "Café Huila 500g",
        priceCents: 3100000,
        stock: 6,
        description: "Lote microlote lavado",
      }),
    )

    assert.equal(offer1.ok, true)
    assert.equal(offer2.ok, true)
    assert.notEqual(offer1.product.id, offer2.product.id)
    assert.equal(db.state.products.length, 2)
    assert.equal(db.state.auditLog.length, 2)
    assert.equal(d6AuditEvents.length, 2)
  })

  it("guard helper predicates accurately classify 42703/PGRST204 optional columns and 23505 unique violations", async () => {
    assert.equal(
      isMissingColumnError({ code: "42703", message: "column products.idempotency_key does not exist" }, "idempotency_key"),
      true,
    )
    assert.equal(
      isMissingColumnError({ code: "PGRST204", message: "Could not find the 'variant' column of 'products' in the schema cache" }, "variant"),
      true,
    )
    assert.equal(
      isMissingColumnError({ code: "42703", message: "column products.title does not exist" }),
      false,
    )
    assert.equal(
      isMissingColumnError({ code: "42501", message: "permission denied on idempotency_key" }, "idempotency_key"),
      false,
    )
    assert.equal(isUniqueViolationError({ code: "23505" }), true)
    assert.equal(isUniqueViolationError({ code: "23503" }), false)

    // Direct guard fail-closed verification on unexpected pre-flight DB error
    const failingClient = {
      from() {
        const builder = {
          select() { return builder },
          eq() { return builder },
          ilike() { return builder },
          limit() { return builder },
          insert() {
            throw new Error("Insert must not run when pre-flight fails closed")
          },
          then(resolve) {
            return Promise.resolve({
              data: null,
              error: { code: "08006", message: "connection failure" },
            }).then(resolve)
          },
        }
        return builder
      },
    }

    const failClosed = await executeProtectedProductCreate({
      supabase: failingClient,
      shopkeeperId: MERCHANT_A,
      idempotencyKey: "fail-closed-key-01",
      sku: null,
      variant: null,
      payloadFingerprint: "fp-1",
      insertPayload: { shopkeeper_id: MERCHANT_A, title: "Test" },
    })
    assert.equal(failClosed.status, "error")
    assert.equal(failClosed.code, "08006")
  })
})

// ============================================================================
// 4. SQL Migration Integrity
// ============================================================================

describe("D5 SQL Migration Integrity (sql/2026_12_07_product_write_idempotency_and_variant.sql)", () => {
  const migrationPath = join(
    process.cwd(),
    "sql",
    "2026_12_07_product_write_idempotency_and_variant.sql",
  )
  const rawSql = readFileSync(migrationPath, "utf8")
  // Strip SQL single-line and block comments before inspecting active statements
  const executableSql = rawSql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "")

  it("adds variant and idempotency_key columns with ADD COLUMN IF NOT EXISTS", () => {
    assert.match(
      executableSql,
      /ALTER\s+TABLE\s+public\.products\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+variant\s+text\s*;/i,
    )
    assert.match(
      executableSql,
      /ALTER\s+TABLE\s+public\.products\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+idempotency_key\s+text\s*;/i,
    )
  })

  it("creates partial unique indexes products_owner_idempotency_key_uq and products_owner_sku_variant_ci_uq", () => {
    assert.match(
      executableSql,
      /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+products_owner_idempotency_key_uq\s+ON\s+public\.products\s*\(\s*shopkeeper_id\s*,\s*idempotency_key\s*\)\s+WHERE\s+idempotency_key\s+IS\s+NOT\s+NULL\s*;/i,
    )
    assert.match(
      executableSql,
      /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+products_owner_sku_variant_ci_uq\s+ON\s+public\.products\s*\(\s*shopkeeper_id\s*,\s*lower\(\s*sku\s*\)\s*,\s*COALESCE\(\s*lower\(\s*variant\s*\)\s*,\s*''\s*\)\s*\)\s+WHERE\s+sku\s+IS\s+NOT\s+NULL\s*;/i,
    )
  })

  it("preserves products_owner_sku_uq, never creates a unique index on title, and performs zero UPDATE/DELETE mutations on products", () => {
    // Must never drop products_owner_sku_uq (or drop any index/constraint/column)
    assert.doesNotMatch(executableSql, /DROP\s+(?:INDEX|CONSTRAINT|COLUMN|TABLE)/i)
    assert.doesNotMatch(executableSql, /DROP[\s\S]*products_owner_sku_uq/i)

    // Must never create a unique index involving title
    const uniqueIndexStatements =
      executableSql.match(/CREATE\s+UNIQUE\s+INDEX[\s\S]*?;/gi) ?? []
    assert.equal(uniqueIndexStatements.length, 2)
    for (const stmt of uniqueIndexStatements) {
      assert.doesNotMatch(
        stmt,
        /\btitle\b/i,
        `Unique index must NEVER include title: ${stmt}`,
      )
    }

    // Must contain ZERO UPDATE or DELETE mutations on products
    assert.doesNotMatch(executableSql, /\bUPDATE\s+(?:public\.)?products\b/i)
    assert.doesNotMatch(executableSql, /\bDELETE\s+FROM\s+(?:public\.)?products\b/i)
    assert.doesNotMatch(executableSql, /\bTRUNCATE\b/i)
  })
})
