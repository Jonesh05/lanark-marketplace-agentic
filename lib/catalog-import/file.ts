import { CATALOG_IMPORT_MAX_FILE_BYTES, CATALOG_IMPORT_MAX_ROWS } from "./constants"
import { decodeCsvBytes, detectCsvDelimiter, parseCsv } from "./csv"
import { catalogFileError, parseCatalogSheet, type CatalogSheetResult } from "./sheet"

export type CatalogFileKind = "xlsx" | "csv" | "xls" | "unknown"

/** Anything with a name, a size and bytes: a browser `File` fits. */
export interface CatalogFileInput {
  name: string
  size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type XlsxSheetReader = (data: ArrayBuffer) => Promise<ReadonlyArray<ReadonlyArray<unknown>>>

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

// Far above any real catalog file; stops a file made of line breaks from freezing the page.
const CSV_MAX_RECORDS = 20_000

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0]

/** Trusts the first bytes over the file name: an .xlsx is a zip, an old .xls is OLE. */
export function detectCatalogFileKind(fileName: string, head: Uint8Array): CatalogFileKind {
  const extension = fileName.toLowerCase().split(".").pop() ?? ""
  if (startsWith(head, OLE_SIGNATURE)) return "xls"
  if (startsWith(head, ZIP_SIGNATURE)) return extension === "xlsx" ? "xlsx" : "unknown"
  if (extension === "xls") return "xls"
  if (extension === "csv") return "csv"
  return "unknown"
}

/**
 * First sheet of an .xlsx. The reader is imported on demand so it is never
 * part of the server bundle or of the first page load.
 */
export async function readXlsxFirstSheet(data: ArrayBuffer): Promise<ReadonlyArray<ReadonlyArray<unknown>>> {
  const { readSheet } = await import("read-excel-file/browser")
  return readSheet(data, { trim: false })
}

export interface ParseCatalogFileOptions {
  /** Replaces the browser .xlsx reader (tests use the Node entry point). */
  readXlsx?: XlsxSheetReader
}

/** File -> validated rows, or one plain reason why the file cannot be used. */
export async function parseCatalogFile(
  file: CatalogFileInput,
  options: ParseCatalogFileOptions = {},
): Promise<CatalogSheetResult> {
  if (file.size === 0) {
    return catalogFileError("empty_file", "El archivo está vacío. Llena el archivo de ejemplo y súbelo de nuevo.")
  }
  if (file.size > CATALOG_IMPORT_MAX_FILE_BYTES) {
    return catalogFileError(
      "file_too_big",
      "El archivo pesa más de 2 MB. Quita imágenes y hojas que no necesites, o divídelo en varios archivos.",
    )
  }

  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  if (bytes.length === 0) {
    return catalogFileError("empty_file", "El archivo está vacío. Llena el archivo de ejemplo y súbelo de nuevo.")
  }
  if (bytes.length > CATALOG_IMPORT_MAX_FILE_BYTES) {
    return catalogFileError(
      "file_too_big",
      "El archivo pesa más de 2 MB. Quita imágenes y hojas que no necesites, o divídelo en varios archivos.",
    )
  }

  const kind = detectCatalogFileKind(file.name, bytes.subarray(0, 8))

  if (kind === "xls") {
    return catalogFileError(
      "legacy_xls",
      "Ese archivo es de una versión antigua de Excel (.xls). Ábrelo, guárdalo como Libro de Excel (.xlsx) y súbelo de nuevo.",
    )
  }
  if (kind === "unknown") {
    return catalogFileError("wrong_file_type", "Ese archivo no sirve. Sube un archivo de Excel (.xlsx) o un .csv.")
  }

  if (kind === "xlsx") {
    const readXlsx = options.readXlsx ?? readXlsxFirstSheet
    let matrix: ReadonlyArray<ReadonlyArray<unknown>>
    try {
      matrix = await readXlsx(buffer)
    } catch {
      return catalogFileError(
        "unreadable_file",
        "No pudimos abrir el archivo. Puede estar dañado o tener contraseña. Guárdalo de nuevo como .xlsx e inténtalo otra vez.",
      )
    }
    return parseCatalogSheet(matrix)
  }

  const text = decodeCsvBytes(bytes).text
  const csv = parseCsv(text, detectCsvDelimiter(text), CSV_MAX_RECORDS)
  if (csv.truncated) {
    return catalogFileError(
      "too_many_rows",
      `El archivo tiene demasiadas filas. Deja solo los títulos y tus productos (máximo ${CATALOG_IMPORT_MAX_ROWS}) y súbelo de nuevo.`,
    )
  }
  if (csv.unterminatedQuote) {
    return catalogFileError(
      "unreadable_file",
      "No pudimos leer el archivo: hay unas comillas que se abren y no se cierran. Revísalo en Excel y guárdalo de nuevo.",
    )
  }
  return parseCatalogSheet(csv.rows)
}
