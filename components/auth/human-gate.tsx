"use client"

import * as React from "react"
import { toast } from "sonner"
import { ShieldCheck, CheckCircle2, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import type {
  ColombianDocumentType,
  HumanVerificationStatus,
  PowChallengeToken,
} from "@/domain/ports/human-verification.port"

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string
          callback: (token: string) => void
          "error-callback"?: () => void
          "expired-callback"?: () => void
          theme?: "dark" | "light" | "auto"
          appearance?: "always" | "execute" | "interaction-only"
        },
      ) => string
      remove?: (widgetId: string) => void
    }
  }
}

const POW_BATCH_SIZE = 500
const POW_MAX_ITERATIONS = 2_000_000
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"

interface HumanCheckGetResponse {
  ok?: boolean
  status?: HumanVerificationStatus
  powChallenge?: PowChallengeToken
}

interface VerifyHumanResponse {
  ok?: boolean
  error?: string
  level?: HumanVerificationStatus["level"]
}

interface SubmitKycResponse {
  ok?: boolean
  error?: string
  status?: HumanVerificationStatus
}

function hasLeadingHexZeros(bytes: Uint8Array, difficulty: number): boolean {
  const neededBytes = Math.ceil(difficulty / 2)
  let hex = ""
  for (let i = 0; i < neededBytes; i++) {
    hex += bytes[i].toString(16).padStart(2, "0")
  }
  return hex.startsWith("0".repeat(difficulty))
}

async function solvePowChallenge(
  challenge: PowChallengeToken,
  signal: AbortSignal,
): Promise<number> {
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    throw new Error(
      "Tu navegador no soporta la verificación criptográfica Web Crypto.",
    )
  }

  const encoder = new TextEncoder()
  const prefix = `${challenge.salt}:${challenge.nonce}:`

  for (let solution = 0; solution <= POW_MAX_ITERATIONS; solution++) {
    if (signal.aborted) {
      throw new Error("Verificación cancelada.")
    }

    const digest = await window.crypto.subtle.digest(
      "SHA-256",
      encoder.encode(`${prefix}${solution}`),
    )

    if (hasLeadingHexZeros(new Uint8Array(digest), challenge.difficulty)) {
      return solution
    }

    if (solution > 0 && solution % POW_BATCH_SIZE === 0) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0)
      })
    }
  }

  throw new Error("No se pudo completar la prueba de seguridad a tiempo.")
}

export function HumanGate({
  requireKyc = false,
  compact = false,
  onVerified,
}: {
  requireKyc?: boolean
  compact?: boolean
  onVerified?: (status: HumanVerificationStatus) => void
}) {
  const [status, setStatus] = React.useState<HumanVerificationStatus | null>(null)
  const [powChallenge, setPowChallenge] = React.useState<PowChallengeToken | null>(
    null,
  )
  const [loading, setLoading] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [showKycForm, setShowKycForm] = React.useState(requireKyc)

  const turnstileRef = React.useRef<HTMLDivElement>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const onVerifiedRef = React.useRef(onVerified)
  const statusRef = React.useRef<HumanVerificationStatus | null>(null)

  const [docType, setDocType] = React.useState<ColombianDocumentType>("CC")
  const [docNumber, setDocNumber] = React.useState("")
  const [fullName, setFullName] = React.useState("")
  const [phone, setPhone] = React.useState("")
  const [accepted, setAccepted] = React.useState(false)

  const applyStatus = React.useCallback((next: HumanVerificationStatus) => {
    statusRef.current = next
    setStatus(next)
  }, [])

  React.useEffect(() => {
    onVerifiedRef.current = onVerified
  }, [onVerified])

  React.useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const loadState = React.useCallback(
    async (silent = false): Promise<PowChallengeToken | null> => {
      if (!silent) setLoading(true)
      try {
        const res = await fetch("/api/auth/human-check", { cache: "no-store" })
        const json = (await res.json().catch(() => null)) as HumanCheckGetResponse | null
        if (res.ok && json?.ok && json.status) {
          applyStatus(json.status)
          if (json.status.humanChecked && (!requireKyc || json.status.kycCompleted)) {
            onVerifiedRef.current?.(json.status)
          }
        }
        const nextChallenge = json?.powChallenge ?? null
        setPowChallenge(nextChallenge)
        return nextChallenge
      } catch (err) {
        console.warn("[HumanGate] load error:", err)
        return null
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [applyStatus, requireKyc],
  )

  React.useEffect(() => {
    void loadState()
  }, [loadState])

  const submitTurnstileToken = React.useCallback(
    async (turnstileToken: string) => {
      setSubmitting(true)
      try {
        const res = await fetch("/api/auth/human-check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "verify_human",
            turnstileToken,
          }),
        })
        const json = (await res.json().catch(() => null)) as VerifyHumanResponse | null
        if (!res.ok || !json?.ok) {
          toast.error(json?.error ?? "No se pudo validar Cloudflare Turnstile.")
          return
        }
        const nextStatus: HumanVerificationStatus = {
          ...(statusRef.current ?? {
            level: "human_checked",
            humanChecked: true,
            kycCompleted: false,
            turnstileConfigured: true,
            selfProtocolConfigured: false,
          }),
          humanChecked: true,
          level: json.level ?? "human_checked",
        }
        applyStatus(nextStatus)
        if (!requireKyc) {
          onVerifiedRef.current?.(nextStatus)
        }
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : "Error de conexión validando Cloudflare Turnstile.",
        )
      } finally {
        setSubmitting(false)
      }
    },
    [applyStatus, requireKyc],
  )

  React.useEffect(() => {
    const siteKey = status?.turnstileSiteKey
    const container = turnstileRef.current
    if (
      !status?.turnstileConfigured ||
      !siteKey ||
      status.humanChecked ||
      !container
    ) {
      return
    }

    let cancelled = false
    let widgetId: string | undefined

    const mountWidget = () => {
      if (cancelled || !window.turnstile || !turnstileRef.current) return
      turnstileRef.current.innerHTML = ""
      widgetId = window.turnstile.render(turnstileRef.current, {
        sitekey: siteKey,
        theme: "dark",
        appearance: "interaction-only",
        callback: (token) => {
          void submitTurnstileToken(token)
        },
        "error-callback": () => {
          toast.error("No se pudo cargar Cloudflare Turnstile. Recarga para reintentar.")
        },
      })
    }

    let attachedScript: HTMLScriptElement | null = null
    if (window.turnstile) {
      mountWidget()
    } else {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
      )
      if (existing) {
        attachedScript = existing
        existing.addEventListener("load", mountWidget)
      } else {
        const script = document.createElement("script")
        script.src = TURNSTILE_SCRIPT_SRC
        script.async = true
        script.defer = true
        script.addEventListener("load", mountWidget)
        document.head.appendChild(script)
        attachedScript = script
      }
    }

    return () => {
      cancelled = true
      attachedScript?.removeEventListener("load", mountWidget)
      if (widgetId && window.turnstile?.remove) {
        try {
          window.turnstile.remove(widgetId)
        } catch (err) {
          console.warn("[HumanGate] Turnstile cleanup warning:", err)
        }
      }
    }
  }, [
    status?.humanChecked,
    status?.turnstileConfigured,
    status?.turnstileSiteKey,
    submitTurnstileToken,
  ])

  async function handleVerifyPow(): Promise<void> {
    if (submitting || status?.humanChecked) return
    setSubmitting(true)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      let activeChallenge = powChallenge
      if (!activeChallenge || Date.now() >= activeChallenge.expiresAt) {
        activeChallenge = await loadState(true)
        if (statusRef.current?.humanChecked) {
          return
        }
      }
      if (!activeChallenge) {
        toast.error("No se pudo iniciar la verificación de seguridad. Intenta nuevamente.")
        return
      }

      const solution = await solvePowChallenge(activeChallenge, controller.signal)
      const res = await fetch("/api/auth/human-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_human",
          pow: {
            ...activeChallenge,
            solution,
          },
        }),
        signal: controller.signal,
      })

      const json = (await res.json().catch(() => null)) as VerifyHumanResponse | null
      if (!res.ok || !json?.ok) {
        toast.error(json?.error ?? "No se pudo confirmar la verificación.")
        await loadState(true)
        return
      }

      const nextStatus: HumanVerificationStatus = {
        ...(statusRef.current ?? {
          level: "human_checked",
          humanChecked: true,
          kycCompleted: false,
          turnstileConfigured: false,
          selfProtocolConfigured: false,
        }),
        humanChecked: true,
        level: json.level ?? "human_checked",
      }
      applyStatus(nextStatus)
      setPowChallenge(null)
      if (!requireKyc) {
        onVerifiedRef.current?.(nextStatus)
      }
    } catch (err) {
      if (controller.signal.aborted) return
      toast.error(
        err instanceof Error
          ? err.message
          : "Error de conexión al verificar la sesión.",
      )
      await loadState(true)
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      setSubmitting(false)
    }
  }

  async function handleSubmitKyc(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      let powPayload: (PowChallengeToken & { solution: number }) | undefined

      if (!statusRef.current?.humanChecked) {
        if (statusRef.current?.turnstileConfigured && statusRef.current.turnstileSiteKey) {
          toast.error("Completa primero la verificación anti-bot.")
          return
        }
        let activeChallenge = powChallenge
        if (!activeChallenge || Date.now() >= activeChallenge.expiresAt) {
          activeChallenge = await loadState(true)
        }
        if (activeChallenge && !statusRef.current?.humanChecked) {
          const solution = await solvePowChallenge(activeChallenge, controller.signal)
          powPayload = { ...activeChallenge, solution }
        }
      }

      const res = await fetch("/api/auth/human-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_kyc",
          pow: powPayload,
          kyc: {
            documentType: docType,
            documentNumber: docNumber.trim(),
            fullName: fullName.trim(),
            phone: phone.trim(),
            acceptDataPolicy: accepted,
          },
        }),
        signal: controller.signal,
      })

      const json = (await res.json().catch(() => null)) as SubmitKycResponse | null
      if (!res.ok || !json?.ok || !json.status) {
        toast.error(json?.error ?? "No se pudo guardar tu verificación KYC.")
        if (!statusRef.current?.humanChecked) {
          await loadState(true)
        }
        return
      }

      applyStatus(json.status)
      setPowChallenge(null)
      setShowKycForm(false)
      toast.success("Identidad KYC básica validada.")
      onVerifiedRef.current?.(json.status)
    } catch (err) {
      if (controller.signal.aborted) return
      toast.error(
        err instanceof Error
          ? err.message
          : "Error de conexión al guardar tu verificación KYC.",
      )
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      setSubmitting(false)
    }
  }

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <span>Verificando seguridad…</span>
      </div>
    )
  }

  const isDone =
    Boolean(status?.humanChecked) && (!requireKyc || Boolean(status?.kycCompleted))

  if (compact && isDone && !showKycForm) {
    return (
      <div className="flex items-center justify-between gap-2 px-0.5 py-0.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500/80" />
          <span>
            {status?.kycCompleted
              ? `Verificado · ${status.maskedDocument ?? "KYC Colombia"}`
              : "Verificado"}
          </span>
        </span>
        {status?.humanChecked && !status.kycCompleted && (
          <button
            type="button"
            onClick={() => setShowKycForm(true)}
            className="text-xs font-medium text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
          >
            Completar KYC
          </button>
        )}
      </div>
    )
  }

  const useTurnstile = Boolean(
    !status?.humanChecked && status?.turnstileConfigured && status.turnstileSiteKey,
  )

  return (
    <div className="space-y-2.5">
      {useTurnstile ? (
        <div ref={turnstileRef} />
      ) : !status?.humanChecked ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/70 ${
            compact ? "px-3 py-2" : "px-3.5 py-2.5"
          }`}
        >
          <button
            type="button"
            role="checkbox"
            aria-checked={false}
            disabled={submitting}
            onClick={() => void handleVerifyPow()}
            className="group inline-flex items-center gap-2.5 text-left text-xs font-medium text-foreground transition-colors hover:text-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-80"
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border/90 bg-background/80 transition-colors group-hover:border-foreground/50">
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              ) : null}
            </span>
            <span>
              {submitting ? "Verificando…" : "Confirmo que soy humano"}
            </span>
          </button>

          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground/80">
            <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground/70" />
            <span>Protegido · PoW SHA-256</span>
          </span>
        </div>
      ) : (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/50 ${
            compact ? "px-3 py-2" : "px-3.5 py-2.5"
          }`}
        >
          <div className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-500/85" />
            <span>
              {status.kycCompleted
                ? `Verificado · ${status.maskedDocument ?? "KYC Colombia"}`
                : "Verificado"}
            </span>
          </div>

          {!status.kycCompleted && (
            <button
              type="button"
              onClick={() => setShowKycForm((prev) => !prev)}
              className="text-xs font-medium text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
            >
              {showKycForm ? "Ocultar KYC" : "Completar KYC simple (Cédula)"}
            </button>
          )}
        </div>
      )}

      {showKycForm && !status?.kycCompleted && (
        <form
          onSubmit={(e) => void handleSubmitKyc(e)}
          className="grid gap-3 rounded-lg border border-border/60 bg-card/50 p-3.5 sm:grid-cols-2"
        >
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              Tipo de documento
            </label>
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value as ColombianDocumentType)}
              className="rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-xs text-foreground"
            >
              <option value="CC">Cédula de Ciudadanía (CC)</option>
              <option value="CE">Cédula de Extranjería (CE)</option>
              <option value="PPT">Permiso Protección Temporal (PPT)</option>
              <option value="PASAPORTE">Pasaporte</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              Número de documento
            </label>
            <input
              type="text"
              required
              value={docNumber}
              onChange={(e) => setDocNumber(e.target.value)}
              placeholder="Ej. 1020304050"
              className="rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-xs text-foreground"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              Nombre completo
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Nombres y apellidos"
              className="rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-xs text-foreground"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              Celular Colombia (+57)
            </label>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="3101234567"
              className="rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-xs text-foreground"
            />
          </div>
          <label className="flex items-start gap-2 text-xs text-muted-foreground sm:col-span-2">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Autorizo el tratamiento seguro de estos datos únicamente para prevención
              de fraude y validación PSE en LANARK (se almacena hash criptográfico).
            </span>
          </label>
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? "Guardando KYC…" : "Guardar KYC básico"}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
