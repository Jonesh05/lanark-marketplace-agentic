#!/usr/bin/env node
/**
 * Reproducible builder for the Colombian municipality snapshot.
 *
 *   node scripts/build-divipola.mjs            download, validate, write
 *   node scripts/build-divipola.mjs --check    download, validate, compare the
 *                                              CSV hash with the committed
 *                                              metadata; writes nothing
 *   node scripts/build-divipola.mjs --csv <file> [--iso <file>]
 *                                              build from local copies
 *
 * Inputs (both are downloaded, nothing is typed by hand):
 *   1. DANE DIVIPOLA municipalities, published on datos.gov.co (gdxc-w37w).
 *   2. ISO 3166-2 subdivision list from the Debian iso-codes project, used
 *      only to attach the ISO code Vercel sends in
 *      `x-vercel-ip-country-region` to each DANE department.
 *
 * Outputs:
 *   lib/location/data/divipola-co.json       compact snapshot (one row per line)
 *   lib/location/data/divipola-co.meta.json  provenance and validation report
 *
 * The script FAILS (exit 1, nothing written) on any unexpected structure:
 * wrong header, wrong column count, malformed codes, coordinates outside
 * Colombia's bounding box, duplicate codes, unknown row type, implausible
 * row counts. ISO rows that cannot be joined are NOT fatal: they are left out
 * and listed in the metadata, and the runtime works without them.
 *
 * Display casing and name normalization are loaded from lib/location (via
 * jiti, the same loader the test suite uses) so there is one implementation.
 */

import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const DIVIPOLA_URL =
  "https://www.datos.gov.co/api/views/gdxc-w37w/rows.csv?accessType=DOWNLOAD"
const ISO_URL =
  "https://salsa.debian.org/iso-codes-team/iso-codes/-/raw/main/data/iso_3166-2.json"
const COUNTRY = "CO"
const SCHEMA = 1

/** 32 departamentos + Bogotá, D.C. Anything else means the source changed. */
const EXPECTED_DEPARTMENTS = 33
/** DIVIPOLA has roughly 1,120 rows; outside this range we refuse to build. */
const MIN_ROWS = 1100
const MAX_ROWS = 1200

const EXPECTED_HEADER = [
  "codigo departamento",
  "nombre departamento",
  "codigo municipio",
  "nombre municipio",
  "tipo: municipio / isla / area no municipalizada",
  "longitud",
  "latitud",
]

const KIND_BY_TYPE = new Map([
  ["municipio", "M"],
  ["isla", "I"],
  ["area no municipalizada", "A"],
])
const KIND_LABEL = { M: "municipio", I: "isla", A: "area-no-municipalizada" }

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "..")
const outDir = path.join(repoRoot, "lib", "location", "data")
const snapshotPath = path.join(outDir, "divipola-co.json")
const metaPath = path.join(outDir, "divipola-co.meta.json")

class BuildError extends Error {}

function fail(message) {
  throw new BuildError(message)
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex")
}

function parseArgs(argv) {
  const args = { check: false, csv: null, iso: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--check") args.check = true
    else if (arg === "--csv") args.csv = argv[++i] ?? fail("--csv needs a file path")
    else if (arg === "--iso") args.iso = argv[++i] ?? fail("--iso needs a file path")
    else fail(`Unknown argument: ${arg}`)
  }
  return args
}

async function download(url, label) {
  let response
  try {
    response = await fetch(url, {
      headers: { "user-agent": "lanark-marketplace/build-divipola (+scripts/build-divipola.mjs)" },
      signal: AbortSignal.timeout(90_000),
    })
  } catch (error) {
    fail(`${label}: download failed (${error instanceof Error ? error.message : String(error)})`)
  }
  if (!response.ok) fail(`${label}: HTTP ${response.status} from ${url}`)
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    lastModified: response.headers.get("last-modified"),
  }
}

async function loadInput(localPath, url, label) {
  if (localPath) {
    return { buffer: await readFile(path.resolve(localPath)), lastModified: null, origin: "local-file" }
  }
  return { ...(await download(url, label)), origin: "download" }
}

/**
 * RFC 4180 parser: quoted cells, doubled quotes, commas and line breaks inside
 * quotes, CRLF or LF row ends. Throws on malformed quoting.
 */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ""
  let inQuotes = false
  let afterQuote = false
  let cellStarted = false
  const endCell = () => {
    row.push(cell)
    cell = ""
    afterQuote = false
    cellStarted = false
  }
  const endRow = () => {
    endCell()
    rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
          afterQuote = true
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === ",") endCell()
    else if (ch === "\n") endRow()
    else if (ch === "\r") {
      if (text[i + 1] === "\n") i++
      endRow()
    } else if (afterQuote) {
      fail(`CSV: unexpected character after closing quote near offset ${i}`)
    } else if (ch === '"') {
      if (cellStarted) fail(`CSV: quote inside an unquoted cell near offset ${i}`)
      inQuotes = true
      cellStarted = true
    } else {
      cell += ch
      cellStarted = true
    }
  }
  if (inQuotes) fail("CSV: unterminated quoted cell")
  if (cellStarted || afterQuote || row.length > 0) endRow()
  // A trailing newline produces no row; fully empty lines are dropped.
  return rows.filter((cells) => !(cells.length === 1 && cells[0] === ""))
}

function parseCoordinate(raw, label, rowNumber) {
  const value = raw.trim()
  // Decimal comma as published ("-75,581775"); a decimal point is accepted
  // too. Anything else (thousands separators, text) is a structure change.
  if (!/^-?\d{1,3}([.,]\d+)?$/.test(value)) {
    fail(`Row ${rowNumber}: ${label} "${raw}" is not a decimal number`)
  }
  const parsed = Number(value.replace(",", "."))
  if (!Number.isFinite(parsed)) fail(`Row ${rowNumber}: ${label} "${raw}" is not finite`)
  return parsed
}

function buildSnapshot(csvText, helpers) {
  const { stripDiacritics, toDisplayName, isWithinBoundingBox, COLOMBIA_BOUNDING_BOX } = helpers
  const normalizeHeader = (cell) =>
    stripDiacritics(cell).toLowerCase().replace(/\s+/g, " ").trim()

  const rows = parseCsv(csvText.replace(/^\uFEFF/, ""))
  if (rows.length < 2) fail("CSV: no data rows")
  const header = rows[0].map(normalizeHeader)
  if (header.length !== EXPECTED_HEADER.length || header.some((h, i) => h !== EXPECTED_HEADER[i])) {
    fail(`CSV: unexpected header ${JSON.stringify(rows[0])}`)
  }

  const departments = new Map()
  const municipalities = new Map()
  const kinds = { municipio: 0, isla: 0, "area-no-municipalizada": 0 }
  const bounds = { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity }
  const allowedName = /^[\p{L}\p{N} .,'’()/-]+$/u

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]
    const rowNumber = r + 1
    if (cells.length !== EXPECTED_HEADER.length) {
      fail(`Row ${rowNumber}: expected ${EXPECTED_HEADER.length} cells, got ${cells.length}`)
    }
    const [departmentCode, departmentName, code, name, type, longitudeRaw, latitudeRaw] = cells.map(
      (cell) => cell.trim(),
    )
    if (!/^\d{2}$/.test(departmentCode)) {
      fail(`Row ${rowNumber}: department code "${departmentCode}" is not 2 digits`)
    }
    if (!/^\d{5}$/.test(code)) fail(`Row ${rowNumber}: municipality code "${code}" is not 5 digits`)
    if (!code.startsWith(departmentCode)) {
      fail(`Row ${rowNumber}: municipality ${code} does not start with department ${departmentCode}`)
    }
    for (const [label, value] of [["department name", departmentName], ["municipality name", name]]) {
      if (value.length === 0) fail(`Row ${rowNumber}: empty ${label}`)
      if (!allowedName.test(value)) fail(`Row ${rowNumber}: unexpected characters in ${label} "${value}"`)
    }
    const kind = KIND_BY_TYPE.get(normalizeHeader(type))
    if (!kind) fail(`Row ${rowNumber}: unknown type "${type}"`)

    const longitude = parseCoordinate(longitudeRaw, "longitude", rowNumber)
    const latitude = parseCoordinate(latitudeRaw, "latitude", rowNumber)
    if (!isWithinBoundingBox(latitude, longitude, COLOMBIA_BOUNDING_BOX)) {
      fail(`Row ${rowNumber}: ${code} centroid (${latitude}, ${longitude}) is outside Colombia's bounding box`)
    }

    const knownDepartment = departments.get(departmentCode)
    if (knownDepartment && knownDepartment.officialName !== departmentName) {
      fail(`Row ${rowNumber}: department ${departmentCode} has two names ("${knownDepartment.officialName}", "${departmentName}")`)
    }
    if (!knownDepartment) {
      departments.set(departmentCode, {
        code: departmentCode,
        officialName: departmentName,
        name: toDisplayName(departmentName),
        isoCode: null,
      })
    }
    if (municipalities.has(code)) fail(`Row ${rowNumber}: duplicate municipality code ${code}`)
    municipalities.set(code, { code, officialName: name, name: toDisplayName(name), kind, latitude, longitude })

    kinds[KIND_LABEL[kind]] += 1
    bounds.south = Math.min(bounds.south, latitude)
    bounds.north = Math.max(bounds.north, latitude)
    bounds.west = Math.min(bounds.west, longitude)
    bounds.east = Math.max(bounds.east, longitude)
  }

  if (municipalities.size < MIN_ROWS || municipalities.size > MAX_ROWS) {
    fail(`CSV: ${municipalities.size} rows, expected between ${MIN_ROWS} and ${MAX_ROWS}`)
  }
  if (departments.size !== EXPECTED_DEPARTMENTS) {
    fail(`CSV: ${departments.size} departments, expected ${EXPECTED_DEPARTMENTS}`)
  }
  const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
  return {
    departments: [...departments.values()].sort(byCode),
    municipalities: [...municipalities.values()].sort(byCode),
    kinds,
    bounds,
  }
}

/**
 * Attaches ISO 3166-2 codes to DANE departments by NAME, using the same
 * comparison key the runtime uses (accents/case/punctuation ignored,
 * "D.C."/"Distrito Capital de" and the "Archipiélago de" prefix dropped).
 * A row is attached only when exactly one department has that key and no
 * other ISO row claims it. Everything else is reported, not guessed.
 */
function attachIsoCodes(departments, isoText, helpers) {
  const { normalizeDepartmentName, stripDiacritics } = helpers
  // Accent/case/punctuation-insensitive key WITHOUT any prefix or D.C. rule.
  const plainKey = (name) =>
    stripDiacritics(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  let parsed
  try {
    parsed = JSON.parse(isoText)
  } catch (error) {
    fail(`ISO 3166-2: invalid JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  const list = parsed?.["3166-2"]
  if (!Array.isArray(list)) fail('ISO 3166-2: expected a top-level "3166-2" array')
  const isoRows = list.filter(
    (row) => typeof row?.code === "string" && typeof row?.name === "string" && row.code.startsWith(`${COUNTRY}-`),
  )
  if (isoRows.length === 0) fail(`ISO 3166-2: no ${COUNTRY}- rows found`)

  const byKey = new Map()
  for (const department of departments) {
    const key = normalizeDepartmentName(department.officialName)
    byKey.set(key, byKey.has(key) ? null : department)
  }
  const pairs = []
  const unmatchedIso = []
  for (const row of [...isoRows].sort((a, b) => (a.code < b.code ? -1 : 1))) {
    const department = byKey.get(normalizeDepartmentName(row.name))
    const isoCode = row.code.slice(COUNTRY.length + 1)
    if (!department || department.isoCode !== null || !/^[A-Z]{2,3}$/.test(isoCode)) {
      unmatchedIso.push({ iso: row.code, isoName: row.name })
      continue
    }
    department.isoCode = isoCode
    pairs.push({
      iso: row.code,
      isoName: row.name,
      daneCode: department.code,
      daneName: department.officialName,
      rule: plainKey(row.name) === plainKey(department.officialName) ? "same-name" : "normalized-name",
    })
  }
  return {
    rowCount: isoRows.length,
    pairs,
    unmatchedIso,
    departmentsWithoutIso: departments
      .filter((department) => department.isoCode === null)
      .map((department) => ({ daneCode: department.code, daneName: department.officialName })),
  }
}

function serializeSnapshot(departments, municipalities) {
  const departmentLines = departments.map(
    (d) => `    ${JSON.stringify([d.code, d.officialName, d.name, d.isoCode])}`,
  )
  const municipalityLines = municipalities.map(
    (m) => `    ${JSON.stringify([m.code, m.officialName, m.name, m.kind, m.latitude, m.longitude])}`,
  )
  return [
    "{",
    `  "schema": ${SCHEMA},`,
    `  "country": ${JSON.stringify(COUNTRY)},`,
    '  "departmentColumns": ["code", "officialName", "name", "isoCode"],',
    '  "municipalityColumns": ["code", "officialName", "name", "kind", "latitude", "longitude"],',
    '  "departments": [',
    departmentLines.join(",\n"),
    "  ],",
    '  "municipalities": [',
    municipalityLines.join(",\n"),
    "  ]",
    "}",
    "",
  ].join("\n")
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const jiti = createJiti(import.meta.url)
  const normalize = await jiti.import("../lib/location/normalize.ts")
  const geoMath = await jiti.import("../lib/location/geo-math.ts")
  const helpers = { ...normalize, ...geoMath }

  const csv = await loadInput(args.csv, DIVIPOLA_URL, "DIVIPOLA")
  const csvSha256 = sha256(csv.buffer)
  const built = buildSnapshot(csv.buffer.toString("utf8"), helpers)

  if (args.check) {
    const committed = JSON.parse(await readFile(metaPath, "utf8"))
    const same = committed?.divipola?.csvSha256 === csvSha256
    console.log(
      same
        ? `OK: official CSV unchanged (sha256 ${csvSha256}, ${built.municipalities.length} rows)`
        : `CHANGED: official CSV sha256 is ${csvSha256}, snapshot was built from ${committed?.divipola?.csvSha256}. Re-run without --check.`,
    )
    process.exitCode = same ? 0 : 2
    return
  }

  const iso = await loadInput(args.iso, ISO_URL, "ISO 3166-2")
  const isoReport = attachIsoCodes(built.departments, iso.buffer.toString("utf8"), helpers)

  const meta = {
    schema: SCHEMA,
    generator: "scripts/build-divipola.mjs",
    retrievedAt: new Date().toISOString(),
    country: COUNTRY,
    divipola: {
      publisher: "DANE (Departamento Administrativo Nacional de Estadística), DIVIPOLA, via datos.gov.co dataset gdxc-w37w",
      url: DIVIPOLA_URL,
      origin: csv.origin,
      lastModifiedHeader: csv.lastModified,
      csvBytes: csv.buffer.length,
      csvSha256,
      rowCount: built.municipalities.length,
      departmentCount: built.departments.length,
      kinds: built.kinds,
      centroidBounds: built.bounds,
    },
    validationBoundingBox: {
      ...helpers.COLOMBIA_BOUNDING_BOX,
      source: "lib/location/geo-math.ts (OpenStreetMap Nominatim, relation 120027, rounded outward)",
    },
    iso3166_2: {
      publisher: "Debian iso-codes project (iso_3166-2.json)",
      url: ISO_URL,
      origin: iso.origin,
      sha256: sha256(iso.buffer),
      rowCount: isoReport.rowCount,
      matched: isoReport.pairs.length,
      unmatchedIso: isoReport.unmatchedIso,
      departmentsWithoutIso: isoReport.departmentsWithoutIso,
      pairs: isoReport.pairs,
    },
  }

  await mkdir(outDir, { recursive: true })
  await writeFile(snapshotPath, serializeSnapshot(built.departments, built.municipalities), "utf8")
  await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8")

  console.log(`DIVIPOLA: ${built.municipalities.length} rows, ${built.departments.length} departments`)
  console.log(`  kinds: ${JSON.stringify(built.kinds)}`)
  console.log(`  csv sha256: ${csvSha256} (${csv.buffer.length} bytes)`)
  console.log(`ISO 3166-2:${COUNTRY}: ${isoReport.pairs.length}/${isoReport.rowCount} rows attached`)
  if (isoReport.unmatchedIso.length > 0) {
    console.log(`  NOT attached (left out): ${JSON.stringify(isoReport.unmatchedIso)}`)
  }
  if (isoReport.departmentsWithoutIso.length > 0) {
    console.log(`  departments without ISO code: ${JSON.stringify(isoReport.departmentsWithoutIso)}`)
  }
  console.log(`Wrote ${path.relative(repoRoot, snapshotPath)}`)
  console.log(`Wrote ${path.relative(repoRoot, metaPath)}`)
}

main().catch((error) => {
  if (error instanceof BuildError) {
    console.error(`build-divipola: ${error.message}`)
  } else {
    console.error(error)
  }
  process.exitCode = 1
})
