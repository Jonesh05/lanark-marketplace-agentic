import type { CatalogImportRow } from "./schema"
import type { CatalogSheetParse } from "./sheet"
import type { CatalogImportTotals, CatalogPreviewRow, CatalogRowStatus } from "./types"

export interface CatalogReviewRow {
  rowNumber: number
  name: string
  sku: string
  skuGenerated: boolean
  status: CatalogRowStatus
  messages: string[]
  warnings: string[]
  published: boolean | null
  negotiable: boolean | null
  /** What gets sent on confirm; null for rows with errors. */
  data: CatalogImportRow | null
}

export interface CatalogReview {
  /** Rows that will not be imported, in spreadsheet order. Shown first. */
  errorRows: CatalogReviewRow[]
  /** Rows that will be imported, in spreadsheet order. */
  readyRows: CatalogReviewRow[]
  importable: CatalogImportRow[]
  totals: CatalogImportTotals
  ignoredColumns: string[]
}

/**
 * Joins what the browser read from the file with what the server said about
 * each valid row (new, updated or rejected) into the model the preview shows.
 */
export function buildCatalogReview(
  parse: CatalogSheetParse,
  serverRows: ReadonlyArray<CatalogPreviewRow>,
): CatalogReview {
  const byRowNumber = new Map<number, CatalogPreviewRow>()
  for (const row of serverRows) byRowNumber.set(row.rowNumber, row)

  const errorRows: CatalogReviewRow[] = []
  const readyRows: CatalogReviewRow[] = []

  for (const row of parse.rows) {
    const base = { rowNumber: row.rowNumber, name: row.name, sku: row.sku, skuGenerated: row.skuGenerated }
    const rejected = (messages: string[]): CatalogReviewRow => ({
      ...base,
      status: "error",
      messages,
      warnings: [],
      published: null,
      negotiable: null,
      data: null,
    })

    if (row.data === null) {
      errorRows.push(rejected(row.errors))
      continue
    }
    const checked = byRowNumber.get(row.rowNumber)
    if (checked === undefined) {
      errorRows.push(rejected(["No pudimos revisar esta fila. Sube el archivo otra vez."]))
      continue
    }
    if (checked.status === "error") {
      errorRows.push(rejected(checked.messages))
      continue
    }
    readyRows.push({
      ...base,
      status: checked.status,
      messages: [],
      warnings: [...row.warnings, ...checked.warnings],
      published: checked.published,
      negotiable: checked.negotiable,
      data: row.data,
    })
  }

  const updates = readyRows.filter((row) => row.status === "se_actualiza").length
  const published = readyRows.filter((row) => row.published === true).length
  const importable: CatalogImportRow[] = []
  for (const row of readyRows) {
    if (row.data !== null) importable.push(row.data)
  }

  return {
    errorRows,
    readyRows,
    importable,
    totals: {
      total: parse.rows.length,
      nuevos: readyRows.length - updates,
      seActualizan: updates,
      errores: errorRows.length,
      publicados: published,
      borradores: readyRows.length - published,
      skuGenerados: readyRows.filter((row) => row.skuGenerated).length,
    },
    ignoredColumns: parse.ignoredColumns,
  }
}

/** "38 productos nuevos, 4 se actualizan, 3 con errores." */
export function catalogReviewSentence(totals: CatalogImportTotals): string {
  const parts: string[] = []
  if (totals.nuevos > 0) {
    parts.push(`${totals.nuevos} ${totals.nuevos === 1 ? "producto nuevo" : "productos nuevos"}`)
  }
  if (totals.seActualizan > 0) {
    const verb = totals.seActualizan === 1 ? "se actualiza" : "se actualizan"
    const noun = totals.seActualizan === 1 ? "producto " : "productos "
    parts.push(`${totals.seActualizan} ${parts.length === 0 ? noun : ""}${verb}`)
  }
  if (totals.errores > 0) {
    const noun = totals.errores === 1 ? "producto " : "productos "
    parts.push(`${totals.errores} ${parts.length === 0 ? noun : ""}con errores`)
  }
  return parts.length === 0 ? "No hay productos para guardar." : `${parts.join(", ")}.`
}

/** How many will be visible to buyers right after saving and how many will not. */
export function catalogPublishSentence(totals: CatalogImportTotals): string {
  const live = totals.publicados
  const drafts = totals.borradores
  if (live + drafts === 0) return ""
  const liveText = live === 1 ? "1 queda publicado de una vez" : `${live} quedan publicados de una vez`
  const draftText = drafts === 1 ? "1 queda como borrador" : `${drafts} quedan como borrador`
  if (live > 0 && drafts > 0) return `${liveText} y ${draftText}.`
  if (live > 0) return `${liveText}.`
  return `${draftText}: los clientes no ${drafts === 1 ? "lo" : "los"} ven hasta que ${drafts === 1 ? "lo" : "los"} publiques.`
}

/** "Guardamos 42 productos: 38 nuevos y 4 actualizados." */
export function catalogSavedSentence(saved: { created: number; updated: number }): string {
  const { created, updated } = saved
  if (created > 0 && updated > 0) {
    const total = created + updated
    return `Guardamos ${total} productos: ${created} ${created === 1 ? "nuevo" : "nuevos"} y ${updated} ${updated === 1 ? "actualizado" : "actualizados"}.`
  }
  if (created > 0) return created === 1 ? "Guardamos 1 producto nuevo." : `Guardamos ${created} productos nuevos.`
  if (updated > 0) return updated === 1 ? "Actualizamos 1 producto." : `Actualizamos ${updated} productos.`
  return "No se guardó ningún producto."
}
