import { afterEach, beforeEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

// Domain schemas + use cases are loaded through jiti, exactly like the other
// repository tests. No browser, network or database is involved.
const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const {
  SellerOnboardingPayloadSchema,
  SellerSimpleKycSchema,
  SellerStoreStepSchema,
  computeDianVerificationDigit,
  roundUpCopToStep,
} = jiti("../domain/value-objects/seller-onboarding.ts")
const {
  completeSellerOnboardingUseCase,
} = jiti("../application/seller/complete-onboarding.ts")
const {
  resetProductWriteGuardStateForTesting,
} = jiti("../application/catalog/product-write-guard.ts")
const {
  resolveColombiaHomeRegion,
} = jiti("../lib/geo.ts")

const USER_ID = "user-e2e"
const OTHER_USER_ID = "user-other"
const STORE_ID = "store-e2e-1"
const OTHER_STORE_ID = "store-other-1"
const PRODUCT_ID_1 = "product-e2e-1"
const PRODUCT_ID_2 = "product-e2e-2"
const IDEMPOTENCY_KEY = "seller-onboarding-e2e-test"
const NOW = () => new Date("2026-01-01T00:00:00.000Z")

const VALID_STORE = {
  storeName: "Tienda de Prueba",
  internalTaxCode: "4711",
  countryCode: "CO",
  departmentCode: "11",
  municipalityCode: "11001",
  city: "Bogotá, D.C.",
  neighborhood: "Chapinero",
  storeAddress: "Calle 10 # 5-20",
  prepTimeMinutes: 30,
  logoUrl: "",
  bannerUrl: "",
  description: "",
}

const VALID_LEGACY_KYC = {
  documentType: "CC",
  documentNumber: "12345678",
  legalFullName: "María Pérez",
  contactPhone: "+57 300 123 4567",
  payoutAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  acceptLey1581: true,
}

const VALID_KYC = {
  personType: "natural",
  documentType: "CC",
  documentNumber: "12345678",
  legalFullName: "María Pérez",
  contactPhone: "+57 300 123 4567",
  rutStoragePath: `${USER_ID}/rut-11111111-2222-3333-4444-555555555555.pdf`,
  splitPayout: {
    entityCode: "1507",
    accountType: "billetera_digital",
    accountNumber: "3001234567",
    accountHolderName: "María Pérez",
  },
  payoutAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  acceptMandateContract: true,
  acceptLey1581: true,
}

const VALID_PRODUCT = {
  title: "Café molido 500 g",
  priceCop: 12000,
  stock: 5,
  description: "",
  imageUrl: "",
  sku: "",
  variant: "",
  category: "",
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

// Legacy fixture kept on purpose: the public action still accepts and
// transforms this shape into the canonical contract.
function validPayload() {
  return {
    store: { ...VALID_STORE },
    kyc: clone(VALID_LEGACY_KYC),
    products: [{ ...VALID_PRODUCT }],
    idempotencyKey: IDEMPOTENCY_KEY,
  }
}

function validCanonicalPayload(overrides = {}) {
  const payload = {
    store: { ...VALID_STORE },
    kyc: {
      mode: "submit",
      data: clone(VALID_KYC),
    },
    listing: {
      mode: "create",
      products: [{ ...VALID_PRODUCT }],
      idempotencyKey: IDEMPOTENCY_KEY,
    },
    ...clone(overrides),
  }
  return payload
}

function validKeepExistingPayload(overrides = {}) {
  return validCanonicalPayload({
    storeId: STORE_ID,
    kyc: { mode: "keep-current" },
    listing: { mode: "keep-existing" },
    ...clone(overrides),
  })
}

function validCreateForStorePayload(storeId = STORE_ID, overrides = {}) {
  return validCanonicalPayload({
    storeId,
    kyc: { mode: "keep-current" },
    ...clone(overrides),
  })
}

function seedStore(overrides = {}) {
  return {
    id: STORE_ID,
    owner_id: USER_ID,
    name: "Tienda de Prueba",
    slug: "tienda-de-prueba-us",
    kyc_status: "pending",
    kyc_tier: "none",
    created_at: "2026-01-01T00:00:00.000Z",
    ...clone(overrides),
  }
}

function seedProduct(overrides = {}) {
  return {
    id: PRODUCT_ID_1,
    store_id: STORE_ID,
    shopkeeper_id: USER_ID,
    title: "Café molido 500 g",
    price_cents: 1_200_000,
    price_cop: 12000,
    currency: "COP",
    stock: 5,
    active: true,
    sku: null,
    variant: null,
    idempotency_key: null,
    ...clone(overrides),
  }
}

const locationPort = {
  async getMunicipality(code) {
    if (code !== "11001") return null
    return {
      code: "11001",
      name: "Bogotá, D.C.",
      departmentCode: "11",
    }
  },
}

function assertSpanishMessage(message) {
  assert.equal(typeof message, "string")
  assert.ok(message.trim().length > 0, "message must not be empty")
  assert.doesNotMatch(
    message,
    /invalid_|too_small|too_big|expected |unrecognized key|invalid input/i,
    `message must not expose raw Zod internals: ${message}`,
  )
}

// ---------------------------------------------------------------------------
// Lightweight recording double used by the original invalid-input tests.
// ---------------------------------------------------------------------------

function makeUserSupabaseDouble(role = "shopkeeper") {
  const writes = []
  const tableCalls = []

  const client = {
    auth: {
      async getUser() {
        return { data: { user: { id: USER_ID } }, error: null }
      },
    },
    from(table) {
      tableCalls.push(table)
      if (table === "profiles") {
        const profileBuilder = {
          select() {
            return profileBuilder
          },
          eq() {
            return profileBuilder
          },
          async maybeSingle() {
            return { data: { role }, error: null }
          },
          async single() {
            return { data: { role }, error: null }
          },
          update(values) {
            writes.push({ table, op: "update", values })
            return {
              async eq() {
                return { data: null, error: null }
              },
            }
          },
        }
        return profileBuilder
      }

      const builder = {
        select() {
          return builder
        },
        eq() {
          return builder
        },
        order() {
          return builder
        },
        limit() {
          return builder
        },
        async maybeSingle() {
          return { data: null, error: null }
        },
        async single() {
          return { data: null, error: null }
        },
        insert(values) {
          writes.push({ table, op: "insert", values })
          return builder
        },
        update(values) {
          writes.push({ table, op: "update", values })
          return builder
        },
        upsert(values) {
          writes.push({ table, op: "upsert", values })
          return builder
        },
      }
      return builder
    },
  }

  return { client, writes, tableCalls }
}

async function expectInvalidOnboarding(payload) {
  const db = makeUserSupabaseDouble()
  const result = await completeSellerOnboardingUseCase(payload, {
    userSupabase: db.client,
    adminSupabase: null,
    locationPort,
    now: NOW,
  })

  assert.equal(result.ok, false, "invalid payload must be rejected")
  assertSpanishMessage(result.error)
  for (const message of Object.values(result.fieldErrors ?? {})) {
    assertSpanishMessage(message)
  }
  assert.deepEqual(db.writes, [], "invalid payload must not write to the database")
  assert.deepEqual(
    db.tableCalls.filter((table) => table !== "profiles"),
    [],
    "invalid payload must be rejected before touching stores/KYC/products",
  )
  return result
}

// ---------------------------------------------------------------------------
// Stateful Supabase double for preflight, KYC and idempotency integration
// tests. It implements only the query-builder surface used by onboarding and
// the protected product write guard.
// ---------------------------------------------------------------------------

function createStatefulOnboardingDb(options = {}) {
  const userId = options.userId ?? USER_ID
  const role = options.role ?? "shopkeeper"
  const missingColumns = new Set(options.missingColumns ?? [])
  const missingColumnCode = options.missingColumnErrorCode ?? "42703"

  const state = {
    profiles: clone(
      options.profiles ?? [
        {
          id: userId,
          role,
          primary_address: null,
        },
      ],
    ),
    stores: (options.stores ?? []).map((store, index) => ({
      id: `seed-store-${index + 1}`,
      owner_id: userId,
      name: "Tienda",
      slug: `tienda-${index + 1}`,
      kyc_status: "pending",
      kyc_tier: "none",
      created_at: `2026-01-01T00:00:0${index}.000Z`,
      ...clone(store),
    })),
    products: (options.products ?? []).map((product, index) => ({
      id: `seed-product-${index + 1}`,
      store_id: null,
      shopkeeper_id: null,
      title: "Producto",
      price_cents: 0,
      currency: "COP",
      stock: 0,
      active: true,
      sku: null,
      variant: null,
      idempotency_key: null,
      ...clone(product),
    })),
    store_kyc_records: (options.storeKycRecords ?? []).map((record, index) => ({
      id: `seed-kyc-${index + 1}`,
      ...clone(record),
    })),
  }

  const writes = []
  const reads = []
  const events = []
  const tableCalls = []
  let nextStoreId = 1
  let nextProductId = 1
  let nextKycId = 1

  function recordWrite(table, op, values) {
    const entry = { table, op, values: clone(values) }
    writes.push(entry)
    events.push({ kind: "write", ...entry })
  }

  function recordRead(call) {
    if (call.readRecorded) return
    call.readRecorded = true
    const entry = { table: call.table, ops: clone(call.ops) }
    reads.push(entry)
    events.push({ kind: "read", ...entry })
  }

  function project(row, columns) {
    if (!columns || columns.trim() === "*") return clone(row)
    const projected = {}
    for (const rawColumn of columns.split(",")) {
      const column = rawColumn.trim()
      if (column && column in row) projected[column] = clone(row[column])
    }
    return projected
  }

  function matchesIlike(candidate, pattern) {
    if (typeof candidate !== "string") return false
    const source = String(pattern)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".")
    return new RegExp(`^${source}$`, "i").test(candidate)
  }

  function filteredRows(table, call) {
    let rows = [...state[table]]
    for (const [name, args] of call.ops) {
      if (name === "eq") {
        rows = rows.filter((row) => row[args[0]] === args[1])
      } else if (name === "ilike") {
        rows = rows.filter((row) => matchesIlike(row[args[0]], args[1]))
      }
    }

    const order = call.ops.find(([name]) => name === "order")
    if (order) {
      const [column, orderOptions] = order[1]
      const ascending = orderOptions?.ascending !== false
      rows.sort((left, right) => {
        if (left[column] === right[column]) return 0
        const result = left[column] < right[column] ? -1 : 1
        return ascending ? result : -result
      })
    }

    const limit = call.ops.find(([name]) => name === "limit")
    if (limit) rows = rows.slice(0, Number(limit[1][0]))
    return rows
  }

  function selectedColumns(call) {
    const select = call.ops.find(([name]) => name === "select")
    return typeof select?.[1]?.[0] === "string" ? select[1][0] : null
  }

  function missingSelectedColumn(call) {
    const columns = selectedColumns(call)
    if (!columns || columns.trim() === "*") return null
    for (const rawColumn of columns.split(",")) {
      const column = rawColumn.trim()
      if (missingColumns.has(column)) return column
    }
    return null
  }

  function executeRead(call) {
    recordRead(call)

    if (!(call.table in state)) {
      return { data: call.resultMode ? null : [], error: null }
    }

    const missing = missingSelectedColumn(call)
    if (missing) {
      return {
        data: null,
        error: {
          code: missingColumnCode,
          message: `column ${call.table}.${missing} does not exist`,
        },
      }
    }

    const rows = filteredRows(call.table, call)
    const columns = selectedColumns(call)
    const projected = rows.map((row) => project(row, columns))

    if (call.resultMode === "single" || call.resultMode === "maybeSingle") {
      return { data: projected[0] ?? null, error: null }
    }
    return { data: projected, error: null }
  }

  function executeWrite(call, writeOp, writeArgs) {
    if (call.writeRecorded) {
      return { data: null, error: null }
    }
    call.writeRecorded = true

    if (writeOp === "insert") {
      const values = clone(writeArgs[0])
      recordWrite(call.table, "insert", values)

      if (call.table === "stores") {
        const row = {
          id: `generated-store-${nextStoreId++}`,
          kyc_status: "pending",
          kyc_tier: "none",
          created_at: NOW().toISOString(),
          ...values,
        }
        state.stores.push(row)
        if (!selectedColumns(call)) return { data: null, error: null }
        const projected = project(row, selectedColumns(call))
        return {
          data: call.resultMode === "single" ? projected : [projected],
          error: null,
        }
      }

      if (call.table === "products") {
        const record = {
          id: `generated-product-${nextProductId++}`,
          sku: null,
          variant: null,
          idempotency_key: null,
          ...values,
        }

        const duplicateIdempotency = state.products.find(
          (row) =>
            record.idempotency_key !== null &&
            record.idempotency_key !== undefined &&
            row.shopkeeper_id === record.shopkeeper_id &&
            row.idempotency_key === record.idempotency_key,
        )
        if (duplicateIdempotency) {
          return {
            data: null,
            error: {
              code: "23505",
              message:
                'duplicate key value violates unique constraint "products_owner_idempotency_key_uq"',
            },
          }
        }

        const duplicateSku =
          record.sku !== null &&
          record.sku !== undefined &&
          state.products.find(
            (row) =>
              row.shopkeeper_id === record.shopkeeper_id &&
              typeof row.sku === "string" &&
              row.sku.toLowerCase() === String(record.sku).toLowerCase() &&
              String(row.variant ?? "").toLowerCase() ===
                String(record.variant ?? "").toLowerCase(),
          )
        if (duplicateSku) {
          return {
            data: null,
            error: {
              code: "23505",
              message:
                'duplicate key value violates unique constraint "products_owner_sku_variant_ci_uq"',
            },
          }
        }

        state.products.push(record)
        if (!selectedColumns(call)) return { data: null, error: null }
        const projected = project(record, selectedColumns(call))
        return {
          data: call.resultMode === "single" ? projected : [projected],
          error: null,
        }
      }

      if (call.table in state) state[call.table].push(values)
      return { data: null, error: null }
    }

    if (writeOp === "update") {
      const values = clone(writeArgs[0])
      recordWrite(call.table, "update", values)
      if (!(call.table in state)) return { data: null, error: null }

      const targets = filteredRows(call.table, call)
      const targetIds = new Set(targets.map((row) => row.id))
      state[call.table] = state[call.table].map((row) =>
        targetIds.has(row.id) ? { ...row, ...clone(values) } : row,
      )
      return { data: null, error: null }
    }

    if (writeOp === "upsert") {
      const values = clone(writeArgs[0])
      recordWrite(call.table, "upsert", values)

      if (call.table === "store_kyc_records") {
        const duplicate = state.store_kyc_records.find(
          (row) =>
            row.tax_id_hash === values.tax_id_hash &&
            row.store_id !== values.store_id,
        )
        if (duplicate) {
          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate tax_id_hash",
            },
          }
        }

        const index = state.store_kyc_records.findIndex(
          (row) => row.store_id === values.store_id,
        )
        if (index >= 0) {
          state.store_kyc_records[index] = {
            ...state.store_kyc_records[index],
            ...values,
          }
        } else {
          state.store_kyc_records.push({
            id: `generated-kyc-${nextKycId++}`,
            ...values,
          })
        }
      } else if (call.table in state) {
        state[call.table].push(values)
      }
      return { data: null, error: null }
    }

    return { data: null, error: null }
  }

  function execute(call) {
    const writeOp = call.ops.find(([name]) =>
      ["insert", "update", "upsert"].includes(name),
    )
    if (writeOp) return executeWrite(call, writeOp[0], writeOp[1])
    return executeRead(call)
  }

  function makeClient(includeAuth) {
    const client = {
      from(table) {
        tableCalls.push(table)
        const call = {
          table,
          ops: [],
          resultMode: null,
          readRecorded: false,
          writeRecorded: false,
        }

        const builder = {
          select(columns) {
            call.ops.push(["select", [columns]])
            return builder
          },
          eq(column, value) {
            call.ops.push(["eq", [column, value]])
            return builder
          },
          ilike(column, pattern) {
            call.ops.push(["ilike", [column, pattern]])
            return builder
          },
          order(column, orderOptions) {
            call.ops.push(["order", [column, orderOptions]])
            return builder
          },
          limit(count) {
            call.ops.push(["limit", [count]])
            return builder
          },
          insert(values) {
            call.ops.push(["insert", [values]])
            return builder
          },
          update(values) {
            call.ops.push(["update", [values]])
            return builder
          },
          upsert(values, upsertOptions) {
            call.ops.push(["upsert", [values, upsertOptions]])
            return builder
          },
          async single() {
            call.resultMode = "single"
            return execute(call)
          },
          async maybeSingle() {
            call.resultMode = "maybeSingle"
            return execute(call)
          },
          then(resolve, reject) {
            return Promise.resolve(execute(call)).then(resolve, reject)
          },
        }
        return builder
      },
    }

    if (includeAuth) {
      client.auth = {
        async getUser() {
          return {
            data: {
              user: options.unauthenticated ? null : { id: userId },
            },
            error: null,
          }
        },
      }
    }

    return client
  }

  return {
    state,
    writes,
    reads,
    events,
    tableCalls,
    client: makeClient(true),
    adminClient: makeClient(false),
  }
}

async function runOnboarding(payload, db, options = {}) {
  return completeSellerOnboardingUseCase(payload, {
    userSupabase: db.client,
    adminSupabase: options.admin === false ? null : db.adminClient,
    verifyRutObjectExists: options.verifyRutObjectExists,
    locationPort,
    now: NOW,
    requestIp: options.requestIp ?? null,
  })
}

function assertNoWrites(db) {
  assert.deepEqual(db.writes, [], "preflight rejection must not write to the database")
}

function assertNoProductWrites(db) {
  assert.deepEqual(
    db.writes.filter(
      (write) =>
        write.table === "products" &&
        (write.op === "insert" || write.op === "upsert"),
    ),
    [],
    "keep-existing must not insert or upsert products",
  )
}

beforeEach(() => {
  resetProductWriteGuardStateForTesting()
})

afterEach(() => {
  resetProductWriteGuardStateForTesting()
})

// ---------------------------------------------------------------------------
// Existing validation suite (legacy shape remains accepted)
// ---------------------------------------------------------------------------

describe("seller onboarding invalid inputs", () => {
  it("keeps a valid fixture parseable by the shared payload schema", () => {
    const parsed = SellerOnboardingPayloadSchema.safeParse(validPayload())
    assert.equal(parsed.success, true)
  })

  it("rejects a short store name in Spanish", async () => {
    const payload = validPayload()
    payload.store.storeName = "A"
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 1)
    assert.match(result.error, /nombre del comercio/i)
    assert.match(result.error, /3 caracteres/i)
    assert.ok(result.fieldErrors["store.storeName"])
  })

  it("rejects a municipality that does not belong to the department", async () => {
    const payload = validPayload()
    payload.store.departmentCode = "11"
    payload.store.municipalityCode = "05001"
    payload.store.city = "Medellín"
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 1)
    assert.match(result.error, /municipio seleccionado no pertenece/i)
    assert.ok(result.fieldErrors["store.municipalityCode"])
  })

  it("rejects a prefix-valid municipality that official DIVIPOLA does not recognize", async () => {
    const payload = validPayload()
    payload.store.departmentCode = "11"
    payload.store.municipalityCode = "11002"
    payload.store.city = "Bogotá, D.C."
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 1)
    assert.match(result.error, /DIVIPOLA/i)
    assert.ok(result.fieldErrors["store.municipalityCode"])
  })

  it("rejects an invalid identity document in Spanish", async () => {
    const payload = validPayload()
    payload.kyc.documentType = "CC"
    payload.kyc.documentNumber = "ABC123"
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 2)
    assert.match(result.error, /cédula|documento/i)
    assert.ok(result.fieldErrors["kyc.documentNumber"])
  })

  it("rejects an invalid Colombian mobile phone in Spanish", async () => {
    const payload = validPayload()
    payload.kyc.contactPhone = "123"
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 2)
    assert.match(result.error, /celular colombiano/i)
    assert.ok(result.fieldErrors["kyc.contactPhone"])
  })

  it("rejects an invalid payout wallet in Spanish", async () => {
    const payload = validPayload()
    payload.kyc.payoutAddress = "0x123"
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 2)
    assert.match(result.error, /billetera Celo/i)
    assert.ok(result.fieldErrors["kyc.payoutAddress"])
  })

  it("rejects missing Ley 1581 consent in Spanish", async () => {
    const payload = validPayload()
    payload.kyc.acceptLey1581 = false
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 2)
    assert.match(result.error, /Ley 1581/i)
    assert.ok(result.fieldErrors["kyc.acceptLey1581"])
  })

  it("rejects a product without title in Spanish", async () => {
    const payload = validPayload()
    payload.products[0].title = ""
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 3)
    assert.match(result.error, /nombre del producto/i)
    assert.ok(result.fieldErrors["products.0.title"])
  })

  it("rejects a price below the COP minimum in Spanish", async () => {
    for (const invalidPrice of [0, 0.01, 49]) {
      const payload = validPayload()
      payload.products[0].priceCop = invalidPrice
      const result = await expectInvalidOnboarding(payload)
      assert.equal(result.step, 3, String(invalidPrice))
      assert.match(result.error, /precio mínimo/i, String(invalidPrice))
      assert.ok(result.fieldErrors["products.0.priceCop"], String(invalidPrice))
    }
  })

  it("rejects a missing price in Spanish", async () => {
    const payload = validPayload()
    delete payload.products[0].priceCop
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 3)
    assert.match(result.error, /precio/i)
    assert.ok(result.fieldErrors["products.0.priceCop"])
  })

  it("rejects negative, fractional, or above-maximum stock in Spanish", async () => {
    for (const stock of [-1, 1.5, 100_001]) {
      const payload = validPayload()
      payload.products[0].stock = stock
      const result = await expectInvalidOnboarding(payload)
      assert.equal(result.step, 3)
      assert.match(result.error, /inventario/i)
      assert.ok(result.fieldErrors["products.0.stock"])
    }
  })

  it("rejects more than three initial products in Spanish", async () => {
    const payload = validPayload()
    payload.products = [
      { ...VALID_PRODUCT, title: "Producto 1" },
      { ...VALID_PRODUCT, title: "Producto 2" },
      { ...VALID_PRODUCT, title: "Producto 3" },
      { ...VALID_PRODUCT, title: "Producto 4" },
    ]
    const result = await expectInvalidOnboarding(payload)
    assert.equal(result.step, 3)
    assert.match(result.error, /hasta 3 productos/i)
  })

  it("keeps store-step and KYC-step schemas aligned with the use case", () => {
    const shortStore = SellerStoreStepSchema.safeParse({
      ...VALID_STORE,
      storeName: "A",
    })
    assert.equal(shortStore.success, false)

    const noConsent = SellerSimpleKycSchema.safeParse({
      ...VALID_KYC,
      acceptLey1581: false,
    })
    assert.equal(noConsent.success, false)
  })
})

// ---------------------------------------------------------------------------
// Canonical contract and legacy transformation
// ---------------------------------------------------------------------------

describe("seller onboarding canonical payload", () => {
  it("accepts the canonical submit/create shape", () => {
    const parsed = SellerOnboardingPayloadSchema.safeParse(
      validCanonicalPayload(),
    )
    assert.equal(parsed.success, true)
    assert.equal(parsed.data.kyc.mode, "submit")
    assert.equal(parsed.data.listing.mode, "create")
    assert.equal(parsed.data.listing.idempotencyKey, IDEMPOTENCY_KEY)
  })

  it("transforms legacy payloads instead of rejecting them", () => {
    const parsed = SellerOnboardingPayloadSchema.safeParse(validPayload())
    assert.equal(parsed.success, true)
    assert.equal(parsed.data.kyc.mode, "submit")
    assert.deepEqual(parsed.data.kyc.data, {
      personType: "natural",
      ...VALID_LEGACY_KYC,
      rutStoragePath: "",
      acceptMandateContract: false,
      legacyCompatibility: true,
    })
    assert.equal(parsed.data.listing.mode, "create")
    assert.deepEqual(parsed.data.listing.products, [VALID_PRODUCT])
    assert.equal(parsed.data.listing.idempotencyKey, IDEMPOTENCY_KEY)

    const withoutKey = validPayload()
    delete withoutKey.idempotencyKey
    const fallback = SellerOnboardingPayloadSchema.safeParse(withoutKey)
    assert.equal(fallback.success, true)
    assert.equal(fallback.data.listing.idempotencyKey, "legacy-onboarding-v1")
  })

  it("exposes a single public action and no legacy KYC use case", () => {
    const actionSource = readFileSync(
      join(process.cwd(), "app/actions/seller-onboarding.ts"),
      "utf8",
    )
    assert.match(
      actionSource,
      /export async function completeSellerOnboardingAction\(/,
    )
    assert.doesNotMatch(actionSource, /completeExistingStoreSimpleKycAction/)
    assert.doesNotMatch(
      readFileSync(join(process.cwd(), "application/seller/complete-onboarding.ts"), "utf8"),
      /completeExistingStoreSimpleKycUseCase/,
    )
  })

  it("rejects create with zero products before any write", async () => {
    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload()
    payload.listing.products = []

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, false)
    assert.equal(result.step, 3)
    assert.match(result.error, /al menos 1 producto/i)
    assertSpanishMessage(result.error)
    assertNoWrites(db)
  })

  it("rejects create with four products before any write", async () => {
    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload()
    payload.listing.products = [
      { ...VALID_PRODUCT, title: "Producto 1" },
      { ...VALID_PRODUCT, title: "Producto 2" },
      { ...VALID_PRODUCT, title: "Producto 3" },
      { ...VALID_PRODUCT, title: "Producto 4" },
    ]

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, false)
    assert.equal(result.step, 3)
    assert.match(result.error, /hasta 3 productos/i)
    assertSpanishMessage(result.error)
    assertNoWrites(db)
  })

  it("rejects missing and out-of-range idempotency keys before any write", async () => {
    const cases = [
      {
        label: "missing",
        mutate(payload) {
          delete payload.listing.idempotencyKey
        },
      },
      {
        label: "too short",
        mutate(payload) {
          payload.listing.idempotencyKey = "short"
        },
      },
      {
        label: "too long",
        mutate(payload) {
          payload.listing.idempotencyKey = "k".repeat(129)
        },
      },
    ]

    for (const testCase of cases) {
      const db = createStatefulOnboardingDb()
      const payload = validCanonicalPayload()
      testCase.mutate(payload)

      const result = await runOnboarding(payload, db)
      assert.equal(result.ok, false, testCase.label)
      assert.equal(result.step, 3, testCase.label)
      assert.match(result.error, /clave/i, testCase.label)
      assertSpanishMessage(result.error)
      assertNoWrites(db)
    }
  })
})

// ---------------------------------------------------------------------------
// Preflight rejections: no writes before catalog/KYC validation succeeds
// ---------------------------------------------------------------------------

describe("seller onboarding preflight", () => {
  it("rejects keep-existing without an active catalog and writes nothing", async () => {
    const db = createStatefulOnboardingDb({
      stores: [seedStore({ kyc_status: "pending" })],
    })
    const payload = validKeepExistingPayload({
      kyc: { mode: "submit", data: clone(VALID_KYC) },
    })

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, false)
    assert.equal(result.code, "catalog_required")
    assert.equal(result.step, 3)
    assert.match(result.error, /no tiene productos activos/i)
    assertSpanishMessage(result.error)
    assertNoWrites(db)
  })

  it("rejects keep-existing for a store owned by another user and writes nothing", async () => {
    const db = createStatefulOnboardingDb({
      stores: [
        seedStore({
          id: OTHER_STORE_ID,
          owner_id: OTHER_USER_ID,
          kyc_status: "verified",
          kyc_tier: "simple_platform",
        }),
      ],
      products: [
        seedProduct({
          id: "other-product",
          store_id: OTHER_STORE_ID,
          shopkeeper_id: OTHER_USER_ID,
        }),
      ],
    })
    const payload = validKeepExistingPayload({ storeId: OTHER_STORE_ID })

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, false)
    assert.equal(result.code, "store_not_found")
    assert.equal(result.step, 1)
    assertSpanishMessage(result.error)
    assertNoWrites(db)
  })

  it("rejects keep-current when the store has no current verified/under-review KYC", async () => {
    for (const status of ["pending", "rejected"]) {
      const db = createStatefulOnboardingDb({
        stores: [seedStore({ kyc_status: status })],
        products: [seedProduct()],
      })
      const payload = validKeepExistingPayload()

      const result = await runOnboarding(payload, db)
      assert.equal(result.ok, false, status)
      assert.equal(result.code, "kyc_state_conflict", status)
      assert.equal(result.step, 2, status)
      assert.match(result.error, /no tiene una validación KYC vigente/i)
      assert.ok(result.fieldErrors["kyc.mode"])
      assertSpanishMessage(result.error)
      assertNoWrites(db)
    }
  })

  it("rejects create when the active catalog belongs to another attempt", async () => {
    const db = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "verified",
          kyc_tier: "simple_platform",
        }),
      ],
      products: [
        seedProduct({
          idempotency_key: "another-attempt:item-0:deadbeef",
        }),
      ],
    })
    const payload = validCreateForStorePayload()

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, false)
    assert.equal(result.code, "catalog_already_exists")
    assert.equal(result.step, 3)
    assert.match(result.error, /otro intento/i)
    assertSpanishMessage(result.error)
    assertNoWrites(db)
    assert.equal(db.state.products.length, 1)
  })
})

// ---------------------------------------------------------------------------
// keep-existing success path and protected KYC states
// ---------------------------------------------------------------------------

describe("seller onboarding keep-existing catalog", () => {
  it("uses the active catalog by store_id, does not insert products and returns the real count", async () => {
    const db = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "verified",
          kyc_tier: "simple_platform",
        }),
      ],
      products: [
        seedProduct({ id: PRODUCT_ID_1 }),
        seedProduct({
          id: PRODUCT_ID_2,
          title: "Panela 1 kg",
          price_cents: 800_000,
        }),
        seedProduct({
          id: "inactive-product",
          title: "Producto inactivo",
          active: false,
        }),
      ],
    })
    const payload = validKeepExistingPayload()

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, true)
    assert.equal(result.storeId, STORE_ID)
    assert.equal(result.productCount, 2)
    assert.equal(result.kycStatus, "verified")
    assertNoProductWrites(db)
    assert.equal(db.state.products.length, 3)

    const storeCatalogReads = db.reads.filter(
      (read) =>
        read.table === "products" &&
        read.ops.some(
          ([op, args]) =>
            op === "eq" && args[0] === "store_id" && args[1] === STORE_ID,
        ),
    )
    assert.ok(
      storeCatalogReads.length > 0,
      "catalog preflight must query products by store_id",
    )
  })

  it("does not overwrite verified or under_review KYC on submit", async () => {
    for (const status of ["verified", "under_review"]) {
      const existingKyc = {
        id: `kyc-${status}`,
        store_id: STORE_ID,
        owner_id: USER_ID,
        tax_id_hash: `existing-hash-${status}`,
        tax_id_masked: "CC ••••0000",
        review_status: status,
        document_masked: "CC ••••0000",
      }
      const db = createStatefulOnboardingDb({
        stores: [
          seedStore({
            kyc_status: status,
            kyc_tier: "simple_platform",
          }),
        ],
        products: [seedProduct()],
        storeKycRecords: [existingKyc],
      })
      const beforeKycRecords = clone(db.state.store_kyc_records)
      const payload = validKeepExistingPayload({
        kyc: {
          mode: "submit",
          data: {
            ...clone(VALID_KYC),
            documentNumber: "87654321",
            legalFullName: "Nombre Diferente",
            contactPhone: "+57 311 555 0000",
            splitPayout: {
              ...VALID_KYC.splitPayout,
              accountHolderName: "Nombre Diferente",
            },
            payoutAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          },
        },
      })

      const result = await runOnboarding(payload, db)
      assert.equal(result.ok, true, status)
      assert.equal(result.kycStatus, status, status)
      assert.deepEqual(db.state.store_kyc_records, beforeKycRecords, status)
      assert.equal(
        db.state.stores.find((store) => store.id === STORE_ID).kyc_status,
        status,
      )
      assert.deepEqual(
        db.writes.filter((write) => write.table === "store_kyc_records"),
        [],
        `${status} must not receive a KYC upsert`,
      )
      assert.deepEqual(
        db.writes.filter(
          (write) =>
            write.table === "stores" &&
            ("kyc_status" in write.values || "kyc_tier" in write.values),
        ),
        [],
        `${status} must not receive a KYC status write`,
      )
      assertNoProductWrites(db)
    }
  })
})

// ---------------------------------------------------------------------------
// Exact idempotency and edited-payload protection
// ---------------------------------------------------------------------------

describe("seller onboarding idempotent create", () => {
  it("replays the exact same payload without duplicating store, KYC or products", async () => {
    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload()

    const first = await runOnboarding(payload, db)
    assert.equal(first.ok, true)
    assert.equal(first.kycStatus, "pending_review")
    assert.equal(first.onboardingStage, "live")
    assert.equal(first.publiclyVisible, true)
    assert.equal(first.celoRailStatus, "active")
    assert.equal(first.fiatSplitStatus, "pending_activation")
    assert.equal(Array.isArray(first.agentActionPlan), true)
    assert.ok(first.agentActionPlan.length > 0)
    assert.equal(first.productCount, 1)
    assert.equal(db.state.stores.length, 1)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.store_kyc_records.length, 1)
    const firstProductId = db.state.products[0].id
    const firstProductInsertCount = db.writes.filter(
      (write) => write.table === "products" && write.op === "insert",
    ).length
    assert.equal(firstProductInsertCount, 1)

    // Simulate a cold server instance: the second attempt must recover the
    // exact replay from persistent state, not from the in-memory guard cache.
    resetProductWriteGuardStateForTesting()
    const replay = await runOnboarding(clone(payload), db)

    assert.equal(replay.ok, true)
    assert.equal(replay.storeId, first.storeId)
    assert.equal(replay.kycStatus, "pending_review")
    assert.equal(replay.onboardingStage, "live")
    assert.equal(replay.publiclyVisible, true)
    assert.equal(replay.celoRailStatus, "active")
    assert.equal(replay.fiatSplitStatus, "pending_activation")
    assert.equal(Array.isArray(replay.agentActionPlan), true)
    assert.equal(replay.productCount, 1)
    assert.deepEqual(replay.createdProductIds, first.createdProductIds)
    assert.equal(db.state.stores.length, 1)
    assert.equal(db.state.products.length, 1)
    assert.equal(db.state.store_kyc_records.length, 1)
    assert.equal(db.state.products[0].id, firstProductId)
    assert.equal(
      db.writes.filter(
        (write) => write.table === "products" && write.op === "insert",
      ).length,
      1,
      "exact retry must not issue another product insert",
    )
  })

  it("does not silently replay an edited product payload with the same key", async () => {
    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload()

    const first = await runOnboarding(payload, db)
    assert.equal(first.ok, true)
    const originalProduct = clone(db.state.products[0])
    const writesAfterFirstAttempt = db.writes.length

    const edited = clone(payload)
    edited.listing.products[0].priceCop = 13000
    const conflict = await runOnboarding(edited, db)

    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, "catalog_already_exists")
    assert.match(conflict.error, /otro intento|misma clave/i)
    assertSpanishMessage(conflict.error)
    assert.equal(
      db.writes.length,
      writesAfterFirstAttempt,
      "edited payload must be rejected during preflight with zero writes",
    )
    assert.deepEqual(db.state.products, [originalProduct])
    assert.equal(db.state.stores.length, 1)
    assert.equal(db.state.store_kyc_records.length, 1)
  })
})

// ---------------------------------------------------------------------------
// Simple KYC Colombia rules, progressive lifecycle, pricing & geo fallback
// ---------------------------------------------------------------------------

describe("seller onboarding progressive KYC, rails, pricing & geo rules", () => {
  it("1. persona jurídica requires NIT with valid DIAN Modulo-11 DV and rejects non-NIT or invalid DV before any DB write", async () => {
    const validDv = computeDianVerificationDigit("900123456")
    assert.equal(validDv, "8")

    // Reject CC for persona jurídica
    const wrongDocTypeDb = createStatefulOnboardingDb()
    const wrongDocTypePayload = validCanonicalPayload()
    wrongDocTypePayload.kyc.data.personType = "juridica"
    wrongDocTypePayload.kyc.data.documentType = "CC"
    wrongDocTypePayload.kyc.data.legalFullName = "Café San Alberto S.A.S."
    wrongDocTypePayload.kyc.data.splitPayout.accountHolderName = "Café San Alberto S.A.S."
    const wrongTypeRes = await runOnboarding(wrongDocTypePayload, wrongDocTypeDb)
    assert.equal(wrongTypeRes.ok, false)
    assert.equal(wrongTypeRes.step, 2)
    assert.match(wrongTypeRes.error, /persona jurídica|NIT/i)
    assertSpanishMessage(wrongTypeRes.error)
    assertNoWrites(wrongDocTypeDb)

    // Reject invalid DIAN Modulo-11 DV
    const badDvDb = createStatefulOnboardingDb()
    const badDvPayload = validCanonicalPayload()
    badDvPayload.kyc.data.personType = "juridica"
    badDvPayload.kyc.data.documentType = "NIT"
    badDvPayload.kyc.data.documentNumber = "900123456-9"
    badDvPayload.kyc.data.legalFullName = "Café San Alberto S.A.S."
    badDvPayload.kyc.data.splitPayout.accountHolderName = "Café San Alberto S.A.S."
    const badDvRes = await runOnboarding(badDvPayload, badDvDb)
    assert.equal(badDvRes.ok, false)
    assert.equal(badDvRes.step, 2)
    assert.match(badDvRes.error, /dígito de verificación|NIT/i)
    assertSpanishMessage(badDvRes.error)
    assertNoWrites(badDvDb)

    // Accept valid NIT with DIAN Modulo-11 DV
    const okDb = createStatefulOnboardingDb()
    const okPayload = validCanonicalPayload()
    okPayload.kyc.data.personType = "juridica"
    okPayload.kyc.data.documentType = "NIT"
    okPayload.kyc.data.documentNumber = `900123456-${validDv}`
    okPayload.kyc.data.legalFullName = "Café San Alberto S.A.S."
    okPayload.kyc.data.splitPayout.accountHolderName = "Café San Alberto S.A.S."
    const okRes = await runOnboarding(okPayload, okDb)
    assert.equal(okRes.ok, true)
    assert.equal(okRes.kycStatus, "pending_review")
    assert.equal(okRes.onboardingStage, "live")
    assert.equal(okRes.publiclyVisible, true)
    assert.equal(okDb.state.store_kyc_records[0].person_type, "juridica")
    assert.equal(okDb.state.store_kyc_records[0].dian_dv, validDv)
  })

  it("2. rejects foreign-owner rutStoragePath and missing storage objects BEFORE any DB write", async () => {
    // Foreign user RUT path
    const foreignDb = createStatefulOnboardingDb()
    const foreignPayload = validCanonicalPayload()
    foreignPayload.kyc.data.rutStoragePath = `${OTHER_USER_ID}/rut-11111111-2222-3333-4444-555555555555.pdf`
    const foreignRes = await runOnboarding(foreignPayload, foreignDb)
    assert.equal(foreignRes.ok, false)
    assert.equal(foreignRes.step, 2)
    assert.ok(foreignRes.fieldErrors["kyc.data.rutStoragePath"])
    assertSpanishMessage(foreignRes.error)
    assertNoWrites(foreignDb)

    // Missing storage object in private bucket
    let checkedPath = null
    const missingDb = createStatefulOnboardingDb()
    const missingPayload = validCanonicalPayload()
    const missingRes = await runOnboarding(missingPayload, missingDb, {
      verifyRutObjectExists: async (storagePath) => {
        checkedPath = storagePath
        return false
      },
    })
    assert.equal(checkedPath, VALID_KYC.rutStoragePath)
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.step, 2)
    assert.equal(missingRes.code, "invalid_input")
    assert.ok(missingRes.fieldErrors["kyc.data.rutStoragePath"])
    assertSpanishMessage(missingRes.error)
    assertNoWrites(missingDb)
  })

  it("3. rejects split payout holder mismatch and allows exact accent/case-insensitive match", async () => {
    const mismatchDb = createStatefulOnboardingDb()
    const mismatchPayload = validCanonicalPayload()
    mismatchPayload.kyc.data.legalFullName = "María Pérez"
    mismatchPayload.kyc.data.splitPayout.accountHolderName = "Carlos Gómez"
    const mismatchRes = await runOnboarding(mismatchPayload, mismatchDb)
    assert.equal(mismatchRes.ok, false)
    assert.equal(mismatchRes.step, 2)
    assert.match(mismatchRes.error, /titular/i)
    assertSpanishMessage(mismatchRes.error)
    assertNoWrites(mismatchDb)

    const matchDb = createStatefulOnboardingDb()
    const matchPayload = validCanonicalPayload()
    matchPayload.kyc.data.legalFullName = "María Pérez"
    matchPayload.kyc.data.splitPayout.accountHolderName = "  MARIA   perez  "
    const matchRes = await runOnboarding(matchPayload, matchDb)
    assert.equal(matchRes.ok, true)
    assert.equal(matchDb.state.store_kyc_records[0].split_holder_verified, true)
  })

  it("4. allows empty optional Celo payoutAddress (fiatSplit pending_activation, celo inactive) and rejects malformed 0x123", async () => {
    const optionalDb = createStatefulOnboardingDb()
    const optionalPayload = validCanonicalPayload()
    optionalPayload.kyc.data.payoutAddress = ""
    const optionalRes = await runOnboarding(optionalPayload, optionalDb)
    assert.equal(optionalRes.ok, true)
    assert.equal(optionalRes.kycStatus, "pending_review")
    assert.equal(optionalRes.onboardingStage, "live")
    assert.equal(optionalRes.publiclyVisible, true)
    assert.equal(optionalRes.fiatSplitStatus, "pending_activation")
    assert.equal(optionalRes.celoRailStatus, "inactive")
    assert.deepEqual(
      optionalDb.writes.filter((w) => w.table === "profiles" && w.op === "update"),
      [],
      "blank Celo payoutAddress must not overwrite profiles.primary_address",
    )

    const badWalletDb = createStatefulOnboardingDb()
    const badWalletPayload = validCanonicalPayload()
    badWalletPayload.kyc.data.payoutAddress = "0x123"
    const badWalletRes = await runOnboarding(badWalletPayload, badWalletDb)
    assert.equal(badWalletRes.ok, false)
    assert.equal(badWalletRes.step, 2)
    assert.match(badWalletRes.error, /billetera Celo/i)
    assertSpanishMessage(badWalletRes.error)
    assertNoWrites(badWalletDb)
  })

  it("5. rejects acceptMandateContract: false and stores mandate_accepted_at + hashed mandate_accepted_ip_hash (never raw IP)", async () => {
    const rejectedDb = createStatefulOnboardingDb()
    const rejectedPayload = validCanonicalPayload()
    rejectedPayload.kyc.data.acceptMandateContract = false
    const rejectedRes = await runOnboarding(rejectedPayload, rejectedDb)
    assert.equal(rejectedRes.ok, false)
    assert.equal(rejectedRes.step, 2)
    assert.match(rejectedRes.error, /Mandato Comercial/i)
    assertSpanishMessage(rejectedRes.error)
    assertNoWrites(rejectedDb)

    const rawIp = "181.55.10.22"
    const acceptedDb = createStatefulOnboardingDb()
    const acceptedRes = await runOnboarding(validCanonicalPayload(), acceptedDb, {
      requestIp: rawIp,
    })
    assert.equal(acceptedRes.ok, true)
    const kycRow = acceptedDb.state.store_kyc_records[0]
    assert.equal(kycRow.mandate_accepted_at, NOW().toISOString())
    assert.equal(typeof kycRow.mandate_accepted_ip_hash, "string")
    assert.match(kycRow.mandate_accepted_ip_hash, /^[0-9a-f]{64}$/)
    assert.notEqual(kycRow.mandate_accepted_ip_hash, rawIp)
    assert.doesNotMatch(JSON.stringify(acceptedDb.writes), /181\.55\.10\.22/)
  })

  it("6. action_required recovery resubmits KYC + keep-existing without losing store or catalog and clears action_required_fields", async () => {
    const db = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "action_required",
          kyc_tier: "simple_platform",
          onboarding_stage: "staging",
        }),
      ],
      products: [
        seedProduct({ id: PRODUCT_ID_1, title: "Café molido 500 g" }),
        seedProduct({ id: PRODUCT_ID_2, title: "Panela 1 kg", price_cents: 800_000 }),
      ],
      storeKycRecords: [
        {
          id: "kyc-action-req",
          store_id: STORE_ID,
          owner_id: USER_ID,
          tax_id_hash: "old-doc-hash",
          review_status: "action_required",
          action_required_fields: ["rutStoragePath", "documentNumber"],
        },
      ],
    })

    const payload = validKeepExistingPayload({
      kyc: { mode: "submit", data: clone(VALID_KYC) },
    })

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, true)
    assert.equal(result.storeId, STORE_ID)
    assert.equal(result.productCount, 2)
    assert.equal(result.kycStatus, "pending_review")
    assert.equal(result.onboardingStage, "live")
    assert.equal(result.publiclyVisible, true)
    assert.equal(db.state.stores.length, 1)
    assert.equal(db.state.products.length, 2)
    assertNoProductWrites(db)
    assert.deepEqual(
      db.writes.filter((w) => w.table === "stores" && w.op === "insert"),
      [],
      "recovery must update existing store rather than inserting a duplicate store",
    )
    assert.deepEqual(db.state.store_kyc_records[0].action_required_fields, [])
  })

  it("7. grandfathers already verified stores on keep-current without KYC writes", async () => {
    const db = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "verified",
          kyc_tier: "simple_platform",
          onboarding_stage: "live",
        }),
      ],
      products: [seedProduct()],
    })

    const result = await runOnboarding(validKeepExistingPayload(), db)
    assert.equal(result.ok, true)
    assert.equal(result.kycStatus, "verified")
    assert.equal(result.onboardingStage, "live")
    assert.equal(result.publiclyVisible, true)
    assert.deepEqual(
      db.writes.filter((w) => w.table === "store_kyc_records"),
      [],
      "keep-current on verified store must never write KYC records",
    )
    assertNoProductWrites(db)
  })

  it("8. ceiling-rounds COP prices to $50 steps (1992 -> 2000, 800 -> 800) and rejects 0 and 0.01", async () => {
    assert.equal(roundUpCopToStep(1992), 2000)
    assert.equal(roundUpCopToStep(800), 800)

    for (const invalidPrice of [0, 0.01]) {
      const badDb = createStatefulOnboardingDb()
      const badPayload = validCanonicalPayload()
      badPayload.listing.products[0].priceCop = invalidPrice
      const badRes = await runOnboarding(badPayload, badDb)
      assert.equal(badRes.ok, false, String(invalidPrice))
      assert.equal(badRes.step, 3, String(invalidPrice))
      assert.match(badRes.error, /precio mínimo/i)
      assertNoWrites(badDb)
    }

    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload()
    payload.listing.products = [
      { ...VALID_PRODUCT, title: "Arepas x6", priceCop: 1992 },
      { ...VALID_PRODUCT, title: "Pan aliñado", priceCop: 800 },
    ]

    const result = await runOnboarding(payload, db)
    assert.equal(result.ok, true)
    assert.equal(result.productCount, 2)
    assert.equal(db.state.products[0].price_cop, 2000)
    assert.equal(db.state.products[0].price_cents, 200_000)
    assert.equal(db.state.products[1].price_cop, 800)
    assert.equal(db.state.products[1].price_cents, 80_000)
  })

  it("9. blocks duplicate (normalized_title, normalized_variant) intra-batch and against active catalog while allowing distinct variants", async () => {
    // Intra-batch duplicate (case/accent/space normalized)
    const batchDupDb = createStatefulOnboardingDb()
    const batchDupPayload = validCanonicalPayload()
    batchDupPayload.listing.products = [
      { ...VALID_PRODUCT, title: "Café molido", variant: "" },
      { ...VALID_PRODUCT, title: "  CAFE   MOLIDO ", variant: "" },
    ]
    const batchDupRes = await runOnboarding(batchDupPayload, batchDupDb)
    assert.equal(batchDupRes.ok, false)
    assert.equal(batchDupRes.step, 3)
    assert.match(batchDupRes.error, /mismo nombre y variante/i)
    assertSpanishMessage(batchDupRes.error)
    assertNoWrites(batchDupDb)

    // Duplicate against existing active store catalog -> code: "duplicate_product_name"
    const existingDupDb = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "verified",
          kyc_tier: "simple_platform",
          onboarding_stage: "live",
        }),
      ],
      products: [
        seedProduct({
          id: PRODUCT_ID_1,
          title: "Café molido",
          variant: null,
          idempotency_key: null,
        }),
      ],
    })
    const existingDupPayload = validCreateForStorePayload(STORE_ID, {
      listing: {
        mode: "create",
        products: [{ ...VALID_PRODUCT, title: "  café  MOLIDO ", variant: "" }],
        idempotencyKey: IDEMPOTENCY_KEY,
      },
    })
    const existingDupRes = await runOnboarding(existingDupPayload, existingDupDb)
    assert.equal(existingDupRes.ok, false)
    assert.equal(existingDupRes.step, 3)
    assert.equal(existingDupRes.code, "duplicate_product_name")
    assert.match(existingDupRes.error, /Ya existe un producto activo/i)
    assertSpanishMessage(existingDupRes.error)
    assertNoWrites(existingDupDb)

    // Distinct variants ("500 g" vs "250 g") are allowed
    const distinctDb = createStatefulOnboardingDb()
    const distinctPayload = validCanonicalPayload()
    distinctPayload.listing.products = [
      { ...VALID_PRODUCT, title: "Café molido", variant: "500 g", priceCop: 18000 },
      { ...VALID_PRODUCT, title: "Café molido", variant: "250 g", priceCop: 10000 },
    ]
    const distinctRes = await runOnboarding(distinctPayload, distinctDb)
    assert.equal(distinctRes.ok, true)
    assert.equal(distinctRes.productCount, 2)
    assert.equal(distinctDb.state.products.length, 2)
    assert.equal(distinctDb.state.products[0].variant, "500 g")
    assert.equal(distinctDb.state.products[1].variant, "250 g")
  })

  it("10. resolveColombiaHomeRegion falls back US IP to Colombia (Bogotá D.C. / Soacha) while preserving genuine Colombian IP cities", () => {
    const usEdge = {
      country: "US",
      city: "Ashburn",
      label: "Ashburn, US",
      isDefaultFallback: false,
      source: "ip-city",
      confidence: "guess",
    }

    const fallbackBogota = resolveColombiaHomeRegion(usEdge)
    assert.equal(fallbackBogota.country, "CO")
    assert.equal(fallbackBogota.city, "Bogotá D.C.")
    assert.equal(fallbackBogota.label, "Bogotá D.C., CO")
    assert.equal(fallbackBogota.isDefaultFallback, true)
    assert.equal(fallbackBogota.source, "default")
    assert.equal(fallbackBogota.confidence, "none")

    const fallbackSoacha = resolveColombiaHomeRegion(usEdge, ["Soacha"])
    assert.equal(fallbackSoacha.country, "CO")
    assert.equal(fallbackSoacha.city, "Soacha")
    assert.equal(fallbackSoacha.label, "Soacha, CO")
    assert.equal(fallbackSoacha.isDefaultFallback, true)

    const colombianEdge = {
      country: "CO",
      city: "Medellín",
      label: "Medellín, CO",
      isDefaultFallback: false,
      source: "ip-city",
      confidence: "guess",
    }
    assert.deepEqual(resolveColombiaHomeRegion(colombianEdge, ["Soacha"]), colombianEdge)
  })

  it("defers initial catalog creation cleanly with listing.mode='defer' while activating store and KYC", async () => {
    const db = createStatefulOnboardingDb()
    const payload = validCanonicalPayload({
      listing: { mode: "defer" },
    })

    const result = await runOnboarding(payload, db, {
      requestIp: "181.55.12.9",
      verifyRutObjectExists: async () => true,
    })

    assert.equal(result.ok, true)
    assert.equal(result.kycStatus, "pending_review")
    assert.equal(result.onboardingStage, "live")
    assert.equal(result.publiclyVisible, true)
    assert.equal(result.productCount, 0)
    assert.deepEqual(result.createdProductIds, [])
    assert.equal(db.state.products.length, 0)
    assert.equal(db.state.stores.length, 1)
    assert.equal(db.state.store_kyc_records.length, 1)
  })

  it("11. rejects raw PDF data URIs, URLs, and non-PDF paths in rutStoragePath before any DB write", async () => {
    const badPaths = [
      "data:application/pdf;base64,JVBERi0xLjQK",
      "%PDF-1.7\n1 0 obj",
      "https://evil.example.com/user-e2e/rut-11111111-2222-3333-4444-555555555555.pdf",
      `${USER_ID}/rut-11111111-2222-3333-4444-555555555555.png`,
      `../${USER_ID}/rut-11111111-2222-3333-4444-555555555555.pdf`,
    ]

    for (const badPath of badPaths) {
      const db = createStatefulOnboardingDb()
      const payload = validCanonicalPayload()
      payload.kyc.data.rutStoragePath = badPath
      const res = await runOnboarding(payload, db)
      assert.equal(res.ok, false, badPath)
      assert.equal(res.step, 2, badPath)
      assertSpanishMessage(res.error)
      assertNoWrites(db)
    }
  })

  it("12. enforces Split Payout entity/accountType consistency, digital wallet mobile format, and non-zero bank accounts", async () => {
    // Traditional bank (Bancolombia 1007) cannot use billetera_digital
    const bankAsWalletDb = createStatefulOnboardingDb()
    const bankAsWalletPayload = validCanonicalPayload()
    bankAsWalletPayload.kyc.data.splitPayout = {
      entityCode: "1007",
      accountType: "billetera_digital",
      accountNumber: "3001234567",
      accountHolderName: "María Pérez",
    }
    const bankAsWalletRes = await runOnboarding(bankAsWalletPayload, bankAsWalletDb)
    assert.equal(bankAsWalletRes.ok, false)
    assert.equal(bankAsWalletRes.step, 2)
    assert.ok(bankAsWalletRes.fieldErrors["kyc.data.splitPayout.accountType"])
    assertSpanishMessage(bankAsWalletRes.error)
    assertNoWrites(bankAsWalletDb)

    // Digital wallet (Nequi 1507) cannot use corriente
    const walletAsCheckingDb = createStatefulOnboardingDb()
    const walletAsCheckingPayload = validCanonicalPayload()
    walletAsCheckingPayload.kyc.data.splitPayout = {
      entityCode: "1507",
      accountType: "corriente",
      accountNumber: "3001234567",
      accountHolderName: "María Pérez",
    }
    const walletAsCheckingRes = await runOnboarding(
      walletAsCheckingPayload,
      walletAsCheckingDb,
    )
    assert.equal(walletAsCheckingRes.ok, false)
    assert.equal(walletAsCheckingRes.step, 2)
    assert.ok(walletAsCheckingRes.fieldErrors["kyc.data.splitPayout.accountType"])
    assertSpanishMessage(walletAsCheckingRes.error)
    assertNoWrites(walletAsCheckingDb)

    // Digital wallet (Movii 1801) requires 10-digit Colombian mobile number (3XXXXXXXXX)
    const moviiBadNumDb = createStatefulOnboardingDb()
    const moviiBadNumPayload = validCanonicalPayload()
    moviiBadNumPayload.kyc.data.splitPayout = {
      entityCode: "1801",
      accountType: "ahorros",
      accountNumber: "1234567890",
      accountHolderName: "María Pérez",
    }
    const moviiBadNumRes = await runOnboarding(moviiBadNumPayload, moviiBadNumDb)
    assert.equal(moviiBadNumRes.ok, false)
    assert.equal(moviiBadNumRes.step, 2)
    assert.ok(moviiBadNumRes.fieldErrors["kyc.data.splitPayout.accountNumber"])
    assertSpanishMessage(moviiBadNumRes.error)
    assertNoWrites(moviiBadNumDb)

    // Traditional bank (Bancolombia 1007) rejects all-zero account numbers
    const allZeroBankDb = createStatefulOnboardingDb()
    const allZeroBankPayload = validCanonicalPayload()
    allZeroBankPayload.kyc.data.splitPayout = {
      entityCode: "1007",
      accountType: "ahorros",
      accountNumber: "0000000000",
      accountHolderName: "María Pérez",
    }
    const allZeroBankRes = await runOnboarding(allZeroBankPayload, allZeroBankDb)
    assert.equal(allZeroBankRes.ok, false)
    assert.equal(allZeroBankRes.step, 2)
    assert.ok(allZeroBankRes.fieldErrors["kyc.data.splitPayout.accountNumber"])
    assertSpanishMessage(allZeroBankRes.error)
    assertNoWrites(allZeroBankDb)
  })

  it("13. keeps incomplete legacy KYC (without RUT/Split/Mandate) in staging (publiclyVisible=false) and blocks keep-current on action_required", async () => {
    // Legacy payload without RUT, splitPayout, or mandate must stay in staging
    const legacyDb = createStatefulOnboardingDb()
    const legacyRes = await runOnboarding(validPayload(), legacyDb)
    assert.equal(legacyRes.ok, true)
    assert.equal(legacyRes.onboardingStage, "staging")
    assert.equal(legacyRes.publiclyVisible, false)
    assert.equal(legacyRes.fiatSplitStatus, "inactive")

    // action_required cannot bypass Step 2 with keep-current
    const actionReqDb = createStatefulOnboardingDb({
      stores: [
        seedStore({
          kyc_status: "action_required",
          kyc_tier: "simple_platform",
          onboarding_stage: "staging",
        }),
      ],
      products: [seedProduct()],
    })
    const bypassRes = await runOnboarding(validKeepExistingPayload(), actionReqDb)
    assert.equal(bypassRes.ok, false)
    assert.equal(bypassRes.step, 2)
    assert.equal(bypassRes.code, "kyc_state_conflict")
    assert.match(bypassRes.error, /ajustes en el paso 2/i)
    assertSpanishMessage(bypassRes.error)
    assertNoWrites(actionReqDb)
  })
})
