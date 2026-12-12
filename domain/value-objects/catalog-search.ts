/**
 * Pure domain value objects and normalization helpers for accent-insensitive
 * Spanish catalog search and exact identifier detection (D9).
 *
 * CRITICAL DOMAIN INVARIANT:
 * Folded search strings are used strictly for matching and query preparation.
 * Display labels rendered to buyers and merchants MUST always come from
 * original unmutated catalog records.
 */

export type CatalogSearchScope = "published" | "purchasable"

export type ExactCatalogIdentifier =
  | { kind: "uuid"; value: string }
  | { kind: "sku"; value: string }

const ASCII_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g
const COMBINING_DIACRITICAL_MARKS_RE = /[\u0300-\u036f]/g
const EXACT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SKU_CANDIDATE_RE = /^[A-Za-z0-9._-]{2,40}$/
const ASCII_LETTER_RE = /[A-Za-z]/
const DIGIT_RE = /[0-9]/
const SKU_SEPARATOR_RE = /[._-]/
const DIGIT_OR_SEPARATOR_RE = /[0-9._-]/
const BARCODE_DIGITS_RE = /^[0-9]{6,40}$/
const POSTGREST_UNSAFE_LIKE_CHARS_RE = /[\u0000-\u001F\u007F,()*%\\."]/g
const SPANISH_DIACRITIC_BASE_CHARS_RE = /[aeioun]/g
const ONLY_WILDCARDS_RE = /^_+$/
const NON_ALPHANUMERIC_RE = /[^a-z0-9]+/

/**
 * Deterministically folds Spanish text for accent- and case-insensitive search:
 * - replaces ASCII control characters with spaces
 * - NFD-decomposes and strips combining diacritical marks (áéíóúü -> aeiou, ñ -> n)
 * - lowercases, collapses repeated whitespace, and trims
 */
export function foldSpanishSearchText(raw: string): string {
  return raw
    .replace(ASCII_CONTROL_CHARS_RE, " ")
    .normalize("NFD")
    .replace(COMBINING_DIACRITICAL_MARKS_RE, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Detects whether a raw search input is an exact catalog identifier (UUID or
 * single-token merchant SKU / barcode) BEFORE free-text normalization.
 *
 * Returns `null` for blank input, multi-word queries, plain Spanish words,
 * short numeric strings, or pure punctuation.
 */
export function detectExactCatalogIdentifier(
  raw: string | null | undefined,
): ExactCatalogIdentifier | null {
  if (raw === null || raw === undefined) {
    return null
  }

  const trimmed = raw.replace(ASCII_CONTROL_CHARS_RE, " ").trim()
  if (trimmed.length === 0) {
    return null
  }

  if (EXACT_UUID_RE.test(trimmed)) {
    return { kind: "uuid", value: trimmed.toLowerCase() }
  }

  if (!SKU_CANDIDATE_RE.test(trimmed)) {
    return null
  }

  const hasLetterAndCodeChar =
    ASCII_LETTER_RE.test(trimmed) && DIGIT_OR_SEPARATOR_RE.test(trimmed)
  const hasDigitAndSeparator =
    DIGIT_RE.test(trimmed) && SKU_SEPARATOR_RE.test(trimmed)
  const isBarcodeNumericSku = BARCODE_DIGITS_RE.test(trimmed)

  if (hasLetterAndCodeChar || hasDigitAndSeparator || isBarcodeNumericSku) {
    return { kind: "sku", value: trimmed }
  }

  return null
}

/**
 * Strips PostgREST filter-breaking characters and ASCII control characters
 * from a value intended for a PostgREST `ILIKE` filter, then trims.
 */
export function escapePostgrestLikeValue(raw: string): string {
  return raw.replace(POSTGREST_UNSAFE_LIKE_CHARS_RE, "").trim()
}

/**
 * Builds a Postgres `ILIKE` accent-tolerant fallback pattern for pre-migration
 * environments where `public_catalog.search_text` is not yet available.
 *
 * Replaces Spanish diacritic-bearing base letters (`[aeioun]`) with single-char
 * wildcard `_`. If the resulting pattern would consist solely of `_` wildcards
 * (e.g. `"una"` -> `"___"`), returns the sanitized token instead.
 */
export function buildAccentFallbackLikePattern(foldedToken: string): string {
  const sanitized = escapePostgrestLikeValue(foldSpanishSearchText(foldedToken))
  if (sanitized.length === 0) {
    return ""
  }

  const wildcarded = sanitized.replace(SPANISH_DIACRITIC_BASE_CHARS_RE, "_")
  if (ONLY_WILDCARDS_RE.test(wildcarded)) {
    return sanitized
  }

  return wildcarded
}

/**
 * Folds a raw query into unique alphanumeric search tokens capped at `maxTokens`.
 */
export function tokenizeFoldedSearchQuery(
  raw: string | null | undefined,
  maxTokens = 6,
): string[] {
  if (raw === null || raw === undefined || maxTokens <= 0) {
    return []
  }

  const folded = foldSpanishSearchText(raw)
  if (folded.length === 0) {
    return []
  }

  const seen = new Set<string>()
  const tokens: string[] = []
  const limit = Math.floor(maxTokens)

  for (const part of folded.split(NON_ALPHANUMERIC_RE)) {
    if (part.length === 0 || seen.has(part)) {
      continue
    }
    seen.add(part)
    tokens.push(part)
    if (tokens.length >= limit) {
      break
    }
  }

  return tokens
}

/**
 * Returns `true` iff every token in `tokens` appears in the combined folded
 * haystack built from all non-nullish `fields`. Empty `tokens` returns `true`.
 */
export function matchesFoldedSearchTokens(
  fields: ReadonlyArray<string | null | undefined>,
  tokens: ReadonlyArray<string>,
): boolean {
  if (tokens.length === 0) {
    return true
  }

  const foldedParts: string[] = []
  for (const field of fields) {
    if (typeof field !== "string") {
      continue
    }
    const folded = foldSpanishSearchText(field)
    if (folded.length > 0) {
      foldedParts.push(folded)
    }
  }

  const haystack = foldedParts.join(" ")
  return tokens.every((token) => haystack.includes(foldSpanishSearchText(token)))
}
