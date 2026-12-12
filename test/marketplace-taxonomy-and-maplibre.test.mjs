import { describe, it, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import createJiti from "jiti"

// ============================================================================
// Shared jiti Loader & Minimal Server / Location Stubs
// ============================================================================

const doublesDir = mkdtempSync(join(tmpdir(), "lanark-taxonomy-maplibre-"))

writeFileSync(join(doublesDir, "server-only.cjs"), "module.exports = {}\n")

writeFileSync(
  join(doublesDir, "supabase-server.cjs"),
  "module.exports = { createClient: async () => globalThis.__lanarkTaxonomyTest.client }\n",
)

writeFileSync(
  join(doublesDir, "location-adapter.cjs"),
  `
const MUNICIPALITIES = {
  "11001": { code: "11001", name: "Bogotá, D.C.", departmentCode: "11", latitude: 4.6097, longitude: -74.0817 },
  "05001": { code: "05001", name: "Medellín", departmentCode: "05", latitude: 6.2442, longitude: -75.5812 },
  "41001": { code: "41001", name: "Neiva", departmentCode: "41", latitude: 2.9273, longitude: -75.2819 },
  "76001": { code: "76001", name: "Cali", departmentCode: "76", latitude: 3.4516, longitude: -76.532 },
}
const DEPARTMENTS = [
  { code: "11", name: "Bogotá, D.C." },
  { code: "05", name: "Antioquia" },
  { code: "41", name: "Huila" },
  { code: "76", name: "Valle del Cauca" },
]
const normalize = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase()
    .trim()

const stubAdapter = {
  country: "CO",
  async listDepartments() { return DEPARTMENTS },
  async getDepartment(code) { return DEPARTMENTS.find((d) => d.code === code) || null },
  async listMunicipalities(deptCode) {
    return Object.values(MUNICIPALITIES).filter((m) => !deptCode || m.departmentCode === deptCode)
  },
  async getMunicipality(code) { return MUNICIPALITIES[code] || null },
  async resolveMunicipality({ name, departmentCode }) {
    const target = normalize(name)
    const found = Object.values(MUNICIPALITIES).find((m) => {
      if (departmentCode && m.departmentCode !== departmentCode) return false
      return normalize(m.name).includes(target) || target.includes(normalize(m.name).split(",")[0])
    })
    return found ? { status: "matched", municipality: found } : { status: "not_found", municipality: null }
  },
}

module.exports = {
  getLocationAdapter: () => stubAdapter,
  toMunicipalitySummaries: async (_port, list) => list,
}
`,
)

after(() => rmSync(doublesDir, { recursive: true, force: true }))

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "server-only": join(doublesDir, "server-only.cjs"),
    "@/lib/supabase/server": join(doublesDir, "supabase-server.cjs"),
    "@/infrastructure/adapters/location": join(doublesDir, "location-adapter.cjs"),
    "@": process.cwd(),
  },
})

const {
  resolveCanonicalMarketplaceCategory,
  buildMultiMerchantCategoryTags,
  resolveCategoryFilterTag,
  matchesMarketplaceCategoryRow,
} = jiti("../domain/value-objects/marketplace-taxonomy.ts")
const { stripUnavailableSpritePatterns } = jiti("../lib/map/style.ts")

const { fetchMarketplaceData } = jiti("../components/marketplace/data.ts")
const { buildTools } = jiti("../lib/agent/tools.ts")
const {
  resetProductWriteGuardStateForTesting,
} = jiti("../application/catalog/product-write-guard.ts")
const {
  setDefaultPublicationAuditSinkForTesting,
} = jiti("../application/catalog/publication-completeness-audit.ts")

beforeEach(() => {
  resetProductWriteGuardStateForTesting()
  setDefaultPublicationAuditSinkForTesting({ record() {} })
})

after(() => {
  setDefaultPublicationAuditSinkForTesting(null)
})

// ============================================================================
// Reusable Supabase Mock Factory (Supports Marketplace + Agent Tool Flows)
// ============================================================================

function makeSupabaseDouble({
  publicCatalog = [],
  stores = [],
  products = [],
  missingPublicCatalogColumns = [],
  overrideStoresReturn = null,
} = {}) {
  const missingCatalogSet = new Set(missingPublicCatalogColumns)
  const queries = []
  const insertedProducts = []
  const auditLogs = []
  const agentActions = []
  let nextProdSeq = 1

  function parseSelectColumns(columns) {
    if (!columns || columns === "*") return []
    return String(columns)
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean)
  }

  function compareOrderValues(a, b, ascending, nullsFirst) {
    const aNull = a === null || a === undefined
    const bNull = b === null || b === undefined
    if (aNull && bNull) return 0
    if (aNull) return nullsFirst ? -1 : 1
    if (bNull) return nullsFirst ? 1 : -1
    const cmp =
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b))
    return ascending ? cmp : -cmp
  }

  function pgIlike(value, pattern) {
    const escaped = String(pattern)
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".")
    return new RegExp(`^${escaped}$`, "s").test(String(value ?? "").toLowerCase())
  }

  function splitPostgrestList(expression) {
    const parts = []
    let depth = 0
    let quoted = false
    let escaped = false
    let start = 0

    for (let index = 0; index < expression.length; index += 1) {
      const char = expression[index]
      if (escaped) {
        escaped = false
        continue
      }
      if (char === "\\") {
        escaped = true
        continue
      }
      if (char === '"') {
        quoted = !quoted
        continue
      }
      if (quoted) continue
      if (char === "(") depth += 1
      if (char === ")") depth = Math.max(0, depth - 1)
      if (char === "," && depth === 0) {
        parts.push(expression.slice(start, index))
        start = index + 1
      }
    }
    parts.push(expression.slice(start))
    return parts.map((part) => part.trim()).filter(Boolean)
  }

  function cleanPostgrestValue(raw) {
    const trimmed = String(raw ?? "").trim()
    if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
      return trimmed.slice(1, -1)
    }
    return trimmed.replace(/^"(.*)"$/, "$1")
  }

  function makeReadBuilder(table, sourceRows) {
    const filters = []
    const orders = []
    const ops = []
    let selectedColumns = "*"
    let limitCount = null
    let rangeStart = null
    let rangeEnd = null
    let expectSingle = false
    let expectMaybeSingle = false
    let missingColumn = null

    const checkMissingColumn = (col) => {
      if (table === "public_catalog" && missingCatalogSet.has(col) && !missingColumn) {
        missingColumn = col
      }
    }

    const builder = {
      select(columns = "*") {
        selectedColumns = columns
        ops.push({ op: "select", columns })
        for (const col of parseSelectColumns(columns)) {
          checkMissingColumn(col)
        }
        return builder
      },
      eq(col, val) {
        checkMissingColumn(col)
        ops.push({ op: "eq", col, val })
        filters.push((row) => {
          if (typeof val === "boolean") return Boolean(row[col]) === val
          return String(row[col] ?? "") === String(val ?? "")
        })
        return builder
      },
      in(col, values) {
        checkMissingColumn(col)
        ops.push({ op: "in", col, values })
        const allowed = new Set(values)
        filters.push((row) => allowed.has(row[col]))
        return builder
      },
      gt(col, val) {
        ops.push({ op: "gt", col, val })
        filters.push((row) => Number(row[col] ?? 0) > Number(val))
        return builder
      },
      lte(col, val) {
        ops.push({ op: "lte", col, val })
        filters.push((row) => Number(row[col] ?? 0) <= Number(val))
        return builder
      },
      not(col, operator, val) {
        ops.push({ op: "not", col, operator, val })
        if (operator === "is" && val === null) {
          filters.push((row) => row[col] !== null && row[col] !== undefined)
        }
        return builder
      },
      ilike(col, pattern) {
        checkMissingColumn(col)
        ops.push({ op: "ilike", col, pattern })
        filters.push((row) => pgIlike(row[col], pattern))
        return builder
      },
      or(expr) {
        ops.push({ op: "or", expr })

        const buildPredicate = (rawClause) => {
          const clause = rawClause.trim()
          const nestedAnd = clause.match(/^and\(([\s\S]*)\)$/i)
          if (nestedAnd) {
            const children = splitPostgrestList(nestedAnd[1]).map(buildPredicate)
            return (row) => children.every((predicate) => predicate(row))
          }
          const nestedOr = clause.match(/^or\(([\s\S]*)\)$/i)
          if (nestedOr) {
            const children = splitPostgrestList(nestedOr[1]).map(buildPredicate)
            return (row) => children.some((predicate) => predicate(row))
          }

          const match = clause.match(/^([^.()]+)\.(ilike|eq|in|is)\.([\s\S]+)$/i)
          if (!match) return () => true
          const [, rawColumn, rawOperator, rawValue] = match
          const col = rawColumn.trim()
          const operator = rawOperator.toLowerCase()
          const value = cleanPostgrestValue(rawValue)
          checkMissingColumn(col)

          if (operator === "is") {
            return (row) =>
              value.toLowerCase() === "null"
                ? row[col] === null || row[col] === undefined
                : String(row[col] ?? "").toLowerCase() === value.toLowerCase()
          }
          if (operator === "in") {
            const allowed = new Set(
              splitPostgrestList(value).map((entry) => cleanPostgrestValue(entry)),
            )
            return (row) => allowed.has(String(row[col] ?? ""))
          }
          if (operator === "eq") {
            return (row) => String(row[col] ?? "") === value
          }
          return (row) => pgIlike(row[col], value)
        }

        const clauses = splitPostgrestList(String(expr)).map(buildPredicate)
        if (clauses.length > 0) {
          filters.push((row) => clauses.some((predicate) => predicate(row)))
        }
        return builder
      },
      order(col, opts = {}) {
        orders.push({
          col,
          ascending: opts.ascending !== false,
          nullsFirst: Boolean(opts.nullsFirst),
        })
        ops.push({ op: "order", col, opts })
        return builder
      },
      limit(n) {
        limitCount = n
        ops.push({ op: "limit", n })
        return builder
      },
      range(from, to) {
        rangeStart = from
        rangeEnd = to
        ops.push({ op: "range", from, to })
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
      then(resolve, reject) {
        try {
          if (missingColumn) {
            const err = {
              code: "42703",
              message: `column ${table}.${missingColumn} does not exist`,
            }
            queries.push({ table, selectedColumns, limitCount, ops, error: err })
            resolve({ data: null, count: null, error: err })
            return
          }

          let rows =
            table === "stores" && Array.isArray(overrideStoresReturn)
              ? [...overrideStoresReturn]
              : sourceRows.filter((row) => filters.every((fn) => fn(row)))

          const total = rows.length

          if (orders.length > 0) {
            rows = [...rows].sort((a, b) => {
              for (const o of orders) {
                const cmp = compareOrderValues(a[o.col], b[o.col], o.ascending, o.nullsFirst)
                if (cmp !== 0) return cmp
              }
              return 0
            })
          }

          if (rangeStart !== null && rangeEnd !== null) {
            rows = rows.slice(rangeStart, rangeEnd + 1)
          } else if (typeof limitCount === "number") {
            rows = rows.slice(0, limitCount)
          }

          // Strip missing columns from returned rows when simulating pre-migration views
          if (table === "public_catalog" && missingCatalogSet.size > 0) {
            rows = rows.map((row) => {
              const copy = { ...row }
              for (const col of missingCatalogSet) {
                delete copy[col]
              }
              return copy
            })
          }

          queries.push({
            table,
            selectedColumns,
            limitCount,
            ops,
            returnedCount: rows.length,
            error: null,
          })

          if (expectMaybeSingle) {
            resolve({ data: rows[0] ?? null, count: total, error: null })
            return
          }
          if (expectSingle) {
            resolve({
              data: rows[0] ?? null,
              count: total,
              error: rows[0] ? null : { code: "PGRST116", message: "No rows found" },
            })
            return
          }
          resolve({ data: rows, count: total, error: null })
        } catch (err) {
          if (reject) reject(err)
          else throw err
        }
      },
    }

    return builder
  }

  const client = {
    from(table) {
      if (table === "public_catalog") {
        return makeReadBuilder(table, publicCatalog)
      }
      if (table === "stores") {
        return makeReadBuilder(table, stores)
      }
      if (table === "products") {
        const readBuilder = makeReadBuilder(table, products)
        return {
          select(columns = "*") {
            return readBuilder.select(columns)
          },
          insert(values) {
            const created = {
              id: `00000000-0000-4000-8000-${String(nextProdSeq++).padStart(12, "0")}`,
              ...values,
            }
            insertedProducts.push(created)
            products.push(created)
            const response = { data: created, error: null }
            return {
              select() {
                return {
                  single: () => Promise.resolve(response),
                  then: (resolve, reject) => Promise.resolve({ data: [created], error: null }).then(resolve, reject),
                }
              },
              then: (resolve, reject) => Promise.resolve(response).then(resolve, reject),
            }
          },
        }
      }
      if (table === "audit_log") {
        return {
          insert: async (payload) => {
            auditLogs.push(payload)
            return { data: payload, error: null }
          },
        }
      }
      if (table === "agent_actions") {
        return {
          insert: async (payload) => {
            agentActions.push(payload)
            return { data: payload, error: null }
          },
        }
      }
      if (table === "territory_compliance_config") {
        return makeReadBuilder(table, [
          {
            country_code: "CO",
            status: "ACTIVE",
            fiat_currency: "COP",
            settlement_token: "USDM",
            compliance_annex_version: "CO-DIAN-LEY1581-V1",
          },
        ])
      }
      if (table === "active_territory_municipalities") {
        return makeReadBuilder(table, [])
      }
      return makeReadBuilder(table, [])
    },
  }

  return {
    client,
    queries,
    insertedProducts,
    auditLogs,
    agentActions,
  }
}

// ============================================================================
// 1. Multi-Merchant Marketplace Taxonomy
// ============================================================================

describe("1. Multi-Merchant Marketplace Taxonomy (domain/value-objects/marketplace-taxonomy.ts)", () => {
  it("resolves every seller rubro label and business category to the same merchant-neutral vertical", () => {
    const { SELLER_RUBRO_OPTIONS } = jiti(
      "../domain/value-objects/seller-onboarding.ts",
    )
    const expectedByCode = {
      "5611": "comida",
      "4711": "despensa",
      "4719": "variedades",
      "4761": "libros-y-papeleria",
      "5630": "bebidas",
      "9602": "belleza",
      "4741": "tecnologia",
      "4771": "moda",
    }

    for (const option of SELLER_RUBRO_OPTIONS) {
      const expected = expectedByCode[option.code]
      assert.ok(expected, `Missing expected vertical for ${option.code}`)
      assert.equal(
        resolveCanonicalMarketplaceCategory(option.label)?.key,
        expected,
        `${option.code} label must resolve to ${expected}`,
      )
      assert.equal(
        resolveCanonicalMarketplaceCategory(option.businessCategory)?.key,
        expected,
        `${option.code} business category must resolve to ${expected}`,
      )
    }
  })

  it("prevents Variety Cromosoft (25 subcategories) from monopolizing the strip and ranks shared ally verticals first", () => {
    const rows = []

    // Seed 1 high-SKU store (variety-cromosoft) with 25 single-merchant subcategories (5 SKUs each)
    for (let i = 1; i <= 25; i += 1) {
      const subcat = `Subcat-${String(i).padStart(2, "0")}`
      for (let j = 0; j < 5; j += 1) {
        rows.push({
          category: subcat,
          store_id: "store-variety-cromosoft",
          store_slug: "variety-cromosoft",
          store_rubro: "Variedades, Miscelánea y Comercio al por Menor",
        })
      }
    }

    // Ally store 1: tech-bros (Tecnología + hardware + custom Juguetería)
    rows.push(
      { category: "Tecnología", store_id: "store-tech-bros", store_slug: "tech-bros" },
      { category: "hardware", store_id: "store-tech-bros", store_slug: "tech-bros" },
      { category: "Juguetería", store_id: "store-tech-bros", store_slug: "tech-bros" },
    )

    // Ally store 2: sams-club (tecnologia + Bebidas + mens-shirts)
    rows.push(
      { category: "tecnologia", store_id: "store-sams-club", store_slug: "sams-club" },
      { category: "Bebidas", store_id: "store-sams-club", store_slug: "sams-club" },
      { category: "mens-shirts", store_id: "store-sams-club", store_slug: "sams-club" },
    )

    // Ally store 3: cafe-huila (Bar y Café + jugueteria + Artesanías del Huila)
    rows.push(
      { category: "Bar y Café", store_id: "store-cafe-huila", store_slug: "cafe-huila" },
      { category: "jugueteria", store_id: "store-cafe-huila", store_slug: "cafe-huila" },
      { category: "Artesanías del Huila", store_id: "store-cafe-huila", store_slug: "cafe-huila" },
    )

    // Ally store 4: ferreteria-el-sol (category: null, enriched via store_rubro)
    rows.push(
      {
        category: null,
        store_id: "store-ferreteria-el-sol",
        store_slug: "ferreteria-el-sol",
        store_rubro: "Ferretería y Herramientas",
      },
      {
        category: null,
        store_id: "store-ferreteria-el-sol",
        store_slug: "ferreteria-el-sol",
        store_rubro: "Ferretería y Herramientas",
      },
    )

    const tags = buildMultiMerchantCategoryTags(rows, {
      maxTags: 14,
      maxPerSingleStore: 3,
    })

    // 1a. Shared multi-merchant categories (storeCount >= 2) MUST lead before all single-merchant tags
    const firstSingleIdx = tags.findIndex((t) => t.storeCount === 1)
    assert.ok(firstSingleIdx >= 3, `Expected at least 3 shared tags first, got firstSingleIdx=${firstSingleIdx}`)
    for (let i = 0; i < firstSingleIdx; i += 1) {
      assert.ok(
        tags[i].storeCount >= 2,
        `Tag at index ${i} (${tags[i].name}) should have storeCount >= 2`,
      )
    }
    for (let i = firstSingleIdx; i < tags.length; i += 1) {
      assert.equal(
        tags[i].storeCount,
        1,
        `Tag at index ${i} (${tags[i].name}) after single-merchant boundary must have storeCount === 1`,
      )
    }

    // Verify the 3 shared verticals rank first with exact storeCount === 2
    const sharedNames = tags.slice(0, firstSingleIdx).map((t) => t.name)
    assert.ok(sharedNames.includes("Tecnología"), "Tecnología must be in leading shared tags")
    assert.ok(sharedNames.includes("Bebidas y café"), "Bebidas y café must be in leading shared tags")
    assert.ok(sharedNames.includes("Juguetería"), "Juguetería must be in leading shared tags")

    const techTag = tags.find((t) => t.key === "tecnologia")
    assert.equal(techTag?.storeCount, 2)
    assert.equal(techTag?.count, 3)

    // 1b. Variety Cromosoft CANNOT monopolize the strip — capped at maxPerSingleStore (3)
    const cromosoftSubcatTags = tags.filter((t) => /^Subcat-\d{2}$/i.test(t.name))
    assert.equal(
      cromosoftSubcatTags.length,
      3,
      `Variety Cromosoft must be capped at 3 single-merchant tags, got ${cromosoftSubcatTags.length}`,
    )

    // 1c. Ally stores' distinct categories ARE prominently represented (including category:null store_rubro)
    const visibleNames = new Set(tags.map((t) => t.name))
    assert.ok(visibleNames.has("Ferretería y vehículos"), "ferreteria-el-sol rubro tag must be represented")
    assert.ok(visibleNames.has("Moda y vestuario"), "sams-club mens-shirts canonical tag must be represented")
    assert.ok(visibleNames.has("Artesanías del Huila"), "cafe-huila dynamic merchant tag must be represented")
    assert.ok(visibleNames.has("Bebidas y café"), "shared Bebidas y café tag must be represented")
    assert.ok(visibleNames.has("Tecnología"), "shared Tecnología tag must be represented")

    const ferreteriaTag = tags.find((t) => t.key === "ferreteria-y-vehiculos")
    assert.equal(ferreteriaTag?.count, 2)
    assert.equal(ferreteriaTag?.storeCount, 1)
    assert.deepEqual(ferreteriaTag?.rawCategories, [])
    assert.deepEqual(ferreteriaTag?.rawStoreRubros, ["Ferretería y Herramientas"])
  })

  it("collapses accent, case, synonym, and legacy-slug duplicates into clean canonical Spanish labels", () => {
    const variants = [
      ["Tecnología", "tecnologia", "Tecnología"],
      ["tecnologia", "tecnologia", "Tecnología"],
      ["TECNOLOGIA", "tecnologia", "Tecnología"],
      ["hardware", "tecnologia", "Tecnología"],
      ["mens-shirts", "moda", "Moda y vestuario"],
      ["womens-dresses", "moda", "Moda y vestuario"],
      ["Bar y Café", "bebidas", "Bebidas y café"],
      ["Bebidas", "bebidas", "Bebidas y café"],
      ["Ferretería y Herramientas", "ferreteria-y-vehiculos", "Ferretería y vehículos"],
    ]

    for (const [raw, expectedKey, expectedLabel] of variants) {
      const resolved = resolveCanonicalMarketplaceCategory(raw)
      assert.ok(resolved, `Expected resolution for "${raw}"`)
      assert.equal(resolved.key, expectedKey)
      assert.equal(resolved.label, expectedLabel)
      assert.equal(resolved.source, "canonical")
    }

    const tags = buildMultiMerchantCategoryTags([
      { category: "Tecnología", store_id: "s1" },
      { category: "tecnologia", store_id: "s2" },
      { category: "hardware", store_id: "s3" },
      { category: "mens-shirts", store_id: "s1" },
      { category: "moda", store_id: "s2" },
    ])

    assert.equal(tags.length, 2)
    const tech = tags.find((t) => t.key === "tecnologia")
    const moda = tags.find((t) => t.key === "moda")
    assert.equal(tech?.name, "Tecnología")
    assert.equal(tech?.count, 3)
    assert.equal(tech?.storeCount, 3)
    assert.deepEqual(tech?.rawCategories, ["hardware", "tecnologia", "Tecnología"])
    assert.equal(moda?.name, "Moda y vestuario")
    assert.equal(moda?.count, 2)
    assert.equal(moda?.storeCount, 2)
  })

  it("preserves dynamic custom ally categories without squashing into 'Otros' and prefers accented labels", () => {
    const resolved = resolveCanonicalMarketplaceCategory("Juguetería")
    assert.deepEqual(resolved, {
      key: "jugueteria",
      label: "Juguetería",
      source: "merchant",
    })

    // Seed unaccented lowercase FIRST, then accented proper case, then ALL CAPS
    const tags = buildMultiMerchantCategoryTags([
      { category: "jugueteria", store_id: "ally-1" },
      { category: "Juguetería", store_id: "ally-2" },
      { category: "JUGUETERIA", store_id: "ally-3" },
    ])

    assert.equal(tags.length, 1)
    assert.equal(tags[0].key, "jugueteria")
    assert.equal(tags[0].name, "Juguetería")
    assert.notEqual(tags[0].name.toLowerCase(), "otros")
    assert.equal(tags[0].count, 3)
    assert.equal(tags[0].storeCount, 3)
  })

  it("represents every merchant before applying the single-store tag cap", () => {
    const rows = [
      ...Array.from({ length: 25 }, (_, index) => ({
        category: `Alpha ${String(index + 1).padStart(2, "0")}`,
        store_id: "store-a",
      })),
      ...Array.from({ length: 25 }, (_, index) => ({
        category: `Beta ${String(index + 1).padStart(2, "0")}`,
        store_id: "store-b",
      })),
    ]

    const tags = buildMultiMerchantCategoryTags(rows, {
      maxTags: 14,
      maxPerSingleStore: 3,
    })

    // Every merchant is represented before any merchant receives an extra tag.
    assert.equal(tags.length, 6)
    assert.ok(tags[0].name.startsWith("Alpha"))
    assert.ok(tags[1].name.startsWith("Beta"))
    assert.equal(tags[0].storeCount, 1)
    assert.equal(tags[1].storeCount, 1)
    assert.equal(
      tags.filter((tag) => tag.name.startsWith("Alpha")).length,
      3,
      "single-merchant tags stay capped so one store cannot refill the lane",
    )
    assert.equal(
      tags.filter((tag) => tag.name.startsWith("Beta")).length,
      3,
    )
  })

  it("lets a lone merchant use the full lane because there is no diversity to protect", () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({
      category: `Unica ${String(index + 1).padStart(2, "0")}`,
      store_id: "store-only",
    }))

    const tags = buildMultiMerchantCategoryTags(rows, {
      maxTags: 14,
      maxPerSingleStore: 3,
    })

    assert.equal(tags.length, 14)
    assert.ok(tags.every((tag) => tag.name.startsWith("Unica")))
  })

  it("matches explicit categories and category:null store_rubro fallbacks without leaking store_rubro onto explicitly categorized rows", () => {
    const rows = [
      { category: "Tecnología", store_id: "store-a", store_rubro: "Tecnología y Electrónica" },
      { category: "tecnologia", store_id: "store-b", store_rubro: "Variedades" },
      { category: null, store_id: "store-c", store_rubro: "Ferretería y Herramientas" },
      { category: "   ", store_id: "store-d", store_category: "Tecnología y Electrónica" },
      // Explicitly categorized as Bebidas inside a store whose rubro is Tecnología: MUST NOT leak!
      { category: "Bebidas", store_id: "store-e", store_rubro: "Tecnología y Electrónica" },
    ]

    const tags = buildMultiMerchantCategoryTags(rows)

    // resolveCategoryFilterTag resolves canonical labels, unaccented queries, synonyms, and raw store rubros
    assert.equal(resolveCategoryFilterTag("Tecnología", tags)?.key, "tecnologia")
    assert.equal(resolveCategoryFilterTag("tecnologia", tags)?.key, "tecnologia")
    assert.equal(resolveCategoryFilterTag("hardware", tags)?.key, "tecnologia")
    assert.equal(resolveCategoryFilterTag("Ferretería y Herramientas", tags)?.key, "ferreteria-y-vehiculos")
    assert.equal(resolveCategoryFilterTag("Ferretería y vehículos", tags)?.key, "ferreteria-y-vehiculos")

    // matchesMarketplaceCategoryRow: explicit category matches
    assert.equal(matchesMarketplaceCategoryRow(rows[0], "Tecnología"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[1], "Tecnología"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[1], "hardware"), true)

    // matchesMarketplaceCategoryRow: category: null / blank falls back to store_rubro / store_category
    assert.equal(matchesMarketplaceCategoryRow(rows[2], "Ferretería y vehículos"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[2], "Ferretería y Herramientas"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[3], "Tecnología"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[3], "tecnologia"), true)

    // Anti-leak invariant: explicitly categorized Bebidas row MUST NOT match its store's Tecnología rubro!
    assert.equal(matchesMarketplaceCategoryRow(rows[4], "Bebidas"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[4], "Bebidas y café"), true)
    assert.equal(matchesMarketplaceCategoryRow(rows[4], "Tecnología"), false)
    assert.equal(matchesMarketplaceCategoryRow(rows[4], "Tecnología y Electrónica"), false)
  })
})

// ============================================================================
// 2. Marketplace fetchMarketplaceData Integration
// ============================================================================

describe("2. Marketplace fetchMarketplaceData Integration (components/marketplace/data.ts)", () => {
  const baseStores = [
    {
      id: "store-a",
      owner_id: "owner-a",
      name: "Tech Bros",
      slug: "tech-bros",
      country: "CO",
      country_code: "CO",
      city: "Bogotá, D.C.",
      department_code: "11",
      municipality_code: "11001",
      kyc_status: "verified",
      business_rubro: "Tecnología y Electrónica",
      business_category: "Tecnología",
      logo_url: null,
      active: true,
    },
    {
      id: "store-b",
      owner_id: "owner-b",
      name: "Sam's Club Ally",
      slug: "sams-club",
      country: "CO",
      country_code: "CO",
      city: "Medellín",
      department_code: "05",
      municipality_code: "05001",
      kyc_status: "verified",
      business_rubro: "Supermercado",
      business_category: "Supermercado",
      logo_url: null,
      active: true,
    },
    {
      id: "store-c",
      owner_id: "owner-c",
      name: "CompuCentro Huila",
      slug: "compucentro-huila",
      country: "CO",
      country_code: "CO",
      city: "Neiva",
      department_code: "41",
      municipality_code: "41001",
      kyc_status: "verified",
      business_rubro: "Tecnología y Electrónica",
      business_category: "Tecnología",
      logo_url: null,
      active: true,
    },
    {
      id: "store-d",
      owner_id: "owner-d",
      name: "Ferretería El Sol",
      slug: "ferreteria-el-sol",
      country: "CO",
      country_code: "CO",
      city: "Cali",
      department_code: "76",
      municipality_code: "76001",
      kyc_status: "verified",
      business_rubro: "Ferretería y Herramientas",
      business_category: "Ferretería",
      logo_url: null,
      active: true,
    },
  ]

  const baseCatalog = [
    {
      id: "prod-a-1",
      title: "Teclado Mecánico RGB",
      description: "Teclado gamer",
      category: "Tecnología",
      store_id: "store-a",
      shopkeeper_id: "owner-a",
      store_slug: "tech-bros",
      store_name: "Tech Bros",
      store_rubro: "Tecnología y Electrónica",
      store_category: "Tecnología",
      price_cents: 25000000,
      currency: "COP",
      stock: 10,
      rating: 4.9,
      created_at: "2026-12-01T10:00:00Z",
    },
    {
      id: "prod-b-1",
      title: "Audífonos Bluetooth Pro",
      description: "Audio inalámbrico",
      category: "tecnologia",
      store_id: "store-b",
      shopkeeper_id: "owner-b",
      store_slug: "sams-club",
      store_name: "Sam's Club Ally",
      store_rubro: "Supermercado",
      store_category: "Supermercado",
      price_cents: 18000000,
      currency: "COP",
      stock: 15,
      rating: 4.7,
      created_at: "2026-12-01T09:00:00Z",
    },
    {
      id: "prod-c-1",
      title: "Mouse Ergonómico USB-C",
      description: "Mouse de oficina sin categoría explícita",
      category: null,
      store_id: "store-c",
      shopkeeper_id: "owner-c",
      store_slug: "compucentro-huila",
      store_name: "CompuCentro Huila",
      store_rubro: "Tecnología y Electrónica",
      store_category: "Tecnología",
      price_cents: 9500000,
      currency: "COP",
      stock: 8,
      rating: 4.6,
      created_at: "2026-12-01T08:00:00Z",
    },
    {
      id: "prod-a-bebida",
      title: "Bebida Energizante Gamer",
      description: "Bebida explícita vendida por tienda de tecnología",
      category: "Bebidas",
      store_id: "store-a",
      shopkeeper_id: "owner-a",
      store_slug: "tech-bros",
      store_name: "Tech Bros",
      store_rubro: "Tecnología y Electrónica",
      store_category: "Tecnología",
      price_cents: 1200000,
      currency: "COP",
      stock: 20,
      rating: 4.5,
      created_at: "2026-12-01T07:00:00Z",
    },
    {
      id: "prod-d-1",
      title: "Taladro Percutor 650W",
      description: "Herramienta eléctrica sin categoría explícita",
      category: null,
      store_id: "store-d",
      shopkeeper_id: "owner-d",
      store_slug: "ferreteria-el-sol",
      store_name: "Ferretería El Sol",
      store_rubro: "Ferretería y Herramientas",
      store_category: "Ferretería",
      price_cents: 32000000,
      currency: "COP",
      stock: 5,
      rating: 4.8,
      created_at: "2026-12-01T06:00:00Z",
    },
  ]

  it("returns diverse canonical tags with storeCount across ally stores including category:null store_rubro rows", async () => {
    const db = makeSupabaseDouble({ publicCatalog: baseCatalog, stores: baseStores })
    globalThis.__lanarkTaxonomyTest = { client: db.client }

    const data = await fetchMarketplaceData({})

    assert.equal(data.catalogError, false)
    assert.equal(data.storesError, false)
    assert.equal(data.categoriesError, false)

    const techTag = data.categories.find((c) => c.key === "tecnologia")
    const ferreteriaTag = data.categories.find((c) => c.key === "ferreteria-y-vehiculos")
    const bebidasTag = data.categories.find((c) => c.key === "bebidas")

    assert.ok(techTag, "Tecnología canonical tag must be present")
    assert.equal(techTag.name, "Tecnología")
    assert.equal(techTag.count, 3)
    assert.equal(techTag.storeCount, 3)

    // Tecnología (storeCount=3) must rank #1 ahead of single-store categories
    assert.equal(data.categories[0].key, "tecnologia")

    assert.ok(ferreteriaTag, "Ferretería y vehículos tag from category:null store_rubro must be present")
    assert.equal(ferreteriaTag.name, "Ferretería y vehículos")
    assert.equal(ferreteriaTag.count, 1)
    assert.equal(ferreteriaTag.storeCount, 1)

    assert.ok(bebidasTag, "Bebidas y café tag must be present")
    assert.equal(bebidasTag.count, 1)
    assert.equal(bebidasTag.storeCount, 1)
  })

  it("filtering by ?category=Tecnología and ?category=tecnologia returns Store A, Store B, AND category:null Store C without leaking non-tech products", async () => {
    for (const queryCategory of ["Tecnología", "tecnologia"]) {
      const db = makeSupabaseDouble({ publicCatalog: baseCatalog, stores: baseStores })
      globalThis.__lanarkTaxonomyTest = { client: db.client }

      const data = await fetchMarketplaceData({ category: queryCategory })

      assert.equal(data.catalogError, false)
      const returnedIds = new Set(data.items.map((item) => item.id))

      assert.deepEqual(
        returnedIds,
        new Set(["prod-a-1", "prod-b-1", "prod-c-1"]),
        `Filter category="${queryCategory}" must return Store A ("Tecnología"), Store B ("tecnologia"), and Store C (category:null + store_rubro), and exclude explicit Bebidas & Ferretería`,
      )
      assert.equal(data.total, 3)
    }
  })

  it("queries stores with limit >= 200 so active stores beyond 48 are never truncated", async () => {
    const manyStores = Array.from({ length: 65 }, (_, idx) => ({
      id: `store-many-${idx + 1}`,
      owner_id: `owner-many-${idx + 1}`,
      name: `Aliado ${String(idx + 1).padStart(3, "0")}`,
      slug: `aliado-${idx + 1}`,
      country: "CO",
      country_code: "CO",
      city: "Bogotá, D.C.",
      department_code: "11",
      municipality_code: "11001",
      kyc_status: "verified",
      business_rubro: "Tecnología y Electrónica",
      business_category: "Tecnología",
      logo_url: null,
      active: true,
    }))

    const db = makeSupabaseDouble({ publicCatalog: baseCatalog, stores: manyStores })
    globalThis.__lanarkTaxonomyTest = { client: db.client }

    const data = await fetchMarketplaceData({})

    assert.equal(data.storesError, false)
    assert.equal(data.stores.length, 65, "All 65 active stores must hydrate without 48-store truncation")

    const storeHydrationQueries = db.queries.filter(
      (q) => q.table === "stores" && q.selectedColumns.includes("business_rubro"),
    )
    assert.ok(storeHydrationQueries.length >= 1, "Expected at least one stores hydration query")
    for (const q of storeHydrationQueries) {
      assert.ok(
        typeof q.limitCount === "number" && q.limitCount >= 200,
        `Expected stores hydration limit >= 200, got ${q.limitCount}`,
      )
    }
  })

  it("gracefully falls back on 42703 when public_catalog lacks store_rubro/store_category and still enriches from stores", async () => {
    const db = makeSupabaseDouble({
      publicCatalog: baseCatalog,
      stores: baseStores,
      missingPublicCatalogColumns: ["store_rubro", "store_category"],
    })
    globalThis.__lanarkTaxonomyTest = { client: db.client }

    const data = await fetchMarketplaceData({ category: "Tecnología" })

    assert.equal(data.catalogError, false)
    assert.equal(data.categoriesError, false)

    // Verify 42703 was triggered and fallback query succeeded
    const erroredCategoryQuery = db.queries.find(
      (q) => q.table === "public_catalog" && q.error?.code === "42703",
    )
    assert.ok(erroredCategoryQuery, "Expected primary readCategoryRows query to hit simulated 42703")

    const fallbackCategoryQuery = db.queries.find(
      (q) =>
        q.table === "public_catalog" &&
        q.error === null &&
        q.selectedColumns === "category, store_id, shopkeeper_id",
    )
    assert.ok(fallbackCategoryQuery, "Expected 42703 fallback query selecting category, store_id, shopkeeper_id")

    // Enrichment from `stores` must still surface Ferretería y vehículos + Tecnología across 3 stores!
    const techTag = data.categories.find((c) => c.key === "tecnologia")
    const ferreteriaTag = data.categories.find((c) => c.key === "ferreteria-y-vehiculos")
    assert.equal(techTag?.count, 3)
    assert.equal(techTag?.storeCount, 3)
    assert.equal(ferreteriaTag?.count, 1)
    assert.equal(ferreteriaTag?.storeCount, 1)

    // And filtering by Tecnología must still return Store C's category:null product via stores.business_rubro!
    const returnedIds = new Set(data.items.map((item) => item.id))
    assert.deepEqual(returnedIds, new Set(["prod-a-1", "prod-b-1", "prod-c-1"]))
  })

  it("builds facets from every merchant even when one store contributes more than 1000 rows", async () => {
    const allyStores = [
      {
        id: "store-variety",
        owner_id: "owner-variety",
        name: "Variety Cromosoft",
        slug: "variety-cromosoft",
        country: "CO",
        country_code: "CO",
        kyc_status: "verified",
        business_rubro: "Variedades, Miscelánea y Comercio al por Menor",
        business_category: "Variedades",
        logo_url: null,
        active: true,
      },
      ...[
        ["ferreteria", "Ferretería El Sol", "Ferretería y Herramientas", "Ferretería"],
        ["panaderia", "Panadería La Espiga", "Panadería", "Panadería"],
        ["mascotas", "Mundo Mascotas", "Mascotas", "Mascotas"],
        ["tecnologia", "Tech Bros", "Tecnología, Audio y Computación", "Tecnología"],
        ["bebidas", "Café del Huila", "Gastrobar, Cervecería o Licores", "Bebidas"],
      ].map(([id, name, business_rubro, business_category]) => ({
        id: `store-${id}`,
        owner_id: `owner-${id}`,
        name,
        slug: id,
        country: "CO",
        country_code: "CO",
        kyc_status: "verified",
        business_rubro,
        business_category,
        logo_url: null,
        active: true,
      })),
    ]

    const makeRow = (id, category, store, index) => ({
      id,
      title: id,
      description: "Producto de prueba",
      category,
      store_id: store.id,
      shopkeeper_id: store.owner_id,
      store_slug: store.slug,
      store_name: store.name,
      store_rubro: store.business_rubro,
      store_category: store.business_category,
      price_cents: 100000,
      currency: "COP",
      stock: 5,
      rating: 4,
      created_at: `2026-12-01T10:${String(index % 60).padStart(2, "0")}:00Z`,
    })

    const publicCatalog = [
      ...Array.from({ length: 1005 }, (_, index) =>
        makeRow(`variety-${index}`, `Subcat-${String(index).padStart(4, "0")}`, allyStores[0], index),
      ),
      ...allyStores.slice(1).map((store, index) =>
        makeRow(`ally-${index}`, null, store, index),
      ),
    ]

    const db = makeSupabaseDouble({ publicCatalog, stores: allyStores })
    globalThis.__lanarkTaxonomyTest = { client: db.client }

    const data = await fetchMarketplaceData({})
    const tagNames = new Set(data.categories.map((category) => category.name))

    assert.equal(data.categoriesError, false)
    assert.ok(tagNames.has("Ferretería y vehículos"))
    assert.ok(tagNames.has("Panadería"))
    assert.ok(tagNames.has("Mascotas"))
    assert.ok(tagNames.has("Tecnología"))
    assert.ok(tagNames.has("Bebidas y café"))
  })

  it("filters category fallback across all matching stores instead of truncating to 200 candidates", async () => {
    const makeRow = (id, category, store, rating) => ({
      id,
      title: id,
      description: "Producto de prueba",
      category,
      store_id: store.id,
      shopkeeper_id: store.owner_id,
      store_slug: store.slug,
      store_name: store.name,
      store_rubro: store.business_rubro,
      store_category: store.business_category,
      price_cents: 100000,
      currency: "COP",
      stock: 5,
      rating,
      created_at: "2026-12-01T10:00:00Z",
    })

    const ferreteriaStore = baseStores[3]
    const publicCatalog = [
      ...Array.from({ length: 250 }, (_, index) =>
        makeRow(`ferreteria-${index}`, null, ferreteriaStore, 3),
      ),
      ...Array.from({ length: 200 }, (_, index) =>
        makeRow(`bebida-${index}`, "Bebidas", baseStores[0], 5),
      ),
    ]

    const db = makeSupabaseDouble({ publicCatalog, stores: baseStores })
    globalThis.__lanarkTaxonomyTest = { client: db.client }

    const data = await fetchMarketplaceData({ category: "Ferretería y Herramientas" })

    assert.equal(data.catalogError, false)
    assert.equal(data.total, 250)
    assert.equal(data.items.length, 48)
    assert.ok(data.items.every((item) => item.id.startsWith("ferreteria-")))
  })
})

// ============================================================================
// 3. MapLibre Browser Bug Regressions
// ============================================================================

describe("3. MapLibre Browser Bug Regressions", () => {
  it("public/maplibre-gl-worker.mjs contains ZERO sourceMappingURL directives (prevents 404 .map requests)", () => {
    const workerPath = join(process.cwd(), "public/maplibre-gl-worker.mjs")
    const source = readFileSync(workerPath, "utf8")

    assert.ok(source.length > 1000, "public/maplibre-gl-worker.mjs must be present and non-empty")
    assert.equal(
      /sourceMappingURL/i.test(source),
      false,
      "public/maplibre-gl-worker.mjs must NOT contain any sourceMappingURL directive",
    )
  })

  it("publishes a valid worker source map so cached workers cannot hit a 404", () => {
    const mapPath = join(process.cwd(), "public/maplibre-gl-worker.mjs.map")
    const sourceMap = JSON.parse(readFileSync(mapPath, "utf8"))
    assert.equal(sourceMap.version, 3)
    assert.equal(sourceMap.file, "maplibre-gl-worker.mjs")
    assert.equal(typeof sourceMap.mappings, "string")
  })

  it("strips only the unavailable wood-pattern reference from the remote style", () => {
    const style = {
      version: 8,
      sources: {},
      layers: [
        {
          id: "landcover_wood",
          type: "fill",
          source: "openmaptiles",
          paint: { "fill-color": "#202020", "fill-pattern": "wood-pattern" },
        },
        {
          id: "valid-pattern-layer",
          type: "fill",
          source: "openmaptiles",
          paint: { "fill-pattern": "valid-pattern" },
        },
      ],
    }

    const transformed = stripUnavailableSpritePatterns(style)
    assert.equal("fill-pattern" in transformed.layers[0].paint, false)
    assert.equal(transformed.layers[0].paint["fill-color"], "#202020")
    assert.equal(transformed.layers[1].paint["fill-pattern"], "valid-pattern")
  })

  it("wires transformStyle into the MapLibre constructor", () => {
    const canvasPath = join(process.cwd(), "components/location/colombia-maplibre-canvas.tsx")
    const source = readFileSync(canvasPath, "utf8")
    assert.match(source, /transformStyle:\s*\(_previousStyle,\s*nextStyle\)\s*=>/)
    assert.match(source, /stripUnavailableSpritePatterns\(nextStyle\)/)
  })

  it("components/location/colombia-maplibre-canvas.tsx registers and cleans up BOTH setMissingStyleImageResolver and styleimagemissing with a 1x1 transparent RGBA fallback", () => {
    const canvasPath = join(process.cwd(), "components/location/colombia-maplibre-canvas.tsx")
    const source = readFileSync(canvasPath, "utf8")

    // Worker URL wired to our local worker asset
    assert.match(source, /setWorkerUrl\(\s*["']\/maplibre-gl-worker\.mjs["']\s*\)/)

    // 1x1 transparent fallback image registered via addImage with Uint8Array([0, 0, 0, 0])
    assert.match(source, /function\s+registerTransparentFallbackImage\s*\(/)
    assert.match(source, /map\.hasImage\(id\)/)
    assert.match(
      source,
      /map\.addImage\(\s*id\s*,\s*\{\s*width:\s*1\s*,\s*height:\s*1\s*,\s*data:\s*new\s+Uint8Array\(\[\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\]\)\s*,?\s*\}\s*\)/s,
    )

    // Registration of BOTH setMissingStyleImageResolver AND styleimagemissing listener
    assert.match(source, /map\.setMissingStyleImageResolver\(\s*\(id:\s*string\)\s*=>/)
    assert.match(source, /map\.on\(\s*["']styleimagemissing["']\s*,\s*handleStyleImageMissing\s*\)/)

    // Cleanup of BOTH on unmount
    assert.match(source, /map\.setMissingStyleImageResolver\(\s*null\s*\)/)
    assert.match(source, /map\.off\(\s*["']styleimagemissing["']\s*,\s*handleStyleImageMissing\s*\)/)
  })
})

// ============================================================================
// 4. D1 Agent Store-Link & KYC Gate Regressions (lib/agent/tools.ts)
// ============================================================================

describe("4. D1 Agent Store-Link & KYC Gate Regressions (lib/agent/tools.ts)", () => {
  it("createProduct attaches owned store_id and canonical price_USDM when the shopkeeper owns a store", async () => {
    const shopkeeperId = "11111111-1111-4111-8111-111111111111"
    const ownedStoreId = "22222222-2222-4222-8222-222222222222"

    const db = makeSupabaseDouble({
      stores: [
        {
          id: ownedStoreId,
          owner_id: shopkeeperId,
          name: "Tienda Propia",
          created_at: "2026-11-01T00:00:00Z",
        },
      ],
    })

    const tools = buildTools({
      supabase: db.client,
      userId: shopkeeperId,
      role: "shopkeeper",
      threadId: "thread-create-owned",
    })

    const res = await tools.createProduct.execute({
      title: "Café Especial Huila 500g",
      description: "Tostión media de origen",
      priceCents: 4000000, // 40,000 COP -> 10 USDM at default 4000 COP/USD
      currency: "COP",
      stock: 12,
      imageUrl: null,
      category: "Bebidas",
      brand: "Café Huila",
      settleToken: "USDM",
    })

    assert.equal(res.ok, true)
    assert.equal(db.insertedProducts.length, 1)

    const inserted = db.insertedProducts[0]
    assert.equal(inserted.shopkeeper_id, shopkeeperId)
    assert.equal(inserted.store_id, ownedStoreId)
    assert.equal(typeof inserted.price_USDM, "string")
    assert.ok(Number(inserted.price_USDM) > 0, `Expected positive canonical price_USDM, got ${inserted.price_USDM}`)
    assert.equal(inserted.price_USDM, "10")
  })

  it("createProduct refuses foreign store ownership (store.owner_id !== userId) and does NOT insert into products", async () => {
    const shopkeeperId = "11111111-1111-4111-8111-111111111111"
    const foreignOwnerId = "99999999-9999-4999-8999-999999999999"
    const foreignStoreId = "33333333-3333-4333-8333-333333333333"

    // Simulate a bypassed/misconfigured query returning a store owned by another user
    const db = makeSupabaseDouble({
      overrideStoresReturn: [
        {
          id: foreignStoreId,
          owner_id: foreignOwnerId,
          name: "Tienda Ajena",
          created_at: "2026-11-01T00:00:00Z",
        },
      ],
    })

    const tools = buildTools({
      supabase: db.client,
      userId: shopkeeperId,
      role: "shopkeeper",
      threadId: "thread-create-foreign",
    })

    const res = await tools.createProduct.execute({
      title: "Intento en Tienda Ajena",
      description: "Debe ser rechazado",
      priceCents: 2500,
      currency: "USD",
      stock: 5,
      imageUrl: null,
      category: "Tecnología",
      brand: "Test",
      settleToken: "USDM",
    })

    assert.equal(res.ok, undefined)
    assert.equal(res.error, "Solo puedes publicar productos en tu propia tienda.")
    assert.equal(db.insertedProducts.length, 0, "Foreign store ownership must block product insertion")
  })

  it("listCategories queries public_catalog (NEVER raw products) and folds Tecnología + tecnologia into 1 accented entry", async () => {
    const db = makeSupabaseDouble({
      publicCatalog: [
        { id: "p1", category: "tecnologia" },
        { id: "p2", category: "Tecnología" },
        { id: "p3", category: "TECNOLOGIA" },
        { id: "p4", category: "Bebidas" },
      ],
      products: [
        { id: "unverified-draft", category: "SecretDraftCategory" },
      ],
    })

    const tools = buildTools({
      supabase: db.client,
      userId: null,
      role: "client",
      threadId: "thread-list-categories",
      isGuest: true,
    })

    const res = await tools.listCategories.execute({ limit: 20 })

    // Must query public_catalog and NEVER raw products
    assert.ok(db.queries.some((q) => q.table === "public_catalog"))
    assert.equal(
      db.queries.some((q) => q.table === "products"),
      false,
      "listCategories must NEVER query raw products table",
    )

    // Tecnología + tecnologia + TECNOLOGIA folded into 1 entry with accented label & combined count 3
    assert.equal(res.items.length, 2)
    assert.deepEqual(res.items[0], { name: "Tecnología", count: 3 })
    assert.deepEqual(res.items[1], { name: "Bebidas y café", count: 1 })
  })

  it("listMyInventory for non-shopkeeper and guest queries public_catalog (NEVER raw products)", async () => {
    const publicRows = [
      {
        id: "pub-1",
        title: "Café de Origen",
        price_cents: 2500000,
        currency: "COP",
        stock: 10,
        category: "Bebidas",
        brand: "Huila",
        store_name: "Café Huila",
        rating: 4.8,
      },
    ]
    const rawUnverifiedProducts = [
      {
        id: "raw-unverified-1",
        title: "Producto Sin KYC",
        price_cents: 100000,
        currency: "COP",
        stock: 99,
        active: true,
      },
    ]

    for (const session of [
      { label: "authenticated client", userId: "client-1", role: "client", isGuest: false },
      { label: "guest shopper", userId: null, role: "client", isGuest: true },
    ]) {
      const db = makeSupabaseDouble({
        publicCatalog: publicRows,
        products: rawUnverifiedProducts,
      })

      const tools = buildTools({
        supabase: db.client,
        userId: session.userId,
        role: session.role,
        threadId: `thread-inventory-${session.label.replace(/\s+/g, "-")}`,
        isGuest: session.isGuest,
      })

      const res = await tools.listMyInventory.execute({ activeOnly: true, limit: 20 })

      assert.equal(res.fallbackUsed, true, `${session.label} must use public_catalog fallback`)
      assert.equal(res.items.length, 1)
      assert.equal(res.items[0].id, "pub-1")
      assert.ok(db.queries.some((q) => q.table === "public_catalog"))
      assert.equal(
        db.queries.some((q) => q.table === "products"),
        false,
        `listMyInventory for ${session.label} must NEVER query raw products`,
      )
    }
  })
})

// ============================================================================
// 5. D3 Seller Rubro "4719" Hotfix Regression (app/profile/seller/page.tsx)
// ============================================================================

describe("5. D3 Seller Rubro '4719' Hotfix Regression (domain tax codes)", () => {
  it("keeps every seller rubro code (including '4719') in the shared schema enum", () => {
    const {
      SELLER_INTERNAL_TAX_CODES,
      SELLER_RUBRO_OPTIONS,
    } = jiti("../domain/value-objects/seller-onboarding.ts")

    const rubroCodes = SELLER_RUBRO_OPTIONS.map((option) => option.code)
    const schemaCodes = [...SELLER_INTERNAL_TAX_CODES]

    assert.ok(rubroCodes.length > 0, "SELLER_RUBRO_OPTIONS must contain tax codes")
    assert.ok(rubroCodes.includes("4719"), 'SELLER_RUBRO_OPTIONS must include code "4719"')
    assert.ok(schemaCodes.includes("4719"), 'SELLER_INTERNAL_TAX_CODES must include "4719"')
    assert.deepEqual(
      [...new Set(rubroCodes)].sort(),
      [...schemaCodes].sort(),
      "seller rubro options and the onboarding enum must have exact code parity",
    )

    const sellerPagePath = join(process.cwd(), "app/profile/seller/page.tsx")
    const source = readFileSync(sellerPagePath, "utf8")
    assert.match(source, /internal_tax_code:\s*z\.enum\(SELLER_INTERNAL_TAX_CODES\)/)
  })
})
