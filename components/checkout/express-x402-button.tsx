"use client"

import * as React from "react"
import Link from "next/link"
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  LogIn,
  ShieldCheck,
  Wallet,
  X,
  Zap,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useSettleOrder, type SettlePhase } from "@/hooks/use-settle-order"

export interface ExpressX402ButtonProps {
  productId: string
  productTitle: string
  priceLabel: string
  disabled?: boolean
}

interface ExpressX402ChallengeResponse {
  ok?: boolean
  paymentRequired?: boolean
  orderId?: string
  escrowAddress?: string | null
  amountWei?: string
  usdmAmount?: string
  copAmount?: string
  error?: string
  message?: string
}

const PHASE_LABELS: Record<SettlePhase, string> = {
  idle: "Listo para firmar",
  preparing: "Preparando garantía en Celo…",
  switching: "Cambiando a red Celo…",
  funding: "Verificando saldo…",
  approving: "Aprobando USDm en tu wallet…",
  depositing: "Confirmando depósito en garantía…",
  recording: "Verificando recibo on-chain…",
  done: "Pago confirmado en garantía",
  error: "No se completó el pago",
}

export function ExpressX402Button({
  productId,
  productTitle,
  priceLabel,
  disabled = false,
}: ExpressX402ButtonProps) {
  const [open, setOpen] = React.useState(false)
  const [quantity, setQuantity] = React.useState<number>(1)
  const [municipality, setMunicipality] = React.useState<string>("")
  const [shippingAddress, setShippingAddress] = React.useState<string>("")
  const [submitting, setSubmitting] = React.useState(false)
  const [requiresAuth, setRequiresAuth] = React.useState(false)
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null)
  const [activeOrderId, setActiveOrderId] = React.useState<string | null>(null)

  const {
    settle,
    phase,
    busy: settling,
    txUrl,
    insufficientFunds,
    minipayAddCashUrl,
  } = useSettleOrder()

  const isBusy = submitting || settling

  async function handleExpressCheckout(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (isBusy || disabled) return

    setErrorMsg(null)
    setRequiresAuth(false)

    const cleanMunicipality = municipality.trim()
    const cleanAddress = shippingAddress.trim()

    if (cleanMunicipality.length < 2) {
      setErrorMsg("Indica el municipio o ciudad de entrega.")
      return
    }
    if (cleanAddress.length < 5) {
      setErrorMsg("Ingresa una dirección de entrega válida (mínimo 5 caracteres).")
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch("/api/orders/express-x402", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId,
          quantity,
          municipality: cleanMunicipality,
          shippingAddress: cleanAddress,
        }),
      })

      const data = (await res.json().catch(() => ({}))) as ExpressX402ChallengeResponse

      if (res.status === 401) {
        setRequiresAuth(true)
        setErrorMsg(
          data.message ?? "Inicia sesión como comprador para usar el pago express x402.",
        )
        return
      }

      if (res.status === 402 && data.orderId) {
        setActiveOrderId(data.orderId)
        setSubmitting(false)
        await settle(data.orderId)
        return
      }

      if (!res.ok) {
        setErrorMsg(
          data.message ??
            data.error ??
            "No pudimos iniciar tu orden express. Verifica los datos e intenta de nuevo.",
        )
        return
      }

      if (data.orderId) {
        setActiveOrderId(data.orderId)
        setSubmitting(false)
        await settle(data.orderId)
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Error de conexión al iniciar el pago express x402.",
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="w-full space-y-2">
      <Button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev)
          setErrorMsg(null)
          setRequiresAuth(false)
        }}
        disabled={disabled || isBusy}
        className="w-full justify-center gap-2 font-semibold"
        variant="default"
      >
        <Zap className="h-4 w-4" aria-hidden="true" />
        {open ? "Cerrar compra express" : "Compra express x402"}
      </Button>

      {open && (
        <div
          role="region"
          aria-label={`Compra express x402 para ${productTitle}`}
          className="rounded-xl border border-border bg-card p-4 shadow-lg space-y-3 text-card-foreground"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="text-sm font-semibold truncate">{productTitle}</p>
                <span
                  title="Sin costo de red bancaria"
                  className="shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400"
                >
                  $0 red
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{priceLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={isBusy}
              aria-label="Cerrar panel express"
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleExpressCheckout} className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-1 block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">Cantidad</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  step={1}
                  value={quantity}
                  disabled={isBusy}
                  onChange={(e) => {
                    const next = Number.parseInt(e.target.value, 10)
                    setQuantity(Number.isFinite(next) ? Math.min(99, Math.max(1, next)) : 1)
                  }}
                  className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  required
                />
              </label>

              <label className="col-span-2 block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  Municipio / Ciudad
                </span>
                <input
                  type="text"
                  value={municipality}
                  disabled={isBusy}
                  onChange={(e) => setMunicipality(e.target.value)}
                  placeholder="Ej. Medellín, Bogotá…"
                  maxLength={80}
                  className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                  required
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                Dirección de entrega (cifrada en bóveda)
              </span>
              <input
                type="text"
                value={shippingAddress}
                disabled={isBusy}
                onChange={(e) => setShippingAddress(e.target.value)}
                placeholder="Calle, carrera, número y referencias"
                maxLength={240}
                className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                required
              />
            </label>

            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
              <span>Sin carrito: 1 firma en MiniPay/Celo protegida en garantía.</span>
            </div>

            <Button
              type="submit"
              disabled={disabled || isBusy}
              className="w-full justify-center gap-2 font-semibold"
            >
              {isBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>{submitting ? "Creando orden express…" : PHASE_LABELS[phase]}</span>
                </>
              ) : (
                <>
                  <Wallet className="h-4 w-4" aria-hidden="true" />
                  <span>Pagar ahora con x402</span>
                </>
              )}
            </Button>
          </form>

          {requiresAuth && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
              <div className="flex items-start gap-2 text-amber-200">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMsg ?? "Inicia sesión para continuar con tu compra."}</span>
              </div>
              <Link
                href="/auth/login"
                className="inline-flex items-center gap-1.5 font-semibold text-primary underline underline-offset-2"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Iniciar sesión
              </Link>
            </div>
          )}

          {!requiresAuth && errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {insufficientFunds && (
            <div
              role="alert"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2"
            >
              <p className="font-medium text-amber-200">
                Saldo insuficiente: tienes {insufficientFunds.availableUSDM} USDm y necesitas{" "}
                {insufficientFunds.requiredUSDM} USDm.
              </p>
              <div className="flex flex-wrap gap-2">
                <a
                  href={insufficientFunds.addCashUrl || minipayAddCashUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-500"
                >
                  Recargar en MiniPay
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <Link
                  href={`/dashboard?order=${encodeURIComponent(insufficientFunds.orderId)}&rail=pse`}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1.5 font-semibold text-foreground hover:bg-muted"
                >
                  Pagar con PSE Colombia
                </Link>
              </div>
            </div>
          )}

          {phase === "done" && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs space-y-1.5 text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>Pago confirmado en garantía</span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {txUrl && (
                  <a
                    href={txUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 underline underline-offset-2"
                  >
                    Ver comprobante en CeloScan
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
                {activeOrderId && (
                  <Link href="/dashboard" className="underline underline-offset-2">
                    Ver pedido en mi panel
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
