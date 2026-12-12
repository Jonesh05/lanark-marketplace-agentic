import { describe, it, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import createJiti from "jiti"

// ============================================================================
// Shared jiti Loader & Minimal Server Stubs
// ============================================================================

const doublesDir = mkdtempSync(join(tmpdir(), "lanark-spanish-search-d9-"))
writeFileSync(join(doublesDir, "server-only.cjs"), "module.exports = {}\n")
writeFileSync(
  join(doublesDir, "supabase-server.cjs"),
  "module.exports = { createClient: async () => globalThis.__spanishSearchD9Test.client }\n",
)
after(() => rmSync(doublesDir, { recursive: true, force: true }))

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "server-only": join(doublesDir, "server-only.cjs"),
    "@/lib/supabase/server": join(doublesDir, "supabase-server.cjs"),
    "@": process.cwd(),
  },
})

const {
  foldSpanishSearchText,
  detectExactCatalogIdentifier,
  escapePostgrestLikeValue,
  buildAccentFallbackLikePattern,
  tokenizeFoldedSearchQuery,
  matchesFoldedSearchTokens,
} = jiti("../domain/value-objects/catalog-search.ts")

const { buildTools } = jiti("../lib/agent/tools.ts")
const { fetchMarketplaceData } = jiti("../components/marketplace/data.ts")
const {
  resetProductWriteGuardStateForTesting,
} = jiti("../application/catalog/product-write-guard.ts")
const {
  setDefaultPublicationAuditSinkForTesting,
} = jiti("../application/catalog/publication-completeness-audit.ts")

// ============================================================================
// TRUE Accent-SENSITIVE Postgres ILIKE Test Double
// ============================================================================

const NORMALIZED_CATALOG_COLUMNS = new Set([
  "search_text",
  "category_normalized",
  "brand_normalized",
])

/**
 * Exact JS mirror of SQL `public.lanark_search_normalize(text)` used ONLY to
 * populate generated/view columns (`search_text`, `category_normalized`,
 * `brand_normalized`) when `hasSearchText` is true.
 * NEVER applied inside Postgres `ILIKE` matching!
 */
function sqlLanarkSearchNormalize(input) {
  return String(input ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * TRUE Postgres accent-SENSITIVE `ILIKE`:
 * - Case-insensitive ONLY (`toLowerCase()` preserves Spanish diacritics:
 *   `'é' !== 'e'`, `'ñ' !== 'n'`, `'ü' !== 'u'`)
 * - `%` matches 0+ chars (`.*`), `_` matches any single char (`.`)
 * - Anchored `^...$` across the entire column value
 */
function pgAccentSensitiveIlike(value, pattern) {
  const escaped = String(pattern)
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*")
    .replace(/_/g, ".")
  return new RegExp(`^${escaped}$`, "s").test(String(value ?? "").toLowerCase())
}

function makeAccentSensitivePostgresDouble({
  catalogRows = [],
  stores = [],
  hasSearchText = true,
  missingColumnCode = "42703",
  forcedCatalogError = null,
} = {}) {
  const queries = []
  const insertedProducts = []
  const auditLogs = []

  const enrichedCatalog = catalogRows.map((row) =>
    hasSearchText
      ? {
          ...row,
          search_text:
            row.search_text ??
            sqlLanarkSearchNormalize(
              [row.title, row.description, row.category, row.brand, row.sku, row.store_name]
                .filter(Boolean)
                .join(" "),
            ),
          category_normalized:
            row.category_normalized ??
            (row.category ? sqlLanarkSearchNormalize(row.category) : null),
          brand_normalized:
            row.brand_normalized ?? (row.brand ? sqlLanarkSearchNormalize(row.brand) : null),
        }
      : { ...row },
  )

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

  function makeTableQuery(table, sourceRows) {
    const filters = []
    const orders = []
    const appliedOps = []
    let limitCount = null
    let missingColumn = null
    let expectSingle = false
    let expectMaybeSingle = false

    const checkNormalizedColumn = (col) => {
      if (
        table === "public_catalog" &&
        !hasSearchText &&
        NORMALIZED_CATALOG_COLUMNS.has(col) &&
        !missingColumn
      ) {
        missingColumn = col
      }
    }

    const builder = {
      select(columns = "*") {
        appliedOps.push({ op: "select", columns })
        return builder
      },
      eq(col, val) {
        checkNormalizedColumn(col)
        appliedOps.push({ op: "eq", col, val })
        filters.push((r) => {
          if (typeof val === "boolean") return Boolean(r[col]) === val
          return String(r[col] ?? "") === String(val ?? "")
        })
        return builder
      },
      gt(col, val) {
        appliedOps.push({ op: "gt", col, val })
        filters.push((r) => Number(r[col] ?? 0) > Number(val))
        return builder
      },
      lte(col, val) {
        appliedOps.push({ op: "lte", col, val })
        filters.push((r) => Number(r[col] ?? 0) <= Number(val))
        return builder
      },
      not(col, operator, val) {
        appliedOps.push({ op: "not", col, operator, val })
        if (operator === "is" && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined)
        }
        return builder
      },
      ilike(col, pattern) {
        checkNormalizedColumn(col)
        appliedOps.push({ op: "ilike", col, pattern })
        filters.push((r) => pgAccentSensitiveIlike(r[col], pattern))
        return builder
      },
      or(expr) {
        appliedOps.push({ op: "or", expr })
        const clauses = String(expr)
          .split(",")
          .map((rawClause) => {
            const match = rawClause.trim().match(/^([^.]+)\.(ilike|eq)\.(.+)$/i)
            if (!match) return null
            checkNormalizedColumn(match[1])
            return { col: match[1], op: match[2].toLowerCase(), val: match[3] }
          })
          .filter(Boolean)
        if (clauses.length > 0) {
          filters.push((r) =>
            clauses.some((cl) =>
              cl.op === "eq"
                ? String(r[cl.col] ?? "") === cl.val
                : pgAccentSensitiveIlike(r[cl.col], cl.val),
            ),
          )
        }
        return builder
      },
      order(col, opts = {}) {
        orders.push({
          col,
          ascending: opts.ascending !== false,
          nullsFirst: Boolean(opts.nullsFirst),
        })
        return builder
      },
      limit(n) {
        limitCount = n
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
          if (table === "public_catalog" && forcedCatalogError) {
            queries.push({ table, ops: appliedOps, error: forcedCatalogError })
            resolve({ data: null, count: null, error: forcedCatalogError })
            return
          }
          if (missingColumn) {
            const err = {
              code: missingColumnCode,
              message:
                missingColumnCode === "PGRST204"
                  ? `Could not find the '${missingColumn}' column of 'public_catalog' in the schema cache`
                  : `column public_catalog.${missingColumn} does not exist`,
            }
            queries.push({ table, ops: appliedOps, error: err })
            resolve({ data: null, count: null, error: err })
            return
          }

          let items = sourceRows.filter((row) => filters.every((fn) => fn(row)))
          const preLimitCount = items.length

          if (orders.length > 0) {
            items = [...items].sort((a, b) => {
              for (const o of orders) {
                const cmp = compareOrderValues(a[o.col], b[o.col], o.ascending, o.nullsFirst)
                if (cmp !== 0) return cmp
              }
              return 0
            })
          }

          if (typeof limitCount === "number") {
            items = items.slice(0, limitCount)
          }

          queries.push({
            table,
            ops: appliedOps,
            preLimitCount,
            returnedIds: items.map((i) => i.id ?? null),
            error: null,
          })

          if (expectMaybeSingle) {
            resolve({ data: items[0] ?? null, count: preLimitCount, error: null })
            return
          }
          if (expectSingle) {
            resolve({
              data: items[0] ?? null,
              count: preLimitCount,
              error: items[0] ? null : { code: "PGRST116", message: "No rows found" },
            })
            return
          }
          resolve({ data: items, count: preLimitCount, error: null })
        } catch (err) {
          if (reject) reject(err)
          else throw err
        }
      },
    }

    return builder
  }

  let nextInsertSeq = 1

  const client = {
    from(table) {
      if (table === "public_catalog") {
        return makeTableQuery("public_catalog", enrichedCatalog)
      }
      if (table === "stores") {
        return makeTableQuery("stores", stores)
      }
      if (table === "territory_compliance_configs") {
        return makeTableQuery("territory_compliance_configs", [
          {
            country_code: "CO",
            status: "ACTIVE",
            fiat_currency: "COP",
            settlement_token: "USDm",
            compliance_annex_version: "CO-DIAN-LEY1581-V1",
          },
        ])
      }
      if (table === "active_territory_municipalities") {
        return makeTableQuery("active_territory_municipalities", [
          {
            country_code: "CO",
            department_code: "11",
            municipality_code: "11001",
            active_stores_count: 1,
            active_products_count: enrichedCatalog.length,
          },
        ])
      }
      if (table === "products") {
        return {
          select(columns = "*") {
            return makeTableQuery("products", insertedProducts).select(columns)
          },
          insert(record) {
            const created = {
              id: `00000000-0000-4000-8000-${String(nextInsertSeq++).padStart(12, "0")}`,
              ...record,
            }
            insertedProducts.push(created)
            const response = { data: created, error: null }
            return {
              select() {
                return {
                  single: async () => response,
                  then: (resolve) => resolve({ data: [created], error: null }),
                }
              },
              then: (resolve) => resolve(response),
            }
          },
        }
      }
      if (table === "audit_log" || table === "agent_actions") {
        return {
          insert: async (payload) => {
            auditLogs.push({ table, payload })
            return { data: null, error: null }
          },
          select: () => makeTableQuery(table, []),
        }
      }
      return makeTableQuery(table, [])
    },
  }

  return { client, queries, insertedProducts, auditLogs }
}

// ============================================================================
// Rich Spanish Catalog Fixture (Original Accented Display Labels)
// ============================================================================

const UUID_CAFE_HUILA = "11111111-2222-4333-8444-555555555551"
const UUID_CAFE_QUINDIO = "11111111-2222-4333-8444-555555555552"
const UUID_CAFE_NARINO = "11111111-2222-4333-8444-555555555553"
const UUID_PORTATIL = "11111111-2222-4333-8444-555555555554"
const UUID_JAMON = "11111111-2222-4333-8444-555555555555"
const UUID_BEBE = "11111111-2222-4333-8444-555555555556"
const UUID_PINA = "11111111-2222-4333-8444-555555555557"
const UUID_NINO = "11111111-2222-4333-8444-555555555558"
const UUID_COFO_FALSE_POSITIVE = "11111111-2222-4333-8444-555555555559"
const UUID_USB_ADAPTER = "11111111-2222-4333-8444-555555555560"

const SPANISH_CATALOG = [
  {
    id: UUID_CAFE_HUILA,
    title: "Café de Origen Huila 500g",
    description: "Grano arábica tostión media cosechado en Pitalito, Huila",
    category: "Bebidas",
    brand: "Cafeína",
    store_id: "store-cafe",
    store_name: "Tostadores de Colombia",
    store_slug: "tostadores-colombia",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "CAFE-001",
    price_cents: 3200000,
    currency: "COP",
    stock: 15,
    rating: 4.9,
    created_at: "2026-12-07T12:00:00Z",
    tags: ["café", "origen"],
  },
  {
    id: UUID_CAFE_QUINDIO,
    title: "Café Especial Quindío Molido 250g",
    description: "Notas de panela y chocolate negro del Eje Cafetero",
    category: "Bebidas",
    brand: "Cafeína",
    store_id: "store-cafe",
    store_name: "Tostadores de Colombia",
    store_slug: "tostadores-colombia",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "CAFE-002",
    price_cents: 2400000,
    currency: "COP",
    stock: 20,
    rating: 4.8,
    created_at: "2026-12-06T12:00:00Z",
    tags: ["café"],
  },
  {
    id: UUID_CAFE_NARINO,
    title: "Café Orgánico de Nariño 500g",
    description: "Cultivo de altura con acidez cítrica balanceada",
    category: "Bebidas",
    brand: "Sierra Sur",
    store_id: "store-cafe",
    store_name: "Tostadores de Colombia",
    store_slug: "tostadores-colombia",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "CAFE-003",
    price_cents: 3600000,
    currency: "COP",
    stock: 8,
    rating: 4.7,
    created_at: "2026-12-05T12:00:00Z",
    tags: ["café", "orgánico"],
  },
  {
    id: UUID_PORTATIL,
    title: "Computador Portátil Pro 14",
    description: "Equipo ultradelgado de alta potencia con pantalla OLED",
    category: "Tecnología",
    brand: "AndesTech",
    store_id: "store-tech",
    store_name: "Tecno Bogotá",
    store_slug: "tecno-bogota",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "TECH-140",
    price_cents: 450000000,
    currency: "COP",
    stock: 5,
    rating: 4.9,
    created_at: "2026-12-07T10:00:00Z",
    tags: ["tecnología", "portátil"],
  },
  {
    id: UUID_JAMON,
    title: "Jamón Serrano Artesanal 200g",
    description: "Curación tradicional de 14 meses en tajadas finas",
    category: "Charcutería",
    brand: "La Dehesa",
    store_id: "store-deli",
    store_name: "Deli Gourmet",
    store_slug: "deli-gourmet",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "DELI-200",
    price_cents: 4200000,
    currency: "COP",
    stock: 12,
    rating: 4.6,
    created_at: "2026-12-04T10:00:00Z",
    tags: ["jamón"],
  },
  {
    id: UUID_BEBE,
    title: "Pañales para Bebé Etapa 2",
    description: "Absorción hipoalergénica con algodón suave",
    category: "Cuidado Infantil",
    brand: "Ternura",
    store_id: "store-deli",
    store_name: "Deli Gourmet",
    store_slug: "deli-gourmet",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "BEBE-02",
    price_cents: 5500000,
    currency: "COP",
    stock: 30,
    rating: 4.8,
    created_at: "2026-12-03T10:00:00Z",
    tags: ["bebé", "pañales"],
  },
  {
    id: UUID_PINA,
    title: "Piña Oro Miel Fresca",
    description: "Fruta dulce seleccionada de Santander",
    category: "Frutas y Verduras",
    brand: "Campo Vivo",
    store_id: "store-agro",
    store_name: "Plaza Fresca",
    store_slug: "plaza-fresca",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "FRUT-011",
    price_cents: 950000,
    currency: "COP",
    stock: 40,
    rating: 4.7,
    created_at: "2026-12-02T10:00:00Z",
    tags: ["piña", "fruta"],
  },
  {
    id: UUID_NINO,
    title: "Camiseta Niño Algodón Orgánico",
    description: "Prenda cómoda talla 6 en algodón peruano",
    category: "Moda Infantil",
    brand: "Pequeños Pasos",
    store_id: "store-moda",
    store_name: "Moda Local",
    store_slug: "moda-local",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "MODA-006",
    price_cents: 3900000,
    currency: "COP",
    stock: 18,
    rating: 4.5,
    created_at: "2026-12-01T10:00:00Z",
    tags: ["niño", "camiseta"],
  },
  {
    id: UUID_COFO_FALSE_POSITIVE,
    title: "Cofo Especial de Huila",
    description: "Canasto tejido artesanal de mimbre",
    category: "Artesanías",
    brand: "Tejedores",
    store_id: "store-agro",
    store_name: "Plaza Fresca",
    store_slug: "plaza-fresca",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "ART-099",
    price_cents: 6500000,
    currency: "COP",
    stock: 9,
    rating: 4.4,
    created_at: "2026-12-01T08:00:00Z",
    tags: ["cofo"],
  },
  {
    id: UUID_USB_ADAPTER,
    title: "Cargador Rápido USB-C 65W",
    description: "Cargador GaN multipuerto compatible con ACT-II y laptops",
    category: "Tecnología",
    brand: "AndesTech",
    store_id: "store-tech",
    store_name: "Tecno Bogotá",
    store_slug: "tecno-bogota",
    store_country: "CO",
    store_city: "Bogotá",
    sku: "PWR-65W",
    price_cents: 12000000,
    currency: "COP",
    stock: 10,
    rating: 4.6,
    created_at: "2026-12-01T07:00:00Z",
    tags: ["usb-c", "cargador"],
  },
]

const VERIFIED_STORES = [
  {
    id: "store-cafe",
    owner_id: "owner-1",
    name: "Tostadores de Colombia",
    slug: "tostadores-colombia",
    country: "CO",
    country_code: "CO",
    city: "Bogotá",
    department_code: "11",
    municipality_code: "11001",
    kyc_status: "verified",
    active: true,
    logo_url: null,
  },
  {
    id: "store-tech",
    owner_id: "owner-2",
    name: "Tecno Bogotá",
    slug: "tecno-bogota",
    country: "CO",
    country_code: "CO",
    city: "Bogotá",
    department_code: "11",
    municipality_code: "11001",
    kyc_status: "verified",
    active: true,
    logo_url: null,
  },
]

// ============================================================================
// 1. Domain Unit Tests (domain/value-objects/catalog-search.ts)
// ============================================================================

describe("D9 Domain — catalog-search value objects", () => {
  it("foldSpanishSearchText folds all Spanish diacritics, ñ/Ñ -> n, strips control chars, collapses whitespace, and leaves input untouched", () => {
    const original = "  \u0000Café\u0007 de\t\nOrígen  Piña  PIÑA  Niño  áéíóúüÁÉÍÓÚÜ  "
    const copy = `${original}`
    const folded = foldSpanishSearchText(original)

    assert.equal(folded, "cafe de origen pina pina nino aeiouuaeiouu")
    assert.equal(original, copy)

    assert.equal(foldSpanishSearchText("piña"), "pina")
    assert.equal(foldSpanishSearchText("PIÑA"), "pina")
    assert.equal(foldSpanishSearchText("niño"), "nino")
    assert.equal(foldSpanishSearchText("NIÑO"), "nino")
    assert.equal(foldSpanishSearchText("Tecnología Portátil Jamón Bebé"), "tecnologia portatil jamon bebe")
    assert.equal(foldSpanishSearchText("\u0000\u0007\t\n\r"), "")
  })

  it("detectExactCatalogIdentifier distinguishes UUIDs, merchant SKUs, and plain Spanish words", () => {
    assert.deepEqual(
      detectExactCatalogIdentifier("11111111-2222-4333-8444-555555555551"),
      { kind: "uuid", value: "11111111-2222-4333-8444-555555555551" },
    )
    assert.deepEqual(
      detectExactCatalogIdentifier("  A1B2C3D4-E5F6-4789-ABCD-EF0123456789  "),
      { kind: "uuid", value: "a1b2c3d4-e5f6-4789-abcd-ef0123456789" },
    )

    for (const sku of ["CAFE-001", "SKU_123", "ACT-II", "7702001234"]) {
      assert.deepEqual(detectExactCatalogIdentifier(sku), { kind: "sku", value: sku })
    }

    for (const word of ["café", "cafe", "piña", "tecnología", "agua", "", "   ", null, undefined, "cafe huila", "123"]) {
      assert.equal(detectExactCatalogIdentifier(word), null, `expected null for ${JSON.stringify(word)}`)
    }
  })

  it("buildAccentFallbackLikePattern builds Spanish diacritic wildcard patterns with all-wildcard guard and PostgREST sanitization", () => {
    assert.equal(buildAccentFallbackLikePattern("cafe"), "c_f_")
    assert.equal(buildAccentFallbackLikePattern("pina"), "p___")
    assert.equal(buildAccentFallbackLikePattern("tecnologia"), "t_c__l_g__")
    // All-wildcard guard: "una" -> every char is in [aeioun], so keep literal "una"
    assert.equal(buildAccentFallbackLikePattern("una"), "una")
    // PostgREST filter-breaking punctuation is stripped cleanly
    assert.equal(escapePostgrestLikeValue('café,()*%\\."'), "café")
    assert.equal(buildAccentFallbackLikePattern('café,()*%\\."'), "c_f_")
  })

  it("tokenizeFoldedSearchQuery and matchesFoldedSearchTokens match non-contiguous multi-token Spanish queries", () => {
    const tokens = tokenizeFoldedSearchQuery("  café   HUILA café! ")
    assert.deepEqual(tokens, ["cafe", "huila"])

    assert.equal(
      matchesFoldedSearchTokens(["Café de Origen Huila 500g", null, undefined], tokens),
      true,
    )
    assert.equal(
      matchesFoldedSearchTokens(["Cofo Especial de Huila", "Artesanías"], tokens),
      false,
    )
    assert.equal(matchesFoldedSearchTokens(["Cualquier cosa"], []), true)
  })
})

// ============================================================================
// 2. Agent searchProducts — TRUE Accent-SENSITIVE Postgres ILIKE Double
// ============================================================================

describe("D9 Agent searchProducts — Post-migration (search_text / *_normalized)", () => {
  it("matches Spanish accent pairs and ñ/n pairs while preserving original accented display titles", async () => {
    const pairs = [
      { queries: ["café", "cafe"], expectedId: UUID_CAFE_HUILA, expectedTitle: "Café de Origen Huila 500g" },
      { queries: ["tecnología", "tecnologia"], expectedId: UUID_PORTATIL, expectedTitle: "Computador Portátil Pro 14" },
      { queries: ["portátil", "portatil"], expectedId: UUID_PORTATIL, expectedTitle: "Computador Portátil Pro 14" },
      { queries: ["jamón", "jamon"], expectedId: UUID_JAMON, expectedTitle: "Jamón Serrano Artesanal 200g" },
      { queries: ["bebé", "bebe"], expectedId: UUID_BEBE, expectedTitle: "Pañales para Bebé Etapa 2" },
      { queries: ["piña", "pina"], expectedId: UUID_PINA, expectedTitle: "Piña Oro Miel Fresca" },
      { queries: ["niño", "nino"], expectedId: UUID_NINO, expectedTitle: "Camiseta Niño Algodón Orgánico" },
    ]

    for (const pair of pairs) {
      for (const q of pair.queries) {
        const db = makeAccentSensitivePostgresDouble({
          catalogRows: SPANISH_CATALOG,
          hasSearchText: true,
        })
        const tools = buildTools({
          supabase: db.client,
          userId: null,
          role: "client",
          threadId: `thread-d9-${q}`,
          isGuest: true,
        })
        const res = await tools.searchProducts.execute({
          query: q,
          maxPrice: null,
          category: null,
          brand: null,
          limit: 8,
        })
        assert.equal(res.ok, true, `query=${q}`)
        const found = res.items.find((item) => item.id === pair.expectedId)
        assert.ok(found, `expected ${pair.expectedId} for query=${q}`)
        assert.equal(found.title, pair.expectedTitle)
      }
    }
  })

  it("supports accent-insensitive category and brand filters and strips ASCII control chars cleanly", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      hasSearchText: true,
    })
    const tools = buildTools({
      supabase: db.client,
      userId: null,
      role: "client",
      threadId: "thread-d9-filters",
      isGuest: true,
    })

    const byCat = await tools.searchProducts.execute({
      query: null,
      maxPrice: null,
      category: "tecnologia",
      brand: null,
      limit: 8,
    })
    assert.equal(byCat.ok, true)
    assert.equal(byCat.items.some((i) => i.id === UUID_PORTATIL && i.category === "Tecnología"), true)
    assert.equal(byCat.items.every((i) => i.category === "Tecnología"), true)

    const byBrand = await tools.searchProducts.execute({
      query: null,
      maxPrice: null,
      category: null,
      brand: "cafeina",
      limit: 8,
    })
    assert.equal(byBrand.ok, true)
    assert.equal(byBrand.items.length, 2)
    assert.equal(byBrand.items.every((i) => i.brand === "Cafeína"), true)

    const withControlChars = await tools.searchProducts.execute({
      query: "caf\u0007é\u0000",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(withControlChars.ok, true)
    assert.equal(
      withControlChars.items.some((i) => i.id === UUID_CAFE_HUILA && i.title === "Café de Origen Huila 500g"),
      true,
    )
  })

  it("supports exact UUID lookup, exact case-insensitive SKU lookup, and SKU-like token fallback to free-text", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      hasSearchText: true,
    })
    const tools = buildTools({
      supabase: db.client,
      userId: null,
      role: "client",
      threadId: "thread-d9-ids",
      isGuest: true,
    })

    const byUuid = await tools.searchProducts.execute({
      query: UUID_CAFE_HUILA.toUpperCase(),
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(byUuid.ok, true)
    assert.equal(byUuid.matchMode, "exact_uuid")
    assert.equal(byUuid.items.length, 1)
    assert.equal(byUuid.items[0].id, UUID_CAFE_HUILA)
    assert.equal(byUuid.items[0].title, "Café de Origen Huila 500g")

    const bySku = await tools.searchProducts.execute({
      query: "cafe-001",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(bySku.ok, true)
    assert.equal(bySku.matchMode, "exact_sku")
    assert.equal(bySku.items.length, 1)
    assert.equal(bySku.items[0].id, UUID_CAFE_HUILA)
    assert.equal(bySku.items[0].sku, "CAFE-001")

    // SKU-like token ("USB-C") has no exact SKU match, so it falls back to free-text search
    const skuLikeFallback = await tools.searchProducts.execute({
      query: "USB-C",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(skuLikeFallback.ok, true)
    assert.equal(skuLikeFallback.matchMode, undefined)
    assert.equal(skuLikeFallback.items.length, 1)
    assert.equal(skuLikeFallback.items[0].id, UUID_USB_ADAPTER)
  })

  it("handles zero, one, and many matches with truthful pre-pagination totalMatches, stable disjoint pages, and paginationSummary", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      hasSearchText: true,
    })
    const tools = buildTools({
      supabase: db.client,
      userId: null,
      role: "client",
      threadId: "thread-d9-pagination",
      isGuest: true,
    })

    // Zero matches
    const zero = await tools.searchProducts.execute({
      query: "televisor cuántico",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(zero.ok, true)
    assert.equal(zero.noMatch, true)
    assert.equal(zero.items.length, 0)
    assert.equal(zero.returned, 0)
    assert.equal(zero.totalMatches, 0)
    assert.equal(zero.hasMore, false)
    assert.equal(zero.scope, "purchasable")

    // Single match
    const one = await tools.searchProducts.execute({
      query: "piña",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })
    assert.equal(one.ok, true)
    assert.equal(one.returned, 1)
    assert.equal(one.totalMatches, 1)
    assert.equal(one.hasMore, false)
    assert.equal(one.scope, "purchasable")
    assert.equal(one.paginationSummary, undefined)

    // Many matches (3 café products) paginated with limit: 1 across offset 0, 1, 2
    const page0 = await tools.searchProducts.execute({
      query: "cafe",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 1,
      offset: 0,
    })
    const page1 = await tools.searchProducts.execute({
      query: "cafe",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 1,
      offset: 1,
    })
    const page2 = await tools.searchProducts.execute({
      query: "cafe",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 1,
      offset: 2,
    })

    assert.equal(page0.totalMatches, 3)
    assert.equal(page0.returned, 1)
    assert.equal(page0.hasMore, true)
    assert.equal(page0.scope, "purchasable")
    assert.match(page0.paginationSummary ?? "", /^Mostrando 1 de 3/)

    assert.equal(page1.totalMatches, 3)
    assert.equal(page1.returned, 1)
    assert.equal(page1.hasMore, true)
    assert.equal(page1.scope, "purchasable")
    assert.match(page1.paginationSummary ?? "", /^Mostrando 1 de 3/)

    assert.equal(page2.totalMatches, 3)
    assert.equal(page2.returned, 1)
    assert.equal(page2.hasMore, false)
    assert.equal(page2.scope, "purchasable")
    assert.equal(page2.paginationSummary, undefined)

    const seenIds = [page0.items[0].id, page1.items[0].id, page2.items[0].id]
    assert.equal(new Set(seenIds).size, 3)
    assert.deepEqual(
      [...seenIds].sort(),
      [UUID_CAFE_HUILA, UUID_CAFE_QUINDIO, UUID_CAFE_NARINO].sort(),
    )
  })

  it("fails closed in 1 query on non-schema error (42501) without retrying fallback", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      hasSearchText: true,
      forcedCatalogError: {
        code: "42501",
        message: "permission denied for view public_catalog",
      },
    })
    const tools = buildTools({
      supabase: db.client,
      userId: null,
      role: "client",
      threadId: "thread-d9-42501",
      isGuest: true,
    })

    const res = await tools.searchProducts.execute({
      query: "café",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })

    assert.equal(res.ok, false)
    assert.equal(res.error, "catalog_read_failed")
    assert.deepEqual(res.items, [])
    assert.equal(db.queries.length, 1)
  })
})

describe("D9 Agent searchProducts — Pre-migration (42703 / PGRST204 fallback against accent-SENSITIVE ILIKE)", () => {
  for (const missingColumnCode of ["42703", "PGRST204"]) {
    it(`resolves café/cafe, piña/pina, tecnología/tecnologia on ${missingColumnCode} and excludes wildcard false positives like 'Cofo Especial'`, async () => {
      // Sanity check: prove our Postgres double really is accent-SENSITIVE!
      assert.equal(pgAccentSensitiveIlike("Café de Origen Huila 500g", "%cafe%"), false)
      assert.equal(pgAccentSensitiveIlike("Piña Oro Miel Fresca", "%pina%"), false)
      assert.equal(pgAccentSensitiveIlike("Cofo Especial de Huila", "%c_f_%"), true)

      const cases = [
        { q: "café", expectedId: UUID_CAFE_HUILA, expectedTitle: "Café de Origen Huila 500g" },
        { q: "cafe", expectedId: UUID_CAFE_HUILA, expectedTitle: "Café de Origen Huila 500g" },
        { q: "piña", expectedId: UUID_PINA, expectedTitle: "Piña Oro Miel Fresca" },
        { q: "pina", expectedId: UUID_PINA, expectedTitle: "Piña Oro Miel Fresca" },
        { q: "tecnología", expectedId: UUID_PORTATIL, expectedTitle: "Computador Portátil Pro 14" },
        { q: "tecnologia", expectedId: UUID_PORTATIL, expectedTitle: "Computador Portátil Pro 14" },
      ]

      for (const tc of cases) {
        const db = makeAccentSensitivePostgresDouble({
          catalogRows: SPANISH_CATALOG,
          hasSearchText: false,
          missingColumnCode,
        })
        const tools = buildTools({
          supabase: db.client,
          userId: null,
          role: "client",
          threadId: `thread-pre-${missingColumnCode}-${tc.q}`,
          isGuest: true,
        })

        const res = await tools.searchProducts.execute({
          query: tc.q,
          maxPrice: null,
          category: null,
          brand: null,
          limit: 8,
        })

        assert.equal(res.ok, true, `code=${missingColumnCode} query=${tc.q}`)
        assert.equal(db.queries.length, 2, `expected primary + fallback query for ${tc.q}`)
        assert.equal(db.queries[0].error.code, missingColumnCode)
        assert.equal(db.queries[1].error, null)

        const hit = res.items.find((i) => i.id === tc.expectedId)
        assert.ok(hit, `expected ${tc.expectedId} in pre-migration fallback for ${tc.q}`)
        assert.equal(hit.title, tc.expectedTitle)

        if (tc.q === "cafe" || tc.q === "café") {
          // Verify Postgres wildcard query DID return Cofo Especial as a candidate...
          assert.equal(
            db.queries[1].returnedIds.includes(UUID_COFO_FALSE_POSITIVE),
            true,
            "wildcard ILIKE candidate query should include Cofo Especial before precision filtering",
          )
          // ...and precision post-filtering excluded it from final results!
          assert.equal(
            res.items.some((i) => i.id === UUID_COFO_FALSE_POSITIVE),
            false,
            "precision post-filtering must exclude 'Cofo Especial'",
          )
        }
      }
    })
  }
})

// ============================================================================
// 3. Marketplace fetchMarketplaceData (components/marketplace/data.ts)
// ============================================================================

describe("D9 Marketplace fetchMarketplaceData — Post-migration & Pre-migration", () => {
  it("finds 'Café de Origen Huila 500g' for multi-token 'cafe huila' in post-migration mode and excludes false positives", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      stores: VERIFIED_STORES,
      hasSearchText: true,
    })
    globalThis.__spanishSearchD9Test = { client: db.client }

    const data = await fetchMarketplaceData({ q: "cafe huila" })

    assert.equal(data.catalogError, false)
    assert.equal(data.items.length, 1)
    assert.equal(data.items[0].id, UUID_CAFE_HUILA)
    assert.equal(data.items[0].title, "Café de Origen Huila 500g")
    assert.equal(data.items.some((i) => i.id === UUID_COFO_FALSE_POSITIVE), false)
  })

  it("finds 'Café de Origen Huila 500g' for multi-token 'cafe huila' in pre-migration (42703) mode while excluding 'Cofo Especial de Huila'", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      stores: VERIFIED_STORES,
      hasSearchText: false,
      missingColumnCode: "42703",
    })
    globalThis.__spanishSearchD9Test = { client: db.client }

    const data = await fetchMarketplaceData({ q: "cafe huila" })

    assert.equal(data.catalogError, false)
    assert.equal(data.items.length, 1)
    assert.equal(data.items[0].id, UUID_CAFE_HUILA)
    assert.equal(data.items[0].title, "Café de Origen Huila 500g")
    assert.equal(data.total, 1)

    // Confirm the fallback query ran after 42703 and fetched Cofo Especial de Huila as a raw wildcard candidate
    const catalogQueries = db.queries.filter((q) => q.table === "public_catalog")
    const failedPrimary = catalogQueries.find((q) => q.error?.code === "42703")
    const fallbackQuery = catalogQueries.find((q) =>
      q.ops.some((op) => op.op === "or" && op.expr.includes("%c_f_%")),
    )
    assert.ok(failedPrimary, "expected primary search_text query to hit 42703")
    assert.ok(fallbackQuery, "expected wildcard fallback query to execute")
    assert.equal(fallbackQuery.returnedIds.includes(UUID_COFO_FALSE_POSITIVE), true)
    assert.equal(data.items.some((i) => i.id === UUID_COFO_FALSE_POSITIVE), false)
  })

  it("queries public_catalog cleanly for exact UUID and exact SKU lookups preserving accented titles", async () => {
    const db = makeAccentSensitivePostgresDouble({
      catalogRows: SPANISH_CATALOG,
      stores: VERIFIED_STORES,
      hasSearchText: true,
    })
    globalThis.__spanishSearchD9Test = { client: db.client }

    const byUuid = await fetchMarketplaceData({ q: UUID_CAFE_HUILA.toUpperCase() })
    assert.equal(byUuid.catalogError, false)
    assert.equal(byUuid.items.length, 1)
    assert.equal(byUuid.items[0].id, UUID_CAFE_HUILA)
    assert.equal(byUuid.items[0].title, "Café de Origen Huila 500g")

    const bySku = await fetchMarketplaceData({ q: "CAFE-001" })
    assert.equal(bySku.catalogError, false)
    assert.equal(bySku.items.length, 1)
    assert.equal(bySku.items[0].id, UUID_CAFE_HUILA)
    assert.equal(bySku.items[0].title, "Café de Origen Huila 500g")
  })
})

// ============================================================================
// 4. D5 Agent Single-Turn Sequential Retry Guard (lib/agent/tools.ts)
// ============================================================================

describe("D5 Agent createProduct — Single-Turn Sequential Retry Guard", () => {
  beforeEach(() => {
    resetProductWriteGuardStateForTesting()
    setDefaultPublicationAuditSinkForTesting({ record() {} })
  })

  const baseProductInput = {
    title: "Café de Origen Huila",
    description: "Tostión media en grano",
    priceCents: 3200000,
    currency: "COP",
    stock: 10,
    imageUrl: null,
    category: "Bebidas",
    brand: "Cafeína",
    settleToken: "USDM",
  }

  it("executes ONLY 1 DB insert when called twice sequentially on the same tools instance with identical payload and NO idempotencyKey", async () => {
    const db = makeAccentSensitivePostgresDouble()
    const tools = buildTools({
      supabase: db.client,
      userId: "shopkeeper-d5-1",
      role: "shopkeeper",
      threadId: "thread-d5-retry",
      isGuest: false,
    })

    const first = await tools.createProduct.execute({ ...baseProductInput })
    const second = await tools.createProduct.execute({ ...baseProductInput })

    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(second.idempotent, true)
    assert.deepEqual(second.product, first.product)
    assert.equal(db.insertedProducts.length, 1)
  })

  it("executes 2 DB inserts for same title with DIFFERENT priceCents or DIFFERENT variant (never treats title as unique)", async () => {
    // Different priceCents
    const dbPrice = makeAccentSensitivePostgresDouble()
    const toolsPrice = buildTools({
      supabase: dbPrice.client,
      userId: "shopkeeper-d5-2",
      role: "shopkeeper",
      threadId: "thread-d5-price",
      isGuest: false,
    })

    const p1 = await toolsPrice.createProduct.execute({ ...baseProductInput, priceCents: 2500000 })
    const p2 = await toolsPrice.createProduct.execute({ ...baseProductInput, priceCents: 3800000 })

    assert.equal(p1.ok, true)
    assert.equal(p2.ok, true)
    assert.notEqual(p2.idempotent, true)
    assert.notEqual(p1.product.id, p2.product.id)
    assert.equal(dbPrice.insertedProducts.length, 2)

    // Different variant
    const dbVariant = makeAccentSensitivePostgresDouble()
    const toolsVariant = buildTools({
      supabase: dbVariant.client,
      userId: "shopkeeper-d5-3",
      role: "shopkeeper",
      threadId: "thread-d5-variant",
      isGuest: false,
    })

    const v1 = await toolsVariant.createProduct.execute({ ...baseProductInput, variant: "250g" })
    const v2 = await toolsVariant.createProduct.execute({ ...baseProductInput, variant: "500g" })

    assert.equal(v1.ok, true)
    assert.equal(v2.ok, true)
    assert.notEqual(v2.idempotent, true)
    assert.notEqual(v1.product.id, v2.product.id)
    assert.equal(dbVariant.insertedProducts.length, 2)
  })
})

// ============================================================================
// 5. SQL Migration Integrity (sql/2026_12_07_spanish_search_unaccent.sql)
// ============================================================================

describe("D9 SQL Migration Integrity — 2026_12_07_spanish_search_unaccent.sql", () => {
  const sqlPath = join(process.cwd(), "sql", "2026_12_07_spanish_search_unaccent.sql")
  const rawSql = readFileSync(sqlPath, "utf8")
  const sqlWithoutComments = rawSql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "")

  it("defines IMMUTABLE lanark_search_normalize folding Spanish diacritics and ñ/Ñ -> n", () => {
    assert.match(
      sqlWithoutComments,
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.lanark_search_normalize\s*\(\s*input\s+text\s*\)/i,
    )
    assert.match(sqlWithoutComments, /\bIMMUTABLE\b/i)

    const translateMatch = sqlWithoutComments.match(
      /translate\s*\(\s*COALESCE\s*\(\s*input\s*,\s*''\s*\)\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/i,
    )
    assert.ok(translateMatch, "expected translate(COALESCE(input, ''), from, to) mapping")
    const [, fromChars, toChars] = translateMatch
    assert.equal(fromChars.length, toChars.length, "translate() from/to character maps must have equal length")

    const mapChar = (ch) => {
      const idx = fromChars.indexOf(ch)
      assert.notEqual(idx, -1, `expected '${ch}' in translate() source map`)
      return toChars[idx]
    }
    assert.equal(mapChar("ñ"), "n")
    assert.equal(mapChar("Ñ"), "n")
    assert.equal(mapChar("á"), "a")
    assert.equal(mapChar("é"), "e")
    assert.equal(mapChar("í"), "i")
    assert.equal(mapChar("ó"), "o")
    assert.equal(mapChar("ú"), "u")
    assert.equal(mapChar("ü"), "u")
    assert.equal(mapChar("É"), "e")
  })

  it("adds generated search_text column and updates public_catalog view with security_invoker and KYC/territory gates", () => {
    assert.match(
      sqlWithoutComments,
      /ADD\s+COLUMN\s+search_text\s+text\s+GENERATED\s+ALWAYS\s+AS\s*\(/i,
    )
    assert.match(
      sqlWithoutComments,
      /CREATE\s+OR\s+REPLACE\s+VIEW\s+public\.public_catalog\s+WITH\s*\(\s*security_invoker\s*=\s*true\s*\)\s+AS/i,
    )
    assert.match(sqlWithoutComments, /s\.kyc_status\s*=\s*'verified'/i)
    assert.match(
      sqlWithoutComments,
      /COALESCE\s*\(\s*tc\.status\s*,\s*'BLOCKED_COMPLIANCE'\s*\)\s*=\s*'ACTIVE'/i,
    )
  })

  it("contains zero UPDATE, DELETE, TRUNCATE, or DROP VIEW statements", () => {
    assert.doesNotMatch(sqlWithoutComments, /\bUPDATE\b/i)
    assert.doesNotMatch(sqlWithoutComments, /\bDELETE\b/i)
    assert.doesNotMatch(sqlWithoutComments, /\bTRUNCATE\b/i)
    assert.doesNotMatch(sqlWithoutComments, /\bDROP\s+VIEW\b/i)
  })
})
