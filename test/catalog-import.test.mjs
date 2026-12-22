/**
 * Bulk catalog import — lib/catalog-import and app/actions/catalog-import.ts.
 *
 * Loads the production TypeScript modules through jiti, the same way
 * test/unit/domain.test.mjs does. No network and no database: the server
 * actions run against a recording double of the session client. The only
 * files written are two module doubles in the OS temp directory, removed
 * when the run ends.
 */

import { after, describe, it, mock } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"
import { formatUnits, parseUnits } from "viem"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const lib = jiti("../lib/catalog-import/index.ts")
const { productUnitPriceWei } = jiti("../lib/pricing.ts")
const { USDM_DECIMALS } = jiti("../lib/celo.ts")
const canonicalCopPrice = (cents) => formatUnits(productUnitPriceWei(cents, "COP", null), USDM_DECIMALS)

const {
  CATALOG_IMPORT_MAX_FILE_BYTES,
  CATALOG_IMPORT_MAX_ROWS,
  parseCopPrice,
  formatCopCents,
  decodeCsvBytes,
  detectCsvDelimiter,
  parseCsv,
  normalizeHeader,
  matchCatalogHeaders,
  skuFromName,
  parseCatalogSheet,
  parseCatalogFile,
  detectCatalogFileKind,
  catalogImportRowSchema,
  validateImportRows,
  planCatalogImport,
  buildCatalogUpsertRecords,
  summarizeCatalogPlan,
  describePlannedRow,
  normalizeProductTitle,
  classifyDatabaseFailure,
  buildCatalogReview,
  catalogReviewSentence,
  catalogPublishSentence,
  catalogImportErrorMessage,
  catalogImportDiagnostic,
  catalogClientFailure,
  catalogServerExceptionCode,
  safeCatalogDiagnosticCode,
  buildCatalogTemplateSheets,
  buildCatalogTemplateCsv,
  CATALOG_TEMPLATE_HEADERS,
} = lib

// Exercise backwards-compatible uploads throughout; new templates omit negociable.
const HEADER = ["nombre", "sku", "precio", "stock", "negociable", "estado", "categoria", "descripcion"]

/** Sheet with the standard header and the given data rows. */
function sheet(...rows) {
  return [HEADER, ...rows]
}

function parseOk(matrix) {
  const result = parseCatalogSheet(matrix)
  assert.equal(result.ok, true, result.ok ? "" : `unexpected file error: ${result.error}`)
  return result
}

function fileOf(name, bytes) {
  return {
    name,
    size: bytes.length,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  }
}

// ============================================================================
// Prices (COP, es-CO)
// ============================================================================

describe("parseCopPrice: accepted formats", () => {
  const accepted = [
    [12500, 1_250_000],
    [12500.5, 1_250_050],
    ["12500", 1_250_000],
    ["12.500", 1_250_000],
    ["12.500,50", 1_250_050],
    ["1.250.000", 125_000_000],
    ["$ 12.500", 1_250_000],
    ["12500,5", 1_250_050],
    ["$12.500", 1_250_000],
    ["COP 12.500", 1_250_000],
    ["12.500 COP", 1_250_000],
    ["  12.500  ", 1_250_000],
    ["$\u00a012.500", 1_250_000],
    ["50", 5_000],
    [50, 5_000],
    ["20.000.000", 2_000_000_000],
  ]
  for (const [input, cents] of accepted) {
    it(`${JSON.stringify(input)} -> ${cents} cents`, () => {
      assert.deepEqual(parseCopPrice(input), { ok: true, priceCents: cents })
    })
  }

  it('reads "12.500" as twelve thousand five hundred pesos, not 12,50', () => {
    const result = parseCopPrice("12.500")
    assert.equal(result.ok, true)
    assert.equal(result.priceCents, 12_500 * 100)
    assert.notEqual(result.priceCents, 1_250)
  })

  it("always returns an integer number of cents", () => {
    for (const input of [0.07 * 1000, 1234.56, "1.234,56", "99999,99"]) {
      const result = parseCopPrice(input)
      assert.equal(result.ok, true)
      assert.equal(Number.isInteger(result.priceCents), true)
    }
    assert.deepEqual(parseCopPrice(1234.56), { ok: true, priceCents: 123_456 })
  })
})

describe("parseCopPrice: ambiguous and rejected values", () => {
  for (const input of ["12.5", "12.50", "1.5", "12500.50", "0.5"]) {
    it(`${JSON.stringify(input)} is ambiguous and asks for a price without decimals`, () => {
      const result = parseCopPrice(input)
      assert.equal(result.ok, false)
      assert.equal(result.code, "ambiguous_decimal")
      assert.match(result.message, /sin decimales/)
    })
  }

  const rejected = [
    ["-12.500", "negative"],
    ["\u221212500", "negative"],
    ["$ -500", "negative"],
    [-5, "negative"],
    ["0", "zero"],
    ["0,00", "zero"],
    [0, "zero"],
    ["", "empty"],
    ["   ", "empty"],
    [null, "empty"],
    [undefined, "empty"],
    ["abc", "not_a_number"],
    ["doce mil", "not_a_number"],
    ["12,5,0", "not_a_number"],
    ["1,250,000", "not_a_number"],
    ["12.5000", "not_a_number"],
    ["1.250.50", "not_a_number"],
    ["0.500", "not_a_number"],
    ["1e5", "not_a_number"],
    ["12,", "not_a_number"],
    ["$", "not_a_number"],
    [true, "not_a_number"],
    [Number.NaN, "not_a_number"],
    [Number.POSITIVE_INFINITY, "not_a_number"],
    ["12.500,505", "too_many_decimals"],
    ["12,500", "too_many_decimals"],
    [12.345, "too_many_decimals"],
    ["49", "below_minimum"],
    ["49,99", "below_minimum"],
    [12.5, "below_minimum"],
    ["20.000.001", "above_maximum"],
    [20_000_000.01, "above_maximum"],
    ["999999999999", "above_maximum"],
  ]
  for (const [input, code] of rejected) {
    it(`${JSON.stringify(input) ?? String(input)} -> ${code}`, () => {
      const result = parseCopPrice(input)
      assert.equal(result.ok, false)
      assert.equal(result.code, code)
      assert.equal(typeof result.message, "string")
      assert.ok(result.message.length > 0)
    })
  }

  it("explains a too-low price with the amount that was read", () => {
    const result = parseCopPrice(12.5)
    assert.match(result.message, /\$12,50/)
    assert.match(result.message, /\$50/)
  })
})

describe("formatCopCents", () => {
  it("groups thousands with dots and shows centavos only when present", () => {
    assert.equal(formatCopCents(1_250_000), "$12.500")
    assert.equal(formatCopCents(1_250_050), "$12.500,50")
    assert.equal(formatCopCents(125_000_000), "$1.250.000")
    assert.equal(formatCopCents(5_000), "$50")
    assert.equal(formatCopCents(5), "$0,05")
  })
})

// ============================================================================
// CSV reader
// ============================================================================

describe("CSV: delimiter detection", () => {
  it("detects the comma", () => {
    assert.equal(detectCsvDelimiter("nombre,sku,precio,stock\nArroz,A1,2800,4\n"), ",")
  })

  it("detects the semicolon that Excel writes in Spanish locales", () => {
    assert.equal(detectCsvDelimiter("nombre;sku;precio;stock\r\nArroz;A1;12.500,50;4\r\n"), ";")
  })

  it("ignores delimiters inside quotes and looks only at the first record with content", () => {
    assert.equal(detectCsvDelimiter('\n"nombre, largo";sku;precio\na,b,c,d,e,f\n'), ";")
    assert.equal(detectCsvDelimiter('"a;b;c;d",sku,precio\n1;2;3;4;5;6\n'), ",")
  })

  it("falls back to the comma for a single column", () => {
    assert.equal(detectCsvDelimiter("nombre\nArroz\n"), ",")
    assert.equal(detectCsvDelimiter(""), ",")
  })
})

describe("CSV: RFC 4180 parsing", () => {
  it("parses comma and semicolon files to the same cells", () => {
    const comma = parseCsv("nombre,precio,stock\nArroz,2800,4\n")
    const semicolon = parseCsv("nombre;precio;stock\nArroz;2800;4\n")
    assert.equal(comma.delimiter, ",")
    assert.equal(semicolon.delimiter, ";")
    assert.deepEqual(comma.rows, [["nombre", "precio", "stock"], ["Arroz", "2800", "4"]])
    assert.deepEqual(semicolon.rows, comma.rows)
  })

  it("keeps delimiters, line breaks and doubled quotes that are inside quoted fields", () => {
    const text = 'nombre;descripcion;precio\r\n"Arroz; blanco";"línea 1\r\nlínea 2";"12.500,50"\r\n"Dijo ""hola""";"a,b";3000\r\n'
    const { rows, unterminatedQuote } = parseCsv(text)
    assert.equal(unterminatedQuote, false)
    assert.deepEqual(rows, [
      ["nombre", "descripcion", "precio"],
      ["Arroz; blanco", "línea 1\r\nlínea 2", "12.500,50"],
      ['Dijo "hola"', "a,b", "3000"],
    ])
  })

  it("accepts CRLF, LF and CR line endings and no final line break", () => {
    assert.deepEqual(parseCsv("a,b\r\n1,2\r\n").rows, [["a", "b"], ["1", "2"]])
    assert.deepEqual(parseCsv("a,b\n1,2").rows, [["a", "b"], ["1", "2"]])
    assert.deepEqual(parseCsv("a,b\r1,2\r").rows, [["a", "b"], ["1", "2"]])
  })

  it("keeps blank lines and empty cells so record N is spreadsheet row N", () => {
    assert.deepEqual(parseCsv("a,b\n\n1,\n,2\n").rows, [["a", "b"], [""], ["1", ""], ["", "2"]])
  })

  it("reports a quote that is never closed", () => {
    assert.equal(parseCsv('a,b\n"sin cerrar,2\n3,4\n').unterminatedQuote, true)
  })

  it("returns no rows for empty text", () => {
    assert.deepEqual(parseCsv("").rows, [])
  })
})

describe("CSV: bytes to text", () => {
  it("strips the UTF-8 BOM", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("nombre;precio\nPiña;2800\n", "utf8")])
    const decoded = decodeCsvBytes(bytes)
    assert.equal(decoded.hadBom, true)
    assert.equal(decoded.encoding, "utf-8")
    assert.equal(decoded.text.charCodeAt(0), "n".charCodeAt(0))
    assert.deepEqual(parseCsv(decoded.text).rows[0], ["nombre", "precio"])
  })

  it("reads UTF-8 without BOM", () => {
    const decoded = decodeCsvBytes(new Uint8Array(Buffer.from("Ñame;Añejo;café", "utf8")))
    assert.equal(decoded.hadBom, false)
    assert.equal(decoded.encoding, "utf-8")
    assert.equal(decoded.text, "Ñame;Añejo;café")
  })

  it("falls back to windows-1252 when the bytes are not valid UTF-8", () => {
    const text = "nombre;precio;stock\r\nPiña en almíbar;7500;3\r\nÑame criollo;4.200;5\r\nJalapeño;1.000;2\r\n"
    const bytes = new Uint8Array(Buffer.from(text, "latin1"))
    const decoded = decodeCsvBytes(bytes)
    assert.equal(decoded.encoding, "windows-1252")
    assert.equal(decoded.text, text)
    const result = parseCatalogSheet(parseCsv(decoded.text).rows)
    assert.equal(result.ok, true)
    assert.deepEqual(result.rows.map((row) => row.name), ["Piña en almíbar", "Ñame criollo", "Jalapeño"])
  })

  it("maps the windows-1252 punctuation that Latin-1 does not have", () => {
    // 0x80 euro sign, 0x93/0x94 curly quotes, 0x96 en dash, 0xF1 n with tilde
    const bytes = new Uint8Array([0x80, 0x20, 0x93, 0x61, 0xf1, 0x6f, 0x94, 0x20, 0x96])
    const decoded = decodeCsvBytes(bytes)
    assert.equal(decoded.encoding, "windows-1252")
    assert.equal(decoded.text, "\u20ac \u201ca\u00f1o\u201d \u2013")
  })
})

// ============================================================================
// Headers
// ============================================================================

describe("header matching", () => {
  it("ignores case, accents, surrounding spaces and punctuation", () => {
    assert.equal(normalizeHeader("  NOMBRE "), "nombre")
    assert.equal(normalizeHeader("Descripción"), "descripcion")
    assert.equal(normalizeHeader("Categoría"), "categoria")
    assert.equal(normalizeHeader("Precio (COP)"), "precio_cop")
    assert.equal(normalizeHeader("Nombre del producto"), "nombre_del_producto")
  })

  it("maps the common aliases to the template columns", () => {
    const aliases = {
      nombre: ["nombre", "Producto", "TÍTULO", "titulo"],
      sku: ["SKU", "Código", "codigo", "Referencia", "Identificador"],
      stock: ["Stock", "Cantidad", "Existencias", "Inventario"],
      precio: ["Precio", "precio_cop", "Precio COP", "Valor", "Precio estándar"],
      estado: ["Estado", "Publicado", "Activo"],
      categoria: ["Categoría"],
      descripcion: ["Descripción"],
    }
    for (const [field, labels] of Object.entries(aliases)) {
      for (const label of labels) {
        const match = matchCatalogHeaders([` ${label} `])
        assert.equal(match.columns[field], 0, `${label} should map to ${field}`)
        assert.equal(match.headers[field], label)
      }
    }
  })

  it("reports unknown and repeated columns instead of using them", () => {
    const match = matchCatalogHeaders(["Producto", "Proveedor", "nombre", "precio", null, "  ", "stock", "Bodega"])
    assert.deepEqual(match.columns, { nombre: 0, precio: 3, stock: 6 })
    assert.deepEqual(match.ignored, ["Proveedor", "nombre", "Bodega"])
  })

  it("reads a file whose columns use aliases and a different order", () => {
    const result = parseOk([
      ["Cantidad", "Valor", "Producto", "Referencia", "Activo", "Proveedor"],
      [4, "12.500", "Aceite 1 L", "ACE-1L", "sí", "Don Pedro"],
    ])
    assert.deepEqual(result.ignoredColumns, ["Proveedor"])
    assert.deepEqual(result.matchedColumns, { stock: "Cantidad", precio: "Valor", nombre: "Producto", sku: "Referencia", estado: "Activo" })
    assert.equal(result.rows.length, 1)
    assert.deepEqual(result.rows[0].errors, [])
    assert.deepEqual(result.rows[0].data, {
      rowNumber: 2,
      name: "Aceite 1 L",
      sku: "ACE-1L",
      skuGenerated: false,
      priceCents: 1_250_000,
      discountPercentage: null,
      stock: 4,
      negotiable: false,
      published: true,
      category: null,
      subcategory: null,
      seasonTag: null,
      description: null,
      imageUrl: null,
    })
  })

  it("fails clearly when no column is recognized", () => {
    const result = parseCatalogSheet([["foo", "bar"], ["1", "2"]])
    assert.equal(result.ok, false)
    assert.equal(result.error, "no_recognizable_columns")
  })

  it("names the required columns that are missing", () => {
    const result = parseCatalogSheet([["nombre", "sku"], ["Arroz", "A1"]])
    assert.equal(result.ok, false)
    assert.equal(result.error, "missing_columns")
    assert.match(result.message, /precio y stock/)
  })

  it("fails clearly for an empty sheet and for a sheet with titles only", () => {
    assert.equal(parseCatalogSheet([]).error, "empty_file")
    assert.equal(parseCatalogSheet([[null, ""], []]).error, "empty_file")
    assert.equal(parseCatalogSheet([HEADER]).error, "no_rows")
    assert.equal(parseCatalogSheet([HEADER, [null, "", "  "], []]).error, "no_rows")
  })
})

// ============================================================================
// Row rules
// ============================================================================

describe("row rules: name and text safety", () => {
  it("trims the name and collapses inner spaces", () => {
    const { rows } = parseOk(sheet(["  Arroz   blanco \n 500 g ", "A1", 2800, 4]))
    assert.equal(rows[0].data.name, "Arroz blanco 500 g")
  })

  it("accepts names of 2 and 120 characters and rejects 1 and 121", () => {
    const { rows } = parseOk(sheet(
      ["AB", "S1", 2800, 1],
      ["A".repeat(120), "S2", 2800, 1],
      ["A", "S3", 2800, 1],
      ["A".repeat(121), "S4", 2800, 1],
      [null, "S5", 2800, 1],
    ))
    assert.deepEqual(rows.map((row) => row.errors.length), [0, 0, 1, 1, 1])
    assert.match(rows[2].errors[0], /muy corto/)
    assert.match(rows[3].errors[0], /muy largo/)
    assert.match(rows[4].errors[0], /Falta el nombre/)
  })

  it("rejects text that a spreadsheet would run as a formula", () => {
    const dangerous = ["=SUM(A1:A9)", "+57 300", "@cmd", "\tArroz", "\rArroz", "  =1+1", '=HYPERLINK("http://x","y")']
    const { rows } = parseOk(sheet(...dangerous.map((name, index) => [name, `S${index}`, 2800, 1])))
    for (const row of rows) {
      assert.equal(row.data, null, `row ${row.rowNumber} must be rejected`)
      assert.match(row.errors[0], /no puede empezar con =, \+ o @/)
    }
  })

  it("applies the same rule to category and description", () => {
    const { rows } = parseOk(sheet(
      ["Arroz", "S1", 2800, 1, null, null, "=cmd", null],
      ["Panela", "S2", 2800, 1, null, null, null, "@SUM(1)"],
      ["Sal", "S3", 2800, 1, null, null, "Granos", "Con 10% menos = oferta"],
    ))
    assert.equal(rows[0].data, null)
    assert.equal(rows[1].data, null)
    assert.equal(rows[2].errors.length, 0)
    assert.equal(rows[2].data.description, "Con 10% menos = oferta")
  })

  it("enforces category (60) and description (800) lengths", () => {
    const { rows } = parseOk(sheet(
      ["Arroz", "S1", 2800, 1, null, null, "C".repeat(60), "D".repeat(800)],
      ["Panela", "S2", 2800, 1, null, null, "C".repeat(61), null],
      ["Sal", "S3", 2800, 1, null, null, null, "D".repeat(801)],
    ))
    assert.equal(rows[0].errors.length, 0)
    assert.match(rows[1].errors[0], /Máximo 60/)
    assert.match(rows[2].errors[0], /Máximo 800/)
  })

  it("refuses cells that Excel turned into dates", () => {
    const { rows } = parseOk(sheet(["Arroz", new Date(Date.UTC(2026, 0, 2)), 2800, 1]))
    assert.equal(rows[0].data, null)
    assert.match(rows[0].errors[0], /fecha/)
  })
})

describe("row rules: SKU", () => {
  it("accepts letters, digits, dot, dash and underscore up to 40 characters", () => {
    const { rows } = parseOk(sheet(
      ["Arroz", "ARROZ_500.g-1", 2800, 1],
      ["Panela", "x".repeat(40), 2800, 1],
      ["Barcode", 7702004003508, 2800, 1],
      ["Con ceros", "00123", 2800, 1],
    ))
    assert.deepEqual(rows.map((row) => row.errors), [[], [], [], []])
    assert.equal(rows[2].data.sku, "7702004003508")
    assert.equal(rows[3].data.sku, "00123")
    assert.equal(rows.every((row) => row.skuGenerated === false), true)
  })

  it("rejects spaces, accents, other symbols and more than 40 characters", () => {
    const bad = ["ARROZ 500", "CAFÉ-1", "A/1", "x".repeat(41), "ñame"]
    const { rows } = parseOk(sheet(...bad.map((sku, index) => [`Producto ${index}`, sku, 2800, 1])))
    for (const row of rows) {
      assert.equal(row.data, null)
      assert.match(row.errors[0], /El SKU solo puede tener/)
    }
  })

  it("flags every row that repeats a SKU, with the row numbers", () => {
    const { rows } = parseOk(sheet(
      ["Arroz", "A-1", 2800, 1],
      ["Panela", "B-1", 6500, 1],
      ["Arroz integral", "a-1", 3100, 1],
    ))
    assert.equal(rows[0].data, null)
    assert.equal(rows[2].data, null)
    assert.match(rows[0].errors[0], /repetido en las filas 2 y 4/)
    assert.match(rows[2].errors[0], /repetido en las filas 2 y 4/)
    assert.equal(rows[1].errors.length, 0)
    assert.notEqual(rows[1].data, null)
  })

  it("derives a stable SKU from the name when the cell is blank", () => {
    assert.equal(skuFromName("Café molido 250 g"), "CAFE-MOLIDO-250-G")
    assert.equal(skuFromName("  Ñame   criollo (libra) "), "NAME-CRIOLLO-LIBRA")
    assert.equal(skuFromName("¡¡ !!"), "")
    const long = skuFromName("Detergente en polvo aroma floral bolsa económica de 3 kilos")
    assert.equal(long.length <= 40, true)
    assert.match(long, /^[A-Z0-9]+(-[A-Z0-9]+)*$/)

    const first = parseOk(sheet(["Café molido 250 g", null, 12500, 3], ["Sal", "", 1500, 2]))
    const again = parseOk(sheet(["Sal", "  ", 1500, 2], ["Otro", "X1", 900, 1], ["Café molido 250 g", null, 13000, 9]))
    assert.equal(first.rows[0].data.sku, "CAFE-MOLIDO-250-G")
    assert.equal(first.rows[0].data.skuGenerated, true)
    assert.equal(first.rows[1].data.sku, "SAL")
    assert.equal(again.rows[2].data.sku, first.rows[0].data.sku)
    assert.equal(again.rows[0].data.sku, first.rows[1].data.sku)
  })

  it("asks for a SKU when the name cannot produce one or two names collide", () => {
    const { rows } = parseOk(sheet(
      ["¡¡ !!", null, 2800, 1],
      ["Arroz blanco", null, 2800, 1],
      ["ARROZ  BLANCO", null, 3000, 1],
    ))
    assert.match(rows[0].errors[0], /Escribe un SKU/)
    assert.match(rows[1].errors[0], /se creó a partir del nombre/)
    assert.match(rows[2].errors[0], /filas 3 y 4/)
    assert.equal(rows.every((row) => row.data === null), true)
  })
})

describe("row rules: stock, ignored legacy negociable, estado", () => {
  it("requires a whole stock of zero or more", () => {
    const { rows } = parseOk(sheet(
      ["P1", "S1", 2800, 0],
      ["P2", "S2", 2800, "24"],
      ["P3", "S3", 2800, "1.200"],
      ["P4", "S4", 2800, null],
      ["P5", "S5", 2800, -1],
      ["P6", "S6", 2800, 2.5],
      ["P7", "S7", 2800, "muchas"],
      ["P8", "S8", 2800, "-3"],
      ["P9", "S9", 2800, 1_000_000],
    ))
    assert.deepEqual(rows.slice(0, 3).map((row) => row.data.stock), [0, 24, 1200])
    assert.match(rows[3].errors[0], /Falta el stock/)
    assert.match(rows[4].errors[0], /negativo/)
    assert.match(rows[5].errors[0], /número entero/)
    assert.match(rows[6].errors[0], /número entero/)
    assert.match(rows[7].errors[0], /negativo/)
    assert.match(rows[8].errors[0], /máximo/)
  })

  it("ignores all legacy negociable values and always normalizes fixed prices", () => {
    const yes = ["si", "sí", "SÍ", " Si ", "x", "X", "1", 1, "true", "TRUE", true, "verdadero", "Verdadero"]
    const no = ["no", "NO", "0", 0, "false", false, "falso", "FALSO"]
    const { rows } = parseOk(sheet(
      ...yes.map((value, index) => [`Si ${index}`, `Y${index}`, 2800, 1, value]),
      ...no.map((value, index) => [`No ${index}`, `N${index}`, 2800, 1, value]),
    ))
    assert.equal(rows.every((row) => row.errors.length === 0), true)
    assert.equal(rows.slice(0, yes.length).every((row) => row.data.negotiable === false), true)
    assert.equal(rows.slice(yes.length).every((row) => row.data.negotiable === false), true)
  })

  it("accepts publicado/borrador and the aliases activo/inactivo for estado", () => {
    const { rows } = parseOk(sheet(
      ["P1", "S1", 2800, 1, null, "publicado"],
      ["P2", "S2", 2800, 1, null, " Publicado "],
      ["P3", "S3", 2800, 1, null, "activo"],
      ["P4", "S4", 2800, 1, null, "borrador"],
      ["P5", "S5", 2800, 1, null, "BORRADOR"],
      ["P6", "S6", 2800, 1, null, "inactivo"],
    ))
    assert.deepEqual(rows.map((row) => row.data.published), [true, true, true, false, false, false])
  })

  it("ignores unrecognized legacy flags but rejects unrecognized publication states", () => {
    const { rows } = parseOk(sheet(
      ["P1", "S1", 2800, 1, "tal vez", null],
      ["P2", "S2", 2800, 1, null, "pendiente"],
      ["P3", "S3", 2800, 1, 2, null],
    ))
    assert.deepEqual(rows[0].errors, [])
    assert.equal(rows[0].data.negotiable, false)
    assert.match(rows[1].errors[0], /estado escribe publicado o borrador/)
    assert.deepEqual(rows[2].errors, [])
    assert.equal(rows[2].data.negotiable, false)
  })

  it("collects every problem of a row, not only the first one", () => {
    const { rows } = parseOk(sheet(["=A", "S 1", "abc", null, "quizá", "listo"]))
    assert.equal(rows[0].errors.length, 5)
    assert.equal(rows[0].data, null)
  })
})

// ============================================================================
// Defaults: new products are drafts, every import uses fixed prices
// ============================================================================

const OWNER = { shopkeeperId: "11111111-1111-4111-8111-111111111111", storeId: "22222222-2222-4222-8222-222222222222" }

function existingProduct(overrides = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    sku: "ARROZ-500",
    active: true,
    negotiable: false,
    category: "Granos",
    description: "Bolsa de 500 gramos.",
    ...overrides,
  }
}

describe("publication defaults and fixed prices", () => {
  const blank = () => parseOk(sheet(["Arroz blanco 500 g", "ARROZ-500", "2.800", 40, "", "  ", null, null])).rows[0].data

  it("keeps blank cells as 'not provided' in the normalized row", () => {
    const row = blank()
    assert.equal(row.published, null)
    assert.equal(row.negotiable, false)
    assert.equal(row.category, null)
    assert.equal(row.description, null)
  })

  it("a new product is saved as borrador with a fixed price", () => {
    const plan = planCatalogImport([blank()], new Map())
    assert.equal(plan[0].existing, null)
    assert.equal(plan[0].published, false)
    assert.equal(plan[0].negotiable, false)
    const [record] = buildCatalogUpsertRecords(plan, OWNER)
    assert.deepEqual(record, {
      shopkeeper_id: OWNER.shopkeeperId,
      sku: "ARROZ-500",
      title: "Arroz blanco 500 g",
      price_cents: 280_000,
      price_USDM: canonicalCopPrice(280_000),
      currency: "COP",
      stock: 40,
      active: false,
      negotiable: false,
      category: null,
      description: null,
      image_url: null,
      store_id: OWNER.storeId,
    })
  })

  it("keeps publication/category/description but disables legacy negotiability", () => {
    const existing = existingProduct({ negotiable: true })
    const plan = planCatalogImport([blank()], new Map([[existing.sku, existing]]))
    const [record] = buildCatalogUpsertRecords(plan, OWNER)
    assert.equal(record.active, true)
    assert.equal(record.negotiable, false)
    assert.equal(record.category, "Granos")
    assert.equal(record.description, "Bolsa de 500 gramos.")
    assert.equal(record.price_cents, 280_000)
    assert.equal(record.stock, 40)
  })

  it("explicit publication and text win, but a legacy yes cannot enable offers", () => {
    const row = parseOk(sheet(["Arroz blanco 500 g", "ARROZ-500", 2800, 40, "sí", "borrador", "Despensa", "Nueva"])).rows[0].data
    const existing = existingProduct()
    const plan = planCatalogImport([row], new Map([[existing.sku, existing]]))
    const [record] = buildCatalogUpsertRecords(plan, OWNER)
    assert.equal(record.active, false)
    assert.equal(record.negotiable, false)
    assert.equal(record.category, "Despensa")
    assert.equal(record.description, "Nueva")
    const described = describePlannedRow(plan[0], new Set())
    assert.equal(described.status, "se_actualiza")
    assert.equal(described.published, false)
    assert.match(described.warnings[0], /pasa a borrador/)
  })

  it("writes image_url and keeps consistent keys on every upsert record", () => {
    const rows = parseOk(sheet(["P1", "S1", 2800, 1], ["P2", "S2", 2800, 1, "no", "publicado", "Cat", "Desc"])).rows.map((row) => row.data)
    const records = buildCatalogUpsertRecords(planCatalogImport(rows, new Map()), OWNER)
    const keys = ["active", "category", "currency", "description", "image_url", "negotiable", "price_USDM", "price_cents", "shopkeeper_id", "sku", "stock", "store_id", "title"]
    for (const record of records) assert.deepEqual(Object.keys(record).sort(), keys)

    assert.throws(
      () => buildCatalogUpsertRecords(planCatalogImport(rows, new Map()), { ...OWNER, storeId: null }),
      /store_required/,
    )
  })

  it("counts new, updated, published and drafts", () => {
    const rows = parseOk(sheet(
      ["P1", "S1", 2800, 1, null, "publicado"],
      ["P2", "S2", 2800, 1],
      ["Arroz", "ARROZ-500", 2800, 1],
      ["Sin sku", null, 2800, 1],
    )).rows.map((row) => row.data)
    const existing = existingProduct()
    const plan = planCatalogImport(rows, new Map([[existing.sku, existing]]))
    assert.deepEqual(summarizeCatalogPlan(plan, 2), {
      total: 6,
      nuevos: 3,
      seActualizan: 1,
      errores: 2,
      publicados: 2,
      borradores: 2,
      skuGenerados: 1,
    })
  })

  it("warns when a new row has the name of a product that has no SKU yet", () => {
    const row = parseOk(sheet(["  café  MOLIDO 250 g", "CAFE-250", 12500, 3])).rows[0].data
    const plan = planCatalogImport([row], new Map())
    const titles = new Set([normalizeProductTitle("Café molido 250 g")])
    assert.match(describePlannedRow(plan[0], titles).warnings[0], /repetido/)
    assert.deepEqual(describePlannedRow(plan[0], new Set()).warnings, [])
  })
})

// ============================================================================
// Empty rows and limits
// ============================================================================

describe("empty rows and limits", () => {
  it("skips fully empty rows silently and keeps the spreadsheet row numbers", () => {
    const { rows } = parseOk([
      [],
      HEADER,
      ["Arroz", "A1", 2800, 4],
      [null, "", "   ", null],
      [],
      ["Panela", "B1", 6500, 2],
    ])
    assert.deepEqual(rows.map((row) => [row.rowNumber, row.name]), [[3, "Arroz"], [6, "Panela"]])
    assert.equal(rows.every((row) => row.errors.length === 0), true)
  })

  const manyRows = (count) => Array.from({ length: count }, (_, index) => [`Producto ${index + 1}`, `SKU-${index + 1}`, 1000 + index, index])

  it(`accepts ${500} products`, () => {
    assert.equal(CATALOG_IMPORT_MAX_ROWS, 500)
    const result = parseOk(sheet(...manyRows(500)))
    assert.equal(result.rows.length, 500)
    assert.equal(result.rows.every((row) => row.data !== null), true)
  })

  it("refuses 501 products with a clear message", () => {
    const result = parseCatalogSheet(sheet(...manyRows(501)))
    assert.equal(result.ok, false)
    assert.equal(result.error, "too_many_rows")
    assert.match(result.message, /501 productos y el máximo es 500/)
  })

  it("does not count empty rows against the limit", () => {
    const rows = manyRows(500).flatMap((row) => [row, []])
    assert.equal(parseOk(sheet(...rows)).rows.length, 500)
  })

  it("refuses rows that would not fit in one request", () => {
    const fat = Array.from({ length: 500 }, (_, index) => [`Producto ${index}`, `S-${index}`, 2800, 1, null, null, "ñ".repeat(60), "ñ".repeat(800)])
    const result = parseCatalogSheet(sheet(...fat))
    assert.equal(result.ok, false)
    assert.equal(result.error, "payload_too_big")
  })

  it("refuses a file over 2 MB without reading it", async () => {
    assert.equal(CATALOG_IMPORT_MAX_FILE_BYTES, 2 * 1024 * 1024)
    let read = false
    const result = await parseCatalogFile({
      name: "productos.csv",
      size: CATALOG_IMPORT_MAX_FILE_BYTES + 1,
      arrayBuffer: async () => {
        read = true
        return new ArrayBuffer(0)
      },
    })
    assert.equal(result.ok, false)
    assert.equal(result.error, "file_too_big")
    assert.equal(read, false)
  })

  it("accepts a file of exactly 2 MB and refuses an empty one", async () => {
    const header = Buffer.from("nombre;precio;stock\nArroz;2800;4\n", "utf8")
    const padded = new Uint8Array(CATALOG_IMPORT_MAX_FILE_BYTES).fill(0x20)
    padded.set(header)
    const ok = await parseCatalogFile(fileOf("productos.csv", padded))
    assert.equal(ok.ok, true)
    assert.equal(ok.rows.length, 1)

    const empty = await parseCatalogFile(fileOf("productos.csv", new Uint8Array(0)))
    assert.equal(empty.error, "empty_file")
  })
})

// ============================================================================
// Files
// ============================================================================

describe("file type detection", () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const text = new Uint8Array(Buffer.from("nombre;p", "utf8"))

  it("recognizes .xlsx by its zip signature and .csv by its name", () => {
    assert.equal(detectCatalogFileKind("Productos.XLSX", zip), "xlsx")
    assert.equal(detectCatalogFileKind("productos.csv", text), "csv")
    assert.equal(detectCatalogFileKind("PRODUCTOS.CSV", text), "csv")
  })

  it("flags old .xls files and anything else", () => {
    assert.equal(detectCatalogFileKind("productos.xls", ole), "xls")
    assert.equal(detectCatalogFileKind("productos.xlsx", ole), "xls")
    assert.equal(detectCatalogFileKind("productos.xlsx", text), "unknown")
    assert.equal(detectCatalogFileKind("productos.docx", zip), "unknown")
    assert.equal(detectCatalogFileKind("productos.csv", zip), "unknown")
    assert.equal(detectCatalogFileKind("foto.png", text), "unknown")
    assert.equal(detectCatalogFileKind("sin-extension", text), "unknown")
  })

  it("turns each case into a typed error with a plain message", async () => {
    const xls = await parseCatalogFile(fileOf("productos.xls", ole))
    assert.equal(xls.error, "legacy_xls")
    const pdf = await parseCatalogFile(fileOf("lista.pdf", new Uint8Array(Buffer.from("%PDF-1.7", "utf8"))))
    assert.equal(pdf.error, "wrong_file_type")
    const broken = await parseCatalogFile(fileOf("productos.xlsx", zip), {
      readXlsx: async () => {
        throw new Error("corrupt archive")
      },
    })
    assert.equal(broken.error, "unreadable_file")
    assert.doesNotMatch(broken.message, /corrupt archive/)
    const quotes = await parseCatalogFile(fileOf("productos.csv", new Uint8Array(Buffer.from('nombre,precio,stock\n"Arroz,2800,4\n', "utf8"))))
    assert.equal(quotes.error, "unreadable_file")
  })

  it("reads a semicolon CSV saved by an older Excel (windows-1252, CRLF) end to end", async () => {
    const csv = [
      "Nombre;SKU;Precio;Stock;Negociable;Estado;Categoría;Descripción",
      'Piña en almíbar;PINA-1;"12.500,50";3;sí;publicado;Enlatados;"Lata de 500 g; almíbar ligero"',
      "Ñame criollo;;4.200;5;;;;",
      "",
    ].join("\r\n")
    const result = await parseCatalogFile(fileOf("productos.csv", new Uint8Array(Buffer.from(csv, "latin1"))))
    assert.equal(result.ok, true)
    assert.deepEqual(result.rows.map((row) => row.errors), [[], []])
    assert.deepEqual(result.rows[0].data, {
      rowNumber: 2,
      name: "Piña en almíbar",
      sku: "PINA-1",
      skuGenerated: false,
      priceCents: 1_250_050,
      discountPercentage: null,
      stock: 3,
      negotiable: false,
      published: true,
      category: "Enlatados",
      subcategory: null,
      seasonTag: null,
      description: "Lata de 500 g; almíbar ligero",
      imageUrl: null,
    })
    assert.equal(result.rows[0].warnings.length, 1)
    assert.equal(result.rows[1].data.sku, "NAME-CRIOLLO")
    assert.equal(result.rows[1].data.skuGenerated, true)
    assert.equal(result.rows[1].data.priceCents, 420_000)
  })
})

describe("CSV made of line breaks", () => {
  it("stops parsing at the record cap", () => {
    const result = parseCsv("a,b\n".repeat(50), ",", 10)
    assert.equal(result.rows.length, 10)
    assert.equal(result.truncated, true)
    assert.equal(parseCsv("a,b\n".repeat(10), ",", 10).truncated, false)
  })

  it("is refused as a file instead of freezing the page", async () => {
    const bytes = new Uint8Array(Buffer.from(`nombre,precio,stock\n${"\n".repeat(30_000)}`, "utf8"))
    const result = await parseCatalogFile(fileOf("productos.csv", bytes))
    assert.equal(result.ok, false)
    assert.equal(result.error, "too_many_rows")
  })
})

// ============================================================================
// Server-side re-validation (nothing from the browser is trusted)
// ============================================================================

describe("validateImportRows", () => {
  const good = (overrides = {}) => ({
    rowNumber: 2,
    name: "Arroz blanco 500 g",
    sku: "ARROZ-500",
    skuGenerated: false,
    priceCents: 280_000,
    stock: 40,
    negotiable: null,
    published: null,
    category: null,
    description: null,
    ...overrides,
  })

  it("ignores omitted and forged legacy flags and still writes fixed prices", () => {
    for (const negotiable of [undefined, null, true, false, "sí", "=CMD()"]) {
      const input = good({ negotiable })
      if (negotiable === undefined) delete input.negotiable
      const validated = validateImportRows([input])
      assert.equal(validated.ok, true)
      assert.equal(validated.valid.length, 1)
      assert.equal(validated.valid[0].negotiable, false)
      const existing = existingProduct({ negotiable: true })
      const plan = planCatalogImport(validated.valid, new Map([[existing.sku, existing]]))
      assert.equal(buildCatalogUpsertRecords(plan, OWNER)[0].negotiable, false)
      // The final write boundary also refuses a forged internal plan.
      assert.equal(buildCatalogUpsertRecords([{ ...plan[0], negotiable: true }], OWNER)[0].negotiable, false)
    }
  })

  it("refuses payloads that are not a list, are empty or are too long", () => {
    assert.deepEqual(validateImportRows("rows"), { ok: false, error: "invalid_payload" })
    assert.deepEqual(validateImportRows({ length: 1 }), { ok: false, error: "invalid_payload" })
    assert.deepEqual(validateImportRows(null), { ok: false, error: "invalid_payload" })
    assert.deepEqual(validateImportRows([]), { ok: false, error: "no_rows" })
    const many = Array.from({ length: 501 }, (_, index) => good({ rowNumber: index + 2, sku: `S-${index}` }))
    assert.deepEqual(validateImportRows(many), { ok: false, error: "too_many_rows" })
  })

  it("accepts what the browser parser produces", () => {
    const parsed = parseOk(sheet(["Arroz", "A1", "2.800", 4, "no", "publicado", "Granos", "Bolsa"], ["Sal", null, 1500, 2]))
    const result = validateImportRows(parsed.rows.map((row) => row.data))
    assert.equal(result.ok, true)
    assert.equal(result.valid.length, 2)
    assert.deepEqual(result.valid, parsed.rows.map((row) => row.data))
  })

  it("rejects tampered rows with es-CO messages and never trusts client flags", () => {
    const result = validateImportRows([
      good({ name: "=cmd|' /C calc'!A0" }),
      good({ rowNumber: 3, sku: "con espacio" }),
      good({ rowNumber: 4, sku: "S4", priceCents: 1 }),
      good({ rowNumber: 5, sku: "S5", priceCents: 12.5 }),
      good({ rowNumber: 6, sku: "S6", stock: -1 }),
      good({ rowNumber: 7, sku: "S7", published: "yes" }),
      good({ rowNumber: 8, sku: "S8", description: "x".repeat(801) }),
      { rowNumber: 9 },
      "not a row",
      good({ rowNumber: 11, sku: "S11", shopkeeper_id: "someone-else", store_id: "other", image_url: "http://x" }),
    ])
    assert.equal(result.ok, true)
    assert.deepEqual(result.rows.map((row) => row.errors.length > 0), [true, true, true, true, true, true, true, true, true, false])
    assert.equal(result.valid.length, 1)
    assert.deepEqual(
      Object.keys(result.valid[0]).sort(),
      [
        "category",
        "description",
        "discountPercentage",
        "imageUrl",
        "name",
        "negotiable",
        "priceCents",
        "published",
        "rowNumber",
        "seasonTag",
        "sku",
        "skuGenerated",
        "stock",
        "subcategory",
      ],
    )
    for (const row of result.rows) {
      for (const message of row.errors) assert.doesNotMatch(message, /Invalid|expected|Too (small|big)/)
    }
    assert.match(result.rows[0].errors[0], /El nombre/)
    assert.match(result.rows[2].errors[0], /precio/)
    assert.equal(result.rows[8].rowNumber, 10)
  })

  it("flags repeated SKUs so one statement never touches a row twice", () => {
    const result = validateImportRows([good(), good({ rowNumber: 3, sku: "arroz-500" }), good({ rowNumber: 4, sku: "OTRO" })])
    assert.equal(result.ok, true)
    assert.equal(result.valid.length, 1)
    assert.equal(result.valid[0].sku, "OTRO")
    assert.match(result.rows[0].errors[0], /filas 2 y 3/)
  })

  it("trims text and keeps the schema in step with the parser limits", () => {
    assert.equal(catalogImportRowSchema.parse(good({ name: "  Arroz  " })).name, "Arroz")
    assert.equal(catalogImportRowSchema.safeParse(good({ priceCents: 4_999 })).success, false)
    assert.equal(catalogImportRowSchema.safeParse(good({ priceCents: 5_000 })).success, true)
    assert.equal(catalogImportRowSchema.safeParse(good({ priceCents: 2_000_000_001 })).success, false)
    assert.equal(catalogImportRowSchema.safeParse(good({ stock: 1.5 })).success, false)
    assert.equal(catalogImportRowSchema.safeParse(good({ category: "" })).success, false)
  })
})

describe("database failures become typed errors by code, not by message", () => {
  it("detects that the migration has not been applied", () => {
    for (const code of ["42703", "42P01", "PGRST200", "PGRST202", "PGRST204", "PGRST205", "42P10"]) {
      assert.equal(classifyDatabaseFailure({ code, status: 400 }, "read"), "migration_pending")
      assert.equal(classifyDatabaseFailure({ code, status: 400 }, "write"), "migration_pending")
    }
  })

  it("separates forbidden, signed out, unreachable and rejected", () => {
    assert.equal(classifyDatabaseFailure({ code: "42501", status: 403 }, "write"), "forbidden")
    assert.equal(classifyDatabaseFailure({ code: "PGRST301", status: 401 }, "read"), "unauthenticated")
    assert.equal(classifyDatabaseFailure({ code: "", status: 0 }, "read"), "unavailable")
    assert.equal(classifyDatabaseFailure({ code: "", status: 0 }, "write"), "write_unconfirmed")
    assert.equal(classifyDatabaseFailure({ code: "23514", status: 400 }, "write"), "rejected")
    assert.equal(classifyDatabaseFailure({ code: "57014", status: 500 }, "write"), "rejected")
    assert.equal(classifyDatabaseFailure({ code: "XX000", status: 500 }, "read"), "unavailable")
    assert.equal(classifyDatabaseFailure({ code: "PGRST300", status: 500 }, "read"), "configuration")
    assert.equal(classifyDatabaseFailure({ code: "PGRST002", status: 503 }, "read"), "unavailable")
    assert.equal(classifyDatabaseFailure({ status: 403 }, "read"), "forbidden")
    assert.equal(classifyDatabaseFailure({ status: 400 }, "read"), "unexpected")
    assert.equal(classifyDatabaseFailure({}, "write"), "rejected")
  })

  it("has an honest es-CO sentence for every code", () => {
    assert.match(catalogImportErrorMessage("migration_pending"), /aún no está habilitada.*Contacta soporte.*No se guardó nada/)
    assert.doesNotMatch(catalogImportErrorMessage("write_unconfirmed"), /No se guardó nada/)
    const banned = /vitrina|bodega|superficie|agéntico/i
    for (const code of ["unauthenticated", "not_shopkeeper", "store_required", "invalid_file", "preview_unavailable", "page_outdated", "configuration", "invalid_payload", "no_rows", "too_many_rows", "invalid_rows", "migration_pending", "forbidden", "rejected", "unavailable", "write_unconfirmed", "unexpected"]) {
      const message = catalogImportErrorMessage(code)
      assert.equal(typeof message, "string")
      assert.ok(message.length > 10)
      assert.doesNotMatch(message, banned)
      assert.doesNotMatch(message, /internet|SQL|wei|migration|products\.sku/i)
    }
  })
})

describe("safe import diagnostics", () => {
  it("distinguishes local files, action transport, outdated pages and review assembly", () => {
    const error = new Error("sensitive fixture detail")
    assert.deepEqual(catalogClientFailure("file", error), { error: "invalid_file", diagnostic: "CAT-FILE-FILE" })
    assert.deepEqual(catalogClientFailure("preview", error), { error: "preview_unavailable", diagnostic: "CAT-PREVIEW-REQUEST" })
    assert.deepEqual(catalogClientFailure("review", error), { error: "unexpected", diagnostic: "CAT-REVIEW-UNEXPECTED" })
    assert.deepEqual(catalogClientFailure("preview", new Error("Failed to find Server Action 'old'. This request might be from an older deployment.")), {
      error: "page_outdated", diagnostic: "CAT-PREVIEW-REFRESH",
    })
    assert.equal(catalogServerExceptionCode(new Error("supabaseUrl is required")), "configuration")
    assert.equal(catalogServerExceptionCode(new DOMException("timeout fixture", "TimeoutError")), "unavailable")
    assert.equal(catalogServerExceptionCode(error), "unexpected")
  })

  it("never includes exception names/messages or row values in diagnostic codes", () => {
    assert.equal(safeCatalogDiagnosticCode("42P01"), "42P01")
    assert.equal(safeCatalogDiagnosticCode("PGRST205"), "PGRST205")
    assert.equal(safeCatalogDiagnosticCode("row_count_mismatch"), "row_count_mismatch")
    for (const value of ["sensitive fixture detail", "TypeError", "https://example.invalid/private", "", undefined]) {
      assert.equal(safeCatalogDiagnosticCode(value), "unknown")
    }
    assert.equal(catalogImportDiagnostic("migration_pending", "sku"), "CAT-SKU-SETUP")
    assert.equal(catalogImportDiagnostic("unavailable", "store"), "CAT-STORE-SERVICE")
  })
})

// ============================================================================
// Preview model and sentences
// ============================================================================

describe("preview model", () => {
  it("lists rows with errors first and counts what will happen", () => {
    const parse = parseOk(sheet(
      ["Arroz", "A1", 2800, 4, null, "publicado"],
      ["Sin precio", "B1", null, 1],
      ["Panela", "C1", 6500, 2],
      ["Sal", null, 1500, 9],
    ))
    const valid = parse.rows.filter((row) => row.data !== null).map((row) => row.data)
    const existing = existingProduct({ sku: "C1", active: true })
    const plan = planCatalogImport(valid, new Map([["C1", existing]]))
    const serverRows = plan.map((item) => describePlannedRow(item, new Set()))
    const review = buildCatalogReview(parse, serverRows)

    assert.deepEqual(review.errorRows.map((row) => row.rowNumber), [3])
    assert.match(review.errorRows[0].messages[0], /Falta el precio/)
    assert.deepEqual(review.readyRows.map((row) => [row.rowNumber, row.status]), [[2, "nuevo"], [4, "se_actualiza"], [5, "nuevo"]])
    assert.deepEqual(review.totals, { total: 4, nuevos: 2, seActualizan: 1, errores: 1, publicados: 2, borradores: 1, skuGenerados: 1 })
    assert.deepEqual(review.importable, valid)
    assert.equal(review.readyRows[2].skuGenerated, true)
    assert.equal(catalogReviewSentence(review.totals), "2 productos nuevos, 1 se actualiza, 1 con errores.")
    assert.equal(catalogPublishSentence(review.totals), "2 quedan publicados de una vez y 1 queda como borrador.")
  })

  it("treats a row the server rejected or did not answer for as an error", () => {
    const parse = parseOk(sheet(["Arroz", "A1", 2800, 4], ["Panela", "B1", 6500, 2]))
    const review = buildCatalogReview(parse, [
      { rowNumber: 2, sku: "A1", name: "Arroz", status: "error", messages: ["El precio no es válido."], warnings: [], published: null, negotiable: null },
    ])
    assert.equal(review.readyRows.length, 0)
    assert.equal(review.importable.length, 0)
    assert.deepEqual(review.errorRows.map((row) => row.messages[0]), ["El precio no es válido.", "No pudimos revisar esta fila. Sube el archivo otra vez."])
  })

  it("writes the summary sentence the way a person would say it", () => {
    const totals = (nuevos, seActualizan, errores) => ({ total: nuevos + seActualizan + errores, nuevos, seActualizan, errores, publicados: 0, borradores: nuevos + seActualizan, skuGenerados: 0 })
    assert.equal(catalogReviewSentence(totals(38, 4, 3)), "38 productos nuevos, 4 se actualizan, 3 con errores.")
    assert.equal(catalogReviewSentence(totals(1, 0, 0)), "1 producto nuevo.")
    assert.equal(catalogReviewSentence(totals(0, 4, 0)), "4 productos se actualizan.")
    assert.equal(catalogReviewSentence(totals(0, 0, 1)), "1 producto con errores.")
    assert.equal(catalogReviewSentence(totals(0, 1, 2)), "1 producto se actualiza, 2 con errores.")
    assert.equal(catalogReviewSentence(totals(0, 0, 0)), "No hay productos para guardar.")
    assert.equal(catalogPublishSentence({ ...totals(3, 0, 0), publicados: 3, borradores: 0 }), "3 quedan publicados de una vez.")
    assert.equal(catalogPublishSentence(totals(1, 0, 0)), "1 queda como borrador: los clientes no lo ven hasta que lo publiques.")
    assert.equal(catalogPublishSentence(totals(0, 0, 2)), "")
  })

  it("says what was saved in plain words", () => {
    const { catalogSavedSentence } = lib
    assert.equal(catalogSavedSentence({ created: 38, updated: 4 }), "Guardamos 42 productos: 38 nuevos y 4 actualizados.")
    assert.equal(catalogSavedSentence({ created: 1, updated: 1 }), "Guardamos 2 productos: 1 nuevo y 1 actualizado.")
    assert.equal(catalogSavedSentence({ created: 1, updated: 0 }), "Guardamos 1 producto nuevo.")
    assert.equal(catalogSavedSentence({ created: 5, updated: 0 }), "Guardamos 5 productos nuevos.")
    assert.equal(catalogSavedSentence({ created: 0, updated: 1 }), "Actualizamos 1 producto.")
    assert.equal(catalogSavedSentence({ created: 0, updated: 7 }), "Actualizamos 7 productos.")
  })
})

// ============================================================================
// Example files
// ============================================================================

const plainCell = (cell) => (cell !== null && typeof cell === "object" ? cell.value : cell)
const plainSheet = (templateSheet) => templateSheet.data.map((row) => row.map(plainCell))

describe("example files", () => {
  it("imports the new CSV template without a negotiation column, with explicit drafts/publication", async () => {
    const csv = buildCatalogTemplateCsv() + 'Arroz;A1;"12.500,50";;3;publicado;;;;;\r\nPanela;P1;6500;;2;borrador;;;;;\r\n'
    const result = await parseCatalogFile(fileOf("productos.csv", new Uint8Array(Buffer.from(csv, "utf8"))))
    assert.equal(result.ok, true)
    assert.deepEqual(result.ignoredColumns, [])
    assert.deepEqual(result.rows.map((row) => row.errors), [[], []])
    assert.deepEqual(result.rows.map((row) => [row.data.priceCents, row.data.published, row.data.negotiable]), [
      [1_250_050, true, false],
      [650_000, false, false],
    ])
  })

  it("uses exactly the agreed column titles including discounts, taxonomy and image_url", () => {
    assert.deepEqual([...CATALOG_TEMPLATE_HEADERS], [
      "nombre",
      "sku",
      "precio",
      "descuento_porcentaje",
      "stock",
      "estado",
      "categoria",
      "subcategoria",
      "temporada",
      "descripcion",
      "imagen_url",
    ])
  })

  it("builds Productos (titles only), Ejemplo (three rows) and Instrucciones", () => {
    const [products, example, instructions] = buildCatalogTemplateSheets()
    assert.deepEqual([products.sheet, example.sheet, instructions.sheet], ["Productos", "Ejemplo", "Instrucciones"])
    assert.deepEqual(plainSheet(products), [CATALOG_TEMPLATE_HEADERS])
    assert.equal(example.data.length, 4)
    assert.deepEqual(plainSheet(example)[0], CATALOG_TEMPLATE_HEADERS)
  })

  it("has example rows that pass the importer and show what blank cells do", () => {
    const result = parseOk(plainSheet(buildCatalogTemplateSheets()[1]))
    assert.equal(result.rows.length, 3)
    assert.deepEqual(result.rows.map((row) => row.errors), [[], [], []])
    assert.deepEqual(result.rows.map((row) => row.data.published), [true, true, null])
    assert.deepEqual(result.rows.map((row) => row.data.negotiable), [false, false, false])
    assert.deepEqual(result.rows.map((row) => row.skuGenerated), [false, false, true])
    assert.equal(result.rows.every((row) => row.data.priceCents % 100 === 0 && row.data.priceCents >= 100_000), true)
  })

  it("explains publication defaults and fixed prices without offering negotiation", () => {
    const rows = plainSheet(buildCatalogTemplateSheets()[2])
    const help = new Map(rows.map((row) => [row[0], row[1]]))
    for (const column of CATALOG_TEMPLATE_HEADERS) assert.ok(help.get(column), `missing help for ${column}`)
    assert.match(help.get("estado"), /vacío: un producto nuevo queda como borrador/)
    assert.equal(help.has("negociable"), false)
    assert.match(help.get("precio"), /12\.500/)
    const everything = rows.flat().filter((cell) => typeof cell === "string").join(" ")
    assert.match(everything, /precio fijo/)
    assert.doesNotMatch(everything, /negociable|18 %|aceptas.*ofrezca/)
    assert.doesNotMatch(everything, /vitrina|bodega|superficie|agéntico/i)
  })

  it("offers a CSV with the titles only, UTF-8 with BOM, that the importer recognizes", () => {
    const csv = buildCatalogTemplateCsv()
    assert.equal(csv.charCodeAt(0), 0xfeff)
    const bytes = new Uint8Array(Buffer.from(csv, "utf8"))
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    const decoded = decodeCsvBytes(bytes)
    assert.equal(decoded.hadBom, true)
    const parsed = parseCsv(decoded.text)
    assert.equal(parsed.delimiter, ";")
    assert.deepEqual(parsed.rows, [CATALOG_TEMPLATE_HEADERS])
    assert.equal(parseCatalogSheet(parsed.rows).error, "no_rows")
  })
})

// ============================================================================
// .xlsx round trip through the real writer and reader (Node entry points)
// ============================================================================

const nodeEntries = ["write-excel-file/node/index.js", "read-excel-file/node/index.js"]
const missingEntry = nodeEntries.find((entry) => !existsSync(`${process.cwd()}/node_modules/${entry}`))

describe("xlsx round trip", () => {
  it(
    "writes the template with write-excel-file/node and reads it back with read-excel-file/node",
    { skip: missingEntry ? `not installed: ${missingEntry}` : false },
    async () => {
      const { default: writeXlsxFile } = await import("write-excel-file/node")
      const { readSheet } = await import("read-excel-file/node")

      const sheets = buildCatalogTemplateSheets()
      sheets[0].data.push(
        ["Arroz blanco 500 g", "ARROZ-500", 2800, null, 40, "publicado", "Granos", "Arroz", null, "Bolsa de 500 gramos.", "https://cdn.ejemplo.com/arroz.jpg"],
        ["Piña en almíbar", null, "12.500,50", 15, 3, null, null, null, "Navidad", null, null],
        [null, null, null, null, null, null, null, null, null, null, null],
        ["  =SUM(A1)", "X1", 1000, null, 1, null, null, null, null, null, null],
        ["Jabón de coco", "JABON.COCO_1", 3200.5, null, 0, "borrador", null, null, null, "Barra de 300 g\npara ropa", null],
      )
      const buffer = await writeXlsxFile(sheets).toBuffer()
      assert.equal(buffer[0], 0x50)
      assert.equal(buffer[1], 0x4b)
      assert.equal(detectCatalogFileKind("plantilla-catalogo-lanark.xlsx", buffer.subarray(0, 8)), "xlsx")

      const result = await parseCatalogFile(fileOf("plantilla-catalogo-lanark.xlsx", new Uint8Array(buffer)), {
        readXlsx: (data) => readSheet(Buffer.from(data), { trim: false }),
      })
      assert.equal(result.ok, true)
      assert.deepEqual(result.ignoredColumns, [])
      assert.deepEqual(result.rows.map((row) => row.rowNumber), [2, 3, 5, 6])
      assert.deepEqual(result.rows[0].data, {
        rowNumber: 2,
        name: "Arroz blanco 500 g",
        sku: "ARROZ-500",
        skuGenerated: false,
        priceCents: 280_000,
        discountPercentage: null,
        stock: 40,
        negotiable: false,
        published: true,
        category: "Granos",
        subcategory: "Arroz",
        seasonTag: null,
        description: "Bolsa de 500 gramos.",
        imageUrl: "https://cdn.ejemplo.com/arroz.jpg",
      })
      assert.equal(result.rows[1].data.sku, "PINA-EN-ALMIBAR")
      assert.equal(result.rows[1].data.priceCents, 1_250_050)
      assert.equal(result.rows[1].data.discountPercentage, 15)
      assert.equal(result.rows[1].data.seasonTag, "Navidad")
      assert.equal(result.rows[2].data, null)
      assert.match(result.rows[2].errors[0], /no puede empezar con =/)
      assert.equal(result.rows[3].data.priceCents, 320_050)
      assert.equal(result.rows[3].data.negotiable, false)
      assert.equal(result.rows[3].data.published, false)
      assert.equal(result.rows[3].data.description, "Barra de 300 g\npara ropa")

      const example = parseCatalogSheet(await readSheet(buffer, "Ejemplo", { trim: false }))
      assert.equal(example.ok, true)
      assert.equal(example.rows.length, 3)
      assert.equal(example.rows.every((row) => row.data !== null), true)
    },
  )
})

// ============================================================================
// Server actions (app/actions/catalog-import.ts) against a recording fake of
// the session client. next/cache and the Supabase server client are swapped
// through jiti aliases; everything else is the production code.
// ============================================================================

const doubles = mkdtempSync(join(tmpdir(), "lanark-catalog-import-"))
writeFileSync(
  join(doubles, "next-cache.cjs"),
  "module.exports = { revalidatePath: (path) => { globalThis.__catalogImportTest.revalidated.push(path) } }\n",
)
writeFileSync(
  join(doubles, "supabase-server.cjs"),
  "module.exports = { createClient: async () => globalThis.__catalogImportTest.client }\n",
)
writeFileSync(
  join(doubles, "next-navigation.cjs"),
  "module.exports = { redirect: (to) => { throw new Error(`redirect:${to}`) } }",
)
after(() => rmSync(doubles, { recursive: true, force: true }))

const actionJiti = createJiti(fileURLToPath(import.meta.url), {
  alias: {
    "next/cache": join(doubles, "next-cache.cjs"),
    "@/lib/supabase/server": join(doubles, "supabase-server.cjs"),
    "@": process.cwd(),
  },
})
const { previewCatalogImport, commitCatalogImport } = actionJiti("../app/actions/catalog-import.ts")

const ok = (data, status = 200) => ({ data, error: null, status })
const failed = (code, status = 400) => ({ data: null, error: { code, message: "column products.sku does not exist" }, status })

/**
 * Session-client double. Every query is recorded as { table, ops } and
 * answered by `answers`; an unplanned query fails the test.
 */
function installSession({ user = { id: OWNER.shopkeeperId }, authError = null, answers = {} } = {}) {
  const calls = []
  const respond = (call) => {
    const used = (method) => call.ops.some(([name]) => name === method)
    const args = (method) => call.ops.find(([name]) => name === method)[1]
    if (call.table === "profiles") return answers.profile ?? ok({ role: "shopkeeper" })
    if (call.table === "stores") return answers.store ?? ok([{ id: OWNER.storeId, owner_id: OWNER.shopkeeperId }])
    if (call.table === "audit_log") return answers.audit ?? ok(null, 201)
    if (call.table === "products" && used("upsert")) {
      return answers.upsert ?? ok(args("upsert")[0].map((_, index) => ({ id: `product-${index}` })), 201)
    }
    if (call.table === "products" && used("in")) {
      if (answers.skuLookup) return answers.skuLookup
      const wanted = new Set(args("in")[1])
      return ok((answers.existing ?? []).filter((product) => wanted.has(product.sku)))
    }
    if (call.table === "products" && used("is")) return answers.titleLookup ?? ok(answers.titles ?? [])
    if (call.table === "products" && used("insert")) return answers.insert ?? ok(null, 201)
    if (call.table === "products" && used("update")) return answers.update ?? ok({ ...answers.product?.data, ...args("update")[0] })
    if (call.table === "products" && used("single")) return answers.product ?? ok(null)
    if (
      call.table === "products" &&
      used("select") &&
      call.ops.some(([name, opArgs]) => name === "eq" && opArgs[0] === "active")
    ) {
      return answers.activeProducts ?? ok([])
    }
    if (call.table === "offers") return answers.offer ?? ok({ id: "offer-1" }, 201)
    throw new Error(`unplanned query on ${call.table}`)
  }
  const from = (table) => {
    const call = { table, ops: [] }
    calls.push(call)
    const builder = new Proxy({}, {
      get(_target, property) {
        if (property === "then") {
          return (resolve, reject) => Promise.resolve().then(() => respond(call)).then(resolve, reject)
        }
        return (...methodArgs) => {
          call.ops.push([property, methodArgs])
          return builder
        }
      },
    })
    return builder
  }
  const state = {
    client: { auth: { getUser: async () => ({ data: { user }, error: authError }) }, from },
    revalidated: [],
    calls,
  }
  globalThis.__catalogImportTest = state
  return state
}

const writes = (state) => state.calls.filter((call) => call.ops.some(([name]) => ["upsert", "insert", "update", "delete"].includes(name)))
const argsOf = (call, method) => call.ops.find(([name]) => name === method)[1]

function fileRows(...rows) {
  return parseOk(sheet(...rows)).rows.map((row) => row.data)
}

describe("27-row XLSX preview reproduction (template fixture, not the user's workbook)", () => {
  it("round-trips 27 template rows and previews them with owned-store/schema reads only",
    { skip: missingEntry ? `not installed: ${missingEntry}` : false },
    async () => {
      const { default: writeXlsxFile } = await import("write-excel-file/node")
      const { readSheet } = await import("read-excel-file/node")
      const sheets = buildCatalogTemplateSheets()
      const examples = plainSheet(sheets[1]).slice(1)
      for (let index = 0; index < 27; index++) {
        const row = [...examples[index % examples.length]]
        row[1] = `XLSX-TEST-${String(index + 1).padStart(2, "0")}`
        sheets[0].data.push(row)
      }
      const buffer = await writeXlsxFile(sheets).toBuffer()
      assert.ok(buffer.byteLength < CATALOG_IMPORT_MAX_FILE_BYTES)
      const parsed = await parseCatalogFile(fileOf("catalogo-prueba-27.xlsx", new Uint8Array(buffer)), {
        readXlsx: (data) => readSheet(Buffer.from(data), { trim: false }),
      })
      assert.equal(parsed.ok, true)
      assert.equal(parsed.rows.length, 27)
      assert.equal(parsed.rows.every((row) => row.data !== null && row.errors.length === 0), true)
      const payload = parsed.rows.map((row) => row.data)
      const state = installSession({ answers: { existing: [
        existingProduct({ sku: "XLSX-TEST-01" }), existingProduct({ sku: "XLSX-TEST-02" }),
      ] } })
      const result = await previewCatalogImport(payload)
      assert.equal(result.ok, true)
      assert.deepEqual(result.totals, {
        total: 27, nuevos: 25, seActualizan: 2, errores: 0, publicados: 18, borradores: 9, skuGenerados: 0,
      })
      const review = buildCatalogReview(parsed, result.rows)
      assert.equal(review.importable.length, 27)
      assert.equal(review.errorRows.length, 0)
      assert.equal(writes(state).length, 0)
      assert.deepEqual(state.revalidated, [])
      const lookup = state.calls.find((call) => call.ops.some(([method]) => method === "in"))
      assert.equal(argsOf(lookup, "in")[1].length, 27)
      assert.deepEqual(argsOf(state.calls.find((call) => call.table === "stores"), "eq"), ["owner_id", OWNER.shopkeeperId])

      // The same valid workbook is not a file/network error when a required
      // server column/table is absent. Do not retry writes or alter the schema.
      const quiet = mock.method(console, "error", () => {})
      try {
        for (const code of ["42703", "42P01", "PGRST205"]) {
          const failedState = installSession({ answers: { skuLookup: failed(code) } })
          assert.deepEqual(await previewCatalogImport(payload), {
            ok: false, error: "migration_pending", diagnostic: "CAT-SKU-SETUP",
          })
          assert.equal(writes(failedState).length, 0)
        }
      } finally {
        quiet.mock.restore()
      }
    },
  )
})

describe("previewCatalogImport", () => {
  it("identifies returned failures by read stage without exposing database messages", async () => {
    const quiet = mock.method(console, "error", () => {})
    try {
      for (const [answers, error, diagnostic] of [
        [{ profile: failed("42P01") }, "migration_pending", "CAT-PROFILE-SETUP"],
        [{ store: failed("PGRST205") }, "migration_pending", "CAT-STORE-SETUP"],
        [{ skuLookup: failed("42703") }, "migration_pending", "CAT-SKU-SETUP"],
        [{ titleLookup: failed("42P01") }, "migration_pending", "CAT-TITLES-SETUP"],
        [{ profile: failed("PGRST301", 401) }, "unauthenticated", "CAT-PROFILE-SESSION"],
        [{ store: failed("42501", 403) }, "forbidden", "CAT-STORE-ACCESS"],
        [{ store: failed("PGRST300", 500) }, "configuration", "CAT-STORE-CONFIG"],
        [{ skuLookup: failed("PGRST002", 503) }, "unavailable", "CAT-SKU-SERVICE"],
        [{ skuLookup: failed("", 0) }, "unavailable", "CAT-SKU-SERVICE"],
      ]) {
        const state = installSession({ answers })
        const result = await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4]))
        assert.deepEqual(result, { ok: false, error, diagnostic })
        assert.equal(writes(state).length, 0)
        assert.doesNotMatch(JSON.stringify(result), /does not exist|products\.sku|Arroz/)
      }
      for (const call of quiet.mock.calls) {
        assert.doesNotMatch(JSON.stringify(call.arguments), /does not exist|products\.sku|Arroz|A1/)
      }
    } finally {
      quiet.mock.restore()
    }
  })

  it("classifies thrown auth/config exceptions and logs only fixed codes, not error names or messages", async () => {
    const quiet = mock.method(console, "error", () => {})
    try {
      let state = installSession()
      Object.defineProperty(state, "client", { get() { throw new Error("supabaseUrl is required") } })
      assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), {
        ok: false, error: "configuration", diagnostic: "CAT-AUTH-CONFIG",
      })
      assert.equal(writes(state).length, 0)

      state = installSession()
      state.client.auth.getUser = async () => { throw new DOMException("private timeout detail", "TimeoutError") }
      assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), {
        ok: false, error: "unavailable", diagnostic: "CAT-AUTH-SERVICE",
      })
      state = installSession()
      state.client.auth.getUser = async () => {
        const error = new Error("private exception detail")
        error.name = "private exception name"
        throw error
      }
      assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), {
        ok: false, error: "unexpected", diagnostic: "CAT-AUTH-UNEXPECTED",
      })
      for (const call of quiet.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), /private|supabaseUrl|Arroz|A1/)
    } finally {
      quiet.mock.restore()
    }
  })

  it("requires an owned store before reading products, including when a store is forged in the payload", async () => {
    for (const [store, error] of [
      [ok([]), "store_required"],
      [ok(null), "store_required"],
      [ok([{ id: OWNER.storeId, owner_id: "someone-else" }]), "forbidden"],
    ]) {
      const state = installSession({ answers: { store } })
      const rows = fileRows(["Arroz", "A1", 2800, 4]).map((row) => ({ ...row, store_id: OWNER.storeId }))
      assert.deepEqual(await previewCatalogImport(rows), { ok: false, error })
      assert.equal(writes(state).length, 0)
      assert.deepEqual(state.calls.map((call) => call.table), ["profiles", "stores"])
      assert.deepEqual(argsOf(state.calls[1], "eq"), ["owner_id", OWNER.shopkeeperId])
    }
    assert.match(catalogImportErrorMessage("store_required"), /crea tu tienda.*perfil de vendedor/)
    assert.match(catalogImportErrorMessage("store_required"), /No se guardó ningún producto/)
  })

  it("requires a signed-in user and asks nothing of the database otherwise", async () => {
    const state = installSession({ user: null })
    assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), { ok: false, error: "unauthenticated" })
    assert.equal(state.calls.length, 0)

    installSession({ user: null, authError: { name: "AuthRetryableFetchError", status: 0 } })
    assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), { ok: false, error: "unavailable" })
  })

  it("requires the shopkeeper role from the profile, not from the request", async () => {
    const state = installSession({ answers: { profile: ok({ role: "client" }) } })
    const result = await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4]))
    assert.deepEqual(result, { ok: false, error: "not_shopkeeper" })
    assert.deepEqual(state.calls.map((call) => call.table), ["profiles"])
    assert.deepEqual(argsOf(state.calls[0], "eq"), ["id", OWNER.shopkeeperId])

    installSession({ answers: { profile: ok(null) } })
    assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), { ok: false, error: "not_shopkeeper" })
  })

  it("says per row whether it is new, an update or an error, and writes nothing", async () => {
    const state = installSession({
      answers: {
        existing: [existingProduct({ sku: "ARROZ-500", active: true, negotiable: false })],
        titles: [{ title: "PANELA  por 2 unidades" }],
      },
    })
    const rows = [
      ...fileRows(["Arroz blanco 500 g", "ARROZ-500", 2900, 35], ["Panela por 2 unidades", "PANELA-2U", 6500, 25, "sí", "publicado"]),
      { rowNumber: 9, name: "=cmd", sku: "X", skuGenerated: false, priceCents: 1, stock: 1, negotiable: null, published: null, category: null, description: null },
    ]
    const result = await previewCatalogImport(rows)
    assert.equal(result.ok, true)
    assert.deepEqual(result.rows.map((row) => [row.rowNumber, row.status]), [[2, "se_actualiza"], [3, "nuevo"], [9, "error"]])
    assert.deepEqual([result.rows[0].published, result.rows[0].negotiable], [true, false])
    assert.deepEqual([result.rows[1].published, result.rows[1].negotiable], [true, false])
    assert.match(result.rows[1].warnings[0], /mismo nombre y sin SKU/)
    assert.ok(result.rows[2].messages.length >= 2)
    assert.deepEqual(result.totals, { total: 3, nuevos: 1, seActualizan: 1, errores: 1, publicados: 2, borradores: 0, skuGenerados: 0 })

    assert.equal(writes(state).length, 0)
    assert.deepEqual(state.revalidated, [])
    const lookup = state.calls.find((call) => call.table === "products" && call.ops.some(([name]) => name === "in"))
    assert.deepEqual(argsOf(lookup, "eq"), ["shopkeeper_id", OWNER.shopkeeperId])
    assert.deepEqual(argsOf(lookup, "in"), ["sku", ["ARROZ-500", "PANELA-2U"]])
  })

  it("looks SKUs up in batches of 100", async () => {
    const state = installSession()
    const rows = fileRows(...Array.from({ length: 250 }, (_, index) => [`Producto ${index}`, `S-${index}`, 2800, 1]))
    const result = await previewCatalogImport(rows)
    assert.equal(result.ok, true)
    assert.equal(result.totals.nuevos, 250)
    const lookups = state.calls.filter((call) => call.ops.some(([name]) => name === "in"))
    assert.deepEqual(lookups.map((call) => argsOf(call, "in")[1].length), [100, 100, 50])
  })

  it("reports migration_pending from the database code and refuses bad payloads", async () => {
    const quiet = mock.method(console, "error", () => {})
    try {
      installSession({ answers: { skuLookup: failed("42703") } })
      assert.deepEqual(await previewCatalogImport(fileRows(["Arroz", "A1", 2800, 4])), {
        ok: false, error: "migration_pending", diagnostic: "CAT-SKU-SETUP",
      })
      for (const call of quiet.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), /does not exist|Arroz|A1/)
    } finally {
      quiet.mock.restore()
    }
    installSession()
    assert.deepEqual(await previewCatalogImport("nope"), { ok: false, error: "invalid_payload" })
    assert.deepEqual(await previewCatalogImport([]), { ok: false, error: "no_rows" })
  })
})

describe("commitCatalogImport", () => {
  const sample = () => fileRows(
    ["Arroz blanco 500 g", "ARROZ-500", "2.900", 35],
    ["Panela por 2 unidades", "PANELA-2U", 6500, 25, "no", "publicado", "Despensa", "Dos panelas."],
    ["Huevos AA por 30", null, 18500, 12],
  )

  it("writes every row in one upsert on (shopkeeper_id, sku), audits once and revalidates", async () => {
    const state = installSession({ answers: { existing: [existingProduct({ sku: "ARROZ-500" })] } })
    const tampered = sample().map((row) => ({ ...row, shopkeeper_id: "someone-else", store_id: "another-store", image_url: "http://x", price_USDM: "999" }))
    const result = await commitCatalogImport(tampered)
    assert.deepEqual(result, { ok: true, total: 3, created: 2, updated: 1, published: 2, drafts: 1, storeLinked: true, audit: { ok: true } })

    const upserts = state.calls.filter((call) => call.ops.some(([name]) => name === "upsert"))
    assert.equal(upserts.length, 1)
    assert.equal(upserts[0].table, "products")
    const [records, options] = argsOf(upserts[0], "upsert")
    assert.deepEqual(options, { onConflict: "shopkeeper_id,sku" })
    assert.deepEqual(records, [
      {
        shopkeeper_id: OWNER.shopkeeperId, sku: "ARROZ-500", title: "Arroz blanco 500 g", price_cents: 290_000, currency: "COP",
        price_USDM: canonicalCopPrice(290_000),
        stock: 35, active: true, negotiable: false, category: "Granos", description: "Bolsa de 500 gramos.", image_url: null, store_id: OWNER.storeId,
      },
      {
        shopkeeper_id: OWNER.shopkeeperId, sku: "PANELA-2U", title: "Panela por 2 unidades", price_cents: 650_000, currency: "COP",
        price_USDM: canonicalCopPrice(650_000),
        stock: 25, active: true, negotiable: false, category: "Despensa", description: "Dos panelas.", image_url: null, store_id: OWNER.storeId,
      },
      {
        shopkeeper_id: OWNER.shopkeeperId, sku: "HUEVOS-AA-POR-30", title: "Huevos AA por 30", price_cents: 1_850_000, currency: "COP",
        price_USDM: canonicalCopPrice(1_850_000),
        stock: 12, active: false, negotiable: false, category: null, description: null, image_url: null, store_id: OWNER.storeId,
      },
    ])

    const store = state.calls.find((call) => call.table === "stores")
    assert.deepEqual(argsOf(store, "eq"), ["owner_id", OWNER.shopkeeperId])

    const audits = state.calls.filter((call) => call.table === "audit_log")
    assert.equal(audits.length, 1)
    const [entry] = argsOf(audits[0], "insert")
    assert.deepEqual(
      { ...entry, changes: Object.keys(entry.changes) },
      {
        entity_type: "store", entity_id: OWNER.storeId, action: "update", actor_id: OWNER.shopkeeperId, actor_type: "user",
        changes: ["catalog_import", "created", "updated", "published", "drafts", "generated_skus"],
      },
    )
    assert.deepEqual(entry.changes.catalog_import, { from: null, to: 3 })
    assert.deepEqual(entry.changes.generated_skus, { from: null, to: 1 })
    assert.deepEqual(state.revalidated, ["/", "/dashboard"])
    assert.equal(writes(state).length, 2)
  })

  it("refuses the whole request when any row is invalid", async () => {
    const state = installSession()
    const rows = [...sample(), { ...sample()[0], rowNumber: 7, sku: "arroz-500" }]
    const result = await commitCatalogImport(rows)
    assert.equal(result.ok, false)
    assert.equal(result.error, "invalid_rows")
    assert.deepEqual(result.rows.map((row) => row.rowNumber), [2, 7])
    assert.equal(writes(state).length, 0)
    assert.deepEqual(state.revalidated, [])
  })

  it("stops before writing for signed-out users and non-shopkeepers", async () => {
    let state = installSession({ user: null })
    assert.deepEqual(await commitCatalogImport(sample()), { ok: false, error: "unauthenticated" })
    assert.equal(state.calls.length, 0)
    state = installSession({ answers: { profile: ok({ role: "client" }) } })
    assert.deepEqual(await commitCatalogImport(sample()), { ok: false, error: "not_shopkeeper" })
    assert.equal(writes(state).length, 0)
  })

  it("maps database failures to typed errors and never to raw messages", async () => {
    const quiet = mock.method(console, "error", () => {})
    try {
      for (const [answers, expected] of [
        [{ skuLookup: failed("42703") }, "migration_pending"],
        [{ upsert: failed("PGRST204") }, "migration_pending"],
        [{ upsert: failed("42P10") }, "migration_pending"],
        [{ upsert: failed("42501", 403) }, "forbidden"],
        [{ upsert: failed("23514") }, "rejected"],
        [{ upsert: failed("", 0) }, "write_unconfirmed"],
        [{ upsert: ok([{ id: "only-one" }], 201) }, "write_unconfirmed"],
        [{ store: failed("", 0) }, "unavailable"],
      ]) {
        const state = installSession({ answers })
        const result = await commitCatalogImport(sample())
        assert.equal(result.ok, false)
        assert.equal(result.error, expected)
        if (result.diagnostic) assert.match(result.diagnostic, /^CAT-(SKU|COMMIT|STORE)-[A-Z]+$/)
        assert.equal(state.calls.filter((call) => call.table === "audit_log").length, 0)
        if (!("upsert" in answers)) assert.equal(writes(state).length, 0)
      }
      for (const call of quiet.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), /does not exist|Arroz|PANELA/)
    } finally {
      quiet.mock.restore()
    }
  })

  it("reports an audit failure without failing the import", async () => {
    const quiet = mock.method(console, "error", () => {})
    try {
      const state = installSession({ answers: { audit: failed("42501", 403) } })
      const result = await commitCatalogImport(sample())
      assert.equal(result.ok, true)
      assert.deepEqual(result.audit, { ok: false, error: "audit_failed" })
      assert.deepEqual(state.revalidated, ["/", "/dashboard"])
      assert.equal(quiet.mock.calls.length, 1)
    } finally {
      quiet.mock.restore()
    }
  })

  it("refuses both public products and drafts without an owned store and writes nothing", async () => {
    for (const [store, error] of [
      [ok([]), "store_required"],
      [ok(null), "store_required"],
      [ok([{ id: OWNER.storeId, owner_id: "someone-else" }]), "forbidden"],
    ]) {
      const state = installSession({ answers: { store } })
      const rows = sample().map((row) => ({ ...row, store_id: OWNER.storeId }))
      assert.deepEqual(await commitCatalogImport(rows), { ok: false, error })
      assert.equal(writes(state).length, 0)
      assert.deepEqual(state.revalidated, [])
      assert.deepEqual(state.calls.map((call) => call.table), ["profiles", "stores"])
      assert.deepEqual(argsOf(state.calls[1], "eq"), ["owner_id", OWNER.shopkeeperId])
    }
  })

  it("rechecks the store at commit even after a successful preview", async () => {
    installSession()
    assert.equal((await previewCatalogImport(sample())).ok, true)
    const state = installSession({ answers: { store: ok([]) } })
    assert.deepEqual(await commitCatalogImport(sample()), { ok: false, error: "store_required" })
    assert.equal(writes(state).length, 0)
    assert.deepEqual(state.revalidated, [])
  })

  it("atomically replaces a stale onboarding USDm override with the canonical imported COP price", async () => {
    const stale = existingProduct({ sku: "ARROZ-500", price_cents: 100_000, price_USDM: "999" })
    const state = installSession({ answers: { existing: [stale] } })
    const rows = fileRows(["Arroz", "ARROZ-500", "12.500,50", 5, null, "publicado"])
    assert.equal((await commitCatalogImport(rows)).ok, true)
    const upserts = state.calls.filter((call) => call.ops.some(([name]) => name === "upsert"))
    assert.equal(upserts.length, 1)
    const [records, options] = argsOf(upserts[0], "upsert")
    assert.deepEqual(options, { onConflict: "shopkeeper_id,sku" })
    const saved = { ...stale, ...records[0] }
    assert.equal(saved.price_cents, 1_250_050)
    assert.equal(saved.currency, "COP")
    assert.equal(saved.store_id, OWNER.storeId)
    assert.notEqual(saved.price_USDM, stale.price_USDM)
    // SQL checkout multiplies the decimal override by 1e18. Its stored
    // amount must equal the existing canonical helper, not a two-decimal label.
    assert.equal(parseUnits(saved.price_USDM, USDM_DECIMALS), productUnitPriceWei(saved.price_cents, "COP", null))
    assert.equal(productUnitPriceWei(saved.price_cents, "COP", saved.price_USDM), productUnitPriceWei(saved.price_cents, "COP", null))
    assert.equal(state.calls.some((call) => ["orders", "order_items", "cart_items"].includes(call.table)), false)
  })
})

// ============================================================================
// Legacy server actions must fail closed regardless of catalog migration state.
// ============================================================================

describe("offer actions are disabled globally", () => {
  const offersJiti = createJiti(fileURLToPath(import.meta.url), {
    alias: {
      "next/cache": join(doubles, "next-cache.cjs"),
      "next/navigation": join(doubles, "next-navigation.cjs"),
      "@/lib/supabase/server": join(doubles, "supabase-server.cjs"),
      "@": process.cwd(),
    },
  })
  const { placeOffer, decideOffer } = offersJiti("../app/actions/offers.ts")

  const PRODUCT_ID = "44444444-4444-4444-8444-444444444444"
  const BUYER = { id: "55555555-5555-4555-8555-555555555555" }
  const listing = (extra = {}) => ({
    id: PRODUCT_ID,
      price_cents: 1_250_000,
    currency: "COP",
    stock: 5,
    active: true,
    shopkeeper_id: OWNER.shopkeeperId,
    ...extra,
  })
  const offerForm = () => {
    const form = new FormData()
    form.set("product_id", PRODUCT_ID)
    form.set("qty", "1")
    form.set("amount_USDM", "3")
    return form
  }
  it("refuses offers without querying or writing, including pre-migration and legacy true rows", async () => {
    for (const extra of [{}, { negotiable: true }, { negotiable: false }]) {
      const state = installSession({ user: BUYER, answers: { product: ok(listing(extra)) } })
      assert.deepEqual(await placeOffer(offerForm()), { ok: false, error: "offers_disabled" })
      assert.equal(state.calls.length, 0)
      assert.deepEqual(state.revalidated, [])
    }
  })

  it("never promotes historical offers to orders, and rejects even malformed/signed-out calls", async () => {
    const state = installSession({ user: null })
    for (const decision of ["accepted", "rejected", "invalid"]) {
      assert.deepEqual(await decideOffer(PRODUCT_ID, decision), { ok: false, error: "offers_disabled" })
    }
    assert.deepEqual(await placeOffer(new FormData()), { ok: false, error: "offers_disabled" })
    assert.equal(state.calls.length, 0)
    assert.deepEqual(state.revalidated, [])
  })
})

// ============================================================================
// createProduct / updateProduct (app/actions/products.ts): es-CO prices
// ============================================================================

describe("product form prices", () => {
  const productsJiti = createJiti(fileURLToPath(import.meta.url), {
    alias: {
      "next/cache": join(doubles, "next-cache.cjs"),
      "next/navigation": join(doubles, "next-navigation.cjs"),
      "@/lib/supabase/server": join(doubles, "supabase-server.cjs"),
      "@": process.cwd(),
    },
  })
  const { createProduct, updateProduct } = productsJiti("../app/actions/products.ts")

  const PRODUCT_ID = "66666666-6666-4666-8666-666666666666"
  const form = (fields) => {
    const data = new FormData()
    for (const [key, value] of Object.entries(fields)) data.set(key, value)
    return data
  }
  const stored = (extra = {}) => ({
    id: PRODUCT_ID,
    shopkeeper_id: OWNER.shopkeeperId,
    title: "Arroz blanco 500 g",
    description: null,
    image_url: null,
    price_cents: 1_250_000,
    currency: "COP",
    stock: 4,
    active: true,
    ...extra,
  })
  const inserted = (state) => argsOf(state.calls.find((call) => call.ops.some(([name]) => name === "insert") && call.table === "products"), "insert")[0]
  const updated = (state) => state.calls.find((call) => call.ops.some(([name]) => name === "update"))

  it('createProduct saves "12.500" as 12.500 pesos and ceiling-rounds COP prices to $50 COP steps', async () => {
    for (const [typed, cents] of [
      ["12.500", 1_250_000],
      ["12500", 1_250_000],
      ["12.500,50", 1_255_000],
      ["1.992", 200_000],
      ["$ 1.250.000", 125_000_000],
      ["12500.00", 1_250_000],
    ]) {
      const state = installSession()
      assert.deepEqual(await createProduct(form({ title: "Arroz blanco 500 g", price: typed, stock: "4" })), { ok: true })
      assert.equal(inserted(state).price_cents, cents, typed)
      assert.equal(inserted(state).currency, "COP")
      assert.equal(inserted(state).store_id, OWNER.storeId)
      assert.equal(inserted(state).price_USDM, canonicalCopPrice(cents))
    }
  })

  it("createProduct verifies store ownership and rejects no-store, foreign-store, and lookup errors without writes", async () => {
    for (const [store, message] of [
      [ok([]), /Primero crea tu tienda/],
      [ok(null), /Primero crea tu tienda/],
      [ok([{ id: OWNER.storeId, owner_id: "someone-else" }]), /propia tienda/],
      [failed("42501", 403), /No pudimos verificar tu tienda/],
    ]) {
      const state = installSession({ answers: { store } })
      const result = await createProduct(form({ title: "Arroz", price: "12500", stock: "4", store_id: OWNER.storeId }))
      assert.equal(result.ok, false)
      assert.match(result.error, message)
      assert.doesNotMatch(result.error, /42501|does not exist/)
      assert.equal(writes(state).length, 0)
      assert.deepEqual(state.revalidated, [])
      assert.deepEqual(argsOf(state.calls.find((call) => call.table === "stores"), "eq"), ["owner_id", OWNER.shopkeeperId])
    }
  })

  it("createProduct ignores forged ownership/price overrides and supports only COP or USD", async () => {
    let state = installSession()
    assert.equal((await createProduct(form({
      title: "Arroz", price: "12.50", currency: "USD", stock: "4",
      store_id: "other-store", shopkeeper_id: "other-owner", price_USDM: "999",
    }))).ok, true)
    assert.equal(inserted(state).store_id, OWNER.storeId)
    assert.equal(inserted(state).shopkeeper_id, OWNER.shopkeeperId)
    assert.equal(inserted(state).price_USDM, "12.5")
    for (const currency of ["EUR", "cop", ""]) {
      state = installSession()
      const result = await createProduct(form({ title: "Arroz", price: "12.50", currency, stock: "4" }))
      assert.equal(result.ok, false)
      assert.equal(result.error, "La moneda debe ser COP o USD.")
      assert.equal(writes(state).length, 0)
    }
  })

  it("createProduct refuses ambiguous, tiny and non-numeric prices in es-CO and saves nothing", async () => {
    for (const [typed, pattern] of [
      ["12.50", /sin decimales/],
      ["0,01", /precio mínimo es \$50/],
      ["12", /precio mínimo es \$50/],
      ["doce mil", /no es un número/],
      ["-500", /negativo/],
    ]) {
      const state = installSession()
      const result = await createProduct(form({ title: "Arroz blanco 500 g", price: typed, stock: "4" }))
      assert.equal(result.ok, false)
      assert.match(result.error, pattern)
      assert.equal(writes(state).length, 0)
    }
    installSession()
    assert.deepEqual(await createProduct(form({ title: "A", price: "12500", stock: "4" })), {
      ok: false,
      error: "El nombre debe tener entre 2 y 120 caracteres.",
    })
    assert.deepEqual(await createProduct(form({ title: "Arroz", stock: "4" })), { ok: false, error: "Escribe el precio." })
  })

  it("updateProduct leaves the price alone when the edit form sends it back untouched", async () => {
    const state = installSession({ answers: { product: ok(stored({ price_USDM: "99" })) } })
    const result = await updateProduct(form({ id: PRODUCT_ID, title: "Arroz blanco 500 g", price: "12500.00", stock: "9", currency: "COP", active: "on" }))
    assert.equal(result.ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { stock: 9 })
    assert.equal(result.updated.price_USDM, "99")
  })

  it("updateProduct reads a typed price the Colombian way and keeps plain decimals for USD", async () => {
    let state = installSession({ answers: { product: ok(stored()) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, price: "13.000", active: "on" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { price_cents: 1_300_000, price_USDM: canonicalCopPrice(1_300_000) })

    state = installSession({ answers: { product: ok(stored()) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, price: "13000.00", active: "on" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { price_cents: 1_300_000, price_USDM: canonicalCopPrice(1_300_000) })

    state = installSession({ answers: { product: ok(stored()) } })
    const ambiguous = await updateProduct(form({ id: PRODUCT_ID, price: "13.50", active: "on" }))
    assert.equal(ambiguous.ok, false)
    assert.match(ambiguous.error, /sin decimales/)
    assert.equal(writes(state).length, 0)

    state = installSession({ answers: { product: ok(stored({ currency: "USD", price_cents: 1_250 })) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, price: "13.75", active: "on" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { price_cents: 1_375, price_USDM: "13.75" })
  })

  it("updateProduct refreshes stale USDm prices for currency-only and combined changes, but not title-only edits", async () => {
    let state = installSession({ answers: { product: ok(stored({ price_USDM: "99" })) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, currency: "USD" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { currency: "USD", price_USDM: "12500" })

    state = installSession({ answers: { product: ok(stored({ price_USDM: "99" })) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, currency: "USD", price: "12.50", price_USDM: "999" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { currency: "USD", price_cents: 1250, price_USDM: "12.5" })
    const audit = state.calls.find((call) => call.table === "audit_log")
    assert.deepEqual(argsOf(audit, "insert")[0].changes.price_USDM, { from: "99", to: "12.5" })

    state = installSession({ answers: { product: ok(stored({ price_USDM: "99" })) } })
    const titleResult = await updateProduct(form({ id: PRODUCT_ID, title: "Arroz nuevo" }))
    assert.equal(titleResult.ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { title: "Arroz nuevo" })
    assert.equal(titleResult.updated.price_USDM, "99")

    state = installSession({ answers: { product: ok(stored()) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, currency: "EUR", price: "12.50" }))).ok, false)
    assert.equal(writes(state).length, 0)
  })

  it("updateProduct honors an unchecked explicit active marker without changing legacy omission behavior", async () => {
    let state = installSession({ answers: { product: ok(stored()) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, active_present: "1" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { active: false })

    state = installSession({ answers: { product: ok(stored({ active: false })) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, active_present: "1", active: "on" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { active: true })

    state = installSession({ answers: { product: ok(stored()) } })
    assert.equal((await updateProduct(form({ id: PRODUCT_ID, stock: "8" }))).ok, true)
    assert.deepEqual(argsOf(updated(state), "update")[0], { stock: 8 })
  })

  it("updateProduct answers in es-CO when the product is missing or belongs to someone else", async () => {
    installSession({ answers: { product: ok(null) } })
    assert.deepEqual(await updateProduct(form({ id: PRODUCT_ID, price: "13.000" })), { ok: false, error: "No encontramos ese producto." })
    installSession({ answers: { product: ok(stored({ shopkeeper_id: "77777777-7777-4777-8777-777777777777" })) } })
    assert.deepEqual(await updateProduct(form({ id: PRODUCT_ID, price: "13.000" })), {
      ok: false,
      error: "Solo puedes editar tus propios productos.",
    })
  })
})
