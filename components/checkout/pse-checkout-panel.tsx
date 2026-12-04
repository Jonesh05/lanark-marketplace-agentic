"use client"

import * as React from "react"
import { toast } from "sonner"
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { HumanGate } from "@/components/auth/human-gate"
import {
  COLOMBIAN_PSE_BANKS,
  type ColombianPseBank,
} from "@/domain/ports/pse-ramp.port"
import { calculatePseGatewayFee } from "@/domain/value-objects/pse-fee"
import type { HumanVerificationStatus } from "@/domain/ports/human-verification.port"

type DirectPseProviderId = "epayco_davivienda" | "koywe" | "blindpay"

const PRIMARY_PSE_PROVIDER: DirectPseProviderId = "epayco_davivienda"
const DIRECT_PSE_PROVIDER_IDS: ReadonlySet<string> =
  new Set<DirectPseProviderId>(["epayco_davivienda", "koywe", "blindpay"])

const POPUP_WINDOW_NAME = "lanark_pse_checkout"
const SANDBOX_COMPLETE_MESSAGE_TYPE = "lanark:pse-sandbox-complete"
const SANDBOX_PATHNAME = "/payments/pse-sandbox"
const DOC_NUMBER_REGEX = /^[A-Za-z0-9-]{6,16}$/
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const POPUP_LOADING_HTML = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Conectando con tu banco — LANARK</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0d0e12;
      color: #f4f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
      text-align: center;
    }
    .card {
      max-width: 360px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .spinner {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 2.5px solid rgba(255,255,255,0.16);
      border-top-color: #f4f4f6;
      animation: spin 0.8s linear infinite;
    }
    h1 { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
    p { font-size: 13px; color: #9ca3af; line-height: 1.5; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="card">
    <div class="spinner" aria-hidden="true"></div>
    <h1>Conectando con tu banco…</h1>
    <p>No cierres esta ventana. Te redirigiremos al portal de pago PSE en un momento.</p>
  </div>
</body>
</html>`

interface DirectPseProviderMeta {
  id: DirectPseProviderId
  label: string
  description: string
  configured: boolean
  requiresApiCredentials?: boolean
}

interface RawProviderItem {
  id?: unknown
  label?: unknown
  description?: unknown
  configured?: unknown
  requiresApiCredentials?: unknown
}

interface PseMetaResponse {
  ok?: boolean
  banks?: ColombianPseBank[]
  directProviders?: RawProviderItem[]
  directPseConfigured?: boolean
  primaryProvider?: string
  sandboxAvailable?: boolean
}

interface PsePostResponse {
  ok?: boolean
  mode?: "provider_checkout" | "sandbox_checkout"
  sandbox?: boolean
  error?: string
  message?: string
  checkoutUrl?: string
  copAmount?: number
  formattedCop?: string
  externalRef?: string
  orderRef?: string
  orderStatus?: string
}

interface SandboxCompleteMessage {
  type: typeof SANDBOX_COMPLETE_MESSAGE_TYPE
  outcome: "approved" | "failed"
  orderId?: string
  orderRef?: string
}

export interface PseCheckoutPanelProps {
  orderId: string
  orderRef?: string | null
  amountLabel?: string
  copAmountLabel?: string
  netOrderCop?: number
  walletAddress?: string | null
  defaultEmail?: string | null
  open?: boolean
  onOpenChange?: (open: boolean) => void
  asDialog?: boolean
  onOrderUpdated?: () => void
}

function parseCopAmountFromLabel(label?: string | null): number | null {
  if (!label) return null
  const digits = label.replace(/[^\d]/g, "")
  if (!digits) return null
  const parsed = Number.parseInt(digits, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function formatCopAmount(amount: number): string {
  return `$${Math.round(amount).toLocaleString("es-CO")} COP`
}

function isDirectPseProviderId(value: unknown): value is DirectPseProviderId {
  return typeof value === "string" && DIRECT_PSE_PROVIDER_IDS.has(value)
}

function parseDirectProviders(
  rawList: RawProviderItem[] | undefined,
): DirectPseProviderMeta[] {
  if (!Array.isArray(rawList)) return []
  const result: DirectPseProviderMeta[] = []
  for (const item of rawList) {
    if (
      item &&
      isDirectPseProviderId(item.id) &&
      typeof item.label === "string" &&
      typeof item.description === "string" &&
      item.configured === true
    ) {
      result.push({
        id: item.id,
        label: item.label,
        description: item.description,
        configured: true,
        requiresApiCredentials:
          typeof item.requiresApiCredentials === "boolean"
            ? item.requiresApiCredentials
            : true,
      })
    }
  }
  return result
}

function isSafeLiveHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === "https:"
  } catch {
    return false
  }
}

function resolveSameOriginSandboxUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null
  if (typeof window === "undefined") return null
  try {
    const parsed = new URL(raw, window.location.origin)
    const isHttpOrHttps =
      parsed.protocol === "https:" || parsed.protocol === "http:"
    if (
      isHttpOrHttps &&
      parsed.origin === window.location.origin &&
      parsed.pathname === SANDBOX_PATHNAME
    ) {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

function parseSandboxCompleteMessage(
  raw: unknown,
): SandboxCompleteMessage | null {
  if (typeof raw !== "object" || raw === null) return null
  const record = raw as Record<string, unknown>
  if (record.type !== SANDBOX_COMPLETE_MESSAGE_TYPE) return null
  if (record.outcome !== "approved" && record.outcome !== "failed") return null
  return {
    type: SANDBOX_COMPLETE_MESSAGE_TYPE,
    outcome: record.outcome,
    orderId: typeof record.orderId === "string" ? record.orderId : undefined,
    orderRef: typeof record.orderRef === "string" ? record.orderRef : undefined,
  }
}

function parseJsonSafely<T>(rawText: string): T | null {
  if (!rawText) return null
  try {
    return JSON.parse(rawText) as T
  } catch {
    return null
  }
}

function closePopupSafely(win: Window | null): void {
  if (!win) return
  try {
    if (!win.closed) {
      win.close()
    }
  } catch (err) {
    console.warn(
      "[PseCheckoutPanel] popup close skipped:",
      err instanceof Error ? err.message : String(err),
    )
  }
}

export function PseCheckoutPanel({
  orderId,
  orderRef,
  amountLabel,
  copAmountLabel,
  netOrderCop,
  walletAddress,
  defaultEmail = "",
  open,
  onOpenChange,
  asDialog = false,
  onOrderUpdated,
}: PseCheckoutPanelProps) {
  const idPrefix = React.useId()
  const bankFieldId = `${idPrefix}-bank`
  const emailFieldId = `${idPrefix}-email`
  const docTypeFieldId = `${idPrefix}-doc-type`
  const docNumberFieldId = `${idPrefix}-doc-number`

  const [banks, setBanks] = React.useState<ColombianPseBank[]>([])
  const [directProviders, setDirectProviders] = React.useState<
    DirectPseProviderMeta[]
  >([])
  const [directPseConfigured, setDirectPseConfigured] = React.useState(false)
  const [sandboxAvailable, setSandboxAvailable] = React.useState(false)
  const [metaError, setMetaError] = React.useState<string | null>(null)
  const [metaReloadKey, setMetaReloadKey] = React.useState(0)

  const [provider, setProvider] =
    React.useState<DirectPseProviderId>(PRIMARY_PSE_PROVIDER)
  const [bankCode, setBankCode] = React.useState(
    COLOMBIAN_PSE_BANKS[0]?.code ?? "1001",
  )
  const [docType, setDocType] = React.useState<
    "CC" | "CE" | "PPT" | "PASAPORTE"
  >("CC")
  const [docNumber, setDocNumber] = React.useState("")
  const [email, setEmail] = React.useState(defaultEmail ?? "")
  const [humanOk, setHumanOk] = React.useState(false)
  const [humanHint, setHumanHint] = React.useState(false)
  const [loadingMeta, setLoadingMeta] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [checkoutUrl, setCheckoutUrl] = React.useState<string | null>(null)
  const [checkoutIsSandbox, setCheckoutIsSandbox] = React.useState(false)
  const [popupBlocked, setPopupBlocked] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)

  const isVisible = !asDialog || Boolean(open)
  const isSandboxMode = !directPseConfigured && sandboxAvailable
  const resolvedNetOrderCop =
    typeof netOrderCop === "number" && Number.isFinite(netOrderCop) && netOrderCop > 0
      ? Math.round(netOrderCop)
      : parseCopAmountFromLabel(copAmountLabel)
  const feeBreakdown =
    resolvedNetOrderCop !== null
      ? calculatePseGatewayFee(resolvedNetOrderCop)
      : null

  React.useEffect(() => {
    setCheckoutUrl(null)
    setCheckoutIsSandbox(false)
    setPopupBlocked(false)
    setErrorMsg(null)
    setHumanHint(false)
  }, [orderId, open])

  React.useEffect(() => {
    if (defaultEmail && !email) {
      setEmail(defaultEmail)
    }
  }, [defaultEmail, email])

  React.useEffect(() => {
    if (!isVisible) return
    let active = true
    setLoadingMeta(true)
    setMetaError(null)
    ;(async () => {
      try {
        const res = await fetch("/api/payments/pse", { cache: "no-store" })
        const rawText = await res.text()
        const json = parseJsonSafely<PseMetaResponse>(rawText)
        if (!active) return

        if (res.ok && json?.ok) {
          const nextBanks =
            Array.isArray(json.banks) && json.banks.length > 0
              ? json.banks
              : [...COLOMBIAN_PSE_BANKS]
          setBanks(nextBanks)
          setBankCode((prev) =>
            nextBanks.some((b) => b.code === prev) ? prev : nextBanks[0].code,
          )

          const configuredDirect = parseDirectProviders(json.directProviders)
          const hasDirect =
            typeof json.directPseConfigured === "boolean"
              ? json.directPseConfigured
              : configuredDirect.length > 0
          const hasSandbox = Boolean(json.sandboxAvailable)

          setDirectProviders(configuredDirect)
          setDirectPseConfigured(hasDirect)
          setSandboxAvailable(hasSandbox)

          const primary = isDirectPseProviderId(json.primaryProvider)
            ? json.primaryProvider
            : PRIMARY_PSE_PROVIDER

          if (configuredDirect.length > 0) {
            const preferred =
              configuredDirect.find((p) => p.id === primary) ??
              configuredDirect[0]
            setProvider(preferred.id)
          } else {
            setProvider(primary)
          }
        } else {
          setDirectProviders([])
          setDirectPseConfigured(false)
          setSandboxAvailable(false)
          setMetaError(
            "No pudimos verificar la disponibilidad de la pasarela PSE. Intenta nuevamente.",
          )
        }
      } catch (err) {
        if (!active) return
        console.warn(
          "[PseCheckoutPanel] metadata load failed:",
          err instanceof Error ? err.message : String(err),
        )
        setDirectProviders([])
        setDirectPseConfigured(false)
        setSandboxAvailable(false)
        setMetaError(
          "No pudimos conectar con el servicio de pagos PSE. Intenta nuevamente.",
        )
      } finally {
        if (active) setLoadingMeta(false)
      }
    })()

    return () => {
      active = false
    }
  }, [isVisible, metaReloadKey])

  React.useEffect(() => {
    if (!isVisible) return

    function handleSandboxMessage(event: MessageEvent): void {
      if (event.origin !== window.location.origin) return
      const parsed = parseSandboxCompleteMessage(event.data)
      if (!parsed) return
      if (parsed.orderId && parsed.orderId !== orderId) return

      setCheckoutUrl(null)
      setCheckoutIsSandbox(false)
      setPopupBlocked(false)
      onOrderUpdated?.()

      if (parsed.outcome === "approved") {
        setErrorMsg(null)
        const refLabel = parsed.orderRef ?? orderRef
        toast.success(
          refLabel
            ? `Pago PSE aprobado (Sandbox) · Pedido ${refLabel}`
            : "Pago PSE aprobado (Sandbox). Pedido actualizado.",
        )
        onOpenChange?.(false)
        return
      }

      const rejectedMsg =
        "El pago de prueba PSE fue rechazado. Puedes intentarlo nuevamente."
      setErrorMsg(rejectedMsg)
      toast.error("Pago PSE rechazado (Sandbox).")
    }

    window.addEventListener("message", handleSandboxMessage)
    return () => {
      window.removeEventListener("message", handleSandboxMessage)
    }
  }, [isVisible, orderId, orderRef, onOrderUpdated, onOpenChange])

  const handleHumanVerified = React.useCallback(
    (st: HumanVerificationStatus) => {
      if (st.humanChecked) {
        setHumanOk(true)
        setHumanHint(false)
        setErrorMsg(null)
      }
    },
    [],
  )

  const displayAmount = copAmountLabel?.trim() || amountLabel?.trim() || null

  async function handleStartPse(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setErrorMsg(null)
    setPopupBlocked(false)

    if (!directPseConfigured && !sandboxAvailable) {
      return
    }

    if (!humanOk) {
      setHumanHint(true)
      toast.error(
        "Completa primero la verificación de seguridad para continuar.",
      )
      return
    }

    const selectedBank = banks.find((b) => b.code === bankCode)
    if (!selectedBank) {
      const msg = "Selecciona tu banco para continuar."
      setErrorMsg(msg)
      toast.error(msg)
      return
    }

    const trimmedEmail = email.trim()
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      const msg = "Ingresa un correo electrónico válido."
      setErrorMsg(msg)
      toast.error(msg)
      return
    }

    const trimmedDoc = docNumber.trim()
    if (!DOC_NUMBER_REGEX.test(trimmedDoc)) {
      const msg =
        "Ingresa un número de documento válido (6 a 16 caracteres, sin espacios)."
      setErrorMsg(msg)
      toast.error(msg)
      return
    }

    // Pre-open synchronously inside the user gesture so browsers do not block
    // the payment window once the async API request resolves.
    let popup: Window | null = null
    try {
      popup = window.open("", POPUP_WINDOW_NAME)
    } catch {
      popup = null
    }

    if (popup && !popup.closed) {
      try {
        popup.document.open()
        popup.document.write(POPUP_LOADING_HTML)
        popup.document.close()
      } catch (err) {
        console.warn(
          "[PseCheckoutPanel] popup loading screen skipped:",
          err instanceof Error ? err.message : String(err),
        )
      }
    }

    setSubmitting(true)
    setCheckoutUrl(null)
    setCheckoutIsSandbox(false)

    try {
      const res = await fetch("/api/payments/pse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          provider,
          bankCode: selectedBank.code,
          bankName: selectedBank.name,
          payerEmail: trimmedEmail,
          payerDocumentType: docType,
          payerDocumentNumber: trimmedDoc,
          walletAddress: walletAddress ?? null,
        }),
      })

      const rawText = await res.text()
      const json = parseJsonSafely<PsePostResponse>(rawText)

      if (!json) {
        closePopupSafely(popup)
        const msg =
          "El servidor de pagos no respondió correctamente. Intenta de nuevo en unos segundos."
        setErrorMsg(msg)
        toast.error(msg)
        return
      }

      if (!res.ok || !json.ok) {
        closePopupSafely(popup)

        if (json.error === "human_verification_required") {
          setHumanOk(false)
          setHumanHint(true)
        }

        const msg =
          json.message ??
          "No pudimos iniciar el pago bancario PSE. Verifica tus datos e intenta de nuevo."
        setErrorMsg(msg)
        toast.error(msg)
        return
      }

      const responseIsSandbox =
        json.mode === "sandbox_checkout" || json.sandbox === true
      let validatedTargetUrl: string | null = null

      if (responseIsSandbox) {
        validatedTargetUrl = resolveSameOriginSandboxUrl(json.checkoutUrl)
      } else if (isSafeLiveHttpsUrl(json.checkoutUrl)) {
        validatedTargetUrl = json.checkoutUrl
      }

      if (!validatedTargetUrl) {
        closePopupSafely(popup)
        const msg =
          "Recibimos un enlace de pago bancario inválido. Intenta nuevamente en unos segundos."
        setErrorMsg(msg)
        toast.error(msg)
        return
      }

      setCheckoutUrl(validatedTargetUrl)
      setCheckoutIsSandbox(responseIsSandbox)
      onOrderUpdated?.()

      let redirectedInPopup = false
      if (popup && !popup.closed) {
        try {
          // Sever opener only for external bank portals; keep opener for the
          // same-origin sandbox so postMessage can close and refresh this modal.
          if (!responseIsSandbox) {
            try {
              popup.opener = null
            } catch (err) {
              console.warn(
                "[PseCheckoutPanel] popup opener clear skipped:",
                err instanceof Error ? err.message : String(err),
              )
            }
          }
          popup.location.replace(validatedTargetUrl)
          popup.focus()
          redirectedInPopup = true
        } catch {
          redirectedInPopup = false
        }
      }

      if (!redirectedInPopup) {
        closePopupSafely(popup)
        setPopupBlocked(true)
        toast.info(
          "Tu navegador bloqueó la ventana emergente. Usa el botón para abrir el portal del banco.",
        )
      } else {
        toast.success(
          responseIsSandbox
            ? "Abriendo simulador PSE (Sandbox)…"
            : "Abriendo portal de tu banco…",
        )
      }
    } catch (err) {
      closePopupSafely(popup)
      console.error(
        "[PseCheckoutPanel] start payment error:",
        err instanceof Error ? err.message : String(err),
      )
      const msg =
        "Ocurrió un error de conexión al iniciar el pago bancario. Intenta de nuevo."
      setErrorMsg(msg)
      toast.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  function handleOpenSandboxPopup(): void {
    if (!checkoutUrl) return
    const safeUrl = resolveSameOriginSandboxUrl(checkoutUrl)
    if (!safeUrl) return
    const reopened = window.open(safeUrl, POPUP_WINDOW_NAME)
    if (reopened) {
      reopened.focus()
      setPopupBlocked(false)
    } else {
      window.location.assign(safeUrl)
    }
  }

  const inputClassName =
    "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground/60 focus:border-foreground/50 focus:outline-none"

  const sandboxBadge = isSandboxMode ? (
    <span className="inline-flex items-center rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
      Sandbox PSE · Pruebas
    </span>
  ) : null

  const body = (
    <div className="flex flex-col gap-4">
      {loadingMeta ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Cargando bancos disponibles…</span>
        </div>
      ) : metaError ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-4">
          <div className="flex items-start gap-2.5 text-xs text-muted-foreground">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{metaError}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setMetaReloadKey((prev) => prev + 1)}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Reintentar</span>
            </Button>
            {onOpenChange && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onOpenChange(false)}
              >
                Cerrar
              </Button>
            )}
          </div>
        </div>
      ) : !directPseConfigured && !sandboxAvailable ? (
        <div className="flex flex-col gap-4 rounded-lg border border-border bg-muted/20 p-5">
          <div className="flex flex-col gap-1.5">
            <h4 className="text-sm font-semibold tracking-tight text-foreground">
              PSE bancario pendiente de activación
            </h4>
            <p className="text-xs leading-relaxed text-muted-foreground">
              La pasarela PSE (ePayco / Davivienda) aún no tiene credenciales
              activas en este entorno. Puedes cerrar esta ventana y pagar con tu
              billetera, o activar la pasarela en configuración.
            </p>
          </div>
          {onOpenChange && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cerrar
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          {!humanOk && (
            <div className="flex flex-col gap-2">
              <HumanGate compact onVerified={handleHumanVerified} />
              {humanHint && (
                <p
                  role="alert"
                  className="text-xs font-medium text-amber-400"
                >
                  Completa la verificación de seguridad arriba para habilitar el
                  paso al portal de pago.
                </p>
              )}
            </div>
          )}

          <form
            onSubmit={handleStartPse}
            className="grid gap-3.5 sm:grid-cols-2"
          >
            {directPseConfigured && directProviders.length > 1 && (
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Pasarela PSE
                </span>
                <div className="grid gap-2 sm:grid-cols-2">
                  {directProviders.map((p) => {
                    const selected = provider === p.id
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setProvider(p.id)}
                        className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left transition ${
                          selected
                            ? "border-foreground/50 bg-muted/60"
                            : "border-border bg-background hover:border-foreground/30"
                        }`}
                      >
                        <span className="text-xs font-medium text-foreground">
                          {p.label}
                        </span>
                        <span className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                          {p.description}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {feeBreakdown && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs sm:col-span-2">
                <div className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span>Subtotal productos</span>
                  <span className="tabular-nums text-foreground">
                    {formatCopAmount(feeBreakdown.netOrderCop)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span>Costo de red PSE</span>
                  <span className="tabular-nums text-foreground">
                    {formatCopAmount(feeBreakdown.gatewayFeeCop)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2 border-t border-border/60 pt-1.5 font-semibold text-foreground">
                  <span>Total a pagar en banco</span>
                  <span className="tabular-nums">
                    {formatCopAmount(feeBreakdown.grossTotalCop)}
                  </span>
                </div>
              </div>
            )}

            <div className="rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground sm:col-span-2">
              {isSandboxMode
                ? "Entorno de pruebas PSE activo. Simularás la autorización bancaria en una ventana local sin débitos reales."
                : "Te redirigiremos al portal seguro de tu banco en Colombia para autorizar el pago por PSE."}
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={bankFieldId}
                className="text-xs font-medium text-muted-foreground"
              >
                Banco
              </label>
              <select
                id={bankFieldId}
                value={bankCode}
                onChange={(e) => setBankCode(e.target.value)}
                className={inputClassName}
              >
                {banks.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={emailFieldId}
                className="text-xs font-medium text-muted-foreground"
              >
                Correo electrónico
              </label>
              <input
                id={emailFieldId}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu-correo@ejemplo.com"
                className={inputClassName}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={docTypeFieldId}
                className="text-xs font-medium text-muted-foreground"
              >
                Tipo de documento
              </label>
              <select
                id={docTypeFieldId}
                value={docType}
                onChange={(e) =>
                  setDocType(
                    e.target.value as "CC" | "CE" | "PPT" | "PASAPORTE",
                  )
                }
                className={inputClassName}
              >
                <option value="CC">Cédula de Ciudadanía (CC)</option>
                <option value="CE">Cédula de Extranjería (CE)</option>
                <option value="PPT">PPT</option>
                <option value="PASAPORTE">Pasaporte</option>
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={docNumberFieldId}
                className="text-xs font-medium text-muted-foreground"
              >
                Número de documento
              </label>
              <input
                id={docNumberFieldId}
                type="text"
                inputMode="numeric"
                required
                value={docNumber}
                onChange={(e) => setDocNumber(e.target.value)}
                placeholder="Ej. 1020304050"
                className={inputClassName}
              />
            </div>

            <div className="flex flex-col gap-2 pt-1 sm:col-span-2">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  size="default"
                  disabled={submitting}
                  className="h-10 w-full sm:w-auto"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>
                        {isSandboxMode
                          ? "Abriendo simulador PSE…"
                          : "Conectando con tu banco…"}
                      </span>
                    </>
                  ) : (
                    <span>
                      {isSandboxMode
                        ? "Simular pago en banco (Sandbox PSE) →"
                        : "Ir a mi banco (PSE) →"}
                    </span>
                  )}
                </Button>
              </div>

              {!humanOk && !humanHint && (
                <p className="text-xs text-muted-foreground">
                  Completa primero la verificación de seguridad arriba para
                  continuar.
                </p>
              )}
            </div>
          </form>

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {checkoutUrl && (
            <div
              role="status"
              className={
                popupBlocked
                  ? "flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-xs"
                  : "flex flex-col gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-4 text-xs"
              }
            >
              <div className="flex items-start gap-2">
                {popupBlocked ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                )}
                <p className="text-foreground">
                  {popupBlocked
                    ? "Tu navegador bloqueó la ventana emergente. Abre el portal del banco directamente:"
                    : checkoutIsSandbox
                      ? "Abrimos el simulador PSE en una nueva ventana. Si no la ves, ábrelo aquí:"
                      : "Abrimos el portal de tu banco en una nueva ventana. Si no la ves, ábrelo aquí:"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {checkoutIsSandbox ? (
                  <Button
                    type="button"
                    size="sm"
                    className="h-9"
                    onClick={handleOpenSandboxPopup}
                  >
                    <span>Abrir portal del banco →</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                ) : (
                  <Button asChild size="sm" className="h-9">
                    <a
                      href={checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>Abrir portal del banco →</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-9"
                  onClick={() => {
                    window.location.assign(checkoutUrl)
                  }}
                >
                  Ir en esta pestaña
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )

  if (asDialog) {
    return (
      <Dialog open={Boolean(open)} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto border-border bg-card p-6 sm:max-w-lg">
          <DialogHeader className="gap-1.5 text-left">
            <div className="flex flex-wrap items-center gap-2 pr-6">
              <Building2 className="h-4 w-4 text-muted-foreground" />
              <DialogTitle className="text-base font-semibold tracking-tight text-foreground">
                Pago bancario PSE
              </DialogTitle>
              {sandboxBadge}
            </div>
            <DialogDescription asChild>
              <div className="flex flex-wrap items-baseline justify-between gap-2 pt-0.5">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {orderRef
                    ? `Pedido ${orderRef}`
                    : "Transferencia bancaria en Colombia"}
                </span>
                {displayAmount && (
                  <span className="text-sm font-semibold text-foreground tabular-nums">
                    {displayAmount}
                  </span>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <section
      id="pse-panel"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Building2 className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-base font-semibold tracking-tight text-foreground">
            Pago bancario PSE
          </h3>
          {sandboxBadge}
        </div>
        <div className="flex items-baseline gap-3 tabular-nums">
          {orderRef && (
            <span className="text-xs text-muted-foreground">{orderRef}</span>
          )}
          {displayAmount && (
            <span className="text-sm font-semibold text-foreground">
              {displayAmount}
            </span>
          )}
        </div>
      </div>
      {body}
    </section>
  )
}
