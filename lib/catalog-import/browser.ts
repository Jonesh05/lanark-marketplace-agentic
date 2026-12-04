// Browser-only helpers: building and saving the example files.
import {
  CATALOG_TEMPLATE_CSV_NAME,
  CATALOG_TEMPLATE_XLSX_NAME,
  buildCatalogTemplateCsv,
  buildCatalogTemplateSheets,
} from "./template"

/** Builds the .xlsx in the browser; the writer is loaded only when asked for. */
export async function downloadCatalogTemplateXlsx(): Promise<void> {
  const { default: writeXlsxFile } = await import("write-excel-file/browser")
  await writeXlsxFile(buildCatalogTemplateSheets()).toFile(CATALOG_TEMPLATE_XLSX_NAME)
}

export function downloadCatalogTemplateCsv(): void {
  const blob = new Blob([buildCatalogTemplateCsv()], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = CATALOG_TEMPLATE_CSV_NAME
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  window.setTimeout(() => {
    URL.revokeObjectURL(url)
    link.remove()
  }, 100)
}
