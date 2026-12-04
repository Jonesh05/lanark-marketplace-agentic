"use client"

import { isValidElement, useEffect, useRef, useState } from "react"
import type { ChangeEvent, DragEvent, ReactNode } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import {
  CATALOG_IMPORT_MAX_ROWS,
  buildCatalogReview,
  catalogImportErrorMessage,
  catalogImportDiagnostic,
  catalogClientFailure,
  catalogPublishSentence,
  catalogReviewSentence,
  catalogSavedSentence,
  formatCopCents,
  parseCatalogFile,
  type CatalogCommitResult,
  type CatalogImportRow,
  type CatalogPreviewResult,
  type CatalogPreviewRow,
  type CatalogReview,
  type CatalogReviewRow,
} from "@/lib/catalog-import/client"
import {
  downloadCatalogTemplateCsv,
  downloadCatalogTemplateXlsx,
} from "@/lib/catalog-import/browser"

type Step = "idle" | "parsing" | "validating" | "preview" | "saving" | "success"
type SavedImport = Extract<CatalogCommitResult, { ok: true }> & { skipped: number }

interface PanelParts {
  Title: typeof DialogTitle
  Description: typeof DialogDescription
  Close: typeof DialogClose
}

const SHEET_PARTS: PanelParts = { Title: SheetTitle, Description: SheetDescription, Close: SheetClose }
const DIALOG_PARTS: PanelParts = { Title: DialogTitle, Description: DialogDescription, Close: DialogClose }

const MICRO = "font-mono text-[11px] text-muted-foreground"
const RULE = "border-t border-border/60"
// Keeps the actions clear of the home indicator on phones.
const FOOTER = "px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6"
const NO_MOTION =
  "motion-reduce:transition-none motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none"
const SURFACE = cn("flex flex-col gap-0 overflow-hidden p-0", NO_MOTION)
const FOCUS = "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
// The shared outline/ghost buttons turn accent-colored on hover; inside this
// dialog the accent is kept for the single confirm action.
const QUIET = "hover:bg-card hover:text-foreground dark:hover:bg-card"
const ACCEPT =
  ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"

const ICON_PATHS = {
  loading: "M20 12a8 8 0 1 1-8-8",
  download: "M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5",
  file: "M14 3H5v18h14V8l-5-5v5h5M8 12h8M8 16h8",
  upload: "M12 16V4m-4 4 4-4 4 4M4 16v5h16v-5",
  check: "m5 12 4 4L19 6",
  close: "m6 6 12 12M6 18 18 6",
  alert: "M12 8v5m0 3v.1M12 3 2 21h20L12 3Z",
} as const

function ImportIcon({ kind, className }: { kind: keyof typeof ICON_PATHS; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" className={cn("size-4 shrink-0", className)}>
      <path d={ICON_PATHS[kind]} />
    </svg>
  )
}

function SupportDetails({ code }: { code: string | null }) {
  if (!code) return null
  return (
    <details className="mt-2 text-xs text-muted-foreground">
      <summary className={cn("w-fit cursor-pointer rounded-sm", FOCUS)}>Código de ayuda</summary>
      <p className="mt-1">Comparte este código con soporte: <code>{code}</code></p>
    </details>
  )
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

function StepHeading({ number, title }: { number: number; title: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span aria-hidden="true" className="font-serif text-3xl leading-none text-muted-foreground">
        {number}
      </span>
      <h3 className="font-serif text-xl leading-tight text-foreground">
        <span className="sr-only">Paso {number}: </span>
        {title}
      </h3>
    </div>
  )
}

function Notice({ tone, children }: { tone: "error" | "warning"; children: ReactNode }) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={cn(
        "flex gap-2 font-sans text-sm",
        tone === "error" ? "text-destructive" : "text-amber-400",
      )}
    >
      <ImportIcon kind="alert" className="mt-0.5" />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

function ErrorRow({ row }: { row: CatalogReviewRow }) {
  return (
    <li className="py-3">
      <div className="flex items-baseline gap-3">
        <span className={cn(MICRO, "shrink-0")}>Fila {row.rowNumber}</span>
        <span className="min-w-0 truncate font-sans text-sm text-foreground">
          {row.name || "Sin nombre"}
        </span>
      </div>
      <ul className="mt-1 space-y-0.5 font-sans text-sm text-destructive">
        {row.messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </li>
  )
}

function ReadyRow({ row }: { row: CatalogReviewRow }) {
  return (
    <li className="py-3">
      <div className="flex items-baseline gap-3">
        <span className={cn(MICRO, "shrink-0")}>Fila {row.rowNumber}</span>
        <span className="min-w-0 flex-1 truncate font-sans text-sm text-foreground">{row.name}</span>
        {row.data !== null && (
          <span className="shrink-0 font-mono text-xs text-foreground">
            {formatCopCents(row.data.priceCents)}
          </span>
        )}
      </div>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
        <span className="break-all">{row.sku}</span>
        {row.skuGenerated && <span className="text-amber-400">SKU automático</span>}
        {row.data !== null && <span>{row.data.stock} und.</span>}
        <span>{row.published ? "Publicado" : "Borrador"}</span>
        <span className={row.status === "nuevo" ? "text-foreground" : undefined}>
          {row.status === "nuevo" ? "Nuevo" : "Se actualiza"}
        </span>
      </p>
      {row.warnings.map((warning) => (
        <p key={warning} className="mt-1 font-sans text-sm text-amber-400">
          {warning}
        </p>
      ))}
    </li>
  )
}

export interface ImportCatalogDialogProps {
  /** Replaces the default button that opens the dialog. */
  trigger?: ReactNode
}

/**
 * Bulk catalog import for shopkeepers: download the example file, drop the
 * filled file, review what will happen, confirm, see the result. Nothing is
 * written before the merchant confirms.
 */
async function postCatalogJson<T>(endpoint: string, rows: CatalogImportRow[]): Promise<T> {
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows }),
  })
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`HTTP ${res.status}`)
  }
}

export function ImportCatalogDialog({ trigger }: ImportCatalogDialogProps) {
  const router = useRouter()
  const isMobile = useIsMobile()
  const inputRef = useRef<HTMLInputElement>(null)
  // Bumped on every new file or reset so a slow answer for an old file is ignored.
  const runRef = useRef(0)

  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<Step>("idle")
  const [fileName, setFileName] = useState<string | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [fileDiagnostic, setFileDiagnostic] = useState<string | null>(null)
  const [review, setReview] = useState<CatalogReview | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveDiagnostic, setSaveDiagnostic] = useState<string | null>(null)
  const [saved, setSaved] = useState<SavedImport | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  const reading = step === "parsing" || step === "validating"
  const saving = step === "saving"

  // While the dialog is open, a file dropped next to the drop zone must not
  // make the browser leave the page to open it.
  useEffect(() => {
    if (!open) return
    const prevent = (event: globalThis.DragEvent) => event.preventDefault()
    window.addEventListener("dragover", prevent)
    window.addEventListener("drop", prevent)
    return () => {
      window.removeEventListener("dragover", prevent)
      window.removeEventListener("drop", prevent)
    }
  }, [open])

  function reset() {
    runRef.current += 1
    setStep("idle")
    setFileName(null)
    setFileError(null)
    setFileDiagnostic(null)
    setReview(null)
    setSaveError(null)
    setSaveDiagnostic(null)
    setSaved(null)
    setDragOver(false)
    setDownloadError(null)
  }

  function handleOpenChange(next: boolean) {
    if (!next && saving) return
    setOpen(next)
    if (!next) reset()
  }

  async function handleFile(file: File) {
    const run = ++runRef.current
    setFileError(null)
    setFileDiagnostic(null)
    setSaveError(null)
    setSaveDiagnostic(null)
    setReview(null)
    setSaved(null)
    setFileName(file.name)
    setStep("parsing")

    let phase: "file" | "preview" | "review" = "file"
    try {
      const parsed = await parseCatalogFile(file)
      if (run !== runRef.current) return
      if (!parsed.ok) {
        setFileError(parsed.message)
        setFileDiagnostic(catalogImportDiagnostic("invalid_file", "file"))
        setStep("idle")
        return
      }

      const valid: CatalogImportRow[] = []
      for (const row of parsed.rows) {
        if (row.data !== null) valid.push(row.data)
      }

      let serverRows: CatalogPreviewRow[] = []
      if (valid.length > 0) {
        phase = "preview"
        setStep("validating")
        const preview = await postCatalogJson<CatalogPreviewResult>(
          "/api/catalog-import/preview",
          valid,
        )
        if (run !== runRef.current) return
        if (!preview.ok) {
          setFileError(catalogImportErrorMessage(preview.error))
          setFileDiagnostic(preview.diagnostic ?? catalogImportDiagnostic(preview.error, "preview"))
          setStep("idle")
          return
        }
        serverRows = preview.rows
      }

      phase = "review"
      setReview(buildCatalogReview(parsed, serverRows))
      setStep("preview")
    } catch (error) {
      if (run !== runRef.current) return
      const failure = catalogClientFailure(phase, error)
      console.error("[import-catalog] preview failed", { diagnostic: failure.diagnostic })
      setFileError(catalogImportErrorMessage(failure.error))
      setFileDiagnostic(failure.diagnostic)
      setStep("idle")
    }
  }

  async function handleConfirm() {
    if (step !== "preview" || review === null || review.importable.length === 0) return
    setSaveError(null)
    setSaveDiagnostic(null)
    setStep("saving")
    try {
      const outcome = await postCatalogJson<CatalogCommitResult>(
        "/api/catalog-import/commit",
        review.importable,
      )
      if (!outcome.ok) {
        setSaveError(catalogImportErrorMessage(outcome.error))
        setSaveDiagnostic(outcome.diagnostic ?? catalogImportDiagnostic(outcome.error, "commit"))
        setStep("preview")
        return
      }
      setSaved({ ...outcome, skipped: review.totals.errores })
      setStep("success")
      router.refresh()
    } catch {
      // The request may have reached the server before the connection dropped.
      const diagnostic = catalogImportDiagnostic("write_unconfirmed", "commit")
      console.error("[import-catalog] save failed", { diagnostic })
      setSaveError(catalogImportErrorMessage("write_unconfirmed"))
      setSaveDiagnostic(diagnostic)
      setStep("preview")
    }
  }

  async function handleDownloadXlsx() {
    setDownloadError(null)
    setDownloading(true)
    try {
      await downloadCatalogTemplateXlsx()
    } catch {
      console.error("[import-catalog] xlsx download failed", { diagnostic: "CAT-TEMPLATE-XLSX" })
      setDownloadError("No pudimos crear el archivo de Excel. Inténtalo otra vez o descarga el .csv.")
    } finally {
      setDownloading(false)
    }
  }

  function handleDownloadCsv() {
    setDownloadError(null)
    try {
      downloadCatalogTemplateCsv()
    } catch {
      console.error("[import-catalog] csv download failed", { diagnostic: "CAT-TEMPLATE-CSV" })
      setDownloadError("No pudimos crear el archivo. Inténtalo otra vez.")
    }
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Clearing the value lets the merchant pick the same file again after fixing it.
    event.target.value = ""
    if (file) void handleFile(file)
  }

  function handleDragOver(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    if (!reading) setDragOver(true)
  }

  function handleDragLeave(event: DragEvent<HTMLButtonElement>) {
    const next = event.relatedTarget
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragOver(false)
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    setDragOver(false)
    if (reading) return
    const file = event.dataTransfer.files?.[0]
    if (file) {
      void handleFile(file)
    } else {
      setFileError("Eso no es un archivo. Arrastra un archivo de Excel (.xlsx) o un .csv.")
    }
  }

  const openFilePicker = () => inputRef.current?.click()

  const uploadSteps = (
    <>
      <section className="py-5">
        <StepHeading number={1} title="Descargar plantilla" />
        <p className="mt-2 font-sans text-sm text-muted-foreground">
          Un producto por fila, con precio fijo en pesos. Usa publicado para vender o borrador
          para guardar sin mostrarlo. Los nuevos sin estado quedan como borrador.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            type="button"
            variant="outline"
            onClick={handleDownloadXlsx}
            disabled={downloading}
            className={cn("h-10 gap-2", QUIET)}
          >
            {downloading ? (
              <ImportIcon kind="loading" className="animate-spin motion-reduce:animate-none" />
            ) : (
              <ImportIcon kind="download" />
            )}
            Descargar plantilla
          </Button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className={cn(
              "rounded-sm font-sans text-sm text-muted-foreground underline underline-offset-4 transition-colors duration-150 hover:text-foreground motion-reduce:transition-none",
              FOCUS,
            )}
          >
            Versión CSV
          </button>
        </div>
        {downloadError !== null && (
          <div className="mt-3">
            <Notice tone="error">{downloadError}</Notice>
          </div>
        )}
      </section>

      <section className={cn(RULE, "py-5")}>
        <StepHeading number={2} title="Subir archivo" />
        <button
          type="button"
          onClick={openFilePicker}
          onDragEnter={handleDragOver}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          disabled={reading}
          className={cn(
            "mt-3 flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-6 text-center transition-colors duration-150 motion-reduce:transition-none",
            "hover:border-foreground/40 disabled:cursor-progress",
            FOCUS,
            dragOver && "border-solid border-foreground bg-card",
          )}
        >
          {reading ? (
            <ImportIcon
              kind="loading"
              className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none"
            />
          ) : (
            <ImportIcon kind="file" className="size-6 text-muted-foreground" />
          )}
          <span className="font-sans text-sm text-foreground">
            {step === "parsing"
              ? "Leyendo el archivo…"
              : step === "validating"
                ? "Revisando tu catálogo…"
                : dragOver
                  ? "Suelta el archivo para revisarlo"
                  : "Elige un archivo o arrástralo aquí"}
          </span>
          <span className="font-sans text-xs text-muted-foreground">
            Excel o CSV · hasta {CATALOG_IMPORT_MAX_ROWS} productos · 2 MB
          </span>
        </button>
        <p role="status" className="sr-only">
          {step === "parsing" ? "Leyendo el archivo." : step === "validating" ? "Revisando los productos." : ""}
        </p>
        {fileError !== null && (
          <div className="mt-4">
            <Notice tone="error">{fileError}</Notice>
            <SupportDetails code={fileDiagnostic} />
            {fileName !== null && (
              <p className="mt-1 break-all pl-6 font-mono text-[11px] text-muted-foreground">{fileName}</p>
            )}
          </div>
        )}
        <p className="mt-4 font-sans text-sm text-muted-foreground">
          Nada se guarda hasta que revises y confirmes.
        </p>
      </section>
    </>
  )

  const totals = review?.totals
  const reviewStep =
    review !== null && totals !== undefined ? (
      <>
        <section className="py-6">
          <StepHeading number={3} title="Revisa antes de guardar" />
          <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {fileName !== null && (
              <span className="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{fileName}</span>
            )}
            <button
              type="button"
              onClick={openFilePicker}
              disabled={saving}
              className={cn(
                "rounded-sm font-sans text-sm text-muted-foreground underline underline-offset-4 transition-colors duration-150 hover:text-foreground disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none",
                FOCUS,
              )}
            >
              Cambiar archivo
            </button>
          </p>
          <p className="mt-3 font-sans text-base text-foreground">{catalogReviewSentence(totals)}</p>
          {totals.publicados + totals.borradores > 0 && (
            <p className="mt-1 font-sans text-sm text-muted-foreground">{catalogPublishSentence(totals)}</p>
          )}
          {totals.skuGenerados > 0 && (
            <div className="mt-3">
              <Notice tone="warning">
                {plural(
                  totals.skuGenerados,
                  "1 producto no traía SKU: le creamos uno con el nombre.",
                  `${totals.skuGenerados} productos no traían SKU: les creamos uno con el nombre.`,
                )}{" "}
                Si después le cambias el nombre en el archivo, se guarda como un producto distinto.
              </Notice>
            </div>
          )}
          {review.ignoredColumns.length > 0 && (
            <p className="mt-3 break-words font-sans text-sm text-muted-foreground">
              {plural(review.ignoredColumns.length, "No usamos esta columna: ", "No usamos estas columnas: ")}
              {review.ignoredColumns.join(", ")}.
            </p>
          )}
        </section>

        {review.errorRows.length > 0 && (
          <section className={cn(RULE, "py-5")}>
            <h4 className={cn(MICRO, "text-destructive")}>
              Con errores · {review.errorRows.length} · no se guardan
            </h4>
            <ul className="mt-1 divide-y divide-border/60">
              {review.errorRows.map((row) => (
                <ErrorRow key={row.rowNumber} row={row} />
              ))}
            </ul>
          </section>
        )}

        {review.readyRows.length > 0 && (
          <section className={cn(RULE, "py-5")}>
            <h4 className={MICRO}>Listos para guardar · {review.readyRows.length}</h4>
            <ul className="mt-1 divide-y divide-border/60">
              {review.readyRows.map((row) => (
                <ReadyRow key={row.rowNumber} row={row} />
              ))}
            </ul>
          </section>
        )}
      </>
    ) : null

  const successStep =
    saved !== null ? (
      <section className="py-6">
        <StepHeading number={5} title="Listo, quedó guardado" />
        <p className="mt-3 flex gap-2 font-sans text-base text-foreground">
          <ImportIcon kind="check" className="mt-1" />
          <span>{catalogSavedSentence(saved)}</span>
        </p>
        <p className="mt-1 font-sans text-sm text-muted-foreground">
          {catalogPublishSentence({
            total: saved.total,
            nuevos: saved.created,
            seActualizan: saved.updated,
            errores: 0,
            publicados: saved.published,
            borradores: saved.drafts,
            skuGenerados: 0,
          })}
        </p>
        <p className="mt-3 font-sans text-sm text-muted-foreground">
          {saved.drafts > 0
            ? "Para poner a la venta un borrador, publícalo desde tu lista de productos."
            : "Ya los puedes ver en tu lista de productos."}
        </p>
        {saved.skipped > 0 && (
          <p className="mt-3 font-sans text-sm text-muted-foreground">
            {plural(
              saved.skipped,
              "1 fila con errores no se guardó. Corrígela",
              `${saved.skipped} filas con errores no se guardaron. Corrígelas`,
            )}{" "}
            en tu archivo y súbelo otra vez: lo que ya guardaste no se repite.
          </p>
        )}
        {!saved.audit.ok && (
          <div className="mt-3">
            <Notice tone="warning">
              Los productos quedaron guardados, pero no pudimos anotar esta carga en tu historial de
              actividad.
            </Notice>
          </div>
        )}
      </section>
    ) : null

  const importable = review?.importable.length ?? 0
  const confirmFooter =
    review !== null && totals !== undefined ? (
      <footer className={cn(RULE, FOOTER)}>
        <StepHeading number={4} title="Confirma" />
        <p className="mt-1 font-sans text-sm text-muted-foreground">
          {importable === 0
            ? "No hay productos para guardar. Corrige el archivo y súbelo otra vez."
            : totals.errores > 0
              ? `Se ${plural(importable, "guarda 1 producto", `guardan ${importable} productos`)}. ${plural(totals.errores, "El que tiene errores no se guarda", `Los ${totals.errores} con errores no se guardan`)}.`
              : "Todavía no se ha guardado nada."}
        </p>
        {saveError !== null && (
          <div className="mt-2">
            <Notice tone="error">{saveError}</Notice>
            <SupportDetails code={saveDiagnostic} />
          </div>
        )}
        <div className="mt-3 flex sm:justify-end">
          {importable > 0 ? (
            <Button
              type="button"
              onClick={handleConfirm}
              disabled={saving}
              className="h-11 w-full gap-2 bg-accent text-accent-foreground hover:bg-accent/90 sm:h-10 sm:w-auto"
            >
              {saving && (
                <ImportIcon kind="loading" className="animate-spin motion-reduce:animate-none" />
              )}
              {saving ? "Guardando…" : `Guardar ${importable} ${plural(importable, "producto", "productos")}`}
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={openFilePicker} className={cn("h-11 w-full sm:h-10 sm:w-auto", QUIET)}>
              Subir otro archivo
            </Button>
          )}
        </div>
      </footer>
    ) : null

  const showReview = (step === "preview" || step === "saving") && review !== null
  const showSuccess = step === "success" && saved !== null

  const renderPanel = ({ Title, Description, Close }: PanelParts) => (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-border/60 px-5 pb-4 pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-6">
        <div className="min-w-0">
          <p className={MICRO}>Catálogo</p>
          <Title className="mt-1 font-serif text-2xl font-normal leading-tight text-foreground">
            Importar productos
          </Title>
          <Description className="mt-1 font-sans text-sm text-muted-foreground">
            Revisa tus productos antes de guardarlos.
          </Description>
        </div>
        <Close asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Cerrar"
            disabled={saving}
            className={cn("-mr-2 -mt-1 shrink-0 text-muted-foreground", QUIET)}
          >
            <ImportIcon kind="close" />
          </Button>
        </Close>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-5 sm:px-6">
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          onChange={handleInputChange}
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
        />
        {showSuccess ? successStep : showReview ? reviewStep : uploadSteps}
      </div>

      {showReview && confirmFooter}
      {showSuccess && (
        <footer className={cn(RULE, FOOTER, "flex gap-2 sm:justify-end")}>
          <Button type="button" variant="ghost" onClick={reset} className={cn("h-11 sm:h-10", QUIET)}>
            Subir otro archivo
          </Button>
          <Close asChild>
            <Button type="button" variant="outline" className={cn("h-11 min-w-0 flex-1 sm:h-10 sm:flex-none", QUIET)}>
              Cerrar
            </Button>
          </Close>
        </footer>
      )}
    </>
  )

  const triggerNode = isValidElement(trigger) ? (
    trigger
  ) : (
    <Button type="button" variant="outline" className="h-10 gap-2">
      <ImportIcon kind="upload" />
      {trigger ?? "Importar desde Excel"}
    </Button>
  )

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetTrigger asChild>{triggerNode}</SheetTrigger>
        <SheetContent
          side="bottom"
          className={cn(
            SURFACE,
            // Full height; the sheet's own close button is replaced by the one in the header.
            "h-dvh border-t-0 data-[state=closed]:duration-200 data-[state=open]:duration-200 [&>button.absolute]:hidden",
          )}
        >
          {renderPanel(SHEET_PARTS)}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{triggerNode}</DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className={cn(SURFACE, "max-h-[min(46rem,calc(100dvh-4rem))] sm:max-w-2xl")}
      >
        {renderPanel(DIALOG_PARTS)}
      </DialogContent>
    </Dialog>
  )
}
