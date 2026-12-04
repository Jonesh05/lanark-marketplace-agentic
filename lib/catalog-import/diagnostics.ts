import type { CatalogImportErrorCode } from "./types"

export type CatalogDiagnosticStage =
  | "file" | "auth" | "profile" | "store" | "sku" | "titles"
  | "preview" | "review" | "commit" | "audit"

const FAILURE_GROUP: Record<CatalogImportErrorCode, string> = {
  unauthenticated: "SESSION",
  not_shopkeeper: "ROLE",
  store_required: "STORE",
  invalid_file: "FILE",
  invalid_payload: "PAYLOAD",
  no_rows: "EMPTY",
  too_many_rows: "LIMIT",
  invalid_rows: "ROWS",
  migration_pending: "SETUP",
  configuration: "CONFIG",
  forbidden: "ACCESS",
  rejected: "REJECTED",
  unavailable: "SERVICE",
  preview_unavailable: "REQUEST",
  page_outdated: "REFRESH",
  write_unconfirmed: "UNCONFIRMED",
  unexpected: "UNEXPECTED",
}

/** Stable support reference: never contains a filename, row, user, or exception message. */
export function catalogImportDiagnostic(error: CatalogImportErrorCode, stage: CatalogDiagnosticStage): string {
  return `CAT-${stage.toUpperCase()}-${FAILURE_GROUP[error]}`
}

/** Only standard database codes and a small set of internal constants may enter logs. */
export function safeCatalogDiagnosticCode(code?: string | null): string {
  if (code && (/^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(code) ||
    ["unexpected_row_shape", "row_count_mismatch"].includes(code))) return code
  return "unknown"
}

/** Classify without logging or returning exception text, which may contain secrets. */
export function catalogServerExceptionCode(error: unknown): CatalogImportErrorCode {
  if (!(error instanceof Error)) return "unexpected"
  if (error.name === "AbortError" || error.name === "TimeoutError") return "unavailable"
  if (/supabase(?:Url|Key) is required|Your project's URL and (?:API )?[Kk]ey are required/.test(error.message)) {
    return "configuration"
  }
  return "unexpected"
}

export function catalogClientFailure(stage: "file" | "preview" | "review", error: unknown) {
  let code: CatalogImportErrorCode = stage === "file" ? "invalid_file" :
    stage === "preview" ? "preview_unavailable" : "unexpected"
  if (stage === "preview" && error instanceof Error &&
    /Failed to find Server Action|Server Action.*(?:not found|different deployment)/i.test(error.message)) {
    code = "page_outdated"
  }
  return { error: code, diagnostic: catalogImportDiagnostic(code, stage) }
}
