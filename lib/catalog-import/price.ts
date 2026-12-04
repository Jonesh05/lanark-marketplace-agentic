import { MAX_PRICE_CENTS, MIN_PRICE_CENTS } from "./constants"

export type CopPriceErrorCode =
  | "empty"
  | "not_a_number"
  | "negative"
  | "zero"
  | "ambiguous_decimal"
  | "too_many_decimals"
  | "below_minimum"
  | "above_maximum"

export type CopPriceResult =
  | { ok: true; priceCents: number }
  | { ok: false; code: CopPriceErrorCode; message: string }

/** "$12.500" or "$12.500,50": Colombian grouping, centavos only when present. */
export function formatCopCents(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.round(Math.abs(cents)) : 0
  const whole = Math.floor(safe / 100)
  const fraction = safe % 100
  const grouped = String(whole).replace(/\B(?=(\d{3})+$)/g, ".")
  const sign = cents < 0 ? "-" : ""
  return fraction === 0
    ? `${sign}$${grouped}`
    : `${sign}$${grouped},${String(fraction).padStart(2, "0")}`
}

const PRICE_ERRORS: Record<Exclude<CopPriceErrorCode, "below_minimum">, string> = {
  empty: "Falta el precio.",
  not_a_number:
    "El precio no es un número. Escríbelo sin letras, por ejemplo 12500 o 12.500.",
  negative: "El precio no puede ser negativo.",
  zero: "El precio no puede ser cero.",
  ambiguous_decimal:
    "No sabemos si el punto separa miles o centavos. Escribe el precio sin decimales, por ejemplo 12500.",
  too_many_decimals:
    "El precio tiene más de dos decimales. Si son miles, usa punto (12.500) o escríbelo sin separadores (12500).",
  above_maximum: `El precio máximo por producto es ${formatCopCents(MAX_PRICE_CENTS)}.`,
}

function fail(code: Exclude<CopPriceErrorCode, "below_minimum">): CopPriceResult {
  return { ok: false, code, message: PRICE_ERRORS[code] }
}

function checkRange(cents: number): CopPriceResult {
  if (cents === 0) return fail("zero")
  if (cents < MIN_PRICE_CENTS) {
    return {
      ok: false,
      code: "below_minimum",
      message: `Leímos ${formatCopCents(cents)} y el precio mínimo es ${formatCopCents(MIN_PRICE_CENTS)}. Si son miles, escríbelo sin puntos, por ejemplo 12500.`,
    }
  }
  if (cents > MAX_PRICE_CENTS) return fail("above_maximum")
  return { ok: true, priceCents: cents }
}

function parseNumberCell(value: number): CopPriceResult {
  if (!Number.isFinite(value)) return fail("not_a_number")
  if (value < 0) return fail("negative")
  if (value === 0) return fail("zero")
  if (value > MAX_PRICE_CENTS / 100) return fail("above_maximum")
  const scaled = value * 100
  const cents = Math.round(scaled)
  if (Math.abs(scaled - cents) > 1e-6) return fail("too_many_decimals")
  return checkRange(cents)
}

// Optional sign, optional "COP" and/or "$" on either side, then the digits.
const PRICE_SHAPE = /^([-\u2212])?(?:COP)?\$?([-\u2212])?([\d.,]+)(?:COP|\$)?$/i
const PLAIN_DIGITS = /^\d+$/
const THOUSANDS_GROUPS = /^[1-9]\d{0,2}(?:\.\d{3})+$/
const LONE_DOT_DECIMAL = /^\d+\.\d{1,2}$/

function parseText(raw: string): CopPriceResult {
  const compact = raw.replace(/\s+/g, "")
  if (compact === "") return fail("empty")

  const shape = PRICE_SHAPE.exec(compact)
  if (!shape) return fail("not_a_number")
  if (shape[1] || shape[2]) return fail("negative")

  const parts = shape[3].split(",")
  if (parts.length > 2) return fail("not_a_number")
  const integerPart = parts[0]
  const decimalPart = parts.length === 2 ? parts[1] : null

  if (decimalPart !== null) {
    if (!PLAIN_DIGITS.test(decimalPart)) return fail("not_a_number")
    if (decimalPart.length > 2) return fail("too_many_decimals")
  }

  let digits: string
  if (PLAIN_DIGITS.test(integerPart)) {
    digits = integerPart
  } else if (THOUSANDS_GROUPS.test(integerPart)) {
    digits = integerPart.replace(/\./g, "")
  } else if (decimalPart === null && LONE_DOT_DECIMAL.test(integerPart)) {
    return fail("ambiguous_decimal")
  } else {
    return fail("not_a_number")
  }

  const significant = digits.replace(/^0+(?=\d)/, "")
  if (significant.length > 10) return fail("above_maximum")
  const cents = Number(significant) * 100 + Number((decimalPart ?? "").padEnd(2, "0"))
  return checkRange(cents)
}

/**
 * Colombian peso price to integer cents (COP x 100).
 *
 * "," is the decimal separator; "." followed by exactly three digits is a
 * thousands separator; a lone "." followed by one or two digits is refused as
 * ambiguous instead of guessing. Number cells are taken as they are.
 */
export function parseCopPrice(input: unknown): CopPriceResult {
  if (input === null || input === undefined) return fail("empty")
  if (typeof input === "number") return parseNumberCell(input)
  if (typeof input === "string") return parseText(input)
  return fail("not_a_number")
}
