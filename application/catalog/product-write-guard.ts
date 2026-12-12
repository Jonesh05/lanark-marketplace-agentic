import {
  buildConcurrentCreateLockKey,
  buildIdempotencyScopeKey,
  matchesSkuVariantIdentity,
} from "@/domain/value-objects/product-write-identity"

/**
 * Structural error shape compatible with Supabase PostgREST errors and test doubles.
 */
export interface ProductWriteGuardError {
  code?: string | null
  message?: string | null
  details?: string | null
  hint?: string | null
}

/**
 * Structural response shape compatible with Supabase PostgREST queries.
 */
export interface ProductWriteGuardQueryResponse {
  data: unknown
  error: ProductWriteGuardError | null
}

/**
 * Minimal structural filter query builder required by the write guard.
 */
export interface ProductWriteGuardFilterBuilder
  extends PromiseLike<ProductWriteGuardQueryResponse> {
  eq(column: string, value: string): ProductWriteGuardFilterBuilder
  ilike(column: string, pattern: string): ProductWriteGuardFilterBuilder
  limit(count: number): ProductWriteGuardFilterBuilder
}

/**
 * Minimal structural insert-select builder supporting `.single()`.
 */
export interface ProductWriteGuardInsertSelectBuilder
  extends PromiseLike<ProductWriteGuardQueryResponse> {
  single(): PromiseLike<ProductWriteGuardQueryResponse>
}

/**
 * Minimal structural insert builder supporting both plain `await insert(...)`
 * and `await insert(...).select(...).single()`.
 */
export interface ProductWriteGuardInsertBuilder
  extends PromiseLike<ProductWriteGuardQueryResponse> {
  select(columns?: string): ProductWriteGuardInsertSelectBuilder
}

/**
 * Minimal structural table interface for `products`.
 *
 * Note: `select(...)` returns `unknown` deliberately to avoid `@supabase/postgrest-js`
 * recursive `ResolveFilterValue` instantiation depth limits (`TS2589`) when passing
 * real `SupabaseClient` instances structurally; the guard validates the returned
 * filter builder at runtime via `assertFilterBuilder`.
 */
export interface ProductWriteGuardTable {
  select(columns?: string): unknown
  insert(values: Record<string, unknown>): ProductWriteGuardInsertBuilder
}

/**
 * Minimal structural Supabase client compatible with both Next.js server
 * Supabase clients (`@/lib/supabase/server`) and `@supabase/supabase-js`
 * `SupabaseClient` without coupling to generated database generics.
 */
export interface ProductWriteGuardClient {
  from(table: string): ProductWriteGuardTable
}

export interface StoredProductSummary {
  id: string
  title?: string
  price_cents?: number
  currency?: string
  stock?: number
  active?: boolean
  sku?: string | null
  variant?: string | null
  idempotency_key?: string | null
}

export type ProtectedProductCreateOutcome =
  | {
      status: "created"
      product: StoredProductSummary | null
      idempotent: false
      schemaFallbackApplied: boolean
    }
  | {
      status: "idempotent_replay"
      product: StoredProductSummary | null
      idempotent: true
    }
  | {
      status: "duplicate_conflict"
      existing: StoredProductSummary
      conflictType: "sku_variant"
    }
  | {
      status: "error"
      code: string | null
      message: string
    }

export interface ExecuteProtectedProductCreateInput {
  supabase: ProductWriteGuardClient
  shopkeeperId: string
  idempotencyKey: string | null
  sku: string | null
  variant: string | null
  payloadFingerprint: string
  insertPayload: Record<string, unknown>
  selectColumns?: string
}

export type OptionalProductMigrationColumn = "idempotency_key" | "variant" | "sku"

interface FallbackIdempotencyEntry {
  product: StoredProductSummary | null
  expiresAt: number
}

const DEFAULT_INSERT_SELECT_COLUMNS = "id,title,price_cents,currency,stock,active"
const IDEMPOTENCY_LOOKUP_FULL_COLUMNS =
  "id,title,price_cents,currency,stock,active,sku,variant,idempotency_key"
const IDEMPOTENCY_LOOKUP_BASE_COLUMNS =
  "id,title,price_cents,currency,stock,active,idempotency_key"
const SKU_LOOKUP_FULL_COLUMNS = "id,title,price_cents,currency,stock,active,sku,variant"
const SKU_LOOKUP_BASE_COLUMNS = "id,title,price_cents,currency,stock,active,sku"

const OPTIONAL_MIGRATION_COLUMNS: ReadonlyArray<OptionalProductMigrationColumn> = [
  "idempotency_key",
  "variant",
  "sku",
]

const MAX_FALLBACK_CACHE_ENTRIES = 500
const FALLBACK_CACHE_TTL_MS = 15 * 60_000

const IN_FLIGHT_MAP_SYMBOL = Symbol.for("lanark.catalog.productWriteGuard.inFlight")
const FALLBACK_CACHE_SYMBOL = Symbol.for("lanark.catalog.productWriteGuard.idempotencyCache")

interface ProductWriteGuardGlobalScope {
  [IN_FLIGHT_MAP_SYMBOL]?: Map<string, Promise<ProtectedProductCreateOutcome>>
  [FALLBACK_CACHE_SYMBOL]?: Map<string, FallbackIdempotencyEntry>
}

function getGlobalScope(): ProductWriteGuardGlobalScope {
  return globalThis as unknown as ProductWriteGuardGlobalScope
}

function getInFlightMap(): Map<string, Promise<ProtectedProductCreateOutcome>> {
  const scope = getGlobalScope()
  let map = scope[IN_FLIGHT_MAP_SYMBOL]
  if (!map) {
    map = new Map<string, Promise<ProtectedProductCreateOutcome>>()
    scope[IN_FLIGHT_MAP_SYMBOL] = map
  }
  return map
}

function getFallbackIdempotencyCache(): Map<string, FallbackIdempotencyEntry> {
  const scope = getGlobalScope()
  let cache = scope[FALLBACK_CACHE_SYMBOL]
  if (!cache) {
    cache = new Map<string, FallbackIdempotencyEntry>()
    scope[FALLBACK_CACHE_SYMBOL] = cache
  }
  return cache
}

function readCachedIdempotentProduct(
  scopeKey: string,
): { hit: true; product: StoredProductSummary | null } | { hit: false } {
  const cache = getFallbackIdempotencyCache()
  const entry = cache.get(scopeKey)
  if (!entry) {
    return { hit: false }
  }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(scopeKey)
    return { hit: false }
  }
  return { hit: true, product: entry.product }
}

function writeCachedIdempotentProduct(
  scopeKey: string,
  product: StoredProductSummary | null,
): void {
  const cache = getFallbackIdempotencyCache()
  const now = Date.now()

  // Lazy TTL pruning on write (zero background timers/intervals).
  for (const [key, entry] of cache.entries()) {
    if (entry.expiresAt <= now) {
      cache.delete(key)
    }
  }

  // Enforce strict upper bound by evicting oldest insertion entries.
  while (cache.size >= MAX_FALLBACK_CACHE_ENTRIES && !cache.has(scopeKey)) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    cache.delete(oldestKey)
  }

  cache.set(scopeKey, {
    product,
    expiresAt: now + FALLBACK_CACHE_TTL_MS,
  })
}

/**
 * Resets in-memory singleflight and fallback idempotency guard state.
 * Intended for deterministic unit/integration tests.
 */
export function resetProductWriteGuardStateForTesting(): void {
  getInFlightMap().clear()
  getFallbackIdempotencyCache().clear()
}

function matchesColumnToken(text: string, column: OptionalProductMigrationColumn): boolean {
  return new RegExp(`\\b${column}\\b`).test(text)
}

/**
 * Detects Postgres `42703` (undefined_column) or PostgREST `PGRST204`
 * schema-cache misses strictly for the optional D5 / SKU columns
 * (`idempotency_key`, `variant`, `sku`).
 */
export function isMissingColumnError(
  error: ProductWriteGuardError | null | undefined,
  column?: OptionalProductMigrationColumn,
): boolean {
  if (!error) return false
  if (error.code !== "42703" && error.code !== "PGRST204") return false

  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase()
  if (column) {
    return matchesColumnToken(text, column)
  }
  return OPTIONAL_MIGRATION_COLUMNS.some((col) => matchesColumnToken(text, col))
}

/**
 * Detects Postgres `23505` (unique_violation).
 */
export function isUniqueViolationError(
  error: ProductWriteGuardError | null | undefined,
): boolean {
  return error?.code === "23505"
}

function readStringProp(obj: object, key: string): string | undefined {
  const value: unknown = Reflect.get(obj, key)
  return typeof value === "string" ? value : undefined
}

function readNullableStringProp(obj: object, key: string): string | null | undefined {
  const value: unknown = Reflect.get(obj, key)
  if (value === null) return null
  return typeof value === "string" ? value : undefined
}

function readNumberProp(obj: object, key: string): number | undefined {
  const value: unknown = Reflect.get(obj, key)
  return typeof value === "number" ? value : undefined
}

function readBooleanProp(obj: object, key: string): boolean | undefined {
  const value: unknown = Reflect.get(obj, key)
  return typeof value === "boolean" ? value : undefined
}

function toStoredProductSummary(raw: unknown): StoredProductSummary | null {
  if (typeof raw !== "object" || raw === null) {
    return null
  }
  const id = readStringProp(raw, "id")
  if (!id) {
    return null
  }
  const summary: StoredProductSummary = { id }
  const title = readStringProp(raw, "title")
  if (title !== undefined) summary.title = title
  const priceCents = readNumberProp(raw, "price_cents")
  if (priceCents !== undefined) summary.price_cents = priceCents
  const currency = readStringProp(raw, "currency")
  if (currency !== undefined) summary.currency = currency
  const stock = readNumberProp(raw, "stock")
  if (stock !== undefined) summary.stock = stock
  const active = readBooleanProp(raw, "active")
  if (active !== undefined) summary.active = active
  const sku = readNullableStringProp(raw, "sku")
  if (sku !== undefined) summary.sku = sku
  const variant = readNullableStringProp(raw, "variant")
  if (variant !== undefined) summary.variant = variant
  const idempotencyKey = readNullableStringProp(raw, "idempotency_key")
  if (idempotencyKey !== undefined) summary.idempotency_key = idempotencyKey
  return summary
}

function toStoredProductSummaryList(raw: unknown): StoredProductSummary[] {
  if (Array.isArray(raw)) {
    const list: StoredProductSummary[] = []
    for (const item of raw) {
      const parsed = toStoredProductSummary(item)
      if (parsed !== null) {
        list.push(parsed)
      }
    }
    return list
  }
  const single = toStoredProductSummary(raw)
  return single ? [single] : []
}

function stripOptionalSelectColumns(columns: string): string {
  const filtered = columns
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "variant" && part !== "idempotency_key")
  return filtered.length > 0 ? filtered.join(",") : DEFAULT_INSERT_SELECT_COLUMNS
}

function isFilterBuilder(value: unknown): value is ProductWriteGuardFilterBuilder {
  if (typeof value !== "object" || value === null) {
    return false
  }
  return (
    typeof Reflect.get(value, "eq") === "function" &&
    typeof Reflect.get(value, "ilike") === "function" &&
    typeof Reflect.get(value, "limit") === "function"
  )
}

function selectProductsFilter(
  supabase: ProductWriteGuardClient,
  columns: string,
): ProductWriteGuardFilterBuilder {
  const builder: unknown = supabase.from("products").select(columns)
  if (!isFilterBuilder(builder)) {
    throw new Error("ProductWriteGuardClient.from('products').select() returned an invalid filter builder.")
  }
  return builder
}

async function lookupByIdempotencyKey(
  supabase: ProductWriteGuardClient,
  shopkeeperId: string,
  idempotencyKey: string,
  initialUseBaseColumns: boolean,
): Promise<
  | { status: "found"; product: StoredProductSummary }
  | { status: "not_found"; variantMissing: boolean; skuMissing: boolean }
  | { status: "column_missing" }
  | { status: "error"; code: string | null; message: string }
> {
  let variantMissing = initialUseBaseColumns
  let skuMissing = false

  const primaryColumns = initialUseBaseColumns
    ? IDEMPOTENCY_LOOKUP_BASE_COLUMNS
    : IDEMPOTENCY_LOOKUP_FULL_COLUMNS

  let response = await selectProductsFilter(supabase, primaryColumns)
    .eq("shopkeeper_id", shopkeeperId)
    .eq("idempotency_key", idempotencyKey)
    .limit(1)

  if (response.error) {
    if (isMissingColumnError(response.error, "idempotency_key")) {
      return { status: "column_missing" }
    }
    if (
      !initialUseBaseColumns &&
      (isMissingColumnError(response.error, "variant") ||
        isMissingColumnError(response.error, "sku"))
    ) {
      if (isMissingColumnError(response.error, "variant")) {
        variantMissing = true
      }
      if (isMissingColumnError(response.error, "sku")) {
        skuMissing = true
      }
      response = await selectProductsFilter(supabase, IDEMPOTENCY_LOOKUP_BASE_COLUMNS)
        .eq("shopkeeper_id", shopkeeperId)
        .eq("idempotency_key", idempotencyKey)
        .limit(1)

      if (response.error) {
        if (isMissingColumnError(response.error, "idempotency_key")) {
          return { status: "column_missing" }
        }
        return {
          status: "error",
          code: response.error.code ?? null,
          message: response.error.message ?? "Idempotency lookup failed.",
        }
      }
    } else {
      return {
        status: "error",
        code: response.error.code ?? null,
        message: response.error.message ?? "Idempotency lookup failed.",
      }
    }
  }

  const rows = toStoredProductSummaryList(response.data)
  if (rows.length > 0) {
    return { status: "found", product: rows[0] }
  }
  return { status: "not_found", variantMissing, skuMissing }
}

async function lookupBySku(
  supabase: ProductWriteGuardClient,
  shopkeeperId: string,
  sku: string,
  variantColumnMissing: boolean,
): Promise<
  | { status: "ok"; rows: StoredProductSummary[]; variantMissing: boolean }
  | { status: "sku_column_missing" }
  | { status: "error"; code: string | null; message: string }
> {
  let detectedVariantMissing = variantColumnMissing
  const selectColumns = detectedVariantMissing
    ? SKU_LOOKUP_BASE_COLUMNS
    : SKU_LOOKUP_FULL_COLUMNS

  let response = await selectProductsFilter(supabase, selectColumns)
    .eq("shopkeeper_id", shopkeeperId)
    .ilike("sku", sku)
    .limit(10)

  if (response.error) {
    if (!detectedVariantMissing && isMissingColumnError(response.error, "variant")) {
      detectedVariantMissing = true
      response = await selectProductsFilter(supabase, SKU_LOOKUP_BASE_COLUMNS)
        .eq("shopkeeper_id", shopkeeperId)
        .ilike("sku", sku)
        .limit(10)

      if (response.error) {
        if (isMissingColumnError(response.error, "sku")) {
          return { status: "sku_column_missing" }
        }
        return {
          status: "error",
          code: response.error.code ?? null,
          message: response.error.message ?? "SKU lookup failed.",
        }
      }
    } else if (isMissingColumnError(response.error, "sku")) {
      return { status: "sku_column_missing" }
    } else {
      return {
        status: "error",
        code: response.error.code ?? null,
        message: response.error.message ?? "SKU lookup failed.",
      }
    }
  }

  return {
    status: "ok",
    rows: toStoredProductSummaryList(response.data),
    variantMissing: detectedVariantMissing,
  }
}

async function runProtectedCreate(
  input: ExecuteProtectedProductCreateInput,
): Promise<ProtectedProductCreateOutcome> {
  const {
    supabase,
    shopkeeperId,
    idempotencyKey,
    sku,
    variant,
    insertPayload,
    selectColumns,
  } = input

  let idempotencyColumnMissing = false
  let variantColumnMissing = false
  let skuColumnMissing = false
  let schemaFallbackApplied = false

  // 1. Pre-flight idempotency check (ONLY when idempotencyKey is provided).
  if (idempotencyKey !== null) {
    const scopeKey = buildIdempotencyScopeKey(shopkeeperId, idempotencyKey)
    const cached = readCachedIdempotentProduct(scopeKey)
    if (cached.hit) {
      return {
        status: "idempotent_replay",
        product: cached.product,
        idempotent: true,
      }
    }

    const idemLookup = await lookupByIdempotencyKey(
      supabase,
      shopkeeperId,
      idempotencyKey,
      false,
    )
    if (idemLookup.status === "found") {
      writeCachedIdempotentProduct(scopeKey, idemLookup.product)
      return {
        status: "idempotent_replay",
        product: idemLookup.product,
        idempotent: true,
      }
    }
    if (idemLookup.status === "column_missing") {
      idempotencyColumnMissing = true
      schemaFallbackApplied = true
    } else if (idemLookup.status === "error") {
      // Fail closed on uncertain idempotency read so we never blindly insert.
      return {
        status: "error",
        code: idemLookup.code,
        message: idemLookup.message,
      }
    } else {
      if (idemLookup.variantMissing) {
        variantColumnMissing = true
        if (variant !== null) {
          schemaFallbackApplied = true
        }
      }
      if (idemLookup.skuMissing) {
        skuColumnMissing = true
      }
    }
  }

  // 2. Pre-flight merchant-scoped SKU + variant duplicate check (ONLY when sku is provided).
  if (sku !== null && !skuColumnMissing) {
    const skuLookup = await lookupBySku(
      supabase,
      shopkeeperId,
      sku,
      variantColumnMissing,
    )
    if (skuLookup.status === "sku_column_missing") {
      skuColumnMissing = true
    } else if (skuLookup.status === "error") {
      // Fail closed on uncertain duplicate check.
      return {
        status: "error",
        code: skuLookup.code,
        message: skuLookup.message,
      }
    } else {
      if (skuLookup.variantMissing) {
        variantColumnMissing = true
        if (variant !== null) {
          schemaFallbackApplied = true
        }
      }
      const matched = skuLookup.rows.find((row) =>
        matchesSkuVariantIdentity(row, sku, variant),
      )
      if (matched) {
        return {
          status: "duplicate_conflict",
          existing: matched,
          conflictType: "sku_variant",
        }
      }
    }
  }

  // 3. Protected insert with safe optional-column attachment and single fallback retry.
  const buildInsertRecord = (opts: {
    includeVariant: boolean
    includeIdempotencyKey: boolean
  }): Record<string, unknown> => {
    const record: Record<string, unknown> = { ...insertPayload }
    if (sku !== null && !skuColumnMissing) {
      record.sku = sku
    }
    if (opts.includeVariant && variant !== null) {
      record.variant = variant
    } else {
      delete record.variant
    }
    if (opts.includeIdempotencyKey && idempotencyKey !== null) {
      record.idempotency_key = idempotencyKey
    } else {
      delete record.idempotency_key
    }
    return record
  }

  const executeInsert = async (
    record: Record<string, unknown>,
    useFallbackSelect: boolean,
  ): Promise<ProductWriteGuardQueryResponse> => {
    const builder = supabase.from("products").insert(record)
    const shouldSelect =
      selectColumns !== undefined || idempotencyKey !== null || sku !== null
    if (shouldSelect && typeof builder.select === "function") {
      const requestedColumns = selectColumns ?? DEFAULT_INSERT_SELECT_COLUMNS
      const columns = useFallbackSelect
        ? stripOptionalSelectColumns(requestedColumns)
        : requestedColumns
      return await builder.select(columns).single()
    }
    return await builder
  }

  const includeVariantInitial = !variantColumnMissing && variant !== null
  const includeIdempotencyInitial = !idempotencyColumnMissing && idempotencyKey !== null

  const initialRecord = buildInsertRecord({
    includeVariant: includeVariantInitial,
    includeIdempotencyKey: includeIdempotencyInitial,
  })

  let insertResponse = await executeInsert(initialRecord, schemaFallbackApplied)

  // Retry ONCE if insert failed strictly due to unmigrated `idempotency_key` or `variant`.
  if (
    insertResponse.error &&
    (isMissingColumnError(insertResponse.error, "idempotency_key") ||
      isMissingColumnError(insertResponse.error, "variant")) &&
    (includeVariantInitial || includeIdempotencyInitial)
  ) {
    if (isMissingColumnError(insertResponse.error, "idempotency_key")) {
      idempotencyColumnMissing = true
    }
    if (isMissingColumnError(insertResponse.error, "variant")) {
      variantColumnMissing = true
    }
    schemaFallbackApplied = true
    const fallbackRecord = buildInsertRecord({
      includeVariant: false,
      includeIdempotencyKey: false,
    })
    insertResponse = await executeInsert(fallbackRecord, true)
  }

  // Handle unique constraint violations (race between concurrent instances or legacy SKU index).
  if (insertResponse.error && isUniqueViolationError(insertResponse.error)) {
    if (idempotencyKey !== null && !idempotencyColumnMissing) {
      const racedIdem = await lookupByIdempotencyKey(
        supabase,
        shopkeeperId,
        idempotencyKey,
        variantColumnMissing,
      )
      if (racedIdem.status === "found") {
        writeCachedIdempotentProduct(
          buildIdempotencyScopeKey(shopkeeperId, idempotencyKey),
          racedIdem.product,
        )
        return {
          status: "idempotent_replay",
          product: racedIdem.product,
          idempotent: true,
        }
      }
    }

    if (sku !== null && !skuColumnMissing) {
      const racedSku = await lookupBySku(
        supabase,
        shopkeeperId,
        sku,
        variantColumnMissing,
      )
      if (racedSku.status === "ok" && racedSku.rows.length > 0) {
        const exactVariantMatch = racedSku.rows.find((row) =>
          matchesSkuVariantIdentity(row, sku, variant),
        )
        const caseInsensitiveSkuMatch = racedSku.rows.find(
          (row) => (row.sku ?? "").trim().toLowerCase() === sku.trim().toLowerCase(),
        )
        const existing = exactVariantMatch ?? caseInsensitiveSkuMatch ?? racedSku.rows[0]
        return {
          status: "duplicate_conflict",
          existing,
          conflictType: "sku_variant",
        }
      }
    }

    return {
      status: "error",
      code: "23505",
      message: insertResponse.error.message ?? "Duplicate product conflict.",
    }
  }

  if (insertResponse.error) {
    return {
      status: "error",
      code: insertResponse.error.code ?? null,
      message: insertResponse.error.message ?? "Product insert failed.",
    }
  }

  const createdProduct = toStoredProductSummary(insertResponse.data)
  if (idempotencyKey !== null) {
    writeCachedIdempotentProduct(
      buildIdempotencyScopeKey(shopkeeperId, idempotencyKey),
      createdProduct,
    )
  }

  return {
    status: "created",
    product: createdProduct,
    idempotent: false,
    schemaFallbackApplied,
  }
}

/**
 * Executes a product insert protected by:
 * 1. Process-level singleflight concurrency coalescing (`globalThis` map).
 * 2. Merchant-scoped idempotency replay detection (DB + bounded fallback cache).
 * 3. Merchant-scoped case-insensitive SKU + variant duplicate detection.
 * 4. Safe single retry when optional migration columns (`variant`, `idempotency_key`)
 *    are not yet present in the database schema.
 * 5. Postgres `23505` unique-violation recovery.
 *
 * When neither `idempotencyKey` nor `sku` is supplied, zero pre-flight SELECT
 * queries are executed so legacy sequential writes remain fast and compatible.
 */
export async function executeProtectedProductCreate(
  input: ExecuteProtectedProductCreateInput,
): Promise<ProtectedProductCreateOutcome> {
  const lockKey = buildConcurrentCreateLockKey({
    shopkeeperId: input.shopkeeperId,
    idempotencyKey: input.idempotencyKey,
    sku: input.sku,
    variant: input.variant,
    payloadFingerprint: input.payloadFingerprint,
  })

  const inFlightMap = getInFlightMap()
  const existingInFlight = inFlightMap.get(lockKey)

  if (existingInFlight) {
    const firstOutcome = await existingInFlight
    if (firstOutcome.status === "created") {
      if (input.idempotencyKey !== null) {
        return {
          status: "idempotent_replay",
          product: firstOutcome.product,
          idempotent: true,
        }
      }
      if (input.sku !== null) {
        if (firstOutcome.product !== null) {
          return {
            status: "duplicate_conflict",
            existing: firstOutcome.product,
            conflictType: "sku_variant",
          }
        }
        return {
          status: "idempotent_replay",
          product: null,
          idempotent: true,
        }
      }
      return {
        status: "idempotent_replay",
        product: firstOutcome.product,
        idempotent: true,
      }
    }
    return firstOutcome
  }

  const runPromise: Promise<ProtectedProductCreateOutcome> = (async () => {
    try {
      return await runProtectedCreate(input)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        status: "error",
        code: null,
        message,
      }
    }
  })()

  inFlightMap.set(lockKey, runPromise)
  try {
    return await runPromise
  } finally {
    if (inFlightMap.get(lockKey) === runPromise) {
      inFlightMap.delete(lockKey)
    }
  }
}
