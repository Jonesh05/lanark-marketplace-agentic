/**
 * Name helpers for Colombian place names (framework-free, data-free).
 *
 * Two different jobs live here and must not be confused:
 *  - `toDisplayName`: official UPPERCASE name -> Spanish display casing.
 *  - `normalizePlaceName` & friends: lossy keys used ONLY for comparing text.
 */

/** Words kept lowercase inside a name (never at the start). */
const LOWERCASE_WORDS: ReadonlySet<string> = new Set([
  "de",
  "del",
  "la",
  "las",
  "los",
  "y",
  "el",
])

function capitalizeWord(lowerWord: string): string {
  // Uppercase the first letter of the word and any letter that follows a
  // period, hyphen, apostrophe, slash or opening bracket, so abbreviations
  // and compounds survive: "d.c." -> "D.C.", "(la" -> "(La".
  return lowerWord.replace(
    /(^|[.'’(/-])(\p{L})/gu,
    (_match, prefix: string, letter: string) => prefix + letter.toUpperCase(),
  )
}

/**
 * Converts an official DIVIPOLA name (UPPERCASE) to Spanish display casing.
 *
 * Rule (deliberately mechanical, no per-name exceptions):
 *  1. Lowercase everything, accents preserved.
 *  2. Capitalise every word, except `de, del, la, las, los, y, el`, which stay
 *     lowercase unless they are the first word of the name or the first word
 *     inside parentheses.
 *  3. Letters after `.`, `-`, `'`, `/` or `(` are capitalised too ("D.C.").
 *
 * "BOGOTÁ, D.C." -> "Bogotá, D.C."; "SANTA FÉ DE ANTIOQUIA" -> "Santa Fé de
 * Antioquia" (the accent is the official spelling; the rule does not edit it).
 */
export function toDisplayName(officialName: string): string {
  const words = officialName
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    const lower = words[i].toLowerCase()
    const bare = lower.replace(/[^\p{L}\p{N}]/gu, "")
    const startsGroup = i === 0 || lower.startsWith("(")
    if (!startsGroup && LOWERCASE_WORDS.has(bare)) {
      out.push(lower)
    } else {
      out.push(capitalizeWord(lower))
    }
  }
  return out.join(" ")
}

export function stripDiacritics(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
}

/**
 * Tokens that only say "this is the capital district" and carry no name:
 * "D.C.", "D. C.", "DC", "Distrito Capital", "Distrito Capital de".
 * Removing them makes "Bogotá", "Bogota DC", "BOGOTÁ, D.C." and
 * "Distrito Capital de Bogotá" compare equal.
 */
const CAPITAL_DISTRICT_PATTERNS: readonly RegExp[] = [
  /\bdistrito\s+capital(\s+de)?\b/g,
  /\bd\s*\.?\s*c\b\.?/g,
]

function foldCapitalDistrict(lowerAscii: string): string {
  let out = lowerAscii
  for (const pattern of CAPITAL_DISTRICT_PATTERNS) {
    out = out.replace(pattern, " ")
  }
  return out
}

/**
 * Comparison key for a place name: accents and case removed, capital-district
 * markers dropped, every run of punctuation/whitespace collapsed to one space.
 * Returns "" for empty input. Never show this to a person.
 */
export function normalizePlaceName(raw: string | null | undefined): string {
  if (!raw) return ""
  const folded = foldCapitalDistrict(stripDiacritics(raw).toLowerCase())
  return folded.replace(/[^a-z0-9]+/g, " ").trim()
}

/**
 * Comparison key for a department name. Same as `normalizePlaceName`, plus
 * the generic prefixes "Archipiélago de" and "Departamento de/del" removed, so
 * the official "ARCHIPIÉLAGO DE SAN ANDRÉS, PROVIDENCIA Y SANTA CATALINA"
 * equals the ISO 3166-2 name "San Andrés, Providencia y Santa Catalina".
 */
export function normalizeDepartmentName(raw: string | null | undefined): string {
  return normalizePlaceName(raw).replace(
    /^(archipielago de|departamento del|departamento de) /,
    "",
  )
}

/** Splits a normalized key into its words. */
export function tokenize(normalized: string): string[] {
  return normalized.length > 0 ? normalized.split(" ") : []
}

/** Words of a normalized key without articles/prepositions. */
export function significantTokens(normalized: string): string[] {
  return tokenize(normalized).filter((token) => !LOWERCASE_WORDS.has(token))
}

/** Key with no spaces: "santa fe de antioquia" equals "santafe de antioquia". */
export function squashKey(normalized: string): string {
  return normalized.replace(/ /g, "")
}

/**
 * Splits free text on explicit separators (comma, semicolon, colon, slash,
 * pipe, parentheses, dashes) AFTER the capital-district markers were removed,
 * so "Bogotá, D.C." stays one segment and "Medellín, Antioquia" becomes two.
 * Each segment is returned as a normalized key; empty segments are dropped.
 */
export function splitPlaceSegments(raw: string | null | undefined): string[] {
  if (!raw) return []
  const folded = foldCapitalDistrict(stripDiacritics(raw).toLowerCase())
  return folded
    .split(/[,;:/|()\u2013\u2014-]+/)
    .map((segment) => segment.replace(/[^a-z0-9]+/g, " ").trim())
    .filter((segment) => segment.length > 0)
}

/** Normalizes an ISO 3166-1 alpha-2 country code; null when it is not one. */
export function normalizeCountryCode(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim().toUpperCase()
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : null
}
