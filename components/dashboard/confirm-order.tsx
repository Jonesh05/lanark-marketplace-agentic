"use client"

import { useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { confirmOrder } from "@/app/actions/orders"
import { resolvePaymentPhase } from "@/domain/value-objects/order-payment-phase"

function confirmSuccessMessage(status: string): string {
  switch (resolvePaymentPhase(status, "celo_onchain")) {
    case "awaiting_deposit":
      return "Order registered — deposit to escrow is still pending. No funds have moved yet."
    case "held_in_escrow":
      return "Payment held in Celo escrow until delivery."
    case "released_onchain":
    case "paid_onchain_direct":
      return "This order is already paid on-chain."
    default:
      return "Order updated."
  }
}

export function ConfirmOrderButton({ orderId }: { orderId: string }) {
  const [pending, startTransition] = useTransition()

  function confirm() {
    startTransition(async () => {
      const res = await confirmOrder(orderId)
      if (res.ok) {
        toast.success(confirmSuccessMessage(res.status))
        return
      }
      if (res.error === "insufficient_funds") {
        toast.error(
          `Insufficient USDm balance. You have ${res.balanceUSDM} USDm but need ${res.requiredUSDM} USDm.`,
        )
        return
      }
      toast.error(res.error ?? "Could not confirm the order")
    })
  }

  return (
    <Button size="sm" disabled={pending} onClick={confirm}>
      {pending ? "Confirming…" : "Confirm & pay"}
    </Button>
  )
}
