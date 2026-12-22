import { describe, it, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import createJiti from "jiti"

const doublesDir = mkdtempSync(join(tmpdir(), "lanark-activation-pipeline-"))
writeFileSync(join(doublesDir, "server-only.cjs"), "module.exports = {}\n")

after(() => rmSync(doublesDir, { recursive: true, force: true }))

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "server-only": join(doublesDir, "server-only.cjs"),
    "@": process.cwd(),
  },
})

const {
  LANARK_TRANSPARENT_ECONOMICS,
  buildMerchantActivationPipeline,
} = jiti("../domain/value-objects/merchant-activation-agent.ts")
const { completeSellerOnboardingUseCase } = jiti(
  "../application/seller/complete-onboarding.ts",
)
const { resetProductWriteGuardStateForTesting } = jiti(
  "../application/catalog/product-write-guard.ts",
)
const { setDefaultPublicationAuditSinkForTesting } = jiti(
  "../application/catalog/publication-completeness-audit.ts",
)
const { buildTools } = jiti("../lib/agent/tools.ts")

beforeEach(() => {
  resetProductWriteGuardStateForTesting()
  setDefaultPublicationAuditSinkForTesting({ record() {} })
})

after(() => {
  setDefaultPublicationAuditSinkForTesting(null)
})

const USER_ID = "user-activation-1"
const STORE_ID = "11111111-1111-4111-8111-111111111111"
const NOW = () => new Date("2026-12-12T06:00:00.000Z")

const stubLocationPort = {
  country: "CO",
  async listDepartments() {
    return [{ code: "11", name: "Bogotá, D.C." }]
  },
  async getDepartment(code) {
    return code === "11" ? { code: "11", name: "Bogotá, D.C." } : null
  },
  async listMunicipalities() {
    return [
      {
        code: "11001",
        name: "Bogotá, D.C.",
        departmentCode: "11",
        latitude: 4.6097,
        longitude: -74.0817,
      },
    ]
  },
  async getMunicipality(code) {
    return code === "11001"
      ? {
          code: "11001",
          name: "Bogotá, D.C.",
          departmentCode: "11",
          latitude: 4.6097,
          longitude: -74.0817,
        }
      : null
  },
  async resolveMunicipality() {
    return {
      status: "matched",
      municipality: {
        code: "11001",
        name: "Bogotá, D.C.",
        departmentCode: "11",
        latitude: 4.6097,
        longitude: -74.0817,
      },
    }
  },
}

function makeLegacyCheckConstraintDb({
  missingStoreProgressiveCols = true,
  missingStoreUpdatedAt = false,
  enforceLegacyCheckOnKycRecords = true,
  enforceLegacyCheckOnStores = true,
} = {}) {
  const LEGACY_ALLOWED = new Set(["pending", "under_review", "verified", "rejected"])
  const STORE_PROGRESSIVE_COLS = [
    "onboarding_stage",
    "celo_rail_status",
    "fiat_split_status",
  ]
  const KYC_PROGRESSIVE_COLS = [
    "person_type",
    "dian_dv",
    "split_entity_code",
    "mandate_version",
  ]

  let storeRow = null
  let kycRow = null
  const storeUpdates = []
  const kycUpserts = []

  function makeSelectBuilder(table) {
    const filters = []
    let expectSingle = false
    let expectMaybeSingle = false
    const builder = {
      select() {
        return builder
      },
      eq(col, val) {
        filters.push((row) => String(row[col] ?? "") === String(val ?? ""))
        return builder
      },
      order() {
        return builder
      },
      limit() {
        return builder
      },
      single() {
        expectSingle = true
        return builder
      },
      maybeSingle() {
        expectMaybeSingle = true
        return builder
      },
      then(resolve) {
        let rows = []
        if (table === "profiles") {
          rows = [{ id: USER_ID, role: "shopkeeper", primary_address: null }]
        } else if (table === "stores") {
          rows = storeRow ? [storeRow] : []
        } else if (table === "store_kyc_records") {
          rows = kycRow ? [kycRow] : []
        } else if (table === "products") {
          rows = []
        }
        const matched = rows.filter((r) => filters.every((f) => f(r)))
        if (expectMaybeSingle) {
          resolve({ data: matched[0] ?? null, error: null })
          return
        }
        if (expectSingle) {
          resolve({
            data: matched[0] ?? null,
            error: matched[0] ? null : { code: "PGRST116", message: "No rows" },
          })
          return
        }
        resolve({ data: matched, error: null })
      },
    }
    return builder
  }

  function makeTable(table) {
    const read = makeSelectBuilder(table)
    return {
      select(cols) {
        return read.select(cols)
      },
      insert(values) {
        if (table === "stores") {
          storeRow = {
            id: STORE_ID,
            kyc_status: "pending",
            kyc_tier: "none",
            created_at: NOW().toISOString(),
            ...values,
          }
          return {
            select() {
              return {
                single: () => Promise.resolve({ data: storeRow, error: null }),
              }
            },
            then: (resolve) => resolve({ data: storeRow, error: null }),
          }
        }
        if (table === "products") {
          const created = {
            id: "22222222-2222-4222-8222-222222222222",
            ...values,
          }
          return {
            select() {
              return {
                single: () => Promise.resolve({ data: created, error: null }),
                then: (resolve) => resolve({ data: [created], error: null }),
              }
            },
            then: (resolve) => resolve({ data: created, error: null }),
          }
        }
        return {
          then: (resolve) => resolve({ data: values, error: null }),
        }
      },
      update(values) {
        const exec = () => {
          if (table === "stores") {
            storeUpdates.push({ ...values })
            if (missingStoreProgressiveCols) {
              const missingCol = STORE_PROGRESSIVE_COLS.find((c) => c in values)
              if (missingCol) {
                return {
                  data: null,
                  error: {
                    code: "42703",
                    message: `column stores.${missingCol} does not exist`,
                  },
                }
              }
            }
            if (missingStoreUpdatedAt && "updated_at" in values) {
              return {
                data: null,
                error: {
                  code: "42703",
                  message: "column stores.updated_at does not exist",
                },
              }
            }
            if (
              enforceLegacyCheckOnStores &&
              typeof values.kyc_status === "string" &&
              !LEGACY_ALLOWED.has(values.kyc_status)
            ) {
              return {
                data: null,
                error: {
                  code: "23514",
                  message:
                    'new row for relation "stores" violates check constraint "stores_kyc_status_chk"',
                },
              }
            }
            storeRow = { ...(storeRow ?? { id: STORE_ID }), ...values }
            return { data: storeRow, error: null }
          }
          return { data: values, error: null }
        }

        const chain = {
          eq() {
            return chain
          },
          select() {
            return {
              single: () => Promise.resolve(exec()),
              maybeSingle: () => Promise.resolve(exec()),
              then: (resolve) => resolve(exec()),
            }
          },
          then(resolve) {
            resolve(exec())
          },
        }
        return chain
      },
      upsert(values) {
        if (table === "store_kyc_records") {
          kycUpserts.push({ ...values })
          const missingKycCol = missingStoreProgressiveCols
            ? KYC_PROGRESSIVE_COLS.find((c) => c in values)
            : null
          if (missingKycCol) {
            return Promise.resolve({
              data: null,
              error: {
                code: "42703",
                message: `column store_kyc_records.${missingKycCol} does not exist`,
              },
            })
          }
          if (
            enforceLegacyCheckOnKycRecords &&
            typeof values.review_status === "string" &&
            !LEGACY_ALLOWED.has(values.review_status)
          ) {
            return Promise.resolve({
              data: null,
              error: {
                code: "23514",
                message:
                  'new row for relation "store_kyc_records" violates check constraint "store_kyc_records_review_status_check"',
              },
            })
          }
          kycRow = { ...values }
          return Promise.resolve({ data: kycRow, error: null })
        }
        return Promise.resolve({ data: values, error: null })
      },
    }
  }

  const adminSupabase = {
    from: (table) => makeTable(table),
  }

  const userSupabase = {
    auth: {
      async getUser() {
        return { data: { user: { id: USER_ID } }, error: null }
      },
    },
    from: (table) => makeTable(table),
  }

  return {
    userSupabase,
    adminSupabase,
    storeUpdates,
    kycUpserts,
    getStoreRow: () => storeRow,
    getKycRow: () => kycRow,
  }
}

describe("1. LANARK Transparent Economics & Activation Pipeline Domain", () => {
  it("exports exact transparent SaaS economics statements", () => {
    assert.equal(LANARK_TRANSPARENT_ECONOMICS.logisticsOperator, "merchant")
    assert.equal(LANARK_TRANSPARENT_ECONOMICS.platformModel, "software_only")
    assert.equal(LANARK_TRANSPARENT_ECONOMICS.gatewayFeeBearer, "buyer_transparent")
    assert.match(LANARK_TRANSPARENT_ECONOMICS.logisticsStatement, /comercio aliado/i)
    assert.match(LANARK_TRANSPARENT_ECONOMICS.platformStatement, /software/i)
    assert.match(LANARK_TRANSPARENT_ECONOMICS.gatewayStatement, /ePayco/i)
  })

  it("computes allValidated=true and summaryStatus='ready' when all 5 stages are verified", () => {
    const pipeline = buildMerchantActivationPipeline({
      storeExists: true,
      storeName: "Supermercado El Sol",
      hasTerritory: true,
      kycStatus: "verified",
      onboardingStage: "live",
      publiclyVisible: true,
      hasRutDocument: true,
      mandateAccepted: true,
      hasSplitPayoutAccount: true,
      hasEpaycoMerchantId: true,
      fiatSplitStatus: "active",
      hasCeloWallet: true,
      celoRailStatus: "active",
    })

    assert.equal(pipeline.stages.length, 5)
    assert.equal(pipeline.allValidated, true)
    assert.equal(pipeline.summaryStatus, "ready")
    assert.equal(pipeline.agentActions.length, 0)
    assert.ok(pipeline.stages.every((s) => s.status === "verified"))
  })

  it("queues real AI Agent actions for pending_review + ePayco split provisioning", () => {
    const pipeline = buildMerchantActivationPipeline({
      storeExists: true,
      storeName: "Bodega Norte",
      hasTerritory: true,
      kycStatus: "pending_review",
      onboardingStage: "live",
      publiclyVisible: true,
      hasRutDocument: true,
      mandateAccepted: true,
      hasSplitPayoutAccount: true,
      hasEpaycoMerchantId: false,
      fiatSplitStatus: "pending_activation",
      hasCeloWallet: false,
      celoRailStatus: "inactive",
    })

    assert.equal(pipeline.allValidated, false)
    assert.equal(pipeline.summaryStatus, "agent_operating")
    const actionIds = pipeline.agentActions.map((a) => a.id)
    assert.ok(actionIds.includes("kyc_document_review"))
    assert.ok(actionIds.includes("epayco_split_provision"))
    assert.ok(actionIds.includes("celo_wallet_link"))
  })

  it("surfaces action_required when KYC has rejected/action_required fields", () => {
    const pipeline = buildMerchantActivationPipeline({
      storeExists: true,
      storeName: "Tienda Sur",
      hasTerritory: true,
      kycStatus: "action_required",
      onboardingStage: "staging",
      publiclyVisible: false,
      hasRutDocument: false,
      mandateAccepted: false,
      actionRequiredFields: ["rutStoragePath"],
    })

    assert.equal(pipeline.allValidated, false)
    assert.equal(pipeline.summaryStatus, "action_required")
    const kycStage = pipeline.stages.find((s) => s.id === "kyc_vault")
    assert.equal(kycStage?.status, "action_required")
    assert.match(kycStage?.detail ?? "", /rutStoragePath/)
  })
})

describe("2. completeSellerOnboardingUseCase Legacy 23514 CHECK Constraint Fallback", () => {
  const canonicalPayload = {
    store: {
      storeName: "Mercado La Esquina",
      internalTaxCode: "4711",
      countryCode: "CO",
      departmentCode: "11",
      municipalityCode: "11001",
      city: "Bogotá, D.C.",
      neighborhood: "Chapinero",
      storeAddress: "Calle 53 # 13-20",
      prepTimeMinutes: 30,
      logoUrl: "",
      bannerUrl: "",
      description: "",
    },
    kyc: {
      mode: "submit",
      data: {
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
        payoutAddress: "",
        acceptMandateContract: true,
        acceptLey1581: true,
      },
    },
    listing: {
      mode: "defer",
    },
  }

  it("never fails with 'no pudimos activar el estado de tu comercio' when DB rejects pending_review with 23514", async () => {
    const db = makeLegacyCheckConstraintDb({
      missingStoreProgressiveCols: true,
      missingStoreUpdatedAt: true,
      enforceLegacyCheckOnKycRecords: true,
      enforceLegacyCheckOnStores: true,
    })

    const result = await completeSellerOnboardingUseCase(canonicalPayload, {
      userSupabase: db.userSupabase,
      adminSupabase: db.adminSupabase,
      verifyRutObjectExists: async () => true,
      locationPort: stubLocationPort,
      now: NOW,
    })

    assert.equal(result.ok, true, `Expected ok:true, got error: ${result.ok ? "" : result.error}`)
    // Zero-trust security: MUST fall back to 'under_review', NEVER self-promote to 'verified'
    assert.equal(result.kycStatus, "under_review")
    assert.equal(result.onboardingStage, "staging")
    assert.equal(result.publiclyVisible, false)
    assert.equal(db.getStoreRow()?.kyc_status, "under_review")
    assert.equal(db.getKycRow()?.review_status, "under_review")

    // Emits real agent action for activation_sync
    assert.ok(
      result.agentActionPlan.some((task) => task.code === "activation_sync"),
      "Expected activation_sync task in agentActionPlan",
    )

    // Attaches real 5-stage activationPipeline with legacy_schema_sync queued
    assert.ok(result.activationPipeline, "Expected activationPipeline on ok:true result")
    assert.equal(result.activationPipeline.stages.length, 5)
    assert.equal(result.activationPipeline.allValidated, false)
    assert.ok(
      result.activationPipeline.agentActions.some((a) => a.id === "legacy_schema_sync"),
      "Expected legacy_schema_sync in activationPipeline.agentActions",
    )
  })

  it("handles stores-only 23514 CHECK violation gracefully even if store_kyc_records accepted pending_review", async () => {
    const db = makeLegacyCheckConstraintDb({
      missingStoreProgressiveCols: false,
      missingStoreUpdatedAt: false,
      enforceLegacyCheckOnKycRecords: false,
      enforceLegacyCheckOnStores: true,
    })

    const result = await completeSellerOnboardingUseCase(canonicalPayload, {
      userSupabase: db.userSupabase,
      adminSupabase: db.adminSupabase,
      verifyRutObjectExists: async () => true,
      locationPort: stubLocationPort,
      now: NOW,
    })

    assert.equal(result.ok, true)
    assert.equal(result.kycStatus, "under_review")
    assert.equal(result.publiclyVisible, false)
    assert.equal(db.getStoreRow()?.kyc_status, "under_review")
    assert.ok(result.activationPipeline.agentActions.some((a) => a.id === "legacy_schema_sync"))
  })
})

describe("3. Agent Tool inspectMerchantActivationStatus (lib/agent/tools.ts)", () => {
  it("blocks non-shopkeeper callers and returns real 5-stage pipeline for shopkeepers", async () => {
    const mockSupabase = {
      from(table) {
        if (table === "audit_log" || table === "agent_actions") {
          return {
            insert: async () => ({ data: null, error: null }),
          }
        }
        if (table === "stores") {
          const row = {
            id: STORE_ID,
            owner_id: USER_ID,
            name: "Abarrotes Central",
            slug: "abarrotes-central",
            country_code: "CO",
            department_code: "11",
            municipality_code: "11001",
            kyc_status: "pending_review",
            onboarding_stage: "live",
            celo_rail_status: "inactive",
            fiat_split_status: "pending_activation",
            epayco_merchant_id: null,
            active: true,
          }
          const builder = {
            select: () => builder,
            eq: () => builder,
            order: () => builder,
            limit: () => builder,
            maybeSingle: async () => ({ data: row, error: null }),
          }
          return builder
        }
        if (table === "store_kyc_records") {
          const builder = {
            select: () => builder,
            eq: () => builder,
            maybeSingle: async () => ({
              data: {
                review_status: "pending_review",
                rut_storage_path: `${USER_ID}/rut.pdf`,
                split_entity_code: "1507",
                mandate_accepted_at: NOW().toISOString(),
                action_required_fields: [],
              },
              error: null,
            }),
          }
          return builder
        }
        const empty = {
          select: () => empty,
          eq: () => empty,
          maybeSingle: async () => ({ data: null, error: null }),
        }
        return empty
      },
    }

    const clientTools = buildTools({
      supabase: mockSupabase,
      userId: USER_ID,
      role: "client",
      sessionId: "sess-1",
    })
    const blocked = await clientTools.inspectMerchantActivationStatus.execute({})
    assert.equal(blocked.ok, false)

    const shopkeeperTools = buildTools({
      supabase: mockSupabase,
      userId: USER_ID,
      role: "shopkeeper",
      sessionId: "sess-2",
    })
    const res = await shopkeeperTools.inspectMerchantActivationStatus.execute({})
    assert.equal(res.ok, true)
    assert.equal(res.storeId, STORE_ID)
    assert.equal(res.pipeline.stages.length, 5)
    assert.equal(res.pipeline.summaryStatus, "agent_operating")
    assert.equal(res.economics.platformModel, "software_only")
    assert.ok(res.pipeline.agentActions.some((a) => a.id === "epayco_split_provision"))
  })
})
