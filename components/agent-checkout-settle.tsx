"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { useSettleOrder } from "@/hooks/use-settle-order"

/**
 * After the agent authorizes an order via chat tools, auto-open the wallet for
 * the on-chain deposit. Surface has WalletProvider via app/app/layout.tsx.
 */
export function AgentCheckoutSettle({
  orderId,
  onDone,
}: {
  orderId: string | null
  onDone?: () => void
}) {
  const router = useRouter()
  const { settle, phase, insufficientFunds, minipayAddCashUrl, isMiniPay } =
    useSettleOrder(() => {
      router.refresh()
      onDone?.()
    })
  const started = React.useRef<string | null>(null)

  React.useEffect(() => {
    if (!orderId || started.current === orderId) return
    started.current = orderId
    void settle(orderId)
  }, [orderId, settle])

  if (!orderId || phase === "idle" || phase === "done") return null

  if (insufficientFunds) {
    return (
      <div className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
        <span>
          Saldo USDm insuficiente ({insufficientFunds.availableUSDM} /{" "}
          {insufficientFunds.requiredUSDM} USDm). Recarga para completar con
          x402.
        </span>
        <div className="flex items-center gap-2">
          <a
            href={insufficientFunds.addCashUrl || minipayAddCashUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded border border-accent/50 bg-accent/15 px-2 py-1 font-medium text-accent hover:bg-accent/25"
          >
            Recargar en MiniPay ↗
          </a>
          <a
            href={`/dashboard?pay=${encodeURIComponent(orderId)}&method=pse`}
            className="rounded border border-border/60 px-2 py-1 font-medium hover:bg-muted/40"
          >
            Pagar con PSE Colombia →
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-4 mb-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-xs text-muted-foreground">
      {isMiniPay
        ? "Confirmando pago protegido con MiniPay y x402…"
        : "Abriendo tu wallet para firmar el pago protegido x402…"}
    </div>
  )
}

/**
 * Scan chat message parts for a freshly authorized or x402-prepared order id.
 */
export function extractAuthorizedOrderId(messages: unknown[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as { parts?: unknown[] }
    for (const part of msg.parts ?? []) {
      const p = part as {
        type?: string
        state?: string
        output?: { orderId?: string; ok?: boolean; status?: string }
      }
      if (
        p.type !== "tool-authorizeOrder" &&
        p.type !== "tool-prepareX402Checkout"
      ) {
        continue
      }
      if (p.state !== "output-available") continue
      const out = p.output
      if (
        out?.ok &&
        out.orderId &&
        (out.status === "pending" ||
          out.status === "awaiting_settlement" ||
          p.type === "tool-prepareX402Checkout")
      ) {
        return out.orderId
      }
    }
  }
  return null
}
