import { createHash } from "node:crypto"
import type { createClient } from "@/lib/supabase/server"
import { validateImportRows, type ValidatedImportRow } from "@/lib/catalog-import/schema"
import {
  catalogImportDiagnostic,
  catalogServerExceptionCode,
  safeCatalogDiagnosticCode,
  type CatalogDiagnosticStage,
} from "@/lib/catalog-import/diagnostics"
import {
  EXISTING_PRODUCT_COLUMNS,
  buildCatalogUpsertRecords,
  chunk,
  classifyDatabaseFailure,
  describePlannedRow,
  existingCatalogProductSchema,
  normalizeProductTitle,
  planCatalogImport,
  summarizeCatalogPlan,
  type ExistingCatalogProduct,
} from "@/lib/catalog-import/plan"
import type {
  CatalogAuditOutcome,
  CatalogCommitResult,
  CatalogImportErrorCode,
  CatalogPreviewResult,
  CatalogPreviewRow,
  PendingMediaImportJob,
} from "@/lib/catalog-import/types"
import { auditProductPublicationCompleteness } from "@/application/catalog/publication-completeness-audit"

export type CatalogSessionClient = Awaited<ReturnType<typeof createClient>>
type Failure = { ok: false; error: CatalogImportErrorCode; diagnostic?: string }

// Keeps each lookup URL short: 100 SKUs of up to 40 characters.
const SKU_LOOKUP_BATCH = 100
const TITLE_LOOKUP_LIMIT = 1000

function logFailure(step: string, code: string | null | undefined, diagnostic?: string): void {
  // Codes only: database messages can carry row values.
  console.error(`[catalog-import] ${step} failed`, {
    code: safeCatalogDiagnosticCode(code),
    ...(diagnostic ? { diagnostic } : {}),
  })
}

function databaseFailure(
  step: CatalogDiagnosticStage,
  code: string | null | undefined,
  status: number,
  operation: "read" | "write" = "read",
): Failure {
  const error = classifyDatabaseFailure({ code, status }, operation)
  const diagnostic = catalogImportDiagnostic(error, step)
  logFailure(step, code, diagnostic)
  return { ok: false, error, diagnostic }
}

function readString(source: unknown, key: string): string | null {
  if (typeof source !== "object" || source === null) return null
  const value: unknown = Reflect.get(source, key)
  return typeof value === "string" ? value : null
}

/** Both preview and commit require a signed-in shopkeeper with a verified owned store. */
async function requireShopkeeper(
  getSupabase: () => Promise<CatalogSessionClient>,
  onStep: (step: CatalogDiagnosticStage) => void,
): Promise<{ ok: true; supabase: CatalogSessionClient; userId: string; storeId: string } | Failure> {
  onStep("auth")
  const supabase = await getSupabase()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    const error = authError?.name === "AuthRetryableFetchError" ? "unavailable" : "unauthenticated"
    logFailure("auth", undefined, catalogImportDiagnostic(error, "auth"))
    return { ok: false, error }
  }

  onStep("profile")
  const { data: profile, error, status } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()
  if (error) {
    return databaseFailure("profile", error.code, status)
  }
  if (readString(profile, "role") !== "shopkeeper") return { ok: false, error: "not_shopkeeper" }

  onStep("store")
  const store = await supabase
    .from("stores")
    .select("id, owner_id")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
  if (store.error) {
    return databaseFailure("store", store.error.code, store.status)
  }
  const stores: unknown[] = store.data ?? []
  const storeId = readString(stores[0], "id")
  if (!storeId) return { ok: false, error: "store_required" }
  if (readString(stores[0], "owner_id") !== user.id) return { ok: false, error: "forbidden" }
  return { ok: true, supabase, userId: user.id, storeId }
}

async function findExistingBySku(
  supabase: CatalogSessionClient,
  userId: string,
  skus: string[],
): Promise<{ ok: true; bySku: Map<string, ExistingCatalogProduct> } | Failure> {
  const responses = await Promise.all(
    chunk(skus, SKU_LOOKUP_BATCH).map((batch) =>
      supabase
        .from("products")
        .select(EXISTING_PRODUCT_COLUMNS)
        .eq("shopkeeper_id", userId)
        .in("sku", batch),
    ),
  )
  const bySku = new Map<string, ExistingCatalogProduct>()
  for (const { data, error, status } of responses) {
    if (error) {
      return databaseFailure("sku", error.code, status)
    }
    const found: unknown[] = data ?? []
    for (const raw of found) {
      const parsed = existingCatalogProductSchema.safeParse(raw)
      if (!parsed.success) {
        const diagnostic = catalogImportDiagnostic("unexpected", "sku")
        logFailure("sku", "unexpected_row_shape", diagnostic)
        return { ok: false, error: "unexpected", diagnostic }
      }
      bySku.set(parsed.data.sku, parsed.data)
    }
  }
  return { ok: true, bySku }
}

async function findTitlesWithoutSku(
  supabase: CatalogSessionClient,
  userId: string,
): Promise<{ ok: true; titles: Set<string> } | Failure> {
  const { data, error, status } = await supabase
    .from("products")
    .select("title")
    .eq("shopkeeper_id", userId)
    .is("sku", null)
    .limit(TITLE_LOOKUP_LIMIT)
  if (error) {
    return databaseFailure("titles", error.code, status)
  }
  const titles = new Set<string>()
  const found: unknown[] = data ?? []
  for (const raw of found) {
    const title = readString(raw, "title")
    if (title !== null) titles.add(normalizeProductTitle(title))
  }
  return { ok: true, titles }
}

function toErrorRow(row: ValidatedImportRow): CatalogPreviewRow {
  return {
    rowNumber: row.rowNumber,
    sku: row.sku,
    name: row.name,
    status: "error",
    messages: row.errors,
    warnings: [],
    published: null,
    negotiable: null,
  }
}

const isRejected = (row: ValidatedImportRow) => row.data === null || row.errors.length > 0

/**
 * Dry-run use case: classifies each validated row against existing store catalog.
 */
export async function previewCatalogImportUseCase(input: {
  getSupabase: () => Promise<CatalogSessionClient>
  rows: unknown
}): Promise<CatalogPreviewResult> {
  let step: CatalogDiagnosticStage = "preview"
  try {
    const session = await requireShopkeeper(input.getSupabase, (next) => {
      step = next
    })
    if (!session.ok) return session

    step = "preview"
    const validation = validateImportRows(input.rows)
    if (!validation.ok) return validation

    const [existing, withoutSku] = await Promise.all([
      findExistingBySku(
        session.supabase,
        session.userId,
        validation.valid.map((row) => row.sku),
      ),
      findTitlesWithoutSku(session.supabase, session.userId),
    ])
    if (!existing.ok) return existing
    if (!withoutSku.ok) return withoutSku

    const plan = planCatalogImport(validation.valid, existing.bySku)
    let nextPlanned = 0
    const previewRows = validation.rows.map((row) =>
      isRejected(row) ? toErrorRow(row) : describePlannedRow(plan[nextPlanned++], withoutSku.titles),
    )
    const errorCount = validation.rows.filter(isRejected).length
    return { ok: true, rows: previewRows, totals: summarizeCatalogPlan(plan, errorCount) }
  } catch (error) {
    const code = catalogServerExceptionCode(error)
    const diagnostic = catalogImportDiagnostic(code, step)
    logFailure(step, undefined, diagnostic)
    return { ok: false, error: code, diagnostic }
  }
}

/**
 * Atomic upsert use case for catalog import rows.
 */
export async function commitCatalogImportUseCase(input: {
  getSupabase: () => Promise<CatalogSessionClient>
  rows: unknown
  onCommitted?: () => void
}): Promise<CatalogCommitResult> {
  let writeStarted = false
  let step: CatalogDiagnosticStage = "commit"
  try {
    const session = await requireShopkeeper(input.getSupabase, (next) => {
      step = next
    })
    if (!session.ok) return session
    const { supabase, userId, storeId } = session

    step = "commit"
    const validation = validateImportRows(input.rows)
    if (!validation.ok) return validation
    if (validation.rows.some(isRejected)) {
      return {
        ok: false,
        error: "invalid_rows",
        rows: validation.rows.filter(isRejected).map(toErrorRow),
      }
    }

    const existing = await findExistingBySku(
      supabase,
      userId,
      validation.valid.map((row) => row.sku),
    )
    if (!existing.ok) return existing

    const plan = planCatalogImport(validation.valid, existing.bySku)
    let records = buildCatalogUpsertRecords(plan, { shopkeeperId: userId, storeId })
    const totals = summarizeCatalogPlan(plan)

    writeStarted = true
    let { data: written, error: writeError, status: writeStatus } = await supabase
      .from("products")
      .upsert(records, { onConflict: "shopkeeper_id,sku" })
      .select("id")

    // Graceful fallback if additive promo/taxonomy columns are not yet migrated
    if (
      writeError &&
      (writeError.code === "42703" || writeError.code === "PGRST204") &&
      !plan.some((item) => item.compareAtPriceCents !== null)
    ) {
      records = buildCatalogUpsertRecords(plan, { shopkeeperId: userId, storeId }, { includeExtendedColumns: false })
      const retry = await supabase
        .from("products")
        .upsert(records, { onConflict: "shopkeeper_id,sku" })
        .select("id")
      written = retry.data
      writeError = retry.error
      writeStatus = retry.status
    }

    if (writeError) {
      return databaseFailure("commit", writeError.code, writeStatus, "write")
    }
    input.onCommitted?.()

    const writtenRows: unknown[] = written ?? []
    if (writtenRows.length !== records.length) {
      logFailure("upsert", "row_count_mismatch")
      return { ok: false, error: "write_unconfirmed" }
    }

    const pendingMediaJobs: PendingMediaImportJob[] = []
    for (let index = 0; index < plan.length; index += 1) {
      const item = plan[index]
      const writtenId = readString(writtenRows[index], "id")
      const resolvedProductId = writtenId ?? item.existing?.id ?? null
      const nextImageUrl = item.imageUrl
      if (
        resolvedProductId &&
        item.row.imageUrl &&
        !/\.supabase\.co\/storage\/v1\/object\/public\//i.test(item.row.imageUrl)
      ) {
        pendingMediaJobs.push({
          productId: resolvedProductId,
          sku: item.row.sku,
          sourceUrl: item.row.imageUrl,
        })
      }
      auditProductPublicationCompleteness({
        workflow: "catalog_import",
        action:
          item.existing !== null && item.existing.active !== item.published
            ? "publish_transition"
            : "import",
        shopkeeperId: userId,
        storeId,
        productId: resolvedProductId,
        sku: item.row.sku,
        previousPublished: item.existing ? item.existing.active : null,
        product: {
          title: item.row.name,
          description: item.description,
          imageUrl: nextImageUrl,
          thumbnailUrl: item.existing?.thumbnail_url ?? null,
          priceCents: item.effectivePriceCents,
          priceUsdm: records[index]?.price_USDM ?? null,
          currency: "COP",
          stock: item.row.stock,
          category: item.category,
          active: item.published,
        },
      })
    }

    if (pendingMediaJobs.length > 0) {
      try {
        await supabase.from("product_media_import_jobs").insert(
          pendingMediaJobs.map((job) => ({
            product_id: job.productId,
            shopkeeper_id: userId,
            store_id: storeId,
            source_url: job.sourceUrl,
            source_url_hash: createHash("sha256").update(job.sourceUrl).digest("hex"),
            status: "pending",
          })),
        )
      } catch {
        // Non-blocking: ingest-media endpoint processes jobs directly from pendingMediaJobs
      }
    }

    let audit: CatalogAuditOutcome = { ok: true }
    try {
      const { error: auditError } = await supabase.from("audit_log").insert({
        entity_type: "store",
        entity_id: storeId,
        action: "update",
        actor_id: userId,
        actor_type: "user",
        changes: {
          catalog_import: { from: null, to: totals.total },
          created: { from: null, to: totals.nuevos },
          updated: { from: null, to: totals.seActualizan },
          published: { from: null, to: totals.publicados },
          drafts: { from: null, to: totals.borradores },
          generated_skus: { from: null, to: totals.skuGenerados },
        },
      })
      if (auditError) {
        logFailure("audit_log insert", auditError.code)
        audit = { ok: false, error: "audit_failed" }
      }
    } catch (error) {
      logFailure("audit_log insert", error instanceof Error ? error.name : null)
      audit = { ok: false, error: "audit_failed" }
    }

    return {
      ok: true,
      total: totals.total,
      created: totals.nuevos,
      updated: totals.seActualizan,
      published: totals.publicados,
      drafts: totals.borradores,
      storeLinked: true,
      audit,
      ...(pendingMediaJobs.length > 0 ? { pendingMediaJobs } : {}),
    }
  } catch (error) {
    const code = writeStarted ? "write_unconfirmed" : catalogServerExceptionCode(error)
    const diagnostic = catalogImportDiagnostic(code, step)
    logFailure(step, undefined, diagnostic)
    return { ok: false, error: code, diagnostic }
  }
}

export function httpStatusForCatalogError(error: CatalogImportErrorCode): number {
  switch (error) {
    case "unauthenticated":
      return 401
    case "not_shopkeeper":
    case "forbidden":
      return 403
    case "store_required":
    case "invalid_file":
    case "invalid_payload":
    case "no_rows":
    case "too_many_rows":
    case "invalid_rows":
      return 400
    case "unavailable":
    case "configuration":
    case "migration_pending":
      return 503
    default:
      return 500
  }
}
