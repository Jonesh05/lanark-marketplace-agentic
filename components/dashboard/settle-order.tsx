"use client"

import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Loader2, Wallet, ExternalLink, CheckCircle2 } from "lucide-react"
import { releaseOrder } from "@/app/actions/settlement"
import { useSettleOrder, type SettlePhase } from "@/hooks/use-settle-order"

export interface SettleOrderButtonProps {
  orderId: string
  onSettled?: () => void
  autoRun?: boolean
  variant?: "default" | "outline" | "secondary" | "ghost"
  label?: string
}

/**
 * Buyer-facing wallet payment button. Drives on-chain escrow settlement from
 * the buyer's wallet: prepare escrow -> optional testnet mint -> approve ->
 * deposit -> confirm the transaction.
 */
export function SettleOrderButton({
  orderId,
  onSettled,
  autoRun = false,
  variant = "outline",
  label,
}: SettleOrderButtonProps) {
  const {
    settle,
    phase,
    busy,
    txUrl,
    insufficientFunds,
    minipayAddCashUrl,
    isMiniPay,
  } = useSettleOrder(onSettled)
  const autoStarted = React.useRef(false)

  React.useEffect(() => {
    if (!autoRun || autoStarted.current) return
    autoStarted.current = true
    void settle(orderId)
  }, [autoRun, orderId, settle])

  const phaseLabel: Record<SettlePhase, string> = {
    idle: label ?? (isMiniPay ? "MiniPay" : "Billetera"),
    preparing: "Preparando garantía…",
    switching: "Cambiando de red…",
    funding: "Obteniendo fondos…",
    approving: isMiniPay ? "Autorizando USDm…" : "Aprobando…",
    depositing: isMiniPay ? "Confirmando en MiniPay…" : "Confirma en tu billetera…",
    recording: "Confirmando pago…",
    done: "Pagado",
    error: "Reintentar",
  }

  if (phase === "done") {
    return (
      <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
        <span>Pagado</span>
        {txUrl && (
          <a
            href={txUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-normal text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Celoscan
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </span>
    )
  }

  if (autoRun && busy) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {phaseLabel[phase]}
      </span>
    )
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button
        type="button"
        size="sm"
        variant={variant}
        disabled={busy}
        onClick={() => void settle(orderId)}
        className="gap-1.5"
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Wallet className="h-3.5 w-3.5 opacity-80" />
        )}
        <span>{phaseLabel[phase]}</span>
      </Button>
      {insufficientFunds && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs tabular-nums text-amber-300/90">
          <span>
            Saldo: {insufficientFunds.availableUSDM} /{" "}
            {insufficientFunds.requiredUSDM} USDm
          </span>
          <a
            href={insufficientFunds.addCashUrl || minipayAddCashUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-amber-200"
          >
            Recargar MiniPay
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  )
}

export interface ReleaseOrderButtonProps {
  orderId: string
  label?: string
}

/**
 * Release a funded escrow to the seller. The settlement worker (arbiter) signs
 * the on-chain release; this triggers it once delivery is confirmed.
 */
export function ReleaseOrderButton({
  orderId,
  label = "Confirmar recepción",
}: ReleaseOrderButtonProps) {
  const [pending, setPending] = React.useState(false)
  const [txUrl, setTxUrl] = React.useState<string | null>(null)

  async function run() {
    setPending(true)
    try {
      const res = await releaseOrder(orderId)
      if (!res.ok) {
        toast.error(res.error ?? "No pudimos liberar el pago.")
        return
      }
      setTxUrl(res.txUrl ?? null)
      toast.success("Pago liberado al vendedor.")
    } finally {
      setPending(false)
    }
  }

  if (txUrl) {
    return (
      <a
        href={txUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
        <span>Liberado · Celoscan</span>
        <ExternalLink className="h-3 w-3" />
      </a>
    )
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={run}
      className="gap-1.5"
    >
      {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
      <span>{pending ? "Liberando…" : label}</span>
    </Button>
  )
}
