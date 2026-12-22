"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Loader2,
  XCircle,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { COLOMBIAN_PSE_BANKS } from "@/domain/ports/pse-ramp.port"

const SANDBOX_COMPLETE_MESSAGE_TYPE = "lanark:pse-sandbox-complete"
const AUTO_CLOSE_DELAY_MS = 1600

interface SandboxPreviewPayload {
  bankName: string
  bankCode: string | null
  orderRef: string
  orderId: string | null
  copAmount: number | null
  returnUrl: string | null
  expired: boolean
}

interface SandboxCompleteResponse {
  ok?: boolean
  idempotent?: boolean
  outcome?: "approved" | "failed"
  orderId?: string
  orderRef?: string
  returnUrl?: string
  error?: string
  message?: string
}

interface PseMetaCheckResponse {
  ok?: boolean
  sandboxAvailable?: boolean
}

type SandboxViewState =
  | { kind: "ready" }
  | { kind: "unavailable"; reason: string }
  | {
      kind: "completed"
      outcome: "approved" | "failed"
      idempotent: boolean
      orderRef: string
      returnPath: string
    }

function decodeBase64UrlUtf8(segment: string): string | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) return null
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/")
    const padLength = (4 - (base64.length % 4)) % 4
    const padded = base64 + "=".repeat(padLength)
    const binary = window.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

function readStringField(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === "string" && val.trim()) {
      return val.trim()
    }
  }
  return null
}

function readNumberField(
  record: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === "number" && Number.isFinite(val)) {
      return val
    }
    if (typeof val === "string" && val.trim()) {
      const parsed = Number(val.trim())
      if (Number.isFinite(parsed)) {
        return parsed
      }
    }
  }
  return null
}

function parseTokenPreview(rawToken: string): SandboxPreviewPayload | null {
  const trimmed = rawToken.trim()
  if (!trimmed) return null

  const parts = trimmed.split(".")
  if (parts.length !== 2 && parts.length !== 3) return null
  if (parts.some((segment) => segment.length === 0)) return null

  const payloadSegment = parts.length === 2 ? parts[0] : parts[1]
  const decoded = decodeBase64UrlUtf8(payloadSegment)
  if (!decoded) return null

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(decoded)
  } catch {
    return null
  }

  if (
    typeof parsedJson !== "object" ||
    parsedJson === null ||
    Array.isArray(parsedJson)
  ) {
    return null
  }

  const record = parsedJson as Record<string, unknown>
  const orderId = readStringField(record, ["orderId", "order_id"])
  const orderRef =
    readStringField(record, [
      "orderRef",
      "order_ref",
      "purchaseRef",
      "purchase_ref",
    ]) ?? (orderId ? orderId.slice(0, 8).toUpperCase() : null)

  const bankCode = readStringField(record, ["bankCode", "bank_code"])
  const bankFromCatalog = bankCode
    ? COLOMBIAN_PSE_BANKS.find((b) => b.code === bankCode)?.name ?? null
    : null
  const bankName =
    readStringField(record, ["bankName", "bank_name"]) ??
    bankFromCatalog ??
    "Banco PSE"

  const copAmount = readNumberField(record, [
    "copAmount",
    "cop_amount",
    "amountCop",
    "amount",
  ])
  const returnUrl = readStringField(record, ["returnUrl", "return_url"])

  const rawExp = readNumberField(record, ["expiresAt", "expires_at", "exp"])
  let expired = false
  if (rawExp !== null) {
    const expMs = rawExp < 1_000_000_000_000 ? rawExp * 1000 : rawExp
    expired = Date.now() >= expMs
  }

  if (!orderRef && !orderId && copAmount === null) {
    return null
  }

  return {
    bankName,
    bankCode,
    orderRef: orderRef ?? "—",
    orderId,
    copAmount,
    returnUrl,
    expired,
  }
}

function sanitizeSafeReturnPath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "/dashboard"
  const trimmed = raw.trim()

  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/\\") &&
    !/[\x00-\x1f\x7f\\]/.test(trimmed)
  ) {
    try {
      const origin =
        typeof window !== "undefined"
          ? window.location.origin
          : "https://lanark.internal"
      const parsed = new URL(trimmed, origin)
      if (parsed.origin === origin) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}`
      }
    } catch {
      return "/dashboard"
    }
  }

  if (typeof window !== "undefined") {
    try {
      const parsed = new URL(trimmed)
      const isHttpOrHttps =
        parsed.protocol === "https:" || parsed.protocol === "http:"
      if (isHttpOrHttps && parsed.origin === window.location.origin) {
        return `${parsed.pathname}${parsed.search}${parsed.hash}`
      }
    } catch {
      return "/dashboard"
    }
  }

  return "/dashboard"
}

function formatCopAmount(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return "—"
  }
  const rounded = Math.round(amount)
  return `$ ${rounded.toLocaleString("es-CO", { maximumFractionDigits: 0 })} COP`
}

function parseJsonSafely<T>(rawText: string): T | null {
  if (!rawText) return null
  try {
    return JSON.parse(rawText) as T
  } catch {
    return null
  }
}

function PseSandboxContent() {
  const searchParams = useSearchParams()
  const rawToken = searchParams.get("token")?.trim() ?? ""

  const [preview, setPreview] = React.useState<SandboxPreviewPayload | null>(
    null,
  )
  const [initialized, setInitialized] = React.useState(false)
  const [viewState, setViewState] = React.useState<SandboxViewState>({
    kind: "ready",
  })
  const [submittingOutcome, setSubmittingOutcome] = React.useState<
    "approved" | "failed" | null
  >(null)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)
  const [hasOpener, setHasOpener] = React.useState(false)

  React.useEffect(() => {
    setHasOpener(Boolean(window.opener && !window.opener.closed))

    if (!rawToken) {
      setPreview(null)
      setViewState({
        kind: "unavailable",
        reason: "Falta el token de la sesión de pruebas PSE.",
      })
      setInitialized(true)
      return
    }

    const decoded = parseTokenPreview(rawToken)
    if (!decoded) {
      setPreview(null)
      setViewState({
        kind: "unavailable",
        reason: "El enlace de la sesión de pruebas PSE no es válido.",
      })
      setInitialized(true)
      return
    }

    if (decoded.expired) {
      setPreview(decoded)
      setViewState({
        kind: "unavailable",
        reason:
          "Esta sesión de pruebas PSE expiró. Inicia una nueva desde tu panel de compras.",
      })
      setInitialized(true)
      return
    }

    setPreview(decoded)
    setViewState({ kind: "ready" })
    setInitialized(true)
  }, [rawToken])

  React.useEffect(() => {
    if (!initialized || viewState.kind !== "ready") return
    let active = true
    ;(async () => {
      try {
        const res = await fetch("/api/payments/pse", { cache: "no-store" })
        const rawText = await res.text()
        const json = parseJsonSafely<PseMetaCheckResponse>(rawText)
        if (!active) return
        if (res.ok && json?.ok && json.sandboxAvailable === false) {
          setViewState({
            kind: "unavailable",
            reason:
              "El simulador PSE (Sandbox) está deshabilitado en este entorno.",
          })
        }
      } catch (err) {
        console.warn(
          "[PseSandboxPage] sandbox availability check skipped:",
          err instanceof Error ? err.message : String(err),
        )
      }
    })()

    return () => {
      active = false
    }
  }, [initialized, viewState.kind])

  React.useEffect(() => {
    if (
      viewState.kind !== "completed" ||
      viewState.outcome !== "approved" ||
      !hasOpener
    ) {
      return
    }

    const timer = window.setTimeout(() => {
      try {
        if (window.opener && !window.opener.closed) {
          window.close()
        }
      } catch (err) {
        console.warn(
          "[PseSandboxPage] popup auto-close skipped:",
          err instanceof Error ? err.message : String(err),
        )
      }
    }, AUTO_CLOSE_DELAY_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [viewState, hasOpener])

  async function handleComplete(outcome: "approved" | "failed") {
    if (!rawToken || submittingOutcome) return
    setErrorMsg(null)
    setSubmittingOutcome(outcome)

    try {
      const res = await fetch("/api/payments/pse/sandbox-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: rawToken,
          outcome,
        }),
      })

      const rawText = await res.text()
      const json = parseJsonSafely<SandboxCompleteResponse>(rawText)

      if (
        res.status === 404 ||
        res.status === 401 ||
        res.status === 403 ||
        json?.error === "sandbox_disabled" ||
        json?.error === "invalid_sandbox_token" ||
        json?.error === "invalid_token" ||
        json?.error === "sandbox_user_mismatch"
      ) {
        setViewState({
          kind: "unavailable",
          reason:
            json?.message ??
            (res.status === 404
              ? "El simulador PSE (Sandbox) no está activo en este entorno."
              : "La sesión de pruebas no es válida, expiró o requiere iniciar sesión."),
        })
        return
      }

      if (!res.ok || !json?.ok) {
        setErrorMsg(
          json?.message ??
            "No pudimos procesar la simulación PSE. Intenta nuevamente.",
        )
        return
      }

      const resolvedOrderId = json.orderId ?? preview?.orderId ?? undefined
      const resolvedOrderRef = json.orderRef ?? preview?.orderRef ?? "—"
      const safeReturnPath = sanitizeSafeReturnPath(
        json.returnUrl ?? preview?.returnUrl,
      )

      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(
            {
              type: SANDBOX_COMPLETE_MESSAGE_TYPE,
              outcome,
              orderId: resolvedOrderId,
              orderRef: resolvedOrderRef,
            },
            window.location.origin,
          )
        }
      } catch (err) {
        console.warn(
          "[PseSandboxPage] opener postMessage skipped:",
          err instanceof Error ? err.message : String(err),
        )
      }

      setViewState({
        kind: "completed",
        outcome,
        idempotent: Boolean(json.idempotent),
        orderRef: resolvedOrderRef,
        returnPath: safeReturnPath,
      })
    } catch (err) {
      console.error(
        "[PseSandboxPage] sandbox complete error:",
        err instanceof Error ? err.message : String(err),
      )
      setErrorMsg(
        "Error de conexión al completar la simulación PSE. Intenta nuevamente.",
      )
    } finally {
      setSubmittingOutcome(null)
    }
  }

  if (!initialized) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Cargando sesión de pruebas PSE…</span>
      </div>
    )
  }

  if (viewState.kind === "unavailable") {
    return (
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6">
        <div className="mb-4 inline-flex items-center rounded-md border border-border bg-muted/40 px-2.5 py-1 font-mono text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          SANDBOX PSE · MODO PRUEBAS
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              Sesión de pruebas no disponible
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {viewState.reason}
          </p>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <Button asChild size="default" className="h-10">
            <Link href="/dashboard">
              <ArrowLeft className="h-4 w-4" />
              <span>Volver a mis compras</span>
            </Link>
          </Button>
          {hasOpener && (
            <Button
              type="button"
              size="default"
              variant="outline"
              className="h-10"
              onClick={() => window.close()}
            >
              Cerrar ventana
            </Button>
          )}
        </div>
      </div>
    )
  }

  if (viewState.kind === "completed") {
    const isApproved = viewState.outcome === "approved"
    return (
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6">
        <div className="mb-4 inline-flex items-center rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 font-mono text-[11px] font-medium tracking-wider text-amber-300 uppercase">
          SANDBOX PSE · MODO PRUEBAS
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            {isApproved ? (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="h-5 w-5 shrink-0 text-destructive" />
            )}
            <h1 className="text-lg font-semibold tracking-tight text-foreground">
              {isApproved
                ? "Pago aprobado (Sandbox)"
                : "Pago rechazado (Sandbox)"}
            </h1>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {isApproved
              ? viewState.idempotent
                ? "Este pago de prueba ya estaba confirmado. Puedes volver a tu panel de compras."
                : "Confirmación de prueba registrada. Tu pedido se actualizó en LANARK."
              : "Se simuló el rechazo en el banco. El pedido permanece pendiente para reintentar."}
          </p>
        </div>

        <dl className="mt-5 divide-y divide-border rounded-lg border border-border bg-background/60 px-4 text-sm">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-xs text-muted-foreground">Referencia</dt>
            <dd className="font-mono text-xs font-medium text-foreground tabular-nums">
              {viewState.orderRef}
            </dd>
          </div>
          {preview && (
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-xs text-muted-foreground">Total</dt>
              <dd className="text-sm font-semibold text-foreground tabular-nums">
                {formatCopAmount(preview.copAmount)}
              </dd>
            </div>
          )}
        </dl>

        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <Button asChild size="default" className="h-10">
            <Link href={viewState.returnPath}>
              <span>Volver a mis compras</span>
            </Link>
          </Button>
          {hasOpener && (
            <Button
              type="button"
              size="default"
              variant="outline"
              className="h-10"
              onClick={() => window.close()}
            >
              Cerrar ventana
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="w-full max-w-md rounded-xl border border-border bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 font-mono text-[11px] font-medium tracking-wider text-amber-300 uppercase">
          SANDBOX PSE · MODO PRUEBAS
        </div>
        <span className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
          LANARK
        </span>
      </div>

      <div className="mt-4 flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-muted-foreground" />
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            Autorización bancaria PSE
          </h1>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Simulador local de pruebas. No realiza débitos bancarios reales ni se
          conecta a ACH Colombia.
        </p>
      </div>

      <dl className="mt-5 divide-y divide-border rounded-lg border border-border bg-background/60 px-4 text-sm">
        <div className="flex items-center justify-between gap-3 py-3">
          <dt className="text-xs text-muted-foreground">Banco</dt>
          <dd className="text-right text-sm font-medium text-foreground">
            {preview?.bankName ?? "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-3">
          <dt className="text-xs text-muted-foreground">Comercio</dt>
          <dd className="text-right text-sm font-medium text-foreground">
            LANARK
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-3">
          <dt className="text-xs text-muted-foreground">Referencia</dt>
          <dd className="text-right font-mono text-xs font-medium text-foreground tabular-nums">
            {preview?.orderRef ?? "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-3">
          <dt className="text-xs text-muted-foreground">Total</dt>
          <dd className="text-right text-base font-semibold text-foreground tabular-nums">
            {formatCopAmount(preview?.copAmount ?? null)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 py-3">
          <dt className="text-xs text-muted-foreground">Tarifa protocolo</dt>
          <dd className="text-right font-mono text-xs text-muted-foreground tabular-nums">
            1% tarifa de plataforma
          </dd>
        </div>
      </dl>

      {errorMsg && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="mt-6 flex flex-col gap-2.5">
        <Button
          type="button"
          size="default"
          disabled={submittingOutcome !== null}
          className="h-10 w-full"
          onClick={() => handleComplete("approved")}
        >
          {submittingOutcome === "approved" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Aprobando pago de prueba…</span>
            </>
          ) : (
            <span>Aprobar pago de prueba</span>
          )}
        </Button>

        <Button
          type="button"
          size="default"
          variant="outline"
          disabled={submittingOutcome !== null}
          className="h-10 w-full"
          onClick={() => handleComplete("failed")}
        >
          {submittingOutcome === "failed" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Rechazando pago…</span>
            </>
          ) : (
            <span>Rechazar pago</span>
          )}
        </Button>
      </div>

      <div className="mt-4 border-t border-border pt-3 text-center">
        <Link
          href={sanitizeSafeReturnPath(preview?.returnUrl)}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Volver a mis compras</span>
        </Link>
      </div>
    </div>
  )
}

export default function PseSandboxPage() {
  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-4 py-10">
      <React.Suspense
        fallback={
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Cargando simulador PSE…</span>
          </div>
        }
      >
        <PseSandboxContent />
      </React.Suspense>
    </main>
  )
}
