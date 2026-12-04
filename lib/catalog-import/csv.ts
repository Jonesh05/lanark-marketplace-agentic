// Small RFC 4180 reader for the files Excel saves as CSV.

export type CsvDelimiter = "," | ";"
export type CsvEncoding = "utf-8" | "windows-1252"

export interface DecodedCsv {
  text: string
  encoding: CsvEncoding
  hadBom: boolean
}

export interface CsvParseResult {
  rows: string[][]
  delimiter: CsvDelimiter
  /** A quoted field was still open at the end of the file. */
  unterminatedQuote: boolean
  /** Parsing stopped at `maxRecords` and there was more text after it. */
  truncated: boolean
}

// Bytes 0x80-0x9F differ from Latin-1 in windows-1252 (WHATWG index).
const WINDOWS_1252_HIGH = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
]

function decodeWindows1252(bytes: Uint8Array): string {
  const chunkSize = 8192
  let text = ""
  for (let start = 0; start < bytes.length; start += chunkSize) {
    const end = Math.min(start + chunkSize, bytes.length)
    const codes: number[] = new Array(end - start)
    for (let i = start; i < end; i++) {
      const byte = bytes[i]
      codes[i - start] = byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252_HIGH[byte - 0x80] : byte
    }
    text += String.fromCharCode(...codes)
  }
  return text
}

/**
 * Bytes to text. UTF-8 first (strict); when the bytes are not valid UTF-8 the
 * file came from an older Excel export, which writes windows-1252.
 */
export function decodeCsvBytes(bytes: Uint8Array): DecodedCsv {
  const hadBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const body = hadBom ? bytes.subarray(3) : bytes
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body)
    return { text: text.replace(/^\ufeff/, ""), encoding: "utf-8", hadBom }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return { text: decodeWindows1252(body), encoding: "windows-1252", hadBom }
  }
}

/**
 * Picks "," or ";" by counting both outside quotes in the first record that
 * has content. Excel in Spanish locales writes ";".
 */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  let commas = 0
  let semicolons = 0
  let inQuotes = false
  let sawContent = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++
        else inQuotes = false
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      sawContent = true
    } else if (ch === ",") {
      commas++
    } else if (ch === ";") {
      semicolons++
    } else if (ch === "\n" || ch === "\r") {
      if (sawContent || commas > 0 || semicolons > 0) break
    } else if (ch.trim() !== "") {
      sawContent = true
    }
  }
  return semicolons > 0 && semicolons >= commas ? ";" : ","
}

/**
 * RFC 4180: quoted fields may hold delimiters, line breaks and doubled quotes.
 * Blank lines are kept as one-cell records so record N is spreadsheet row N.
 * `maxRecords` bounds the work on a file that is mostly line breaks.
 */
export function parseCsv(
  text: string,
  delimiter: CsvDelimiter = detectCsvDelimiter(text),
  maxRecords: number = Number.POSITIVE_INFINITY,
): CsvParseResult {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuotes = false
  let i = 0
  let truncated = false
  const length = text.length

  while (i < length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        field += ch
        i++
      }
      continue
    }
    if (ch === '"' && field === "") {
      inQuotes = true
      i++
    } else if (ch === delimiter) {
      row.push(field)
      field = ""
      i++
    } else if (ch === "\r" || ch === "\n") {
      row.push(field)
      rows.push(row)
      row = []
      field = ""
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1
      if (rows.length >= maxRecords && i < length) {
        truncated = true
        break
      }
    } else {
      field += ch
      i++
    }
  }

  if (!truncated && (inQuotes || field !== "" || row.length > 0)) {
    row.push(field)
    rows.push(row)
  }

  return { rows, delimiter, unterminatedQuote: inQuotes, truncated }
}
