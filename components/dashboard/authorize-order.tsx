"use client"

import { useTransition } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { authorizeOrder } from "@/app/actions/checkout"

export interface AuthorizeOrderButtonProps {
  orderId: string
}

export function AuthorizeOrderButton({ orderId }: AuthorizeOrderButtonProps) {
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  function authorize() {
    startTransition(async () => {
      const res = await authorizeOrder(orderId)
      if (res.ok) {
        toast.success("Pago autorizado. Abriendo tu billetera…")
        router.replace(`/dashboard?pay=${orderId}`)
        return
      }
      toast.error(res.error ?? "No pudimos autorizar el pago.")
    })
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={authorize}
      className="gap-1.5"
    >
      {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
      <span>{pending ? "Autorizando…" : "Autorizar"}</span>
    </Button>
  )
}
