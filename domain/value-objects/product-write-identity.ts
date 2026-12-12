/**
 * Pure domain value objects and canonical identity helpers for product write
 * idempotency, merchant-scoped SKU + variant deduplication, and in-flight
 * concurrency coalescing (D5).
 *
 * CRITICAL DOMAIN INVARIANT:
 * Normalized product titles are NEVER used as a unique identifier. Two distinct
 * offers may share the exact same title.
 */

export const PRODUCT_SKU_PATTERN = /^[A-Za-z0-9._-]{1,40}$/

export const PRODUCT_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9:._-]{8,128}$/

export const MAX_PRODUCT_VARIANT_LENGTH = 80

export type ProductIdentityNormalizationResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string }

export interface SkuVariantCandidate {
  sku?: string | null
  variant?: string | null
}

export interface ConcurrentCreateLockKeyInput {
  shopkeeperId: string
  idempotencyKey: string | null
  sku: string | null
  variant: string | null
  payloadFingerprint: string
}

export interface CreatePayloadFingerprintInput {
  title: string
  priceCents: number
  currency: string
  stock: number
  description?: string | null
  imageUrl?: string | null
  category?: string | null
  variant?: string | null
}

/**
 * Normalizes and validates an optional merchant SKU.
 * Blank / null / undefined values normalize cleanly to `null`.
 */
export function normalizeProductSku(
  raw: string | null | undefined,
): ProductIdentityNormalizationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: null }
  }
  if (!PRODUCT_SKU_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error:
        "El SKU solo puede tener letras, números, puntos, guiones o guion bajo (máximo 40 caracteres).",
    }
  }
  return { ok: true, value: trimmed }
}

/**
 * Normalizes and validates an optional product variant label.
 * Trims surrounding whitespace and collapses internal whitespace runs.
 */
export function normalizeProductVariant(
  raw: string | null | undefined,
): ProductIdentityNormalizationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null }
  }
  const collapsed = raw.trim().replace(/\s+/g, " ")
  if (collapsed.length === 0) {
    return { ok: true, value: null }
  }
  if (collapsed.length > MAX_PRODUCT_VARIANT_LENGTH) {
    return {
      ok: false,
      error: "La variante puede tener máximo 80 caracteres.",
    }
  }
  return { ok: true, value: collapsed }
}

/**
 * Normalizes and validates an optional client/agent idempotency key.
 * Blank / null / undefined values normalize cleanly to `null`.
 */
export function normalizeIdempotencyKey(
  raw: string | null | undefined,
): ProductIdentityNormalizationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: null }
  }
  if (!PRODUCT_IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: "La clave de idempotencia no es válida.",
    }
  }
  return { ok: true, value: trimmed }
}

/**
 * Builds the canonical case-insensitive merchant-scoped SKU + variant identity.
 */
export function buildSkuVariantIdentityKey(
  shopkeeperId: string,
  sku: string,
  variant?: string | null,
): string {
  return `${shopkeeperId}::sku:${sku.trim().toLowerCase()}::variant:${(variant ?? "").trim().toLowerCase()}`
}

/**
 * Compares a stored product candidate against a target (sku, variant) pair
 * using case-insensitive trimmed matching on both fields.
 */
export function matchesSkuVariantIdentity(
  candidate: SkuVariantCandidate,
  targetSku: string,
  targetVariant: string | null,
): boolean {
  const normalizedTargetSku = targetSku.trim().toLowerCase()
  const normalizedCandidateSku = (candidate.sku ?? "").trim().toLowerCase()
  if (normalizedTargetSku.length === 0 || normalizedCandidateSku.length === 0) {
    return false
  }
  const normalizedTargetVariant = (targetVariant ?? "").trim().toLowerCase()
  const normalizedCandidateVariant = (candidate.variant ?? "").trim().toLowerCase()
  return (
    normalizedCandidateSku === normalizedTargetSku &&
    normalizedCandidateVariant === normalizedTargetVariant
  )
}

/**
 * Builds the merchant-scoped idempotency cache/lookup key.
 */
export function buildIdempotencyScopeKey(
  shopkeeperId: string,
  idempotencyKey: string,
): string {
  return `${shopkeeperId}::idem:${idempotencyKey.trim()}`
}

/**
 * Builds the singleflight concurrency coalescing lock key for product creates.
 *
 * Priority:
 * 1. Explicit `idempotencyKey` -> `idem:<shopkeeperId>:<idempotencyKey>`
 * 2. Explicit `sku` (+ optional `variant`) -> `sku:<skuVariantIdentityKey>`
 * 3. Simultaneous in-flight payload fingerprint ONLY (never persisted across
 *    sequential requests) -> `inflight:<shopkeeperId>:<payloadFingerprint>`
 */
export function buildConcurrentCreateLockKey(
  input: ConcurrentCreateLockKeyInput,
): string {
  if (input.idempotencyKey !== null && input.idempotencyKey.trim().length > 0) {
    return `idem:${input.shopkeeperId}:${input.idempotencyKey.trim()}`
  }
  if (input.sku !== null && input.sku.trim().length > 0) {
    return `sku:${buildSkuVariantIdentityKey(input.shopkeeperId, input.sku, input.variant)}`
  }
  return `inflight:${input.shopkeeperId}:${input.payloadFingerprint}`
}

/**
 * Pure deterministic canonicalization of a create payload used EXCLUSIVELY for
 * simultaneous in-flight concurrency coalescing (never as a persisted unique
 * constraint or sequential duplicate blocker).
 */
export function computeCreatePayloadFingerprint(
  input: CreatePayloadFingerprintInput,
): string {
  return JSON.stringify({
    title: input.title.trim(),
    priceCents: input.priceCents,
    currency: input.currency.trim().toUpperCase(),
    stock: input.stock,
    description: (input.description ?? "").trim(),
    imageUrl: (input.imageUrl ?? "").trim(),
    category: (input.category ?? "").trim(),
    variant: (input.variant ?? "").trim().replace(/\s+/g, " ").toLowerCase(),
  })
}
