// Contract between app/actions/catalog-import.ts and the import dialog.

export type CatalogImportErrorCode =
  | "unauthenticated"
  | "not_shopkeeper"
  | "store_required"
  | "invalid_file"
  | "preview_unavailable"
  | "page_outdated"
  | "configuration"
  | "invalid_payload"
  | "no_rows"
  | "too_many_rows"
  | "invalid_rows"
  | "migration_pending"
  | "forbidden"
  | "rejected"
  | "unavailable"
  | "write_unconfirmed"
  | "unexpected"

export type CatalogRowStatus = "nuevo" | "se_actualiza" | "error"

export interface CatalogPreviewRow {
  rowNumber: number
  sku: string
  name: string
  status: CatalogRowStatus
  /** Why the row cannot be imported (only when status is "error"). */
  messages: string[]
  /** Things worth a second look that do not block the import. */
  warnings: string[]
  /** Whether the product will be visible to buyers after the import; null for error rows. */
  published: boolean | null
  /** @deprecated Compatibility metadata only; imports always use fixed prices. */
  negotiable: boolean | null
}

export interface CatalogImportTotals {
  total: number
  nuevos: number
  seActualizan: number
  errores: number
  publicados: number
  borradores: number
  skuGenerados: number
}

export type CatalogPreviewResult =
  | { ok: true; rows: CatalogPreviewRow[]; totals: CatalogImportTotals }
  | { ok: false; error: CatalogImportErrorCode; diagnostic?: string }

export type CatalogAuditOutcome = { ok: true } | { ok: false; error: "audit_failed" }

export interface PendingMediaImportJob {
  productId: string
  sku: string
  sourceUrl: string
}

export type CatalogCommitResult =
  | {
      ok: true
      total: number
      created: number
      updated: number
      published: number
      drafts: number
      /** Compatibility field: successful imports always link to a verified owned store. */
      storeLinked: boolean
      audit: CatalogAuditOutcome
      pendingMediaJobs?: PendingMediaImportJob[]
    }
  | { ok: false; error: CatalogImportErrorCode; rows?: CatalogPreviewRow[]; diagnostic?: string }

const ERROR_MESSAGES: Record<CatalogImportErrorCode, string> = {
  unauthenticated: "Tu sesión se cerró. Vuelve a entrar e inténtalo de nuevo. No se guardó nada.",
  not_shopkeeper: "Solo las cuentas de vendedor pueden subir productos. No se guardó nada.",
  store_required: "Primero crea tu tienda desde tu perfil de vendedor. Después vuelve a subir el archivo. No se guardó ningún producto.",
  invalid_file: "No pudimos leer el archivo. Guárdalo como Excel o CSV y vuelve a subirlo.",
  preview_unavailable: "No pudimos revisar el catálogo. Recarga la página y vuelve a subir el archivo. Si continúa, contacta soporte. No se guardó nada.",
  page_outdated: "Esta página necesita actualizarse. Recárgala y vuelve a subir el archivo. No se guardó nada.",
  configuration: "La importación necesita una revisión de soporte. Contacta soporte con el código de ayuda. No se guardó nada.",
  invalid_payload: "No pudimos leer los productos del archivo. Súbelo otra vez. No se guardó nada.",
  no_rows: "No hay productos para guardar.",
  too_many_rows: "Son demasiados productos. El máximo por archivo es 500. No se guardó nada.",
  invalid_rows:
    "Algunos productos tienen datos que no podemos guardar. Sube el archivo otra vez para revisarlo. No se guardó nada.",
  migration_pending: "La importación aún no está habilitada. Contacta soporte con el código de ayuda. No se guardó nada.",
  forbidden: "Tu cuenta no tiene permiso para guardar estos productos. No se guardó nada.",
  rejected: "No pudimos guardar los productos. No se guardó nada. Inténtalo otra vez en unos minutos.",
  unavailable: "El servicio no está disponible ahora. Inténtalo en unos minutos. Si continúa, contacta soporte. No se guardó nada.",
  write_unconfirmed:
    "La conexión se cortó mientras guardábamos y no sabemos si alcanzó a quedar guardado. Revisa tu lista de productos; si faltan, sube el mismo archivo otra vez: los productos no se repiten.",
  unexpected: "No pudimos completar la revisión. Recarga la página; si continúa, contacta soporte con el código de ayuda.",
}

export function catalogImportErrorMessage(code: CatalogImportErrorCode): string {
  return ERROR_MESSAGES[code]
}
