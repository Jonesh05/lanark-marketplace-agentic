/**
 * D6 — Publication Completeness Infrastructure (AUDIT-ONLY mode) Test Suite
 *
 * Covers:
 * 1. Unit: each of the 6 completeness fields missing independently + thumbnailUrl fallback.
 * 2. Unit: do-not-invent business rules (stock=0, priceCents=0, 1-char description, placeholder URL, unknown metadata).
 * 3. Unit: separation of objectively invalid values vs injected business-policy violations + exemptions + enforce readiness.
 * 4. Integration: Manual (app/actions/products.ts), Agent (lib/agent/tools.ts),
 *    Catalog Import (application/catalog/import-catalog.ts), and Seller Onboarding (app/profile/seller/page.tsx).
 * 5. Cross-path consistency & Merchant-level aggregation (aggregateMerchantCompleteness).
 * 6. Media fallback preservation (components/catalog/product-media.tsx).
 */

import { after, afterEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

// ============================================================================
// Shared jiti instance & in-memory doubles (zero DB / zero network calls)
// ============================================================================

const doublesDir = mkdtempSync(join(tmpdir(), "lanark-pub-completeness-"))

writeFileSync(
  join(doublesDir, "next-cache.cjs"),
  "module.exports = { revalidatePath: (path) => { globalThis.__pubCompletenessTest?.revalidated.push(path) } }\n",
)
writeFileSync(
  join(doublesDir, "next-navigation.cjs"),
  "module.exports = { redirect: (to) => { throw new Error(`redirect:${to}`) } }\n",
)
writeFileSync(
  join(doublesDir, "supabase-server.cjs"),
  "module.exports = { createClient: async () => globalThis.__pubCompletenessTest.client }\n",
)

after(() => {
  delete globalThis.__pubCompletenessTest
  rmSync(doublesDir, { recursive: true, force: true })
})

// Single jiti instance so every imported module shares the exact same
// activeDefaultSink module state in application/catalog/publication-completeness-audit.ts.
const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "next/cache": join(doublesDir, "next-cache.cjs"),
    "next/navigation": join(doublesDir, "next-navigation.cjs"),
    "@/lib/supabase/server": join(doublesDir, "supabase-server.cjs"),
    "@": process.cwd(),
  },
})

const {
  PUBLICATION_FIELDS,
  DEFAULT_AUDIT_COMPLETENESS_POLICY,
  evaluatePublicationCompleteness,
} = jiti("../domain/value-objects/publication-completeness.ts")

const {
  auditProductPublicationCompleteness,
  aggregateMerchantCompleteness,
  setDefaultPublicationAuditSinkForTesting,
} = jiti("../application/catalog/publication-completeness-audit.ts")

const {
  resetProductWriteGuardStateForTesting,
} = jiti("../application/catalog/product-write-guard.ts")

const {
  PUBLICATION_AUDIT_LOG_PREFIX,
  createInMemoryPublicationAuditSink,
  createStructuredLogPublicationAuditSink,
} = jiti("../infrastructure/adapters/observability/publication-audit.adapter.ts")

const {
  createProduct: manualCreateProduct,
  updateProduct: manualUpdateProduct,
  toggleProductActive: manualToggleProductActive,
} = jiti("../app/actions/products.ts")

const { buildTools } = jiti("../lib/agent/tools.ts")
const { commitCatalogImportUseCase } = jiti("../application/catalog/import-catalog.ts")

afterEach(() => {
  setDefaultPublicationAuditSinkForTesting(null)
  resetProductWriteGuardStateForTesting()
  globalThis.__pubCompletenessTest = undefined
})

// ============================================================================
// Shared fixtures & in-memory Supabase recording double
// ============================================================================

const SHOPKEEPER_ID = "11111111-1111-4111-8111-111111111111"
const STORE_ID = "22222222-2222-4222-8222-222222222222"
const PRODUCT_ID_1 = "33333333-3333-4333-8333-333333333333"
const PRODUCT_ID_2 = "44444444-4444-4444-8444-444444444444"

function makeCompleteProduct(overrides = {}) {
  return {
    title: "Café Especial Huila 500g",
    description: "Tostión media artesanal de finca cafetera.",
    imageUrl: "https://cdn.example.com/cafe-huila.jpg",
    thumbnailUrl: null,
    priceCents: 2450000,
    priceUsdm: "6.125",
    currency: "COP",
    stock: 15,
    category: "Bebidas",
    active: true,
    ...overrides,
  }
}

function makeFormData(entries) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== null) {
      fd.set(key, String(value))
    }
  }
  return fd
}

const ok = (data, status = 200) => ({ data, error: null, status })

/**
 * In-memory Supabase client double for manual server actions, agent tools,
 * and catalog import use cases. Records every query and supports deterministic answers.
 */
function createSupabaseDouble({
  user = { id: SHOPKEEPER_ID },
  authError = null,
  profile = { role: "shopkeeper" },
  stores = [{ id: STORE_ID, owner_id: SHOPKEEPER_ID }],
  existingProduct = null,
  existingBySku = [],
  createdProductId = PRODUCT_ID_1,
} = {}) {
  const calls = []
  let insertCounter = 0

  const respond = (call) => {
    const used = (method) => call.ops.some(([name]) => name === method)
    const args = (method) => call.ops.find(([name]) => name === method)?.[1]

    if (call.table === "profiles") {
      return ok(profile)
    }
    if (call.table === "stores") {
      return ok(stores)
    }
    if (call.table === "audit_log" || call.table === "agent_actions") {
      return ok(null, 201)
    }
    if (call.table === "products") {
      if (used("upsert")) {
        const records = args("upsert")[0]
        return ok(
          records.map((rec, idx) => ({
            id: existingBySku.find((p) => p.sku === rec.sku)?.id ?? `imported-prod-${idx + 1}`,
          })),
          201,
        )
      }
      if (used("in")) {
        const wanted = new Set(args("in")[1])
        return ok(existingBySku.filter((row) => wanted.has(row.sku)))
      }
      if (used("insert")) {
        insertCounter += 1
        const payload = args("insert")[0]
        const id = insertCounter === 1 ? createdProductId : `${createdProductId}-${insertCounter}`
        const row = {
          id,
          title: payload.title,
          price_cents: payload.price_cents,
          currency: payload.currency,
          stock: payload.stock,
          active: payload.active,
          sku: payload.sku ?? null,
          variant: payload.variant ?? null,
          idempotency_key: payload.idempotency_key ?? null,
        }
        return ok(row, 201)
      }
      if (used("update")) {
        const updates = args("update")[0]
        const merged = { ...(existingProduct ?? { id: PRODUCT_ID_1 }), ...updates }
        return ok(merged)
      }
      if (used("single")) {
        return ok(existingProduct)
      }
      // Pre-flight guard lookup (idempotency_key / sku ilike)
      if (used("ilike") || used("limit")) {
        return ok([])
      }
      return ok([])
    }
    throw new Error(`Unexpected table query in test double: ${call.table}`)
  }

  const from = (table) => {
    const call = { table, ops: [] }
    calls.push(call)
    const builder = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") {
            return (resolve, reject) =>
              Promise.resolve()
                .then(() => respond(call))
                .then(resolve, reject)
          }
          return (...methodArgs) => {
            call.ops.push([prop, methodArgs])
            return builder
          }
        },
      },
    )
    return builder
  }

  const client = {
    auth: {
      getUser: async () => ({ data: { user }, error: authError }),
    },
    from,
  }

  return { client, calls }
}

function installManualSession(options = {}) {
  const { client, calls } = createSupabaseDouble(options)
  const revalidated = []
  globalThis.__pubCompletenessTest = { client, revalidated }
  return { client, calls, revalidated }
}

// ============================================================================
// 1. Unit — Each missing field independently
// ============================================================================

describe("D6 Unit: Each missing field independently", () => {
  it("marks a baseline complete product as complete with zero missing, invalid, or policy issues", () => {
    const result = evaluatePublicationCompleteness(makeCompleteProduct())

    assert.equal(result.schemaVersion, 1)
    assert.equal(result.mode, "audit_only")
    assert.equal(result.policyId, DEFAULT_AUDIT_COMPLETENESS_POLICY.id)
    assert.equal(result.targetPublished, true)
    assert.equal(result.complete, true)
    assert.equal(result.wouldBlockIfEnforced, false)
    assert.equal(result.enforcedBlock, false)
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.policyViolations, [])
    assert.deepEqual(result.summary, {
      totalFields: 6,
      presentCount: 6,
      missingCount: 0,
      invalidCount: 0,
      policyViolationCount: 0,
      exemptCount: 0,
    })

    for (const field of PUBLICATION_FIELDS) {
      assert.deepEqual(result.fields[field], {
        field,
        status: "present",
        category: "none",
        code: null,
      })
    }
  })

  const singleOmissionCases = [
    { field: "image", patch: { imageUrl: null, thumbnailUrl: null } },
    { field: "title", patch: { title: null } },
    { field: "price", patch: { priceCents: null, priceUsdm: null } },
    { field: "stock", patch: { stock: null } },
    { field: "description", patch: { description: null } },
    { field: "category", patch: { category: null } },
  ]

  for (const { field, patch } of singleOmissionCases) {
    it(`flags ONLY "${field}" in missingFields when "${field}" is omitted`, () => {
      const result = evaluatePublicationCompleteness(makeCompleteProduct(patch))

      assert.equal(result.complete, false)
      assert.deepEqual(result.missingFields, [field])
      assert.deepEqual(result.invalidFields, [])
      assert.deepEqual(result.policyViolations, [])
      assert.equal(result.wouldBlockIfEnforced, false)
      assert.equal(result.enforcedBlock, false)
      assert.deepEqual(result.fields[field], {
        field,
        status: "missing",
        category: "missing",
        code: "field_missing",
      })
      assert.equal(result.summary.missingCount, 1)
      assert.equal(result.summary.presentCount, 5)
      assert.equal(result.summary.invalidCount, 0)

      for (const other of PUBLICATION_FIELDS) {
        if (other !== field) {
          assert.equal(result.fields[other].status, "present")
        }
      }
    })
  }

  it("treats whitespace-only strings as missing for text and image fields", () => {
    const result = evaluatePublicationCompleteness(
      makeCompleteProduct({
        imageUrl: "   ",
        thumbnailUrl: "",
        title: "   ",
        description: "\t\n ",
        category: "  ",
      }),
    )

    assert.equal(result.complete, false)
    assert.deepEqual(result.missingFields, ["image", "title", "description", "category"])
    assert.deepEqual(result.invalidFields, [])
  })

  it("counts thumbnailUrl fallback as image: 'present' when imageUrl is null or empty", () => {
    const withNullImageUrl = evaluatePublicationCompleteness(
      makeCompleteProduct({
        imageUrl: null,
        thumbnailUrl: "https://cdn.example.com/cafe-thumb.jpg",
      }),
    )
    assert.equal(withNullImageUrl.fields.image.status, "present")
    assert.equal(withNullImageUrl.fields.image.category, "none")
    assert.equal(withNullImageUrl.complete, true)
    assert.deepEqual(withNullImageUrl.missingFields, [])

    const withEmptyImageUrl = evaluatePublicationCompleteness(
      makeCompleteProduct({
        imageUrl: "   ",
        thumbnailUrl: "/images/local-thumb.webp",
      }),
    )
    assert.equal(withEmptyImageUrl.fields.image.status, "present")
    assert.equal(withEmptyImageUrl.complete, true)
  })
})

// ============================================================================
// 2. Unit — Do-not-invent business rules (neutral audit policy)
// ============================================================================

describe("D6 Unit: Do-not-invent business rules under neutral audit policy", () => {
  it("treats stock: 0 as present (NOT missing, NOT invalid)", () => {
    const result = evaluatePublicationCompleteness(makeCompleteProduct({ stock: 0 }))

    assert.equal(result.fields.stock.status, "present")
    assert.equal(result.fields.stock.category, "none")
    assert.equal(result.fields.stock.code, null)
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.equal(result.complete, true)
  })

  it("treats priceCents: 0 as present under default neutral policy (NOT objectively invalid)", () => {
    const result = evaluatePublicationCompleteness(
      makeCompleteProduct({ priceCents: 0, priceUsdm: null }),
    )

    assert.equal(result.fields.price.status, "present")
    assert.equal(result.fields.price.category, "none")
    assert.equal(result.fields.price.code, null)
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.policyViolations, [])
    assert.equal(result.complete, true)
  })

  it("treats a 1-character description as present under default neutral policy", () => {
    const result = evaluatePublicationCompleteness(makeCompleteProduct({ description: "x" }))

    assert.equal(result.fields.description.status, "present")
    assert.equal(result.fields.description.category, "none")
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.policyViolations, [])
    assert.equal(result.complete, true)
  })

  it("treats a placeholder image URL as present under default neutral policy (NOT invalid)", () => {
    const result = evaluatePublicationCompleteness(
      makeCompleteProduct({ imageUrl: "https://example.com/placeholder.png" }),
    )

    assert.equal(result.fields.image.status, "present")
    assert.equal(result.fields.image.category, "none")
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.policyViolations, [])
    assert.equal(result.complete, true)
  })

  it("evaluates optional/unknown metadata and custom productType cleanly without errors", () => {
    const result = evaluatePublicationCompleteness(
      makeCompleteProduct({
        productType: "custom_service",
        metadata: {
          customFlag: true,
          nested: { a: 1, tags: ["promo", "local"] },
        },
      }),
    )

    assert.equal(result.complete, true)
    assert.deepEqual(result.missingFields, [])
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.policyViolations, [])
  })
})

// ============================================================================
// 3. Unit — Objective invalid vs injected business-policy violations & enforce readiness
// ============================================================================

describe("D6 Unit: Objectively invalid values vs injected business policies", () => {
  const objectiveInvalidCases = [
    {
      label: "negative stock (-1)",
      patch: { stock: -1 },
      field: "stock",
      code: "stock_negative",
    },
    {
      label: "non-integer stock (1.5)",
      patch: { stock: 1.5 },
      field: "stock",
      code: "stock_not_integer",
    },
    {
      label: "NaN stock",
      patch: { stock: Number.NaN },
      field: "stock",
      code: "stock_not_finite",
    },
    {
      label: "negative priceCents (-100)",
      patch: { priceCents: -100, priceUsdm: null },
      field: "price",
      code: "price_cents_negative",
    },
    {
      label: "malformed image URL (ftp://bad)",
      patch: { imageUrl: "ftp://bad" },
      field: "image",
      code: "image_invalid_url",
    },
    {
      label: "malformed image URL (not-a-url)",
      patch: { imageUrl: "not-a-url" },
      field: "image",
      code: "image_invalid_url",
    },
  ]

  for (const testCase of objectiveInvalidCases) {
    it(`classifies ${testCase.label} as objective_invalid in invalidFields`, () => {
      const result = evaluatePublicationCompleteness(makeCompleteProduct(testCase.patch))

      assert.equal(result.complete, false)
      assert.deepEqual(result.invalidFields, [testCase.field])
      assert.deepEqual(result.missingFields, [])
      assert.deepEqual(result.policyViolations, [])
      assert.deepEqual(result.fields[testCase.field], {
        field: testCase.field,
        status: "invalid",
        category: "objective_invalid",
        code: testCase.code,
      })
      assert.equal(result.wouldBlockIfEnforced, true)
      assert.equal(result.enforcedBlock, false)
      assert.equal(result.summary.invalidCount, 1)
    })
  }

  it("Policy A emits policyViolations without polluting invalidFields", () => {
    const policyA = {
      id: "policy_a_strict_v1",
      requiredFields: ["image", "category"],
      requirePositivePrice: true,
      minDescriptionLength: 20,
      allowedCategories: ["Bebidas"],
      isPlaceholderImage: (src) => src.includes("placeholder"),
    }

    const result = evaluatePublicationCompleteness(
      makeCompleteProduct({
        imageUrl: "https://example.com/placeholder.png",
        priceCents: 0,
        priceUsdm: null,
        description: "Muy corta",
        category: "Snacks",
      }),
      { mode: "audit_only", policy: policyA },
    )

    assert.equal(result.policyId, "policy_a_strict_v1")
    assert.equal(result.complete, false)
    assert.deepEqual(result.invalidFields, [])
    assert.deepEqual(result.missingFields, [])
    assert.equal(result.summary.invalidCount, 0)
    assert.equal(result.summary.policyViolationCount, 4)

    assert.deepEqual(result.policyViolations, [
      {
        field: "image",
        code: "image_placeholder_disallowed",
        rule: "isPlaceholderImage",
      },
      {
        field: "price",
        code: "price_not_positive",
        rule: "requirePositivePrice",
      },
      {
        field: "description",
        code: "description_too_short",
        rule: "minDescriptionLength",
      },
      {
        field: "category",
        code: "category_not_allowed",
        rule: "allowedCategories",
      },
    ])

    for (const field of ["image", "price", "description", "category"]) {
      assert.equal(result.fields[field].status, "present")
      assert.equal(result.fields[field].category, "policy_violation")
    }

    // Required fields missing under Policy A also go to policyViolations, NOT invalidFields.
    const missingRequired = evaluatePublicationCompleteness(
      makeCompleteProduct({ imageUrl: null, category: null }),
      { mode: "audit_only", policy: policyA },
    )
    assert.deepEqual(missingRequired.missingFields, ["image", "category"])
    assert.deepEqual(missingRequired.invalidFields, [])
    assert.deepEqual(
      missingRequired.policyViolations.map((v) => `${v.field}:${v.code}`),
      ["image:required_field_missing", "category:required_field_missing"],
    )
    assert.equal(missingRequired.fields.image.category, "policy_violation")
    assert.equal(missingRequired.fields.category.category, "policy_violation")
  })

  it("Policy B supports product-type exemptions (status: 'exempt', complete: true)", () => {
    const policyB = {
      id: "policy_b_service_exemption_v1",
      requiredFields: ["image"],
      isFieldExempt: (field, input) =>
        input.productType === "service_voucher" && field === "image",
    }

    const voucherResult = evaluatePublicationCompleteness(
      makeCompleteProduct({
        productType: "service_voucher",
        imageUrl: null,
        thumbnailUrl: null,
      }),
      { mode: "audit_only", policy: policyB },
    )

    assert.deepEqual(voucherResult.fields.image, {
      field: "image",
      status: "exempt",
      category: "none",
      code: "policy_exempt",
    })
    assert.equal(voucherResult.complete, true)
    assert.deepEqual(voucherResult.missingFields, [])
    assert.deepEqual(voucherResult.invalidFields, [])
    assert.deepEqual(voucherResult.policyViolations, [])
    assert.equal(voucherResult.wouldBlockIfEnforced, false)
    assert.equal(voucherResult.summary.exemptCount, 1)
    assert.equal(voucherResult.summary.presentCount, 5)

    // Non-exempt product type still flags image missing & violates requiredFields.
    const physicalResult = evaluatePublicationCompleteness(
      makeCompleteProduct({
        productType: "physical_good",
        imageUrl: null,
        thumbnailUrl: null,
      }),
      { mode: "audit_only", policy: policyB },
    )
    assert.equal(physicalResult.fields.image.status, "missing")
    assert.equal(physicalResult.complete, false)
    assert.equal(physicalResult.policyViolations.length, 1)
    assert.equal(physicalResult.policyViolations[0].code, "required_field_missing")
  })

  it("switches between audit_only and enforce modes on the same validator without duplicating logic", () => {
    const policy = {
      id: "policy_enforce_ready_v1",
      requiredFields: ["image"],
      requirePositivePrice: true,
    }
    const incompleteInput = makeCompleteProduct({ imageUrl: null, priceCents: 0, priceUsdm: null })

    const auditResult = evaluatePublicationCompleteness(incompleteInput, {
      mode: "audit_only",
      policy,
    })
    assert.equal(auditResult.mode, "audit_only")
    assert.equal(auditResult.wouldBlockIfEnforced, true)
    assert.equal(auditResult.enforcedBlock, false)

    const enforceResult = evaluatePublicationCompleteness(incompleteInput, {
      mode: "enforce",
      policy,
    })
    assert.equal(enforceResult.mode, "enforce")
    assert.equal(enforceResult.wouldBlockIfEnforced, true)
    assert.equal(enforceResult.enforcedBlock, true)
    assert.deepEqual(enforceResult.missingFields, auditResult.missingFields)
    assert.deepEqual(enforceResult.invalidFields, auditResult.invalidFields)
    assert.deepEqual(enforceResult.policyViolations, auditResult.policyViolations)

    // Compliant product does not block even in enforce mode.
    const compliantEnforce = evaluatePublicationCompleteness(makeCompleteProduct(), {
      mode: "enforce",
      policy,
    })
    assert.equal(compliantEnforce.complete, true)
    assert.equal(compliantEnforce.wouldBlockIfEnforced, false)
    assert.equal(compliantEnforce.enforcedBlock, false)
  })
})

// ============================================================================
// 4. Integration — Manual, Agent, Catalog Import, Seller Onboarding
// ============================================================================

describe("D6 Integration: Manual product server actions (app/actions/products.ts)", () => {
  it("keeps incomplete products publishable on manual createProduct and emits Zero-PII audit event", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const { revalidated } = installManualSession({ createdProductId: PRODUCT_ID_1 })

    const secretTitle = "Producto Secreto Manual XYZ"
    const secretSku = "SKU-PRIVADO-991"
    const formData = makeFormData({
      title: secretTitle,
      description: "",
      image_url: "",
      price: "18500",
      stock: "0",
      currency: "COP",
      sku: secretSku,
    })

    const res = await manualCreateProduct(formData)

    assert.deepEqual(res, { ok: true })
    assert.deepEqual(revalidated, ["/", "/dashboard"])
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.schemaVersion, 1)
    assert.equal(event.mode, "audit_only")
    assert.equal(event.workflow, "manual_create")
    assert.equal(event.action, "create")
    assert.equal(event.shopkeeperId, SHOPKEEPER_ID)
    assert.equal(event.storeId, STORE_ID)
    assert.equal(event.productId, PRODUCT_ID_1)
    assert.equal(event.skuPresent, true)
    assert.equal(event.previousPublished, null)
    assert.equal(event.targetPublished, true)
    assert.equal(event.complete, false)
    assert.deepEqual(event.missingFields, ["image", "description", "category"])
    assert.deepEqual(event.invalidFields, [])
    assert.equal(event.fieldStatuses.stock, "present")

    // Zero-PII guarantee: serialized JSON must never contain raw title or SKU.
    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(secretTitle), false)
    assert.equal(serialized.includes(secretSku), false)
  })

  it("emits manual_update audit event with previousPublished/targetPublished and Zero-PII payload", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const existing = {
      id: PRODUCT_ID_1,
      shopkeeper_id: SHOPKEEPER_ID,
      store_id: STORE_ID,
      sku: "SKU-CONFIDENCIAL-2",
      title: "Borrador Original Confidencial",
      description: null,
      image_url: null,
      thumbnail_url: null,
      price_cents: 1500000,
      price_USDM: "3.75",
      currency: "COP",
      stock: 0,
      category: null,
      active: false,
    }
    installManualSession({ existingProduct: existing })

    const updatedTitle = "Título Actualizado Privado"
    const updatedDescription = "Descripción Privada Sin Filtrar"
    const updatedImageUrl = "https://cdn.example.com/private-product-photo.jpg"
    const formData = makeFormData({
      id: PRODUCT_ID_1,
      title: updatedTitle,
      description: updatedDescription,
      image_url: updatedImageUrl,
      price: "15000.00",
      stock: "0",
      currency: "COP",
      active_present: "1",
      active: "true",
    })

    const res = await manualUpdateProduct(formData)

    assert.equal(res.ok, true)
    assert.equal(res.updated.title, updatedTitle)
    assert.equal(res.updated.active, true)
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.workflow, "manual_update")
    assert.equal(event.action, "update")
    assert.equal(event.mode, "audit_only")
    assert.equal(event.shopkeeperId, SHOPKEEPER_ID)
    assert.equal(event.storeId, STORE_ID)
    assert.equal(event.productId, PRODUCT_ID_1)
    assert.equal(event.skuPresent, true)
    assert.equal(event.previousPublished, false)
    assert.equal(event.targetPublished, true)
    assert.equal(event.complete, false)
    assert.deepEqual(event.missingFields, ["category"])
    assert.deepEqual(event.invalidFields, [])
    assert.equal(event.fieldStatuses.image, "present")
    assert.equal(event.fieldStatuses.description, "present")
    assert.equal(event.fieldStatuses.stock, "present")

    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(updatedTitle), false)
    assert.equal(serialized.includes(updatedDescription), false)
    assert.equal(serialized.includes(updatedImageUrl), false)
    assert.equal(serialized.includes(existing.sku), false)
  })

  it("emits manual_publish_toggle audit event when toggling an incomplete draft active", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const existing = {
      id: PRODUCT_ID_2,
      shopkeeper_id: SHOPKEEPER_ID,
      store_id: STORE_ID,
      sku: null,
      title: "Empanada Sin Foto Secreta",
      description: null,
      image_url: null,
      thumbnail_url: null,
      price_cents: 500000,
      price_USDM: "1.25",
      currency: "COP",
      stock: 0,
      category: null,
      active: false,
    }
    installManualSession({ existingProduct: existing })

    const res = await manualToggleProductActive(PRODUCT_ID_2, true)

    assert.deepEqual(res, { ok: true })
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.workflow, "manual_publish_toggle")
    assert.equal(event.action, "publish_transition")
    assert.equal(event.mode, "audit_only")
    assert.equal(event.productId, PRODUCT_ID_2)
    assert.equal(event.skuPresent, false)
    assert.equal(event.previousPublished, false)
    assert.equal(event.targetPublished, true)
    assert.equal(event.complete, false)
    assert.deepEqual(event.missingFields, ["image", "description", "category"])
    assert.deepEqual(event.invalidFields, [])

    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(existing.title), false)
  })

  it("never fails or alters product writes when the audit sink throws", async () => {
    const warnings = []
    const originalWarn = console.warn
    console.warn = (...args) => {
      warnings.push(args)
    }

    try {
      setDefaultPublicationAuditSinkForTesting({
        record() {
          throw new Error("audit_sink_exploded")
        },
      })

      installManualSession({ createdProductId: PRODUCT_ID_1 })
      const createRes = await manualCreateProduct(
        makeFormData({
          title: "Pan de Bono",
          description: "",
          image_url: "",
          price: "4000",
          stock: "0",
          currency: "COP",
        }),
      )
      assert.deepEqual(createRes, { ok: true })

      const existing = {
        id: PRODUCT_ID_1,
        shopkeeper_id: SHOPKEEPER_ID,
        store_id: STORE_ID,
        title: "Pan de Bono",
        description: null,
        image_url: null,
        thumbnail_url: null,
        price_cents: 400000,
        price_USDM: "1.0",
        currency: "COP",
        stock: 0,
        category: null,
        active: false,
      }
      installManualSession({ existingProduct: existing })
      const updateRes = await manualUpdateProduct(
        makeFormData({
          id: PRODUCT_ID_1,
          title: "Pan de Bono Caliente",
          stock: "5",
        }),
      )
      assert.equal(updateRes.ok, true)

      installManualSession({ existingProduct: existing })
      const toggleRes = await manualToggleProductActive(PRODUCT_ID_1, true)
      assert.deepEqual(toggleRes, { ok: true })

      assert.equal(warnings.length, 3)
      assert.equal(warnings[0][0], PUBLICATION_AUDIT_LOG_PREFIX)

      // Also verify structured log sink catches throwing loggers gracefully.
      const structuredSink = createStructuredLogPublicationAuditSink(() => {
        throw new Error("logger_transport_failed")
      })
      assert.doesNotThrow(() => {
        auditProductPublicationCompleteness(
          {
            workflow: "manual_create",
            action: "create",
            shopkeeperId: SHOPKEEPER_ID,
            product: makeCompleteProduct(),
          },
          { sink: structuredSink },
        )
      })
    } finally {
      console.warn = originalWarn
    }
  })
})

describe("D6 Integration: Agent product tools (lib/agent/tools.ts)", () => {
  it("allows incomplete agent createProduct and emits agent_create audit event", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const { client } = createSupabaseDouble({ createdProductId: PRODUCT_ID_1 })
    const tools = buildTools({
      supabase: client,
      userId: SHOPKEEPER_ID,
      role: "shopkeeper",
      threadId: "thread-agent-create",
    })

    const secretTitle = "Arepa Rellena Agent Secreta"
    const res = await tools.createProduct.execute(
      {
        title: secretTitle,
        description: null,
        priceCents: 1200000,
        currency: "COP",
        stock: 0,
        imageUrl: null,
        category: null,
        brand: null,
        settleToken: "USDM",
      },
      { toolCallId: "tc-create-1", messages: [] },
    )

    assert.equal(res.ok, true)
    assert.equal(res.product.id, PRODUCT_ID_1)
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.workflow, "agent_create")
    assert.equal(event.action, "create")
    assert.equal(event.mode, "audit_only")
    assert.equal(event.shopkeeperId, SHOPKEEPER_ID)
    assert.equal(event.productId, PRODUCT_ID_1)
    assert.equal(event.targetPublished, true)
    assert.equal(event.previousPublished, null)
    assert.equal(event.complete, false)
    assert.deepEqual(event.missingFields, ["image", "description", "category"])
    assert.deepEqual(event.invalidFields, [])
    assert.equal(event.fieldStatuses.stock, "present")
    assert.equal(JSON.stringify(event).includes(secretTitle), false)
  })

  it("emits agent_update audit events for both regular 'update' and 'publish_transition'", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const existing = {
      id: PRODUCT_ID_1,
      shopkeeper_id: SHOPKEEPER_ID,
      store_id: STORE_ID,
      sku: "AG-SKU-01",
      title: "Jugo de Lulo",
      description: null,
      image_url: null,
      thumbnail_url: null,
      price_cents: 800000,
      price_USDM: "2.0",
      currency: "COP",
      stock: 0,
      category: null,
      brand: null,
      active: false,
    }
    const { client } = createSupabaseDouble({ existingProduct: existing })
    const tools = buildTools({
      supabase: client,
      userId: SHOPKEEPER_ID,
      role: "shopkeeper",
      threadId: "thread-agent-update",
    })

    // 1. Non-publish update (stock + description while remaining draft)
    const res1 = await tools.updateProduct.execute(
      {
        productId: PRODUCT_ID_1,
        title: null,
        description: "Jugo fresco natural",
        priceCents: null,
        currency: null,
        stock: 10,
        active: null,
        imageUrl: null,
        category: null,
        brand: null,
      },
      { toolCallId: "tc-update-1", messages: [] },
    )
    assert.equal(res1.ok, true)

    // 2. Publish transition (active: false -> true) on incomplete product
    const res2 = await tools.updateProduct.execute(
      {
        productId: PRODUCT_ID_1,
        title: null,
        description: null,
        priceCents: null,
        currency: null,
        stock: null,
        active: true,
        imageUrl: null,
        category: null,
        brand: null,
      },
      { toolCallId: "tc-update-2", messages: [] },
    )
    assert.equal(res2.ok, true)

    assert.equal(sink.events.length, 2)

    const updateEvent = sink.events[0]
    assert.equal(updateEvent.workflow, "agent_update")
    assert.equal(updateEvent.action, "update")
    assert.equal(updateEvent.previousPublished, false)
    assert.equal(updateEvent.targetPublished, false)
    assert.deepEqual(updateEvent.missingFields, ["image", "category"])

    const publishEvent = sink.events[1]
    assert.equal(publishEvent.workflow, "agent_update")
    assert.equal(publishEvent.action, "publish_transition")
    assert.equal(publishEvent.previousPublished, false)
    assert.equal(publishEvent.targetPublished, true)
    assert.deepEqual(publishEvent.missingFields, ["image", "description", "category"])
    assert.equal(publishEvent.complete, false)
  })
})

describe("D6 Integration: Catalog import (application/catalog/import-catalog.ts)", () => {
  it("allows new published row without image and emits workflow: 'catalog_import' with 'image' missing", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const { client } = createSupabaseDouble({ existingBySku: [] })
    const secretName = "Chocolate de Mesa Importado Secreto"
    const secretSku = "CHOC-IMP-01"

    const res = await commitCatalogImportUseCase({
      getSupabase: async () => client,
      rows: [
        {
          rowNumber: 2,
          name: secretName,
          sku: secretSku,
          skuGenerated: false,
          priceCents: 1500000,
          stock: 0,
          negotiable: false,
          published: true,
          category: null,
          description: null,
        },
      ],
    })

    assert.equal(res.ok, true)
    assert.equal(res.created, 1)
    assert.equal(res.published, 1)
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.workflow, "catalog_import")
    assert.equal(event.action, "import")
    assert.equal(event.mode, "audit_only")
    assert.equal(event.shopkeeperId, SHOPKEEPER_ID)
    assert.equal(event.storeId, STORE_ID)
    assert.equal(event.skuPresent, true)
    assert.equal(event.previousPublished, null)
    assert.equal(event.targetPublished, true)
    assert.equal(event.complete, false)
    assert.equal(event.missingFields.includes("image"), true)
    assert.deepEqual(event.missingFields, ["image", "description", "category"])
    assert.equal(event.fieldStatuses.stock, "present")

    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(secretName), false)
    assert.equal(serialized.includes(secretSku), false)
  })

  it("preserves existing image_url (and thumbnail_url) on import update without flagging 'image' missing", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const existingWithImage = {
      id: PRODUCT_ID_1,
      sku: "CAFE-EXIST-1",
      active: true,
      negotiable: false,
      category: "Bebidas",
      description: "Café de origen colombiano",
      image_url: "https://cdn.example.com/existing-cafe.jpg",
      thumbnail_url: null,
    }
    const existingWithThumb = {
      id: PRODUCT_ID_2,
      sku: "CAFE-THUMB-2",
      active: true,
      negotiable: false,
      category: "Bebidas",
      description: "Café molido fino",
      image_url: null,
      thumbnail_url: "https://cdn.example.com/existing-thumb.jpg",
    }

    const { client } = createSupabaseDouble({
      existingBySku: [existingWithImage, existingWithThumb],
    })

    const res = await commitCatalogImportUseCase({
      getSupabase: async () => client,
      rows: [
        {
          rowNumber: 2,
          name: "Café Origen 500g",
          sku: "CAFE-EXIST-1",
          skuGenerated: false,
          priceCents: 2600000,
          stock: 12,
          negotiable: false,
          published: null,
          category: null,
          description: null,
        },
        {
          rowNumber: 3,
          name: "Café Molido 250g",
          sku: "CAFE-THUMB-2",
          skuGenerated: false,
          priceCents: 1400000,
          stock: 8,
          negotiable: false,
          published: null,
          category: null,
          description: null,
        },
      ],
    })

    assert.equal(res.ok, true)
    assert.equal(res.updated, 2)
    assert.equal(sink.events.length, 2)

    for (const event of sink.events) {
      assert.equal(event.workflow, "catalog_import")
      assert.equal(event.action, "import")
      assert.equal(event.complete, true)
      assert.equal(event.fieldStatuses.image, "present")
      assert.equal(event.missingFields.includes("image"), false)
      assert.deepEqual(event.missingFields, [])
      assert.equal(JSON.stringify(event).includes("cdn.example.com"), false)
    }
  })

  it("emits publish_transition when an import promotes a draft product (active: false -> true)", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const existingDraft = {
      id: PRODUCT_ID_1,
      sku: "DRAFT-PROMO-1",
      active: false,
      negotiable: false,
      category: "Panadería",
      description: "Pan recién horneado",
      image_url: null,
      thumbnail_url: null,
    }

    const { client } = createSupabaseDouble({ existingBySku: [existingDraft] })

    const res = await commitCatalogImportUseCase({
      getSupabase: async () => client,
      rows: [
        {
          rowNumber: 2,
          name: "Pan Campesino",
          sku: "DRAFT-PROMO-1",
          skuGenerated: false,
          priceCents: 900000,
          stock: 4,
          negotiable: false,
          published: true,
          category: null,
          description: null,
        },
      ],
    })

    assert.equal(res.ok, true)
    assert.equal(res.updated, 1)
    assert.equal(res.published, 1)
    assert.equal(sink.events.length, 1)

    const event = sink.events[0]
    assert.equal(event.workflow, "catalog_import")
    assert.equal(event.action, "publish_transition")
    assert.equal(event.previousPublished, false)
    assert.equal(event.targetPublished, true)
    assert.deepEqual(event.missingFields, ["image"])
    assert.equal(event.complete, false)
  })
})

describe("D6 Integration: Seller onboarding use case wiring", () => {
  it("wires auditProductPublicationCompleteness with workflow: 'seller_onboarding' after product creation without blocking", () => {
    const useCasePath = join(
      process.cwd(),
      "application/seller/complete-onboarding.ts",
    )
    const source = readFileSync(useCasePath, "utf8")

    assert.match(
      source,
      /import\s*\{[^}]*\bauditProductPublicationCompleteness\b[^}]*\}\s*from\s*["']@\/application\/catalog\/publication-completeness-audit["']/s,
    )

    const insertIdx = source.indexOf("insertPayload: {")
    const auditIdx = source.indexOf("auditProductPublicationCompleteness(")
    const workflowIdx = source.indexOf('workflow: "seller_onboarding"')

    assert.ok(insertIdx > 0, "Expected protected product insertion payload in seller onboarding")
    assert.ok(auditIdx > insertIdx, "Audit call must run AFTER product creation payload")
    assert.ok(workflowIdx > auditIdx, 'Audit call must specify workflow: "seller_onboarding"')

    // Verify audit-only non-blocking usage (does not branch on enforcedBlock / wouldBlockIfEnforced / complete)
    const auditBlock = source.slice(auditIdx, workflowIdx + 120)
    assert.equal(auditBlock.includes("enforcedBlock"), false)
    assert.equal(auditBlock.includes("wouldBlockIfEnforced"), false)
    assert.equal(/if\s*\([^)]*\.complete/.test(auditBlock), false)
  })
})

// ============================================================================
// 5. Cross-path consistency & Merchant-level aggregation
// ============================================================================

describe("D6 Cross-path consistency & Merchant-level aggregation", () => {
  it("produces identical missingFields, invalidFields, and fieldStatuses across manual, agent, and catalog import", async () => {
    const sink = createInMemoryPublicationAuditSink()
    setDefaultPublicationAuditSinkForTesting(sink)

    const title = "Panelita de Leche"

    // Path 1: Manual createProduct
    installManualSession({ createdProductId: PRODUCT_ID_1 })
    const manualRes = await manualCreateProduct(
      makeFormData({
        title,
        description: "",
        image_url: "",
        price: "15000",
        stock: "0",
        currency: "COP",
      }),
    )
    assert.equal(manualRes.ok, true)

    // Path 2: Agent createProduct
    const { client: agentClient } = createSupabaseDouble({ createdProductId: PRODUCT_ID_2 })
    const tools = buildTools({
      supabase: agentClient,
      userId: SHOPKEEPER_ID,
      role: "shopkeeper",
      threadId: "thread-cross-path",
    })
    const agentRes = await tools.createProduct.execute(
      {
        title,
        description: null,
        priceCents: 1500000,
        currency: "COP",
        stock: 0,
        imageUrl: null,
        category: null,
        brand: null,
        settleToken: "USDM",
      },
      { toolCallId: "tc-cross-1", messages: [] },
    )
    assert.equal(agentRes.ok, true)

    // Path 3: Catalog import commitCatalogImportUseCase
    const { client: importClient } = createSupabaseDouble({ existingBySku: [] })
    const importRes = await commitCatalogImportUseCase({
      getSupabase: async () => importClient,
      rows: [
        {
          rowNumber: 2,
          name: title,
          sku: "PANELITA-01",
          skuGenerated: false,
          priceCents: 1500000,
          stock: 0,
          negotiable: false,
          published: true,
          category: null,
          description: null,
        },
      ],
    })
    assert.equal(importRes.ok, true)

    assert.equal(sink.events.length, 3)
    const [manualEvent, agentEvent, importEvent] = sink.events

    assert.equal(manualEvent.workflow, "manual_create")
    assert.equal(agentEvent.workflow, "agent_create")
    assert.equal(importEvent.workflow, "catalog_import")

    for (const other of [agentEvent, importEvent]) {
      assert.deepEqual(other.missingFields, manualEvent.missingFields)
      assert.deepEqual(other.invalidFields, manualEvent.invalidFields)
      assert.deepEqual(other.fieldStatuses, manualEvent.fieldStatuses)
      assert.equal(other.complete, manualEvent.complete)
      assert.equal(other.wouldBlockIfEnforced, manualEvent.wouldBlockIfEnforced)
      assert.equal(other.policyId, manualEvent.policyId)
    }

    assert.deepEqual(manualEvent.missingFields, ["image", "description", "category"])
    assert.deepEqual(manualEvent.invalidFields, [])
    assert.deepEqual(manualEvent.fieldStatuses, {
      image: "missing",
      title: "present",
      price: "present",
      stock: "present",
      description: "missing",
      category: "missing",
    })
  })

  it("aggregates completeness counts accurately across merchants, stores, and workflows", () => {
    assert.deepEqual(aggregateMerchantCompleteness([]), [])

    const sink = createInMemoryPublicationAuditSink()
    const fixedNow = () => new Date("2026-12-07T17:00:00.000Z")

    // Merchant A — event 1: complete published via manual_create (store-a1)
    auditProductPublicationCompleteness(
      {
        workflow: "manual_create",
        action: "create",
        shopkeeperId: "merchant-a",
        storeId: "store-a1",
        productId: "p-a1",
        product: makeCompleteProduct({ active: true }),
      },
      { sink, now: fixedNow },
    )

    // Merchant A — event 2: incomplete published (missing image + category) via catalog_import (store-a2)
    auditProductPublicationCompleteness(
      {
        workflow: "catalog_import",
        action: "import",
        shopkeeperId: "merchant-a",
        storeId: "store-a2",
        productId: "p-a2",
        product: makeCompleteProduct({ imageUrl: null, category: null, active: true }),
      },
      { sink, now: fixedNow },
    )

    // Merchant A — event 3: incomplete draft (missing description, invalid stock) via agent_update (store-a1 duplicate)
    auditProductPublicationCompleteness(
      {
        workflow: "agent_update",
        action: "update",
        shopkeeperId: "merchant-a",
        storeId: "store-a1",
        productId: "p-a3",
        product: makeCompleteProduct({ description: null, stock: -2, active: false }),
      },
      { sink, now: fixedNow },
    )

    // Merchant B — event 4: incomplete published (missing image, invalid image? no, missing image + invalid price) via seller_onboarding (storeId: null)
    auditProductPublicationCompleteness(
      {
        workflow: "seller_onboarding",
        action: "create",
        shopkeeperId: "merchant-b",
        storeId: null,
        productId: null,
        product: makeCompleteProduct({ imageUrl: null, priceCents: -50, priceUsdm: null, active: true }),
      },
      { sink, now: fixedNow },
    )

    // Merchant B — event 5: complete published via manual_publish_toggle (store-b1)
    auditProductPublicationCompleteness(
      {
        workflow: "manual_publish_toggle",
        action: "publish_transition",
        shopkeeperId: "merchant-b",
        storeId: "store-b1",
        productId: "p-b2",
        previousPublished: false,
        product: makeCompleteProduct({ active: true }),
      },
      { sink, now: fixedNow },
    )

    const summaries = aggregateMerchantCompleteness(sink.events)
    assert.equal(summaries.length, 2)

    const merchantA = summaries.find((s) => s.shopkeeperId === "merchant-a")
    const merchantB = summaries.find((s) => s.shopkeeperId === "merchant-b")

    assert.ok(merchantA)
    assert.deepEqual(merchantA.storeIds, ["store-a1", "store-a2"])
    assert.equal(merchantA.totalEvaluated, 3)
    assert.equal(merchantA.completeCount, 1)
    assert.equal(merchantA.incompleteCount, 2)
    assert.equal(merchantA.publishedIncompleteCount, 1)
    assert.deepEqual(merchantA.missingFieldCounts, {
      image: 1,
      title: 0,
      price: 0,
      stock: 0,
      description: 1,
      category: 1,
    })
    assert.deepEqual(merchantA.invalidFieldCounts, {
      image: 0,
      title: 0,
      price: 0,
      stock: 1,
      description: 0,
      category: 0,
    })
    assert.deepEqual(merchantA.workflowCounts, {
      manual_create: 1,
      manual_update: 0,
      manual_publish_toggle: 0,
      agent_create: 0,
      agent_update: 1,
      catalog_import: 1,
      seller_onboarding: 0,
    })

    assert.ok(merchantB)
    assert.deepEqual(merchantB.storeIds, ["store-b1"])
    assert.equal(merchantB.totalEvaluated, 2)
    assert.equal(merchantB.completeCount, 1)
    assert.equal(merchantB.incompleteCount, 1)
    assert.equal(merchantB.publishedIncompleteCount, 1)
    assert.deepEqual(merchantB.missingFieldCounts, {
      image: 1,
      title: 0,
      price: 0,
      stock: 0,
      description: 0,
      category: 0,
    })
    assert.deepEqual(merchantB.invalidFieldCounts, {
      image: 0,
      title: 0,
      price: 1,
      stock: 0,
      description: 0,
      category: 0,
    })
    assert.deepEqual(merchantB.workflowCounts, {
      manual_create: 0,
      manual_update: 0,
      manual_publish_toggle: 1,
      agent_create: 0,
      agent_update: 0,
      catalog_import: 0,
      seller_onboarding: 1,
    })
  })
})

// ============================================================================
// 6. Media fallback preservation
// ============================================================================

describe("D6 Media fallback preservation (components/catalog/product-media.tsx)", () => {
  it('preserves "Imagen no disponible" fallback and resolveImageSource untouched', () => {
    const mediaPath = join(process.cwd(), "components/catalog/product-media.tsx")
    const source = readFileSync(mediaPath, "utf8")

    assert.equal(source.includes("Imagen no disponible"), true)
    assert.match(source, /function\s+resolveImageSource\s*\(\s*value:\s*string\s*\|\s*null\s*\):\s*string\s*\|\s*null/)
    assert.equal(source.includes("ImageOff"), true)
    assert.equal(source.includes('source.startsWith("/") && !source.startsWith("//")'), true)
    assert.equal(source.includes('url.protocol === "https:" || url.protocol === "http:"'), true)
    assert.equal(source.includes("never substitute fake art"), true)
  })
})
