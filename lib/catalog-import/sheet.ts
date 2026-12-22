import {
  CATALOG_FIELDS,
  CATALOG_IMPORT_MAX_PAYLOAD_BYTES,
  CATALOG_IMPORT_MAX_ROWS,
  CATALOG_REQUIRED_FIELDS,
  CATEGORY_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  IMAGE_URL_MAX_LENGTH,
  MAX_STOCK,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  SEASON_TAG_MAX_LENGTH,
  SKU_MAX_LENGTH,
  SKU_PATTERN,
  SUBCATEGORY_MAX_LENGTH,
  type CatalogField,
} from "./constants"
import { formatCopCents, parseCopPrice } from "./price"
import {
  catalogImportRowSchema,
  duplicateSkuMessage,
  findDuplicateSkus,
  isLowResThumbnailUrl,
  isValidHttpsImageUrl,
  startsWithFormulaTrigger,
  type CatalogImportRow,
} from "./schema"
import {
  MAX_SHOPKEEPER_DISCOUNT_PCT,
  MIN_DISPLAY_DISCOUNT_PCT,
} from "@/domain/value-objects/promotional-pricing"

export type CatalogFileErrorCode =
  | "wrong_file_type"
  | "legacy_xls"
  | "file_too_big"
  | "empty_file"
  | "unreadable_file"
  | "no_recognizable_columns"
  | "missing_columns"
  | "no_rows"
  | "too_many_rows"
  | "payload_too_big"

export interface CatalogFileError {
  ok: false
  error: CatalogFileErrorCode
  message: string
}

export interface CatalogParsedRow {
  /** Row number as the merchant sees it in the spreadsheet (titles are usually row 1). */
  rowNumber: number
  name: string
  sku: string
  skuGenerated: boolean
  errors: string[]
  warnings: string[]
  /** Present only when the row has no errors. */
  data: CatalogImportRow | null
}

export interface CatalogSheetParse {
  ok: true
  headerRowNumber: number
  /** Recognized field -> header text exactly as written in the file. */
  matchedColumns: Partial<Record<CatalogField, string>>
  /** Header texts that were not used. */
  ignoredColumns: string[]
  rows: CatalogParsedRow[]
}

export type CatalogSheetResult = CatalogSheetParse | CatalogFileError

export function catalogFileError(error: CatalogFileErrorCode, message: string): CatalogFileError {
  return { ok: false, error, message }
}

type Cell = string | number | boolean | Date | null

function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
  if (value instanceof Date) return value
  return String(value)
}

function cellText(cell: Cell): string {
  if (cell === null || cell instanceof Date) return ""
  if (typeof cell === "boolean") return cell ? "VERDADERO" : "FALSO"
  return String(cell)
}

function isBlank(cell: Cell): boolean {
  return cell === null || (typeof cell === "string" && cell.trim() === "")
}

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
}

/** "  Precio (COP) " -> "precio_cop": case, accents, spaces and punctuation do not matter. */
export function normalizeHeader(value: unknown): string {
  return stripAccents(cellText(toCell(value)))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

const HEADER_ALIASES: Record<string, CatalogField> = {
  nombre: "nombre",
  producto: "nombre",
  titulo: "nombre",
  nombre_producto: "nombre",
  nombre_del_producto: "nombre",
  sku: "sku",
  codigo: "sku",
  referencia: "sku",
  identificador: "sku",
  precio: "precio",
  precio_normal: "precio",
  precio_cop: "precio",
  precio_estandar: "precio",
  valor: "precio",
  descuento_porcentaje: "descuento_porcentaje",
  descuento: "descuento_porcentaje",
  porcentaje_descuento: "descuento_porcentaje",
  promo: "descuento_porcentaje",
  stock: "stock",
  cantidad: "stock",
  existencias: "stock",
  inventario: "stock",
  estado: "estado",
  publicado: "estado",
  activo: "estado",
  categoria: "categoria",
  subcategoria: "subcategoria",
  sub_categoria: "subcategoria",
  temporada: "temporada",
  campana: "temporada",
  coleccion: "temporada",
  descripcion: "descripcion",
  imagen_url: "imagen_url",
  enlace_de_la_fotografia: "imagen_url",
  enlace_a_la_fotografia: "imagen_url",
  enlace_fotografia: "imagen_url",
  url_imagen: "imagen_url",
  imagen: "imagen_url",
  foto: "imagen_url",
  foto_url: "imagen_url",
  image_url: "imagen_url",
}

export interface CatalogHeaderMatch {
  /** Recognized field -> zero-based column index. */
  columns: Partial<Record<CatalogField, number>>
  /** Recognized field -> header text as written. */
  headers: Partial<Record<CatalogField, string>>
  /** Unknown or repeated headers, as written. */
  ignored: string[]
}

export function matchCatalogHeaders(headerRow: ReadonlyArray<unknown>): CatalogHeaderMatch {
  const columns: Partial<Record<CatalogField, number>> = {}
  const headers: Partial<Record<CatalogField, string>> = {}
  const ignored: string[] = []
  headerRow.forEach((value, index) => {
    const label = cellText(toCell(value)).trim()
    if (label === "") return
    const field = HEADER_ALIASES[normalizeHeader(value)]
    if (field === undefined || columns[field] !== undefined) {
      ignored.push(label)
      return
    }
    columns[field] = index
    headers[field] = label
  })
  return { columns, headers, ignored }
}

/** Stable SKU from a product name: same name, same SKU, on every upload. */
export function skuFromName(name: string): string {
  return stripAccents(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SKU_MAX_LENGTH)
    .replace(/-+$/, "")
}

const DATE_CELL = "Excel convirtió este dato en una fecha. Escríbelo de nuevo como texto."

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

const YES = new Set(["si", "x", "1", "true", "verdadero"])
const NO = new Set(["no", "0", "false", "falso"])

// true / false, null when blank, undefined when the value is not understood.
function parseYesNo(cell: Cell): boolean | null | undefined {
  if (isBlank(cell)) return null
  if (typeof cell === "boolean") return cell
  if (typeof cell === "number") return cell === 1 ? true : cell === 0 ? false : undefined
  if (cell instanceof Date) return undefined
  const token = stripAccents(cellText(cell)).trim().toLowerCase()
  if (YES.has(token)) return true
  if (NO.has(token)) return false
  return undefined
}

function parsePublished(cell: Cell): Parsed<boolean | null> {
  if (typeof cell === "string") {
    const token = stripAccents(cell).trim().toLowerCase()
    if (token === "publicado" || token === "activo") return { ok: true, value: true }
    if (token === "borrador" || token === "inactivo") return { ok: true, value: false }
  }
  const value = parseYesNo(cell)
  return value === undefined
    ? { ok: false, message: "En estado escribe publicado o borrador." }
    : { ok: true, value }
}

function parseStock(cell: Cell): Parsed<number> {
  const notWhole = "El stock debe ser un número entero, por ejemplo 24."
  if (isBlank(cell)) return { ok: false, message: "Falta el stock. Si no tienes unidades, escribe 0." }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  let value: number
  if (typeof cell === "number") {
    value = cell
  } else if (typeof cell === "string") {
    const compact = cell.replace(/\s+/g, "")
    if (/^[-\u2212]\d/.test(compact)) return { ok: false, message: "El stock no puede ser negativo." }
    if (/^\d+$/.test(compact)) value = Number(compact)
    else if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(compact)) value = Number(compact.replace(/\./g, ""))
    else return { ok: false, message: notWhole }
  } else {
    return { ok: false, message: notWhole }
  }
  if (!Number.isFinite(value) || !Number.isInteger(value)) return { ok: false, message: notWhole }
  if (value < 0) return { ok: false, message: "El stock no puede ser negativo." }
  if (value > MAX_STOCK) return { ok: false, message: "El stock máximo por producto es 999.999." }
  return { ok: true, value }
}

function parseName(cell: Cell): Parsed<string> {
  if (isBlank(cell)) return { ok: false, message: "Falta el nombre del producto." }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  const raw = cellText(cell)
  if (startsWithFormulaTrigger(raw)) {
    return { ok: false, message: "El nombre no puede empezar con =, + o @. Quita ese símbolo." }
  }
  const value = raw.replace(/\s+/g, " ").trim()
  if (value.length < NAME_MIN_LENGTH) {
    return { ok: false, message: `El nombre es muy corto. Mínimo ${NAME_MIN_LENGTH} caracteres.` }
  }
  if (value.length > NAME_MAX_LENGTH) {
    return { ok: false, message: `El nombre es muy largo. Máximo ${NAME_MAX_LENGTH} caracteres.` }
  }
  return { ok: true, value }
}

function parseOptionalText(
  cell: Cell,
  label: string,
  max: number,
  keepLineBreaks: boolean,
): Parsed<string | null> {
  if (isBlank(cell)) return { ok: true, value: null }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  const raw = cellText(cell)
  if (startsWithFormulaTrigger(raw)) {
    return { ok: false, message: `${label} no puede empezar con =, + o @. Quita ese símbolo.` }
  }
  const value = keepLineBreaks
    ? raw.replace(/\r\n?/g, "\n").trim()
    : raw.replace(/\s+/g, " ").trim()
  if (value.length > max) {
    return { ok: false, message: `${label} es muy larga. Máximo ${max} caracteres.` }
  }
  return { ok: true, value }
}

function parseSku(cell: Cell): Parsed<string | null> {
  if (isBlank(cell)) return { ok: true, value: null }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  const value = cellText(cell).trim()
  if (!SKU_PATTERN.test(value)) {
    return {
      ok: false,
      message: `El SKU solo puede tener letras sin tilde, números, punto, guion y guion bajo, sin espacios (máximo ${SKU_MAX_LENGTH}).`,
    }
  }
  return { ok: true, value }
}

function parseDiscountPercentage(cell: Cell): Parsed<number | null> {
  if (isBlank(cell)) return { ok: true, value: null }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  let rawNumber: number
  if (typeof cell === "number") {
    // Excel percentage cells like 15% can arrive as 0.15
    rawNumber = cell > 0 && cell < 1 ? Math.round(cell * 100) : cell
  } else if (typeof cell === "string") {
    const cleaned = cell.trim().replace(/%$/, "").replace(",", ".").trim()
    if (cleaned === "") return { ok: true, value: null }
    rawNumber = Number(cleaned)
  } else {
    return {
      ok: false,
      message: `El descuento debe ser 0 o un número entero entre ${MIN_DISPLAY_DISCOUNT_PCT} y ${MAX_SHOPKEEPER_DISCOUNT_PCT}.`,
    }
  }
  if (!Number.isFinite(rawNumber) || !Number.isInteger(rawNumber)) {
    return {
      ok: false,
      message: `El descuento debe ser 0 o un número entero entre ${MIN_DISPLAY_DISCOUNT_PCT} y ${MAX_SHOPKEEPER_DISCOUNT_PCT}.`,
    }
  }
  if (rawNumber === 0) return { ok: true, value: 0 }
  if (rawNumber < MIN_DISPLAY_DISCOUNT_PCT || rawNumber > MAX_SHOPKEEPER_DISCOUNT_PCT) {
    return {
      ok: false,
      message: `El descuento debe ser 0 o estar entre ${MIN_DISPLAY_DISCOUNT_PCT}% y ${MAX_SHOPKEEPER_DISCOUNT_PCT}%.`,
    }
  }
  return { ok: true, value: rawNumber }
}

function parseImageUrl(cell: Cell): Parsed<string | null> {
  if (isBlank(cell)) return { ok: true, value: null }
  if (cell instanceof Date) return { ok: false, message: DATE_CELL }
  const raw = cellText(cell).trim()
  if (startsWithFormulaTrigger(raw)) {
    return { ok: false, message: "El enlace de la fotografía no puede empezar con =, + o @." }
  }
  if (raw.length > IMAGE_URL_MAX_LENGTH) {
    return { ok: false, message: "El enlace de la fotografía es demasiado largo." }
  }
  if (!isValidHttpsImageUrl(raw)) {
    return {
      ok: false,
      message: "El enlace de la fotografía debe empezar por https:// y ser una URL pública válida.",
    }
  }
  return { ok: true, value: raw }
}

function parseRow(
  rowNumber: number,
  cellAt: (field: CatalogField) => Cell,
): CatalogParsedRow {
  const errors: string[] = []
  const warnings: string[] = []

  const name = parseName(cellAt("nombre"))
  if (!name.ok) errors.push(name.message)

  const skuCell = parseSku(cellAt("sku"))
  let sku = ""
  let skuGenerated = false
  if (!skuCell.ok) {
    errors.push(skuCell.message)
  } else if (skuCell.value !== null) {
    sku = skuCell.value
  } else if (name.ok) {
    sku = skuFromName(name.value)
    skuGenerated = true
    if (sku === "") errors.push("No pudimos crear un SKU con este nombre. Escribe un SKU en esta fila.")
  }

  let priceCents: number | null = null
  const priceCell = cellAt("precio")
  if (priceCell instanceof Date) {
    errors.push(DATE_CELL)
  } else {
    const price = parseCopPrice(typeof priceCell === "boolean" ? cellText(priceCell) : priceCell)
    if (!price.ok) {
      errors.push(price.message)
    } else {
      priceCents = price.priceCents
      if (priceCents % 100 !== 0) {
        warnings.push(`El precio tiene centavos (${formatCopCents(priceCents)}). Revisa que esté bien.`)
      }
    }
  }

  const discount = parseDiscountPercentage(cellAt("descuento_porcentaje"))
  if (!discount.ok) errors.push(discount.message)

  const stock = parseStock(cellAt("stock"))
  if (!stock.ok) errors.push(stock.message)

  const published = parsePublished(cellAt("estado"))
  if (!published.ok) errors.push(published.message)

  const category = parseOptionalText(cellAt("categoria"), "La categoría", CATEGORY_MAX_LENGTH, false)
  if (!category.ok) errors.push(category.message)

  const subcategory = parseOptionalText(
    cellAt("subcategoria"),
    "La subcategoría",
    SUBCATEGORY_MAX_LENGTH,
    false,
  )
  if (!subcategory.ok) errors.push(subcategory.message)

  const seasonTag = parseOptionalText(
    cellAt("temporada"),
    "La temporada",
    SEASON_TAG_MAX_LENGTH,
    false,
  )
  if (!seasonTag.ok) errors.push(seasonTag.message)

  const description = parseOptionalText(cellAt("descripcion"), "La descripción", DESCRIPTION_MAX_LENGTH, true)
  if (!description.ok) errors.push(description.message)

  const imageUrl = parseImageUrl(cellAt("imagen_url"))
  if (!imageUrl.ok) {
    errors.push(imageUrl.message)
  } else if (imageUrl.value && isLowResThumbnailUrl(imageUrl.value)) {
    warnings.push(
      "Esta imagen es una miniatura temporal de baja resolución. Al guardar la optimizaremos automáticamente o puedes cambiarla aquí.",
    )
  }

  let data: CatalogImportRow | null = null
  if (errors.length === 0) {
    const checked = catalogImportRowSchema.safeParse({
      rowNumber,
      name: name.ok ? name.value : null,
      sku,
      skuGenerated,
      priceCents,
      discountPercentage: discount.ok ? discount.value : null,
      stock: stock.ok ? stock.value : null,
      negotiable: false,
      published: published.ok ? published.value : null,
      category: category.ok ? category.value : null,
      subcategory: subcategory.ok ? subcategory.value : null,
      seasonTag: seasonTag.ok ? seasonTag.value : null,
      description: description.ok ? description.value : null,
      imageUrl: imageUrl.ok ? imageUrl.value : null,
    })
    if (checked.success) data = checked.data
    else errors.push("No pudimos leer los datos de esta fila.")
  }

  const shownName = name.ok
    ? name.value
    : cellText(cellAt("nombre")).replace(/\s+/g, " ").trim().slice(0, NAME_MAX_LENGTH)

  return { rowNumber, name: shownName, sku, skuGenerated, errors, warnings, data }
}

/**
 * Turns the cells of one sheet (first non-empty row = column titles) into
 * validated product rows. Pure: no I/O, same input gives the same output.
 */
export function parseCatalogSheet(matrix: ReadonlyArray<ReadonlyArray<unknown>>): CatalogSheetResult {
  const grid: Cell[][] = matrix.map((row) => row.map(toCell))
  const headerIndex = grid.findIndex((row) => row.some((cell) => !isBlank(cell)))
  if (headerIndex === -1) {
    return catalogFileError("empty_file", "El archivo está vacío. Llena la plantilla de Excel y súbela de nuevo.")
  }

  const match = matchCatalogHeaders(grid[headerIndex])
  const present = CATALOG_FIELDS.filter((field) => match.columns[field] !== undefined)
  if (present.length === 0) {
    return catalogFileError(
      "no_recognizable_columns",
      "No encontramos los títulos de las columnas. La primera fila debe decir nombre, precio y stock, como en la plantilla de Excel.",
    )
  }
  const missing = CATALOG_REQUIRED_FIELDS.filter((field) => match.columns[field] === undefined)
  if (missing.length > 0) {
    return catalogFileError(
      "missing_columns",
      missing.length === 1
        ? `Falta la columna ${missing[0]}. Agrégala en la primera fila, como en la plantilla de Excel.`
        : `Faltan las columnas ${missing.slice(0, -1).join(", ")} y ${missing[missing.length - 1]}. Agrégalas en la primera fila, como en la plantilla de Excel.`,
    )
  }

  const cellOf = (cells: Cell[], field: CatalogField): Cell => {
    const index = match.columns[field]
    return index === undefined ? null : (cells[index] ?? null)
  }

  // A row counts only when at least one recognized column has something in it.
  const dataRows: Array<{ rowNumber: number; cells: Cell[] }> = []
  for (let index = headerIndex + 1; index < grid.length; index++) {
    const cells = grid[index]
    if (present.some((field) => !isBlank(cellOf(cells, field)))) {
      dataRows.push({ rowNumber: index + 1, cells })
    }
  }

  if (dataRows.length === 0) {
    return catalogFileError(
      "no_rows",
      "El archivo no tiene productos. Escríbelos en la primera hoja, uno por fila, debajo de los títulos.",
    )
  }
  if (dataRows.length > CATALOG_IMPORT_MAX_ROWS) {
    return catalogFileError(
      "too_many_rows",
      `El archivo tiene ${dataRows.length} productos y el máximo es ${CATALOG_IMPORT_MAX_ROWS}. Divídelo en varios archivos y súbelos uno por uno.`,
    )
  }

  const rows = dataRows.map(({ rowNumber, cells }) => parseRow(rowNumber, (field) => cellOf(cells, field)))

  const withSku = rows.filter((row) => row.sku !== "")
  const duplicates = findDuplicateSkus(withSku)
  for (const row of withSku) {
    const group = duplicates.get(row.sku.toLowerCase())
    if (!group) continue
    const generated = withSku.some(
      (other) => other.skuGenerated && other.sku.toLowerCase() === row.sku.toLowerCase(),
    )
    row.errors.push(duplicateSkuMessage(row.sku, group, generated))
    row.data = null
  }

  const payload: CatalogImportRow[] = []
  for (const row of rows) {
    if (row.data !== null) payload.push(row.data)
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > CATALOG_IMPORT_MAX_PAYLOAD_BYTES) {
    return catalogFileError(
      "payload_too_big",
      "El archivo tiene demasiado texto para subirlo de una sola vez. Acorta las descripciones o divídelo en dos archivos.",
    )
  }

  return {
    ok: true,
    headerRowNumber: headerIndex + 1,
    matchedColumns: match.headers,
    ignoredColumns: match.ignored,
    rows,
  }
}
