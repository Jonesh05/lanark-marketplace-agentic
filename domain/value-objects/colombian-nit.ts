/**
 * Pure Domain Value Object: ColombianNit
 *
 * Implements the official DIAN (Dirección de Impuestos y Aduanas Nacionales)
 * Modulo-11 verification digit (Dígito de Verificación — DV) algorithm using
 * the official right-to-left prime weight vector.
 *
 * Privacy invariant (Ley 1581 de 2012):
 *  - Expose `.masked` ("NIT ••••••456-8") for UI, logs, and audit trails.
 *  - Never log or store `.formatted` in public tables (`public.stores`, `public_catalog`).
 */

export const DIAN_PRIME_WEIGHTS: readonly number[] = [
  3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71,
] as const

const MIN_BASE_DIGITS = 6
const MAX_BASE_DIGITS = 15

/**
 * Computes the official DIAN Modulo-11 verification digit for a numeric NIT base
 * (without the verification digit).
 *
 * Weights are applied from right (least significant digit) to left:
 *   [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
 *
 * Remainder rule:
 *   - remainder === 0 or 1 => DV = remainder
 *   - otherwise            => DV = 11 - remainder
 */
export function computeDianVerificationDigit(baseDigits: string): number {
  if (typeof baseDigits !== "string") {
    throw new Error("El NIT base debe ser una cadena de dígitos numéricos.")
  }

  const cleaned = baseDigits.trim()
  if (!/^\d+$/.test(cleaned)) {
    throw new Error("El NIT base solo puede contener dígitos numéricos (0-9).")
  }
  if (cleaned.length < 1 || cleaned.length > DIAN_PRIME_WEIGHTS.length) {
    throw new Error(
      `El NIT base debe tener entre 1 y ${DIAN_PRIME_WEIGHTS.length} dígitos.`,
    )
  }

  let sum = 0
  for (let i = 0; i < cleaned.length; i++) {
    const digitChar = cleaned.charCodeAt(cleaned.length - 1 - i) - 48
    sum += digitChar * DIAN_PRIME_WEIGHTS[i]
  }

  const remainder = sum % 11
  return remainder === 0 || remainder === 1 ? remainder : 11 - remainder
}

export class ColombianNit {
  readonly baseDigits: string
  readonly verificationDigit: number

  private constructor(baseDigits: string, verificationDigit: number) {
    this.baseDigits = baseDigits
    this.verificationDigit = verificationDigit
  }

  /** Canonical DIAN representation: "900123456-8" */
  get formatted(): string {
    return `${this.baseDigits}-${this.verificationDigit}`
  }

  /** Ley 1581 privacy-preserving mask: "NIT ••••••456-8" */
  get masked(): string {
    const visibleTail = this.baseDigits.slice(-3)
    const hiddenCount = Math.max(3, this.baseDigits.length - visibleTail.length)
    return `NIT ${"•".repeat(hiddenCount)}${visibleTail}-${this.verificationDigit}`
  }

  toString(): string {
    return this.formatted
  }

  /**
   * Parses and strictly validates a Colombian NIT including its DIAN
   * verification digit.
   *
   * Accepted forms:
   *  - "900123456-8"
   *  - "900.123.456-8"
   *  - "9001234568"
   *  - 6 to 15 base digits + 1 verification digit
   */
  static parse(raw: string): ColombianNit {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new Error("Ingresa un NIT colombiano válido con dígito de verificación.")
    }

    const trimmed = raw.trim()
    if (!/^[\d.\s-]+$/.test(trimmed)) {
      throw new Error(
        "El NIT contiene caracteres no permitidos. Usa solo números, puntos y un guion opcional para el dígito de verificación.",
      )
    }

    const hyphenParts = trimmed.split("-")
    if (hyphenParts.length > 2) {
      throw new Error(
        "Formato de NIT inválido. Usa un solo guion antes del dígito de verificación (ej. 900123456-8).",
      )
    }

    let baseDigits: string
    let dvChar: string

    if (hyphenParts.length === 2) {
      baseDigits = hyphenParts[0].replace(/[.\s]/g, "")
      dvChar = hyphenParts[1].replace(/\s/g, "")

      if (!/^\d$/.test(dvChar)) {
        throw new Error(
          "El dígito de verificación del NIT debe ser un único número (0-9) después del guion.",
        )
      }
      if (!/^\d+$/.test(baseDigits)) {
        throw new Error("El número base del NIT solo puede contener dígitos.")
      }
    } else {
      const digitsOnly = trimmed.replace(/[.\s]/g, "")
      if (!/^\d+$/.test(digitsOnly)) {
        throw new Error("El NIT solo puede contener dígitos numéricos.")
      }
      if (digitsOnly.length < MIN_BASE_DIGITS + 1 || digitsOnly.length > MAX_BASE_DIGITS + 1) {
        throw new Error(
          `El NIT con dígito de verificación debe tener entre ${MIN_BASE_DIGITS + 1} y ${MAX_BASE_DIGITS + 1} dígitos.`,
        )
      }
      baseDigits = digitsOnly.slice(0, -1)
      dvChar = digitsOnly.slice(-1)
    }

    if (baseDigits.length < MIN_BASE_DIGITS || baseDigits.length > MAX_BASE_DIGITS) {
      throw new Error(
        `El número base del NIT debe tener entre ${MIN_BASE_DIGITS} y ${MAX_BASE_DIGITS} dígitos.`,
      )
    }

    if (/^0+$/.test(baseDigits)) {
      throw new Error("El NIT ingresado no es válido.")
    }

    const providedDv = Number(dvChar)
    const expectedDv = computeDianVerificationDigit(baseDigits)
    if (providedDv !== expectedDv) {
      throw new Error(
        "El dígito de verificación del NIT no es válido. Revísalo e inténtalo de nuevo.",
      )
    }

    return new ColombianNit(baseDigits, expectedDv)
  }

  static safeParse(
    raw: string,
  ): { readonly ok: true; readonly value: ColombianNit } | { readonly ok: false; readonly error: string } {
    try {
      return { ok: true, value: ColombianNit.parse(raw) }
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "El NIT ingresado no es válido.",
      }
    }
  }
}
