/**
 * Territory Coverage Engine — Unit & Contract Tests
 * Run: node --test test/territory-engine.test.mjs
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const territory = jiti("../infrastructure/adapters/territory/supabase-territory.adapter.ts")
const {
  SupabaseTerritoryAdapter,
  buildTerritoryCoverageSnapshot,
  defaultCountryConfig,
  evaluateTerritoryCheckout,
  normalizeCountryCode,
} = territory
const { buildCspHeader } = await import("../lib/security/http-hardening.mjs")

const repoRoot = process.cwd()

/**
 * Minimal mock Supabase client builder for testing SupabaseTerritoryAdapter
 * without live credentials or network calls.
 */
function createMockSupabase(tableHandlers) {
  return {
    from(table) {
      const filters = []
      let selectedColumns = "*"

      const execute = async (single) => {
        const handler = tableHandlers[table]
        if (!handler) {
          return { data: single ? null : [], error: null }
        }
        return handler({ selectedColumns, filters, single })
      }

      const builder = {
        select(columns) {
          selectedColumns = columns
          return builder
        },
        eq(column, value) {
          filters.push({ op: "eq", column, value })
          return builder
        },
        gt(column, value) {
          filters.push({ op: "gt", column, value })
          return builder
        },
        maybeSingle() {
          return execute(true)
        },
        then(onfulfilled, onrejected) {
          return execute(false).then(onfulfilled, onrejected)
        },
      }
      return builder
    },
  }
}

describe("Territory Engine: country normalization and compliance gating", () => {
  it("normalizes CO as ACTIVE and non-CO countries (US, MX, PE, CN) as BLOCKED_COMPLIANCE", () => {
    assert.equal(normalizeCountryCode(" co "), "CO")
    assert.equal(normalizeCountryCode("invalid-country"), "UNKNOWN")

    const co = defaultCountryConfig("co")
    assert.equal(co.countryCode, "CO")
    assert.equal(co.status, "ACTIVE")
    assert.equal(co.fiatCurrency, "COP")
    assert.equal(co.settlementToken, "USDm")

    for (const code of ["US", "MX", "PE", "CN"]) {
      const config = defaultCountryConfig(code)
      assert.equal(config.countryCode, code)
      assert.equal(config.status, "BLOCKED_COMPLIANCE", `${code} must be BLOCKED_COMPLIANCE`)
    }
  })

  it("blocks checkout for non-CO countries via evaluateTerritoryCheckout", () => {
    for (const code of ["US", "MX", "PE", "CN"]) {
      const decision = evaluateTerritoryCheckout({
        countryCode: code,
        municipalityCode: null,
        activeMunicipalities: [],
      })
      assert.equal(decision.allowed, false)
      assert.equal(decision.reason, "country_blocked_compliance")
      assert.match(decision.message, /Colombia \(CO\)/i)
    }
  })

  it("allows checkout in active Colombian municipalities and returns Próximamente en tu zona for inactive ones", async () => {
    const snapshot = await buildTerritoryCoverageSnapshot({
      country: defaultCountryConfig("CO"),
      rows: [
        {
          country_code: "CO",
          department_code: "05",
          municipality_code: "05001", // Medellín
          active_stores_count: 2,
          active_products_count: 7,
        },
        {
          country_code: "CO",
          department_code: "11",
          municipality_code: "11001", // Bogotá, D.C.
          active_stores_count: 1,
          active_products_count: 4,
        },
      ],
    })

    const medellin = evaluateTerritoryCheckout({
      countryCode: "CO",
      municipalityCode: "05001",
      activeMunicipalities: snapshot.activeMunicipalities,
      countryConfig: snapshot.country,
    })
    assert.equal(medellin.allowed, true)
    assert.equal(medellin.reason, "ok")

    // Leticia (91001) has 0 active verified stores
    const leticia = evaluateTerritoryCheckout({
      countryCode: "CO",
      municipalityCode: "91001",
      activeMunicipalities: snapshot.activeMunicipalities,
      countryConfig: snapshot.country,
    })
    assert.equal(leticia.allowed, false)
    assert.equal(leticia.reason, "municipality_coming_soon")
    assert.equal(
      leticia.message,
      "Próximamente en tu zona. Aún no hay comercios verificados activos en este municipio.",
    )
  })
})

describe("Territory Engine: progressive coverage snapshot & adapter fallbacks", () => {
  it("only highlights municipalities with active stores AND active products", async () => {
    const snapshot = await buildTerritoryCoverageSnapshot({
      country: defaultCountryConfig("CO"),
      rows: [
        {
          country_code: "CO",
          department_code: "05",
          municipality_code: "05001", // Medellín — active
          active_stores_count: 3,
          active_products_count: 12,
        },
        {
          country_code: "CO",
          department_code: "76",
          municipality_code: "76001", // Cali — 0 products (must be excluded)
          active_stores_count: 2,
          active_products_count: 0,
        },
        {
          country_code: "CO",
          department_code: "08",
          municipality_code: "08001", // Barranquilla — 0 stores (must be excluded)
          active_stores_count: 0,
          active_products_count: 5,
        },
        {
          country_code: "MX",
          department_code: "09",
          municipality_code: "09001", // Wrong country (must be excluded)
          active_stores_count: 1,
          active_products_count: 3,
        },
      ],
    })

    assert.equal(snapshot.country.countryCode, "CO")
    assert.deepEqual(snapshot.activeDepartments, ["05"])
    assert.equal(snapshot.activeMunicipalities.length, 1)
    assert.equal(snapshot.activeMunicipalities[0].municipalityCode, "05001")
    assert.equal(snapshot.activeMunicipalities[0].municipalityName, "Medellín")
    assert.equal(snapshot.activeMunicipalities[0].departmentName, "Antioquia")
    assert.equal(snapshot.totalActiveStores, 3)
    assert.equal(snapshot.totalActiveProducts, 12)
  })

  it("gracefully falls back to verified active stores + in-stock products if active_territory_municipalities view is not migrated", async () => {
    const mockClient = createMockSupabase({
      territory_compliance_configs: async () => ({
        data: null,
        error: { code: "42P01", message: 'relation "territory_compliance_configs" does not exist' },
      }),
      active_territory_municipalities: async () => ({
        data: null,
        error: {
          code: "PGRST205",
          message: "Could not find the table 'public.active_territory_municipalities' in the schema cache",
        },
      }),
      stores: async () => ({
        data: [
          {
            id: "store-medellin",
            country: "CO",
            country_code: "CO",
            city: "Medellín",
            department_code: "05",
            municipality_code: "05001",
            kyc_status: "verified",
          },
          {
            id: "store-unverified",
            country: "CO",
            country_code: "CO",
            city: "Cali",
            department_code: "76",
            municipality_code: "76001",
            kyc_status: "pending",
          },
          {
            id: "store-no-stock",
            country: "CO",
            country_code: "CO",
            city: "Bogotá",
            department_code: "11",
            municipality_code: "11001",
            kyc_status: "verified",
          },
        ],
        error: null,
      }),
      products: async () => ({
        data: [
          { id: "p-1", store_id: "store-medellin", stock: 5 },
          { id: "p-2", store_id: "store-medellin", stock: 2 },
          { id: "p-3", store_id: "store-unverified", stock: 10 },
        ],
        error: null,
      }),
    })

    const adapter = new SupabaseTerritoryAdapter(mockClient)
    const coverage = await adapter.getActiveCoverage("CO")

    assert.equal(coverage.country.status, "ACTIVE")
    assert.deepEqual(coverage.activeDepartments, ["05"])
    assert.equal(coverage.activeMunicipalities.length, 1)
    assert.equal(coverage.activeMunicipalities[0].municipalityCode, "05001")
    assert.equal(coverage.activeMunicipalities[0].activeStoresCount, 1)
    assert.equal(coverage.activeMunicipalities[0].activeProductsCount, 2)

    const okDecision = await adapter.canCheckoutInTerritory({
      countryCode: "CO",
      municipalityCode: "05001",
    })
    assert.equal(okDecision.allowed, true)

    const comingSoon = await adapter.canCheckoutInTerritory({
      countryCode: "CO",
      municipalityCode: "76001",
    })
    assert.equal(comingSoon.allowed, false)
    assert.equal(comingSoon.reason, "municipality_coming_soon")
  })

  it("honors explicit ACTIVE configuration in territory_compliance_configs while blocking unlisted countries", async () => {
    const mockClient = createMockSupabase({
      territory_compliance_configs: async ({ filters }) => {
        const countryFilter = filters.find((f) => f.column === "country_code")?.value
        if (countryFilter === "MX") {
          return {
            data: {
              country_code: "MX",
              status: "ACTIVE",
              fiat_currency: "MXN",
              settlement_token: "USDm",
              compliance_annex_version: "MX-SAT-V1",
            },
            error: null,
          }
        }
        return { data: null, error: null }
      },
    })

    const adapter = new SupabaseTerritoryAdapter(mockClient)
    const mx = await adapter.getCountryConfig("mx")
    assert.equal(mx.status, "ACTIVE")
    assert.equal(mx.fiatCurrency, "MXN")

    for (const blocked of ["US", "PE", "CN"]) {
      const cfg = await adapter.getCountryConfig(blocked)
      assert.equal(cfg.status, "BLOCKED_COMPLIANCE")
      const decision = await adapter.canCheckoutInTerritory({ countryCode: blocked })
      assert.equal(decision.allowed, false)
      assert.equal(decision.reason, "country_blocked_compliance")
    }
  })

  it("hydrates real DANE latitude/longitude and storeNames/storeSlugs in buildTerritoryCoverageSnapshot", async () => {
    const snapshot = await buildTerritoryCoverageSnapshot({
      country: defaultCountryConfig("CO"),
      rows: [
        {
          country_code: "CO",
          department_code: "11",
          municipality_code: "11001", // Bogotá, D.C.
          active_stores_count: 1,
          active_products_count: 3,
          store_names: ["Café El Dorado"],
          store_slugs: ["cafe-el-dorado"],
        },
        {
          country_code: "CO",
          department_code: "11",
          municipality_code: "11001", // Second store in Bogotá
          active_stores_count: 1,
          active_products_count: 2,
          store_names: ["Andes Market", "Café El Dorado"],
          store_slugs: ["andes-market", "cafe-el-dorado"],
        },
        {
          country_code: "CO",
          department_code: "05",
          municipality_code: "05001", // Medellín
          active_stores_count: 1,
          active_products_count: 4,
          store_names: ["Tostadores Paisa"],
          store_slugs: ["tostadores-paisa"],
        },
      ],
    })

    const bogota = snapshot.activeMunicipalities.find((m) => m.municipalityCode === "11001")
    const medellin = snapshot.activeMunicipalities.find((m) => m.municipalityCode === "05001")

    assert.ok(bogota, "Bogotá must be present in snapshot")
    assert.ok(medellin, "Medellín must be present in snapshot")

    assert.equal(bogota.activeStoresCount, 2)
    assert.equal(bogota.activeProductsCount, 5)
    assert.ok(
      typeof bogota.latitude === "number" && bogota.latitude > 4.2 && bogota.latitude < 5.0,
      `Bogotá latitude should be near 4.6, got ${bogota.latitude}`,
    )
    assert.ok(
      typeof bogota.longitude === "number" && bogota.longitude > -74.5 && bogota.longitude < -73.8,
      `Bogotá longitude should be near -74.0, got ${bogota.longitude}`,
    )
    assert.deepEqual(bogota.storeNames, ["Café El Dorado", "Andes Market"])
    assert.deepEqual(bogota.storeSlugs, ["cafe-el-dorado", "andes-market"])

    assert.ok(
      typeof medellin.latitude === "number" && medellin.latitude > 6.0 && medellin.latitude < 6.6,
      `Medellín latitude should be near 6.2, got ${medellin.latitude}`,
    )
    assert.ok(
      typeof medellin.longitude === "number" &&
        medellin.longitude > -76.0 &&
        medellin.longitude < -75.2,
      `Medellín longitude should be near -75.5, got ${medellin.longitude}`,
    )
    assert.deepEqual(medellin.storeNames, ["Tostadores Paisa"])
    assert.deepEqual(medellin.storeSlugs, ["tostadores-paisa"])
  })

  it("matches products via shopkeeper_id === store.owner_id when store_id is null without double-counting", async () => {
    const mockClient = createMockSupabase({
      territory_compliance_configs: async () => ({
        data: {
          country_code: "CO",
          status: "ACTIVE",
          fiat_currency: "COP",
          settlement_token: "USDm",
          compliance_annex_version: "CO-DIAN-LEY1581-V1",
        },
        error: null,
      }),
      active_territory_municipalities: async () => ({
        data: null,
        error: { code: "PGRST205", message: "view missing" },
      }),
      stores: async () => ({
        data: [
          {
            id: "store-bogota",
            owner_id: "owner-1",
            name: "Panadería Chapinero",
            slug: "panaderia-chapinero",
            country: "CO",
            country_code: "CO",
            city: "Bogotá",
            department_code: null,
            municipality_code: null,
            kyc_status: "verified",
          },
          {
            id: "store-other",
            owner_id: "owner-1",
            name: "Sucursal Poblado",
            slug: "sucursal-poblado",
            country: "CO",
            country_code: "CO",
            city: "Medellín",
            department_code: null,
            municipality_code: null,
            kyc_status: "verified",
          },
        ],
        error: null,
      }),
      products: async () => ({
        data: [
          // Linked via store_id directly to store-bogota
          { id: "p-direct", store_id: "store-bogota", shopkeeper_id: "owner-1", stock: 4 },
          // Duplicate row id must not double-count
          { id: "p-direct", store_id: "store-bogota", shopkeeper_id: "owner-1", stock: 4 },
          // Unlinked product (store_id is null) matched via shopkeeper_id === store.owner_id
          { id: "p-owner-only", store_id: null, shopkeeper_id: "owner-1", stock: 3 },
          // Product explicitly linked to store-other must NOT leak into store-bogota
          { id: "p-other-store", store_id: "store-other", shopkeeper_id: "owner-1", stock: 2 },
        ],
        error: null,
      }),
    })

    const adapter = new SupabaseTerritoryAdapter(mockClient)
    const coverage = await adapter.getActiveCoverage("CO")

    const bogota = coverage.activeMunicipalities.find((m) => m.municipalityCode === "11001")
    const medellin = coverage.activeMunicipalities.find((m) => m.municipalityCode === "05001")

    assert.ok(bogota, "Bogotá store should appear via owner_id + direct store_id matching")
    assert.equal(bogota.activeStoresCount, 1)
    assert.equal(bogota.activeProductsCount, 2)
    assert.deepEqual(bogota.storeNames, ["Panadería Chapinero"])
    assert.deepEqual(bogota.storeSlugs, ["panaderia-chapinero"])

    assert.ok(medellin, "Medellín store should appear with its own direct + unlinked owner product")
    assert.equal(medellin.activeStoresCount, 1)
    assert.equal(medellin.activeProductsCount, 2)
    assert.deepEqual(medellin.storeNames, ["Sucursal Poblado"])
    assert.deepEqual(medellin.storeSlugs, ["sucursal-poblado"])
  })

  it("falls back to live stores with city when active_territory_municipalities view succeeds with 0 rows", async () => {
    const mockClient = createMockSupabase({
      territory_compliance_configs: async () => ({
        data: {
          country_code: "CO",
          status: "ACTIVE",
          fiat_currency: "COP",
          settlement_token: "USDm",
          compliance_annex_version: "CO-DIAN-LEY1581-V1",
        },
        error: null,
      }),
      // View exists, no error, but returns 0 rows because existing stores lack municipality_code
      active_territory_municipalities: async () => ({
        data: [],
        error: null,
      }),
      stores: async () => ({
        data: [
          {
            id: "live-bogota",
            owner_id: "owner-bogota",
            name: "Mercado Central Bogotá",
            slug: "mercado-central-bogota",
            country: "CO",
            country_code: "CO",
            city: "Bogotá",
            department_code: null,
            municipality_code: null,
            kyc_status: "verified",
          },
          {
            id: "live-medellin",
            owner_id: "owner-medellin",
            name: "Café Laureles",
            slug: "cafe-laureles",
            country: "CO",
            country_code: "CO",
            city: "Medellín",
            department_code: null,
            municipality_code: null,
            kyc_status: "verified",
          },
        ],
        error: null,
      }),
      products: async () => ({
        data: [
          { id: "prod-bog-1", store_id: null, shopkeeper_id: "owner-bogota", stock: 10 },
          { id: "prod-med-1", store_id: "live-medellin", shopkeeper_id: "owner-medellin", stock: 5 },
        ],
        error: null,
      }),
    })

    const adapter = new SupabaseTerritoryAdapter(mockClient)
    const coverage = await adapter.getActiveCoverage("CO")

    assert.equal(coverage.totalActiveStores, 2)
    assert.equal(coverage.totalActiveProducts, 2)
    assert.deepEqual(coverage.activeDepartments, ["05", "11"])

    const bogota = coverage.activeMunicipalities.find((m) => m.municipalityCode === "11001")
    const medellin = coverage.activeMunicipalities.find((m) => m.municipalityCode === "05001")
    assert.ok(bogota && typeof bogota.latitude === "number" && typeof bogota.longitude === "number")
    assert.ok(
      medellin && typeof medellin.latitude === "number" && typeof medellin.longitude === "number",
    )
    assert.deepEqual(bogota.storeNames, ["Mercado Central Bogotá"])
    assert.deepEqual(medellin.storeNames, ["Café Laureles"])
  })
})

describe("Territory Engine: SQL migration & UI static invariants", () => {
  it("SQL migration creates territory_compliance_configs with CO=ACTIVE and active_territory_municipalities filtering verified KYC", () => {
    const sqlPath = path.join(repoRoot, "sql/2026_12_03_colombia_territory_kyc_metrics.sql")
    const sql = readFileSync(sqlPath, "utf8")

    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.territory_compliance_configs/i)
    assert.match(
      sql,
      /INSERT INTO public\.territory_compliance_configs[\s\S]*?'CO'\s*,\s*'ACTIVE'/i,
    )
    assert.match(sql, /CREATE VIEW public\.active_territory_municipalities/i)
    assert.match(
      sql,
      /CREATE VIEW public\.active_territory_municipalities[\s\S]*?kyc_status\s*=\s*'verified'/i,
    )
  })

  it("coverage map, MapLibre canvas, and marketplace home preserve zero-persistence, zero-lucide, openfreemap, and honest-copy invariants", () => {
    for (const file of [
      "components/location/colombia-coverage-map.tsx",
      "components/location/colombia-maplibre-canvas.tsx",
      "components/marketplace/marketplace-home.tsx",
    ]) {
      const source = readFileSync(path.join(repoRoot, file), "utf8")
      assert.doesNotMatch(
        source,
        /document\.cookie|localStorage|sessionStorage|serializeRegionCookie|geolocation|getSnapshotDirectory/,
        `${file} must not persist location or bundle snapshot`,
      )
      assert.doesNotMatch(
        source,
        /from ["']lucide-react["']|tiendas reales|tienda cercana|ubicación por IP|en tu dispositivo|en tu perfil/i,
        `${file} must not import lucide-react or use forbidden copy`,
      )
    }

    const wrapperSource = readFileSync(
      path.join(repoRoot, "components/location/colombia-coverage-map.tsx"),
      "utf8",
    )
    const canvasSource = readFileSync(
      path.join(repoRoot, "components/location/colombia-maplibre-canvas.tsx"),
      "utf8",
    )

    assert.match(wrapperSource, /colombia-maplibre-canvas/)
    assert.match(canvasSource, /maplibre-gl/)
    assert.match(canvasSource, /openfreemap/i)
    assert.match(canvasSource, /cartocdn/i)

    assert.match(buildCspHeader(true), /worker-src 'self' blob:/)
    assert.match(buildCspHeader(false), /worker-src 'self' blob:/)

    const dataSource = readFileSync(path.join(repoRoot, "components/marketplace/data.ts"), "utf8")
    assert.doesNotMatch(dataSource, /getSnapshotDirectory/)
    assert.match(dataSource, /getLocationAdapter/)
  })
})
