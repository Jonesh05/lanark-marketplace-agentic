import { z } from "zod"
import {
  CATALOG_IMPORT_MAX_ROWS,
  CATEGORY_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  IMAGE_URL_MAX_LENGTH,
  MAX_PRICE_CENTS,
  MAX_SHEET_ROW_NUMBER,
  MAX_STOCK,
  MIN_PRICE_CENTS,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  SEASON_TAG_MAX_LENGTH,
  SKU_PATTERN,
  SUBCATEGORY_MAX_LENGTH,
} from "./constants"
import {
  MAX_SHOPKEEPER_DISCOUNT_PCT,
  MIN_DISPLAY_DISCOUNT_PCT,
} from "@/domain/value-objects/promotional-pricing"

/**
 * Spreadsheet programs run a cell as a formula when it starts with one of
 * these characters, so imported text must never begin with them.
 */
export function startsWithFormulaTrigger(value: string): boolean {
  return /^[ \u00a0]*[=+@\t\r]/.test(value)
}

const safeText = (value: string) => !startsWithFormulaTrigger(value)

export function isValidHttpsImageUrl(value: string): boolean {
  if (value.length > IMAGE_URL_MAX_LENGTH || startsWithFormulaTrigger(value)) return false
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== "https:") return false
    if (parsed.username || parsed.password) return false
    if (parsed.port && parsed.port !== "443") return false
    const host = parsed.hostname.toLowerCase()
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.")
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export function isLowResThumbnailUrl(value: string | null | undefined): boolean {
  if (!value) return false
  try {
    const host = new URL(value).hostname.toLowerCase()
    return /^encrypted-tbn\d*\.gstatic\.com$/.test(host)
  } catch {
    return false
  }
}

/**
 * One product row after normalization. Blank publication keeps an existing
 * product's state; new products default to draft. All prices are fixed.
 */
export const catalogImportRowSchema = z.object({
  rowNumber: z.number().int().min(1).max(MAX_SHEET_ROW_NUMBER),
  name: z.string().trim().min(NAME_MIN_LENGTH).max(NAME_MAX_LENGTH).refine(safeText),
  sku: z.string().regex(SKU_PATTERN),
  skuGenerated: z.boolean(),
  priceCents: z.number().int().min(MIN_PRICE_CENTS).max(MAX_PRICE_CENTS),
  discountPercentage: z
    .number()
    .int()
    .refine(
      (v) => v === 0 || (v >= MIN_DISPLAY_DISCOUNT_PCT && v <= MAX_SHOPKEEPER_DISCOUNT_PCT),
      "invalid_discount",
    )
    .nullable()
    .optional()
    .default(null),
  stock: z.number().int().min(0).max(MAX_STOCK),
  // Legacy payloads may still send this field. Ignore it, even if true.
  negotiable: z.preprocess(() => false, z.boolean()),
  published: z.boolean().nullable(),
  category: z.string().trim().min(1).max(CATEGORY_MAX_LENGTH).refine(safeText).nullable(),
  subcategory: z
    .string()
    .trim()
    .min(1)
    .max(SUBCATEGORY_MAX_LENGTH)
    .refine(safeText)
    .nullable()
    .optional()
    .default(null),
  seasonTag: z
    .string()
    .trim()
    .min(1)
    .max(SEASON_TAG_MAX_LENGTH)
    .refine(safeText)
    .nullable()
    .optional()
    .default(null),
  description: z.string().trim().min(1).max(DESCRIPTION_MAX_LENGTH).refine(safeText).nullable(),
  imageUrl: z
    .string()
    .trim()
    .min(1)
    .max(IMAGE_URL_MAX_LENGTH)
    .refine(isValidHttpsImageUrl)
    .nullable()
    .optional()
    .default(null),
})

export type CatalogImportRow = z.infer<typeof catalogImportRowSchema>

// zod's own messages are English; every field gets one plain es-CO sentence.
const FIELD_MESSAGES: Record<string, string> = {
  name: `El nombre debe tener entre ${NAME_MIN_LENGTH} y ${NAME_MAX_LENGTH} caracteres y no puede empezar con =, + o @.`,
  sku: "El SKU solo puede tener letras sin tilde, números, punto, guion y guion bajo, sin espacios (máximo 40).",
  priceCents: "El precio no es válido.",
  discountPercentage: `El descuento debe ser 0 o estar entre ${MIN_DISPLAY_DISCOUNT_PCT}% y ${MAX_SHOPKEEPER_DISCOUNT_PCT}%.`,
  stock: "El stock debe ser un número entero, de 0 en adelante.",
  published: "En estado escribe publicado o borrador.",
  category: `La categoría puede tener máximo ${CATEGORY_MAX_LENGTH} caracteres y no puede empezar con =, + o @.`,
  subcategory: `La subcategoría puede tener máximo ${SUBCATEGORY_MAX_LENGTH} caracteres y no puede empezar con =, + o @.`,
  seasonTag: `La temporada puede tener máximo ${SEASON_TAG_MAX_LENGTH} caracteres y no puede empezar con =, + o @.`,
  description: `La descripción puede tener máximo ${DESCRIPTION_MAX_LENGTH} caracteres y no puede empezar con =, + o @.`,
  imageUrl: "El enlace de la fotografía debe empezar por https:// y ser una URL pública válida.",
}
const UNREADABLE_ROW = "No pudimos leer los datos de esta fila."

export function duplicateSkuMessage(sku: string, rowNumbers: readonly number[], generated: boolean): string {
  const where = `filas ${rowNumbers.slice(0, -1).join(", ")} y ${rowNumbers[rowNumbers.length - 1]}`
  return generated
    ? `El SKU ${sku} quedó repetido en las ${where} porque se creó a partir del nombre. Escribe un SKU distinto en cada una.`
    : `El SKU ${sku} está repetido en las ${where}. Cada producto necesita un SKU distinto.`
}

/** Groups row numbers by SKU, ignoring upper/lower case; only repeated SKUs are returned. */
export function findDuplicateSkus(
  rows: ReadonlyArray<{ sku: string; rowNumber: number }>,
): Map<string, number[]> {
  const groups = new Map<string, number[]>()
  for (const row of rows) {
    const key = row.sku.toLowerCase()
    const group = groups.get(key)
    if (group) group.push(row.rowNumber)
    else groups.set(key, [row.rowNumber])
  }
  for (const [key, group] of groups) {
    if (group.length < 2) groups.delete(key)
  }
  return groups
}

export interface ValidatedImportRow {
  rowNumber: number
  name: string
  sku: string
  data: CatalogImportRow | null
  errors: string[]
}

export type ImportRowsValidation =
  | { ok: false; error: "invalid_payload" | "no_rows" | "too_many_rows" }
  | { ok: true; rows: ValidatedImportRow[]; valid: CatalogImportRow[] }

function readText(source: unknown, key: string, max: number): string {
  if (typeof source !== "object" || source === null) return ""
  const value: unknown = Reflect.get(source, key)
  return typeof value === "string" ? value.slice(0, max) : ""
}

function readRowNumber(source: unknown, fallback: number): number {
  if (typeof source !== "object" || source === null) return fallback
  const value: unknown = Reflect.get(source, "rowNumber")
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SHEET_ROW_NUMBER
    ? value
    : fallback
}

/**
 * Server-side gate: nothing sent by the browser is trusted. Every row is
 * parsed again and SKUs must be unique within the request.
 */
export function validateImportRows(input: unknown): ImportRowsValidation {
  if (!Array.isArray(input)) return { ok: false, error: "invalid_payload" }
  if (input.length === 0) return { ok: false, error: "no_rows" }
  if (input.length > CATALOG_IMPORT_MAX_ROWS) return { ok: false, error: "too_many_rows" }

  const rows: ValidatedImportRow[] = input.map((raw: unknown, index) => {
    const parsed = catalogImportRowSchema.safeParse(raw)
    if (parsed.success) {
      return {
        rowNumber: parsed.data.rowNumber,
        name: parsed.data.name,
        sku: parsed.data.sku,
        data: parsed.data,
        errors: [],
      }
    }
    const messages = new Set<string>()
    for (const issue of parsed.error.issues) {
      messages.add(FIELD_MESSAGES[String(issue.path[0])] ?? UNREADABLE_ROW)
    }
    return {
      rowNumber: readRowNumber(raw, index + 2),
      name: readText(raw, "name", NAME_MAX_LENGTH),
      sku: readText(raw, "sku", 40),
      data: null,
      errors: [...messages],
    }
  })

  const withData = rows.filter((row) => row.data !== null)
  const duplicates = findDuplicateSkus(withData)
  for (const row of withData) {
    const group = duplicates.get(row.sku.toLowerCase())
    if (group) {
      const generated = withData.some(
        (other) => other.data?.skuGenerated === true && other.sku.toLowerCase() === row.sku.toLowerCase(),
      )
      row.errors.push(duplicateSkuMessage(row.sku, group, generated))
    }
  }

  const valid: CatalogImportRow[] = []
  for (const row of rows) {
    if (row.data !== null && row.errors.length === 0) valid.push(row.data)
  }
  return { ok: true, rows, valid }
}
