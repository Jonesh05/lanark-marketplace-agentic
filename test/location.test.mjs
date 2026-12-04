/**
 * Location 
 * Run: node --test test/location.test.mjs
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import createJiti from "jiti"
import { fileURLToPath } from "node:url"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const location = jiti("../lib/location/index.ts")
const { getSnapshot, getSnapshotDirectory, decodeSnapshot, SNAPSHOT_META } = jiti(
  "../lib/location/snapshot.ts",
)
const geo = jiti("../lib/geo.ts")
const { SnapshotLocationAdapter } = jiti(
  "../infrastructure/adapters/location/snapshot-location.adapter.ts",
)

const {
  toDisplayName,
  normalizePlaceName,
  normalizeDepartmentName,
  COLOMBIA_BOUNDING_BOX,
  isWithinBoundingBox,
  haversineKm,
  roundCoordinate,
  hasAtMostDecimals,
  createLocationDirectory,
  rankByLadder,
  rankStoresByLadder,
  createStoreLocator,
  describeStoresRung,
  describeProductsRung,
  LADDER_RUNGS,
} = location

const repoRoot = process.cwd()
const meta = JSON.parse(
  readFileSync(path.join(repoRoot, "lib/location/data/divipola-co.meta.json"), "utf8"),
)
const snapshot = getSnapshot()
const directory = getSnapshotDirectory()

/** Looks a municipality up by OFFICIAL name + department official name. */
function official(municipalityName, departmentName) {
  const department = snapshot.departments.find((d) => d.officialName === departmentName)
  assert.ok(department, `department ${departmentName} is in the snapshot`)
  const found = snapshot.municipalities.filter(
    (m) => m.officialName === municipalityName && m.departmentCode === department.code,
  )
  assert.equal(found.length, 1, `${municipalityName} (${departmentName}) is in the snapshot once`)
  return found[0]
}

const MEDELLIN = official("MEDELLÍN", "ANTIOQUIA")
const ENVIGADO = official("ENVIGADO", "ANTIOQUIA")
const BOGOTA = official("BOGOTÁ, D.C.", "BOGOTÁ, D.C.")
const CALI = official("SANTIAGO DE CALI", "VALLE DEL CAUCA")
const ARMENIA_QUINDIO = official("ARMENIA", "QUINDÍO")
const ARMENIA_ANTIOQUIA = official("ARMENIA", "ANTIOQUIA")
const LETICIA = official("LETICIA", "AMAZONAS")

// ============================================================================
// Snapshot integrity
// ============================================================================

describe("Location: DIVIPOLA snapshot integrity", () => {
  it("row counts equal the committed metadata", () => {
    assert.equal(snapshot.municipalities.length, meta.divipola.rowCount)
    assert.equal(snapshot.departments.length, meta.divipola.departmentCount)
    assert.equal(SNAPSHOT_META.rowCount, meta.divipola.rowCount)
    assert.equal(SNAPSHOT_META.csvSha256, meta.divipola.csvSha256)
    assert.match(meta.divipola.csvSha256, /^[0-9a-f]{64}$/)
    assert.match(meta.divipola.url, /^https:\/\/www\.datos\.gov\.co\//)
    assert.ok(!Number.isNaN(Date.parse(meta.retrievedAt)), "retrievedAt is a date")
    const kinds = { municipio: 0, isla: 0, "area-no-municipalizada": 0 }
    for (const m of snapshot.municipalities) kinds[m.kind] += 1
    assert.deepEqual(kinds, meta.divipola.kinds)
  })

  it("codes are well-formed and unique", () => {
    const departmentCodes = new Set(snapshot.departments.map((d) => d.code))
    assert.equal(departmentCodes.size, snapshot.departments.length)
    for (const code of departmentCodes) assert.match(code, /^\d{2}$/)

    const municipalityCodes = new Set(snapshot.municipalities.map((m) => m.code))
    assert.equal(municipalityCodes.size, snapshot.municipalities.length)
    for (const code of municipalityCodes) assert.match(code, /^\d{5}$/)
  })

  it("every municipality belongs to a department that exists", () => {
    const departmentCodes = new Set(snapshot.departments.map((d) => d.code))
    for (const m of snapshot.municipalities) {
      assert.equal(m.departmentCode, m.code.slice(0, 2))
      assert.ok(departmentCodes.has(m.departmentCode), `${m.code} has a department`)
    }
    for (const d of snapshot.departments) {
      assert.ok(directory.listMunicipalities(d.code).length > 0, `${d.code} has municipalities`)
    }
  })

  it("every centroid is inside Colombia's bounding box", () => {
    for (const m of snapshot.municipalities) {
      assert.ok(
        isWithinBoundingBox(m.latitude, m.longitude, COLOMBIA_BOUNDING_BOX),
        `${m.code} centroid is inside the box`,
      )
    }
  })

  it("stored display names are exactly what the casing rule yields", () => {
    for (const d of snapshot.departments) assert.equal(d.name, toDisplayName(d.officialName))
    for (const m of snapshot.municipalities) assert.equal(m.name, toDisplayName(m.officialName))
  })

  it("ISO 3166-2 codes are unique and agree with the metadata report", () => {
    const withIso = snapshot.departments.filter((d) => d.isoCode !== null)
    assert.equal(withIso.length, meta.iso3166_2.matched)
    assert.equal(new Set(withIso.map((d) => d.isoCode)).size, withIso.length)
    assert.equal(
      withIso.length + meta.iso3166_2.departmentsWithoutIso.length,
      snapshot.departments.length,
    )
    for (const pair of meta.iso3166_2.pairs) {
      const department = directory.getDepartmentByIso(pair.iso)
      assert.equal(department?.code, pair.daneCode)
      assert.equal(department?.officialName, pair.daneName)
    }
  })

  it("decodeSnapshot rejects malformed data instead of guessing", () => {
    const good = {
      schema: 1,
      country: "CO",
      departments: [["05", "ANTIOQUIA", "Antioquia", "ANT"]],
      municipalities: [["05001", "MEDELLÍN", "Medellín", "M", 6.2, -75.5]],
    }
    assert.equal(decodeSnapshot(good).municipalities[0].departmentCode, "05")
    assert.throws(() => decodeSnapshot({ ...good, schema: 2 }), /unsupported schema/)
    assert.throws(
      () => decodeSnapshot({ ...good, municipalities: [["08001", "X", "X", "M", 1, 1]] }),
      /has no department/,
    )
    assert.throws(
      () =>
        decodeSnapshot({
          ...good,
          municipalities: [good.municipalities[0], good.municipalities[0]],
        }),
      /duplicate municipality/,
    )
    assert.throws(
      () => decodeSnapshot({ ...good, municipalities: [["05001", "X", "X", "Z", 1, 1]] }),
      /kind/,
    )
  })

  it("pure modules never import the snapshot (keeps it out of client bundles)", () => {
    const pureFiles = [
      "lib/location/index.ts",
      "lib/location/types.ts",
      "lib/location/normalize.ts",
      "lib/location/geo-math.ts",
      "lib/location/directory.ts",
      "lib/location/ladder.ts",
      "lib/location/copy.ts",
      "lib/location/region.ts",
      "lib/geo.ts",
    ]
    // Comments may mention the snapshot path; only real statements count.
    const dataImportsOf = (file) => {
      const source = readFileSync(path.join(repoRoot, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "")
      const imports = source.match(/(from|import)\s+"[^"]+"/g) ?? []
      return imports.filter((statement) => /snapshot|\/data\/|\.json/.test(statement))
    }
    // Positive control: the detector does see the one module that loads data.
    assert.ok(dataImportsOf("lib/location/snapshot.ts").length > 0)
    for (const file of pureFiles) {
      assert.deepEqual(dataImportsOf(file), [], `${file} must stay data-free`)
    }
  })
})

// ============================================================================
// Display casing and normalization
// ============================================================================

describe("Location: display casing rule", () => {
  it("keeps D.C. and accents, lowercases articles and prepositions inside the name", () => {
    assert.equal(toDisplayName("BOGOTÁ, D.C."), "Bogotá, D.C.")
    assert.equal(toDisplayName("VALLE DEL CAUCA"), "Valle del Cauca")
    assert.equal(toDisplayName("NORTE DE SANTANDER"), "Norte de Santander")
    assert.equal(
      toDisplayName("ARCHIPIÉLAGO DE SAN ANDRÉS, PROVIDENCIA Y SANTA CATALINA"),
      "Archipiélago de San Andrés, Providencia y Santa Catalina",
    )
  })

  it("does not edit official spelling: the rule yields 'Santa Fé', accent included", () => {
    // The official DIVIPOLA name carries the accent; the rule only changes case.
    assert.equal(toDisplayName("SANTA FÉ DE ANTIOQUIA"), "Santa Fé de Antioquia")
  })

  it("capitalises an article at the start of the name or of a parenthesis", () => {
    assert.equal(toDisplayName("LA UNIÓN"), "La Unión")
    assert.equal(toDisplayName("EL CARMEN DE VIBORAL"), "El Carmen de Viboral")
    assert.equal(toDisplayName("LOS ANDES"), "Los Andes")
    // Synthetic strings: they exercise the rule, they are not place data.
    assert.equal(toDisplayName("ABC (LA DEF) Y GHI"), "Abc (La Def) y Ghi")
    assert.equal(toDisplayName("  abc   DE  la  xyz "), "Abc de la Xyz")
  })
})

describe("Location: name normalization", () => {
  it("folds accents, case, punctuation and capital-district markers", () => {
    for (const text of [
      "bogota",
      "Bogotá",
      "BOGOTÁ, D.C.",
      "Bogotá D.C.",
      "Bogota DC",
      "Bogotá D. C.",
      "Distrito Capital de Bogotá",
      "Bogotá Distrito Capital",
    ]) {
      assert.equal(normalizePlaceName(text), "bogota", text)
    }
    assert.equal(normalizePlaceName("  Medellín "), "medellin")
    assert.equal(normalizePlaceName(null), "")
    assert.equal(normalizePlaceName("   "), "")
  })

  it("department keys drop the generic 'Archipiélago de' prefix", () => {
    assert.equal(
      normalizeDepartmentName("ARCHIPIÉLAGO DE SAN ANDRÉS, PROVIDENCIA Y SANTA CATALINA"),
      normalizeDepartmentName("San Andrés, Providencia y Santa Catalina"),
    )
    assert.equal(normalizeDepartmentName("Distrito Capital de Bogotá"), "bogota")
  })
})

// ============================================================================
// Matching free text to a municipality
// ============================================================================

describe("Location: matching free text to a municipality", () => {
  it("matches Bogotá however it is written", () => {
    for (const text of ["bogota", "Bogotá D.C.", "Bogota DC", "Distrito Capital de Bogotá"]) {
      const match = directory.matchMunicipality(text)
      assert.equal(match.status, "matched", text)
      assert.equal(match.municipality.code, BOGOTA.code, text)
      assert.equal(match.municipality.name, "Bogotá, D.C.")
    }
  })

  it("matches Medellín without the accent", () => {
    const match = directory.matchMunicipality("Medellin")
    assert.equal(match.status, "matched")
    assert.equal(match.via, "exact")
    assert.equal(match.municipality.code, MEDELLIN.code)
  })

  it("matches the common short name of a longer official name (alias)", () => {
    const match = directory.matchMunicipality("Cali")
    assert.equal(match.status, "matched")
    assert.equal(match.via, "alias")
    assert.equal(match.municipality.code, CALI.code)
    assert.equal(match.municipality.officialName, "SANTIAGO DE CALI")
  })

  it("returns ALL candidates for a name that exists in several departments", () => {
    const match = directory.matchMunicipality("Armenia")
    assert.equal(match.status, "ambiguous")
    assert.equal(match.municipality, null)
    assert.deepEqual(
      match.candidates.map((m) => m.code).sort(),
      [ARMENIA_ANTIOQUIA.code, ARMENIA_QUINDIO.code].sort(),
    )
  })

  it("resolves the same name to one municipality once the department is known", () => {
    const scoped = directory.matchMunicipality("Armenia", {
      departmentCode: ARMENIA_QUINDIO.departmentCode,
    })
    assert.equal(scoped.status, "matched")
    assert.equal(scoped.municipality.code, ARMENIA_QUINDIO.code)
    assert.equal(scoped.candidates.length, 1)
  })

  it("uses a department written after a separator as the scope", () => {
    assert.equal(
      directory.matchMunicipality("Armenia, Quindío").municipality?.code,
      ARMENIA_QUINDIO.code,
    )
    assert.equal(
      directory.matchMunicipality("Medellín, Antioquia").municipality?.code,
      MEDELLIN.code,
    )
  })

  it("does not turn a department name into a municipality, and admits no match", () => {
    assert.equal(directory.matchMunicipality("Antioquia").status, "none")
    assert.equal(directory.matchMunicipality("Ciudad Que No Existe").status, "none")
    assert.equal(directory.matchMunicipality("").status, "none")
    assert.equal(directory.matchMunicipality(null).status, "none")
    assert.equal(
      directory.matchMunicipality("Medellín", { departmentCode: CALI.departmentCode }).status,
      "none",
    )
  })

  it("text search for the picker ranks the best match first and respects the limit", () => {
    assert.equal(directory.searchMunicipalities("mede")[0].code, MEDELLIN.code)
    assert.equal(directory.searchMunicipalities("bogota dc")[0].code, BOGOTA.code)
    assert.equal(directory.searchMunicipalities("armenia quin")[0].code, ARMENIA_QUINDIO.code)
    assert.deepEqual(directory.searchMunicipalities("a"), [])
    assert.ok(directory.searchMunicipalities("san", 5).length <= 5)
    assert.ok(directory.searchMunicipalities("san", 9999).length <= 50)
  })
})

// ============================================================================
// Nearest municipality
// ============================================================================

describe("Location: nearest municipality by great-circle distance", () => {
  it("haversine is zero on the same point and symmetric", () => {
    assert.equal(haversineKm(4.6, -74.1, 4.6, -74.1), 0)
    const ab = haversineKm(MEDELLIN.latitude, MEDELLIN.longitude, BOGOTA.latitude, BOGOTA.longitude)
    const ba = haversineKm(BOGOTA.latitude, BOGOTA.longitude, MEDELLIN.latitude, MEDELLIN.longitude)
    assert.ok(Math.abs(ab - ba) < 1e-9)
    assert.ok(ab > 100 && ab < 500, `Medellín-Bogotá centroids are ${ab} km apart`)
  })

  it("snaps coordinates near Medellín's centroid to Medellín", () => {
    const point = {
      latitude: roundCoordinate(MEDELLIN.latitude + 0.004),
      longitude: roundCoordinate(MEDELLIN.longitude + 0.004),
    }
    const nearest = directory.nearestMunicipality(point.latitude, point.longitude)
    assert.equal(nearest.municipality.code, MEDELLIN.code)
    assert.ok(nearest.distanceKm < 3)
  })

  it("snaps coordinates near Bogotá's centroid to Bogotá", () => {
    const nearest = directory.nearestMunicipality(
      roundCoordinate(BOGOTA.latitude - 0.004),
      roundCoordinate(BOGOTA.longitude + 0.004),
    )
    assert.equal(nearest.municipality.code, BOGOTA.code)
    assert.ok(nearest.distanceKm < 3)
  })

  it("every centroid is nearest to itself, and invalid input yields null", () => {
    for (const m of snapshot.municipalities.filter((_, i) => i % 40 === 0)) {
      const nearest = directory.nearestMunicipality(m.latitude, m.longitude)
      assert.equal(nearest.distanceKm, 0)
      assert.equal(nearest.municipality.latitude, m.latitude)
      assert.equal(nearest.municipality.longitude, m.longitude)
    }
    assert.equal(directory.nearestMunicipality(Number.NaN, -74), null)
    assert.equal(directory.nearestMunicipality(95, -74), null)
  })

  it("rounding to 2 decimals is detectable", () => {
    assert.equal(roundCoordinate(4.649251), 4.65)
    assert.equal(roundCoordinate(-74.106992), -74.11)
    assert.equal(hasAtMostDecimals(4.65), true)
    assert.equal(hasAtMostDecimals(-74.11), true)
    assert.equal(hasAtMostDecimals(4.649251), false)
  })
})

// ============================================================================
// The fallback ladder
// ============================================================================

describe("Location: fallback ladder", () => {
  // Each store exercises one way a location can be known (or not).
  const byCode = { id: "by-code", country: "CO", municipality_code: MEDELLIN.code }
  const byLegacyText = { id: "by-legacy-text", country: "CO", city: "medellin" }
  const sameDepartment = { id: "same-department", country: "CO", city: "Envigado" }
  const otherDepartment = { id: "other-department", country: "CO", city: "Bogotá D.C." }
  const noCity = { id: "no-city", country: "CO", city: null }
  const ambiguousCity = { id: "ambiguous-city", country: "CO", city: "Armenia" }
  const otherCountry = { id: "other-country", country: "MX", city: "CDMX" }
  // Deliberately shuffled so ordering is the ladder's doing.
  const stores = [
    otherCountry,
    noCity,
    sameDepartment,
    byLegacyText,
    ambiguousCity,
    otherDepartment,
    byCode,
  ]
  const ids = (list) => list.map((s) => s.id)
  const inMedellin = {
    country: "CO",
    municipalityCode: MEDELLIN.code,
    departmentCode: MEDELLIN.departmentCode,
  }

  it("orders stores by rung and keeps input order inside a rung", () => {
    const result = rankStoresByLadder(directory, inMedellin, stores)
    assert.deepEqual(
      result.entries.map((e) => [e.item.id, e.rung]),
      [
        ["by-legacy-text", "municipality"],
        ["by-code", "municipality"],
        ["same-department", "department"],
        ["no-city", "country"],
        ["ambiguous-city", "country"],
        ["other-department", "country"],
        ["other-country", "everything"],
      ],
    )
    assert.equal(result.rung, "municipality")
    assert.deepEqual(ids(result.selected), ["by-legacy-text", "by-code"])
    assert.deepEqual(result.counts, {
      municipality: 2,
      metro: 0,
      department: 1,
      country: 3,
      everything: 1,
    })
  })

  it("derives the municipality from legacy city text before the migration exists", () => {
    const locate = createStoreLocator(directory)
    assert.equal(locate(byLegacyText).municipalityCode, MEDELLIN.code)
    assert.equal(locate(sameDepartment).municipalityCode, ENVIGADO.code)
    assert.equal(locate(sameDepartment).departmentCode, MEDELLIN.departmentCode)
    assert.equal(locate(otherDepartment).municipalityCode, BOGOTA.code)
    // Ambiguous or missing text is never guessed.
    assert.equal(locate(ambiguousCity).municipalityCode, null)
    assert.equal(locate(ambiguousCity).departmentCode, null)
    assert.equal(locate(noCity).municipalityCode, null)
  })

  it("prefers a valid stored code over the text, and ignores a code that does not exist", () => {
    const locate = createStoreLocator(directory)
    const coded = { country: "CO", city: "Bogotá", municipality_code: MEDELLIN.code }
    assert.equal(locate(coded).municipalityCode, MEDELLIN.code)
    const badCode = { country: "CO", city: "Bogotá", municipality_code: "00000" }
    assert.equal(locate(badCode).municipalityCode, BOGOTA.code)
    // A department code disambiguates legacy text.
    const scoped = {
      country: "CO",
      city: "Armenia",
      department_code: ARMENIA_QUINDIO.departmentCode,
    }
    assert.equal(locate(scoped).municipalityCode, ARMENIA_QUINDIO.code)
  })

  it("falls back to the department when the municipality has no stores", () => {
    const inEnvigadoOnly = stores.filter((s) => s !== byCode && s !== byLegacyText)
    const result = rankStoresByLadder(directory, inMedellin, inEnvigadoOnly)
    assert.equal(result.rung, "department")
    assert.deepEqual(ids(result.selected), ["same-department"])
  })

  it("falls back to the country when the department has no stores", () => {
    const visitor = {
      country: "CO",
      municipalityCode: LETICIA.code,
      departmentCode: LETICIA.departmentCode,
    }
    const result = rankStoresByLadder(directory, visitor, stores)
    assert.equal(result.rung, "country")
    assert.equal(result.selected.length, 6)
    assert.ok(!ids(result.selected).includes("other-country"))
  })

  it("treats an unknown municipality as country-wide", () => {
    const result = rankStoresByLadder(directory, { country: "CO" }, stores)
    assert.equal(result.rung, "country")
    assert.equal(result.selected.length, 6)
  })

  it("shows everything rather than nothing when the visitor's country has no stores", () => {
    const result = rankStoresByLadder(directory, { country: "PE" }, stores)
    assert.equal(result.rung, "everything")
    assert.equal(result.selected.length, stores.length)
  })

  it("never returns an empty list when at least one store exists", () => {
    const visitors = [
      { country: "CO" },
      { country: "PE" },
      { country: "ZZ" },
      { country: "" },
      ...snapshot.municipalities
        .filter((_, i) => i % 25 === 0)
        .map((m) => ({ country: "CO", municipalityCode: m.code, departmentCode: m.departmentCode })),
    ]
    for (const visitor of visitors) {
      for (const list of [stores, [otherCountry], [noCity], [ambiguousCity]]) {
        const result = rankStoresByLadder(directory, visitor, list)
        assert.equal(result.entries.length, list.length)
        assert.ok(result.selected.length > 0, JSON.stringify(visitor))
        assert.ok(LADDER_RUNGS.includes(result.rung))
      }
    }
    const empty = rankStoresByLadder(directory, inMedellin, [])
    assert.equal(empty.rung, null)
    assert.deepEqual(empty.entries, [])
    assert.deepEqual(empty.selected, [])
  })

  it("matches by city text only for countries without a dataset", () => {
    const result = rankStoresByLadder(directory, { country: "MX", cityText: "cdmx" }, stores)
    assert.equal(result.rung, "municipality")
    assert.deepEqual(ids(result.selected), ["other-country"])
  })

  it("assumes the default country only when the caller asks for it", () => {
    const orphan = { id: "orphan", country: null, city: "Medellín" }
    assert.equal(rankStoresByLadder(directory, inMedellin, [orphan]).rung, "everything")
    assert.equal(
      rankStoresByLadder(directory, inMedellin, [orphan], { defaultCountry: "CO" }).rung,
      "municipality",
    )
  })

  it("supports a metropolitan rung when (and only when) a grouping is supplied", () => {
    // SYNTHETIC grouping for the test: no real metropolitan-area data ships.
    const metroAreaOf = (code) =>
      code === MEDELLIN.code || code === ENVIGADO.code ? "synthetic-metro" : null
    const withMetro = rankStoresByLadder(directory, inMedellin, [sameDepartment], { metroAreaOf })
    assert.equal(withMetro.rung, "metro")
    const without = rankStoresByLadder(directory, inMedellin, [sameDepartment])
    assert.equal(without.rung, "department")
  })

  it("works on any item type through rankByLadder", () => {
    const products = [{ sku: "a", place: otherCountry }, { sku: "b", place: byCode }]
    const locate = createStoreLocator(directory)
    const result = rankByLadder(inMedellin, products, (p) => locate(p.place))
    assert.deepEqual(result.selected.map((p) => p.sku), ["b"])
  })
})


describe("Location: copy says only what the rung proves", () => {
  const known = { municipalityName: "Medellín", departmentName: "Antioquia", countryName: "Colombia" }

  it("labels each store rung", () => {
    assert.equal(describeStoresRung({ ...known, rung: "municipality" }), "Tiendas en Medellín")
    assert.equal(
      describeStoresRung({ ...known, rung: "department" }),
      "Todavía no hay tiendas en Medellín. Estas están en Antioquia.",
    )
    assert.equal(
      describeStoresRung({ ...known, rung: "country" }),
      "Todavía no hay tiendas en Medellín. Estas son las tiendas disponibles en Colombia.",
    )
    assert.equal(
      describeStoresRung({ rung: "country", countryName: "Colombia" }),
      "Tiendas disponibles en Colombia",
    )
    assert.equal(
      describeStoresRung({ rung: "everything", countryName: "Perú" }),
      "Todavía no hay tiendas en Perú. Estas son todas las tiendas disponibles.",
    )
    assert.equal(describeStoresRung({ rung: null, countryName: "Colombia" }), "Todavía no hay tiendas activas.")
  })

  it("does not deny local stores when the list was cut by a query limit", () => {
    assert.equal(
      describeStoresRung({ ...known, rung: "country", exhaustive: false }),
      "Tiendas disponibles en Colombia",
    )
    assert.equal(
      describeStoresRung({ ...known, rung: "department", exhaustive: false }),
      "Tiendas en Antioquia",
    )
  })

  it("labels the product catalog by where the products are", () => {
    assert.equal(describeProductsRung({ ...known, rung: "municipality" }), "Productos disponibles en Medellín")
    assert.equal(describeProductsRung({ ...known, rung: "department" }), "Productos disponibles en Antioquia")
    assert.equal(describeProductsRung({ ...known, rung: "country" }), "Productos disponibles en Colombia")
    assert.equal(describeProductsRung({ ...known, rung: "everything" }), "Productos disponibles")
  })
})

// ============================================================================
// Region cookie (backward compatibility)
// ============================================================================

describe("Geo: region cookie stays backward compatible", () => {
  const legacyValue = encodeURIComponent(JSON.stringify({ country: "CO", city: "Medellín" }))

  it("parses the existing {country, city} cookie exactly as before", () => {
    assert.deepEqual(geo.parseRegionCookie(legacyValue), { country: "CO", city: "Medellín" })
    assert.deepEqual(geo.parseRegionCookie(`theme=dark; lanark_region=${legacyValue}; x=1`), {
      country: "CO",
      city: "Medellín",
    })
    assert.deepEqual(geo.parseRegionCookie("co:Cali"), { country: "CO", city: "Cali" })
    assert.equal(geo.parseRegionCookie(""), null)
    assert.equal(geo.parseRegionCookie(null), null)
    assert.equal(geo.parseRegionCookie("%7Bnot-json"), null)
    assert.equal(
      geo.parseRegionCookie(JSON.stringify({ country: "CO", city: "Seleccionar ciudad" })),
      null,
    )
  })

  it("writes the same bytes as before when no municipality code is given", () => {
    assert.equal(
      geo.serializeRegionCookie("co", " Medellín "),
      `lanark_region=${legacyValue}; path=/; max-age=31536000; SameSite=Lax`,
    )
  })

  it("carries the municipality code and round-trips it", () => {
    const cookie = geo.serializeRegionCookie("CO", "Medellín", MEDELLIN.code)
    assert.deepEqual(geo.parseRegionCookie(cookie), {
      country: "CO",
      city: "Medellín",
      municipalityCode: MEDELLIN.code,
    })
    // A cookie with the extra key is still plain {country, city} JSON.
    const value = decodeURIComponent(cookie.split(";")[0].split("=")[1])
    assert.deepEqual(Object.keys(JSON.parse(value)), ["country", "city", "municipalityCode"])
  })

  it("drops a malformed municipality code instead of trusting it", () => {
    assert.deepEqual(geo.parseRegionCookie(geo.serializeRegionCookie("CO", "Cali", "5001")), {
      country: "CO",
      city: "Cali",
    })
    const forged = JSON.stringify({ country: "CO", city: "Cali", municipalityCode: "abcde" })
    assert.deepEqual(geo.parseRegionCookie(forged), { country: "CO", city: "Cali" })
  })

  it("keeps the legacy exports", () => {
    assert.equal(geo.LANARK_REGION_COOKIE, "lanark_region")
    assert.ok(Array.isArray(geo.REGION_CITIES.CO))
    assert.ok(Array.isArray(geo.REGION_CITIES.MX))
    assert.ok(Array.isArray(geo.REGION_CITIES.PE))
    assert.equal(geo.REGION_COUNTRY_NAMES.CO, "Colombia")
    assert.equal(typeof geo.getRequestRegion, "function")
    assert.equal(geo.regionCountryName("MX"), "México")
  })
})

// ============================================================================
// Region resolution from request headers
// ============================================================================

describe("Geo: mounted request resolution ignores persisted choices", () => {
  const headers = (map = {}) => {
    const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]))
    return { get: (name) => lower[name.toLowerCase()] ?? null }
  }
  const isoOf = (municipality) => directory.getDepartment(municipality.departmentCode).isoCode
  const resolve = (map, cookie) => geo.getRequestRegion(headers(map), cookie, directory)

  it("with no headers resolves to the country only, with no assumed city", () => {
    const region = resolve({})
    assert.equal(region.country, "CO")
    assert.equal(region.source, "default")
    assert.equal(region.confidence, "none")
    assert.equal(region.isDefaultFallback, true)
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.departmentCode, undefined)
    assert.equal(region.city, geo.REGION_FALLBACK_CITY)
  })

  it("displays a percent-encoded IP city directly without claiming a municipality", () => {
    const region = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-country-region": isoOf(MEDELLIN),
      "x-vercel-ip-city": "Medell%C3%ADn",
    })
    assert.equal(region.source, "ip-city")
    assert.equal(region.confidence, "guess")
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.municipalityName, undefined)
    assert.equal(region.departmentCode, undefined)
    assert.equal(region.departmentName, undefined)
    assert.equal(region.city, "Medellín")
    assert.equal(region.isDefaultFallback, false)
  })

  it("preserves Bogotá from the IP city without rewriting it to a directory name", () => {
    const region = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-country-region": isoOf(BOGOTA),
      "x-vercel-ip-city": "Bogot%C3%A1",
    })
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.city, "Bogotá")
  })

  it("does not turn the region header into an exact municipality assertion", () => {
    const region = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-country-region": isoOf(ARMENIA_QUINDIO),
      "x-vercel-ip-city": "Armenia",
    })
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.city, "Armenia")
  })

  it("does not pick a municipality for an ambiguous city with no region or coordinates", () => {
    const region = resolve({ "x-vercel-ip-country": "CO", "x-vercel-ip-city": "Armenia" })
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.city, "Armenia")
    assert.equal(region.source, "ip-city")
    assert.equal(region.confidence, "guess")
  })

  it("does not break an ambiguous city with a nearest centroid guess", () => {
    const region = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-city": "Armenia",
      "x-vercel-ip-latitude": String(roundCoordinate(ARMENIA_QUINDIO.latitude)),
      "x-vercel-ip-longitude": String(roundCoordinate(ARMENIA_QUINDIO.longitude)),
    })
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.city, "Armenia")
    assert.equal(region.source, "ip-city")
  })

  it("never replaces a missing or unknown IP city with the nearest centroid", () => {
    const coordinates = {
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-latitude": String(roundCoordinate(MEDELLIN.latitude)),
      "x-vercel-ip-longitude": String(roundCoordinate(MEDELLIN.longitude)),
    }
    for (const extra of [{}, { "x-vercel-ip-city": "Lugar%20Desconocido" }]) {
      const region = resolve({ ...coordinates, ...extra })
      assert.equal(region.source, extra["x-vercel-ip-city"] ? "ip-city" : "default")
      assert.equal(region.city, extra["x-vercel-ip-city"] ? "Lugar Desconocido" : geo.REGION_FALLBACK_CITY)
      assert.equal(region.municipalityCode, undefined)
    }
  })

  it("never copies coordinates into the resolved region", () => {
    const region = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-latitude": "6.25",
      "x-vercel-ip-longitude": "-75.58",
    })
    const serialized = JSON.stringify(region)
    assert.doesNotMatch(serialized, /6\.25|75\.58|latitude|longitude/i)
  })

  it("ignores coordinates outside Colombia and malformed percent-encoding", () => {
    const outside = resolve({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-latitude": "40.42",
      "x-vercel-ip-longitude": "-3.70",
    })
    assert.equal(outside.source, "default")
    const broken = resolve({ "x-vercel-ip-country": "CO", "x-vercel-ip-city": "%E0%A4%A" })
    assert.equal(broken.municipalityCode, undefined)
    assert.equal(broken.country, "CO")
    assert.equal(broken.source, "default")
  })

  it("ignores a legacy persisted choice in favor of the current approximate IP city", () => {
    const cookie = geo.serializeRegionCookie("CO", "Cali", CALI.code)
    const region = resolve(
      { "x-vercel-ip-country": "CO", "x-vercel-ip-city": "Medell%C3%ADn" },
      cookie,
    )
    assert.equal(region.source, "ip-city")
    assert.equal(region.confidence, "guess")
    assert.equal(region.city, "Medellín")
    assert.equal(region.municipalityCode, undefined)
  })

  it("does not read a location cookie from request headers", () => {
    const legacy = encodeURIComponent(JSON.stringify({ country: "CO", city: "Bogotá D.C." }))
    const region = geo.getRequestRegion(headers({ cookie: `lanark_region=${legacy}` }), null, directory)
    assert.equal(region.source, "default")
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.city, geo.REGION_FALLBACK_CITY)
  })

  it("does not trust a municipality code the dataset does not contain", () => {
    const forged = encodeURIComponent(
      JSON.stringify({ country: "CO", city: "Medellín", municipalityCode: "00000" }),
    )
    assert.equal(resolve({}, forged).municipalityCode, undefined)
    assert.equal(resolve({}, forged).source, "default")
  })

  it("keeps countries without a dataset on free text", () => {
    const region = resolve({ "x-vercel-ip-country": "MX", "x-vercel-ip-city": "Monterrey" })
    assert.equal(region.country, "MX")
    assert.equal(region.city, "Monterrey")
    assert.equal(region.municipalityCode, undefined)
    assert.equal(region.source, "ip-city")
    const chosen = resolve({}, geo.serializeRegionCookie("PE", "Lima"))
    assert.deepEqual(
      { country: chosen.country, city: chosen.city, code: chosen.municipalityCode },
      { country: "CO", city: geo.REGION_FALLBACK_CITY, code: undefined },
    )
  })

  it("mounted getRequestRegion ignores persisted choices and the legacy directory", () => {
    const cases = [
      [{}, undefined],
      [{ "x-vercel-ip-country": "CO", "x-vercel-ip-country-region": isoOf(MEDELLIN), "x-vercel-ip-city": "Medell%C3%ADn" }, undefined],
      [{ "x-vercel-ip-country": "CO", "x-vercel-ip-latitude": "4.65", "x-vercel-ip-longitude": "-74.11" }, undefined],
      [{ "x-vercel-ip-country": "MX", "x-vercel-ip-city": "Monterrey" }, undefined],
      [{ "x-vercel-ip-country": "CO", "x-vercel-ip-city": "Medell%C3%ADn" }, geo.serializeRegionCookie("CO", "Cali", CALI.code)],
    ]
    for (const [map, cookie] of cases) {
      const region = geo.getRequestRegion(headers(map), cookie, directory)
      assert.equal(region.source, map["x-vercel-ip-city"] ? "ip-city" : "default")
      assert.equal(region.municipalityCode, undefined)
      assert.equal(region.departmentCode, undefined)
    }
    // A previous visit's choice must never override the current IP city.
    const chosen = geo.getRequestRegion(
      headers({ "x-vercel-ip-country": "CO", "x-vercel-ip-city": "Medell%C3%ADn" }),
      geo.serializeRegionCookie("CO", "Cali", CALI.code),
      directory,
    )
    assert.equal(chosen.source, "ip-city")
    assert.equal(chosen.city, "Medellín")
    assert.equal(chosen.municipalityCode, undefined)
    assert.deepEqual(
      geo.parseRegionCookie(geo.serializeRegionCookie("CO", "Cali", CALI.code)),
      location.parseRegionCookie(location.serializeRegionCookie("CO", "Cali", CALI.code)),
    )
  })

  it("still works with the original two-argument call (no directory)", () => {
    const region = geo.getRequestRegion(
      headers({ "x-vercel-ip-country": "CO", "x-vercel-ip-city": "Medell%C3%ADn" }),
    )
    assert.equal(region.country, "CO")
    assert.equal(region.city, "Medellín")
    assert.equal(region.label, "Medellín, CO")
    assert.equal(region.isDefaultFallback, false)
    assert.equal(region.municipalityCode, undefined)
    const fallback = geo.getRequestRegion(headers({}))
    assert.equal(fallback.label, "Seleccionar ciudad, CO")
    assert.equal(fallback.isDefaultFallback, true)
  })

  it("never reads cookie or coordinate headers and does not call the optional directory", () => {
    const requested = []
    const reader = {
      get(name) {
        requested.push(name)
        return { "x-vercel-ip-city": "Ciudad%20sin%20directorio", "x-vercel-ip-country": "co" }[name] ?? null
      },
    }
    const unusedDirectory = new Proxy({}, { get() { throw new Error("Directory must not be consulted") } })
    const region = geo.getRequestRegion(reader, geo.serializeRegionCookie("PE", "Lima"), unusedDirectory)
    assert.equal(region.city, "Ciudad sin directorio")
    assert.equal(region.country, "CO")
    assert.deepEqual(requested, ["x-vercel-ip-country", "x-vercel-ip-city"])
  })

  it("rejects control characters and excessively long city headers", () => {
    for (const city of ["%00Bogota", "a".repeat(121), "%ZZ", "   "]) {
      assert.equal(resolve({ "x-vercel-ip-city": city }).source, "default")
    }
  })
})

describe("Home discovery: ephemeral city ranking without hidden inventory", () => {
  const { rankDiscovery, isInBrowseCity, discoveryHref } = jiti("../components/marketplace/discovery.ts")
  const stores = [
    { slug: "other-country", city: "Medellín", country: "MX" },
    { slug: "cali", city: "Cali", country: "CO" },
    { slug: "medellin", city: "Medellín", country: "CO" },
    { slug: "unknown", city: null, country: null },
  ]
  const region = { country: "CO", city: "Medellín", label: "Medellín, CO", source: "ip-city" }

  it("orders city then country then other locations without excluding a single store", () => {
    const ordered = rankDiscovery(stores, region, (store) => store)
    assert.deepEqual(ordered.map((store) => store.slug), ["medellin", "cali", "other-country", "unknown"])
    assert.equal(ordered.length, stores.length)
    assert.equal(stores[0].slug, "other-country", "does not mutate input")
  })

  it("a manual correction actually changes the first discovery result", () => {
    const corrected = { ...region, city: "Cali", source: "manual" }
    assert.equal(rankDiscovery(stores, corrected, (store) => store)[0].slug, "cali")
    assert.equal(rankDiscovery(stores, { ...corrected, city: "Ciudad sin tiendas" }, (store) => store).length, stores.length)
  })

  it("matches accents/capital district spelling, but not another country or missing city", () => {
    assert.equal(isInBrowseCity({ city: "MEDELLIN", country: "CO" }, region), true)
    assert.equal(isInBrowseCity(stores[0], region), false)
    assert.equal(isInBrowseCity(stores[3], region), false)
    assert.equal(isInBrowseCity(stores[2], { ...region, isDefaultFallback: true }), false)
    assert.equal(isInBrowseCity({ country: "CO", city: "Bogotá, D.C." }, { ...region, city: "Bogota" }), true)
  })

  it("preserves explicit query/category/store filters, never location in navigation", () => {
    assert.equal(discoveryHref({ q: "café", category: "bebidas", store: "tienda" }, { category: undefined }), "/?q=caf%C3%A9&store=tienda")
    assert.equal(discoveryHref({ q: "café" }, { category: "bebidas" }), "/?q=caf%C3%A9&category=bebidas")
    assert.equal(discoveryHref({}, {}), "/")
  })

  it("mounted home and correction UI contain no persistence or coordinate requests", () => {
    for (const file of [
      "app/page.tsx",
      "components/marketplace-hero-banner.tsx",
      "components/marketplace/marketplace-home.tsx",
      "components/location/browse-location-picker.tsx",
      "components/location/municipality-combobox.tsx",
      "components/marketplace/mobile-search.tsx",
    ]) {
      const source = readFileSync(path.join(repoRoot, file), "utf8")
      assert.doesNotMatch(source, /document\.cookie|localStorage|sessionStorage|serializeRegionCookie|geolocation|getSnapshotDirectory/)
    }
  })
})

describe("Municipality correction and compact search", () => {
  const { municipalityRegion, parseMunicipalityResults } = jiti("../components/location/municipality-search.ts")
  const { discoveryMunicipality, isInBrowseCity, rankDiscovery } = jiti("../components/marketplace/discovery.ts")
  const summary = (municipality) => ({
    code: municipality.code, name: municipality.name,
    departmentCode: municipality.departmentCode,
    departmentName: directory.getDepartment(municipality.departmentCode).name,
  })

  it("the full dataset is searchable by name, including municipalities absent from stores", () => {
    assert.ok(snapshot.municipalities.length > 1100)
    for (const municipality of snapshot.municipalities) {
      assert.ok(directory.searchMunicipalities(municipality.name.slice(0, 60), 50)
        .some((result) => result.code === municipality.code), municipality.name)
    }
  })

  it("keeps department disambiguation and no coordinates in a chosen region", () => {
    const chosen = municipalityRegion(summary(ARMENIA_QUINDIO))
    assert.equal(chosen.municipalityCode, ARMENIA_QUINDIO.code)
    assert.equal(chosen.departmentCode, ARMENIA_QUINDIO.departmentCode)
    assert.equal(chosen.source, "manual")
    assert.equal(chosen.confidence, "chosen")
    assert.doesNotMatch(JSON.stringify(chosen), /latitude|longitude/)
    assert.notEqual(chosen.municipalityCode, municipalityRegion(summary(ARMENIA_ANTIOQUIA)).municipalityCode)
  })

  it("official-name selection ranks known store aliases without guessing ambiguous stores", () => {
    const chosen = municipalityRegion(summary(CALI))
    const places = [
      { country: "CO", city: "Medellín" },
      { country: "CO", city: "Cali" },
      { country: "CO", city: "Armenia" },
    ].map((place) => ({ ...place, municipalityCode: discoveryMunicipality(place, directory) }))
    assert.equal(rankDiscovery(places, chosen, (place) => place)[0].city, "Cali")
    assert.equal(isInBrowseCity(places[1], chosen), true)
    assert.equal(places[2].municipalityCode, null)
    assert.equal(isInBrowseCity(places[2], municipalityRegion(summary(ARMENIA_QUINDIO))), false)
    assert.equal(rankDiscovery(places, chosen, (place) => place).length, 3)
  })

  it("rejects malformed endpoint responses rather than presenting a false empty list", () => {
    assert.deepEqual(parseMunicipalityResults({ municipalities: [summary(CALI)] }), [summary(CALI)])
    assert.deepEqual(parseMunicipalityResults({ municipalities: [] }), [])
    assert.throws(() => parseMunicipalityResults({ error: "offline" }), /invalid_municipality_response/)
    assert.throws(() => parseMunicipalityResults({ municipalities: [{ name: "missing codes" }] }), /invalid_municipality_response/)
  })

  it("touched shopping controls use local icons and no technical or proximity promises", () => {
    for (const file of [
      "components/marketplace-hero-banner.tsx",
      "components/marketplace/mobile-search.tsx",
      "components/marketplace/store-discovery.tsx",
      "components/marketplace/marketplace-home.tsx",
      "components/location/browse-location-picker.tsx",
      "components/location/municipality-combobox.tsx",
    ]) {
      const source = readFileSync(path.join(repoRoot, file), "utf8")
      assert.doesNotMatch(source, /from ["']lucide-react["']|tiendas reales|tienda cercana|ubicación por IP|en tu dispositivo|en tu perfil/i)
    }
    const mobile = readFileSync(path.join(repoRoot, "components/marketplace/mobile-search.tsx"), "utf8")
    assert.match(mobile, /name="category" value=\{filter\.category\}/)
    assert.match(mobile, /name="store" value=\{filter\.store\}/)
    assert.match(mobile, /defaultValue=\{filter\.q/)
  })
})

describe("Home stores: base-schema compatibility and honest grouping", () => {
  const { readDiscoveryStores, hydrateDiscoveryProducts } = jiti("../components/marketplace/store-data.ts")
  const { groupDiscoveryProducts } = jiti("../components/marketplace/discovery.ts")
  const store = { id: "store-a", owner_id: "owner-a", name: "Catálogo A", slug: "catalog-a", country: "CO", logo_url: null }

  it("retries only missing-column errors with the verified base projection", async () => {
    for (const code of ["42703", "PGRST204"]) {
      const calls = []
      const result = await readDiscoveryStores(async (baseOnly) => {
        calls.push(baseOnly)
        return baseOnly ? { data: [store], error: null } : { data: null, error: { code } }
      })
      assert.deepEqual(calls, [false, true])
      assert.deepEqual(result, { data: [store], error: null })
    }
  })

  it("preserves permission, table and network errors without a schema retry", async () => {
    for (const code of ["42501", "42P01", "PGRST301", "NETWORK"]) {
      let calls = 0
      const error = { code }
      const result = await readDiscoveryStores(async () => { calls++; return { data: null, error } })
      assert.equal(calls, 1)
      assert.equal(result.error, error)
    }
  })

  it("does not mask a failed fallback as an empty successful store list", async () => {
    const result = await readDiscoveryStores(async (baseOnly) => ({
      data: null, error: { code: baseOnly ? "42501" : "42703" },
    }))
    assert.equal(result.error.code, "42501")
  })

  it("hydrates base-view products by owner and joins their real storefront", () => {
    const products = hydrateDiscoveryProducts([
      { id: "product-a", shopkeeper_id: "owner-a", store_name: null },
      { id: "product-b", shopkeeper_id: "owner-a" },
    ], [store])
    assert.equal(products[0].store_name, store.name)
    assert.equal(products[0].store_slug, store.slug)
    assert.equal(products[0].store_id, store.id)
    assert.equal(products[0].store_city, null, "no fabricated city on base schema")
    const groups = groupDiscoveryProducts(products)
    assert.equal(groups.length, 1)
    assert.equal(groups[0].items.length, 2)
    assert.equal(groups[0].slug, store.slug)
  })

  it("groups all unlinked sellers into one explicit catalog section", () => {
    const groups = groupDiscoveryProducts([
      { id: "product-a", shopkeeper_id: "owner-a", store_id: "unlinked-a" },
      { id: "product-b", shopkeeper_id: "owner-b", store_name: "An unlinked name" },
      { id: "product-c", store_slug: "catalog-a", store_name: "Catálogo A" },
    ])
    assert.equal(groups.length, 2)
    assert.equal(groups[0].slug, null)
    assert.equal(groups[0].name, "Más productos del catálogo")
    assert.equal(groups[0].items.length, 2)
    assert.equal(groups[1].slug, "catalog-a")
  })
})

describe("Mounted browsing: direct approximate IP headers", () => {
  const headers = (values = {}) => ({ get: (name) => values[name] ?? null })

  it("displays a city absent from the directory without rewriting it", () => {
    const region = geo.getRequestRegion(headers({
      "x-vercel-ip-country": "co",
      "x-vercel-ip-city": "Ciudad%20sin%20directorio",
    }), null, directory)
    assert.equal(region.city, "Ciudad sin directorio")
    assert.equal(region.country, "CO")
    assert.equal(region.confidence, "guess")
    assert.equal(region.municipalityCode, undefined)
  })

  it("never reads cookie or coordinate headers and does not consult the optional directory", () => {
    const requested = []
    const reader = {
      get(name) {
        requested.push(name)
        return { "x-vercel-ip-city": "Medell%C3%ADn", "x-vercel-ip-country": "CO" }[name] ?? null
      },
    }
    const unusedDirectory = new Proxy({}, { get() { throw new Error("Directory must not be consulted") } })
    const region = geo.getRequestRegion(reader, geo.serializeRegionCookie("PE", "Lima"), unusedDirectory)
    assert.equal(region.city, "Medellín")
    assert.deepEqual(requested, ["x-vercel-ip-country", "x-vercel-ip-city"])
  })

  it("does not use a legacy Cookie header even without an IP city", () => {
    const region = geo.getRequestRegion(headers({ cookie: geo.serializeRegionCookie("PE", "Lima") }))
    assert.equal(region.source, "default")
    assert.equal(region.city, geo.REGION_FALLBACK_CITY)
  })

  it("does not claim a municipality from nearest coordinates", () => {
    const region = geo.getRequestRegion(headers({
      "x-vercel-ip-country": "CO",
      "x-vercel-ip-latitude": String(roundCoordinate(MEDELLIN.latitude)),
      "x-vercel-ip-longitude": String(roundCoordinate(MEDELLIN.longitude)),
    }), null, directory)
    assert.equal(region.source, "default")
    assert.equal(region.municipalityCode, undefined)
    assert.doesNotMatch(JSON.stringify(region), /latitude|longitude/)
  })

  it("rejects malformed encodings, control characters and excessive city headers", () => {
    for (const city of ["%00Bogota", "a".repeat(121), "%ZZ", "   "]) {
      assert.equal(geo.getRequestRegion(headers({ "x-vercel-ip-city": city })).source, "default")
    }
  })
})

// ============================================================================
// LocationPort adapter
// ============================================================================

describe("Infrastructure: SnapshotLocationAdapter implements LocationPort", () => {
  const port = new SnapshotLocationAdapter()

  it("lists departments and the municipalities of one department", async () => {
    assert.equal(port.country, "CO")
    const departments = await port.listDepartments()
    assert.equal(departments.length, meta.divipola.departmentCount)
    const names = departments.map((d) => d.name)
    assert.deepEqual(names, [...names].sort(new Intl.Collator("es", { sensitivity: "base" }).compare))

    const quindio = await port.listMunicipalities(ARMENIA_QUINDIO.departmentCode)
    assert.ok(quindio.some((m) => m.code === ARMENIA_QUINDIO.code))
    assert.ok(quindio.every((m) => m.departmentCode === ARMENIA_QUINDIO.departmentCode))
    assert.deepEqual(await port.listMunicipalities("00"), [])
    assert.equal(await port.getDepartment("00"), null)
    assert.equal((await port.getMunicipality(BOGOTA.code)).name, "Bogotá, D.C.")
  })

  it("searches, resolves by name and region, and finds the nearest municipality", async () => {
    assert.equal((await port.searchMunicipalities("mede", 3))[0].code, MEDELLIN.code)

    const ambiguous = await port.resolveMunicipality({ name: "Armenia" })
    assert.equal(ambiguous.status, "ambiguous")
    assert.equal(ambiguous.candidates.length, 2)

    const iso = (await port.getDepartment(ARMENIA_QUINDIO.departmentCode)).isoCode
    const byIso = await port.resolveMunicipality({ name: "Armenia", regionIsoCode: `CO-${iso}` })
    assert.equal(byIso.municipality.code, ARMENIA_QUINDIO.code)
    const byDane = await port.resolveMunicipality({
      name: "Armenia",
      departmentCode: ARMENIA_ANTIOQUIA.departmentCode,
    })
    assert.equal(byDane.municipality.code, ARMENIA_ANTIOQUIA.code)

    const nearest = await port.nearestMunicipality({
      latitude: roundCoordinate(BOGOTA.latitude),
      longitude: roundCoordinate(BOGOTA.longitude),
    })
    assert.equal(nearest.municipality.code, BOGOTA.code)
  })

  it("a directory can be built from any snapshot (no hidden global data)", () => {
    const tiny = createLocationDirectory({
      country: "CO",
      departments: [{ code: "05", name: "Antioquia", officialName: "ANTIOQUIA", isoCode: null }],
      municipalities: [MEDELLIN],
    })
    assert.equal(tiny.matchMunicipality("medellin").municipality.code, MEDELLIN.code)
    assert.equal(tiny.getDepartmentByIso("ANT"), null)
    assert.equal(tiny.searchMunicipalities("bogota").length, 0)
  })
})

// ============================================================================
// Copy: what may and may not be denied
// ============================================================================

describe("Location: copy never denies more than the data proves", () => {
  const { describeRungScope, endSentence, isUnlocated } = location
  const inBogota = {
    municipalityName: "Bogotá, D.C.",
    departmentName: "Bogotá, D.C.",
    countryName: "Colombia",
  }

  it("does not double the period after a name that ends with one", () => {
    assert.equal(endSentence("Parece que estás en Bogotá, D.C."), "Parece que estás en Bogotá, D.C.")
    assert.equal(endSentence("Parece que estás en Medellín"), "Parece que estás en Medellín.")
    assert.equal(
      describeStoresRung({ ...inBogota, rung: "country" }),
      "Todavía no hay tiendas en Bogotá, D.C. Estas son las tiendas disponibles en Colombia.",
    )
  })

  it("says 'registradas en' while some stores have no location on file", () => {
    assert.equal(
      describeStoresRung({
        rung: "country",
        municipalityName: "Medellín",
        departmentName: "Antioquia",
        countryName: "Colombia",
        hasUnlocatedStores: true,
      }),
      "Todavía no hay tiendas registradas en Medellín. Estas son las tiendas disponibles en Colombia.",
    )
    assert.equal(
      describeStoresRung({
        rung: "department",
        municipalityName: "Medellín",
        departmentName: "Antioquia",
        countryName: "Colombia",
        hasUnlocatedStores: true,
      }),
      "Todavía no hay tiendas registradas en Medellín. Estas están en Antioquia.",
    )
  })

  it("tells located and unlocated stores apart", () => {
    const locate = createStoreLocator(directory)
    assert.equal(isUnlocated(locate({ country: "CO", city: null })), true)
    assert.equal(isUnlocated(locate({ country: "CO", city: "   " })), true)
    assert.equal(isUnlocated(locate({ country: "CO", city: "Armenia" })), false)
    assert.equal(isUnlocated(locate({ country: "CO", municipality_code: MEDELLIN.code })), false)
  })

  it("names the scope of a rung only when there is exactly one place", () => {
    const known = { municipalityName: "Medellín", departmentName: "Antioquia", countryName: "Colombia" }
    assert.equal(describeRungScope({ ...known, rung: "municipality" }), "Medellín")
    assert.equal(describeRungScope({ ...known, rung: "department" }), "Antioquia")
    assert.equal(describeRungScope({ ...known, rung: "country" }), "Colombia")
    assert.equal(describeRungScope({ ...known, rung: "everything" }), null)
    assert.equal(describeRungScope({ ...known, rung: null }), null)
  })
})
