"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowRight, ShoppingCart } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  OPEN_AUTH_MODAL_EVENT,
  peekCartIntent,
  type PendingCartIntent,
} from "@/hooks/use-cart-intent"

type ModalSubscriber = (intent: PendingCartIntent | null) => void

const modalSubscribers: ModalSubscriber[] = []

/**
 * Lightweight deferred-auth modal for catalog routes (/, /store/[slug],
 * /marketplace/[id]). Intentionally avoids importing wagmi / Reown AppKit /
 * viem so public catalog routes stay fast to compile and never mount wallet
 * hooks outside WalletProvider.
 *
 * The pending cart intent is already stored in sessionStorage by
 * `saveCartIntent` and consumed by `WalletSignIn` after authentication on
 * `/auth/login`.
 */
export function DeferredAuthModal() {
  const [open, setOpen] = useState(false)
  const [intent, setIntent] = useState<PendingCartIntent | null>(null)

  useEffect(() => {
    const subscriber: ModalSubscriber = (nextIntent) => {
      setIntent(nextIntent ?? peekCartIntent())
      setOpen(true)
    }
    modalSubscribers.push(subscriber)

    const handleEvent = (event: Event) => {
      if (modalSubscribers[0] !== subscriber) return
      const custom = event as CustomEvent<PendingCartIntent | undefined>
      subscriber(custom.detail ?? peekCartIntent())
    }

    window.addEventListener(OPEN_AUTH_MODAL_EVENT, handleEvent)
    return () => {
      window.removeEventListener(OPEN_AUTH_MODAL_EVENT, handleEvent)
      const idx = modalSubscribers.indexOf(subscriber)
      if (idx !== -1) {
        modalSubscribers.splice(idx, 1)
      }
    }
  }, [])

  if (!open) return null

  const isLegacyIntent = intent?.action === "negotiate"
  const headerTitle = isLegacyIntent
    ? "Inicia sesión para ver este producto"
    : "Inicia sesión para agregar este producto a tu carrito"

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="max-w-md border-border/70 bg-background/95 backdrop-blur-md"
        onFocusOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="gap-2 text-left">
          <div className="inline-flex w-fit items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-widest text-accent">
            <ShoppingCart className="h-3 w-3" />
            <span>Tu compra en LANARK</span>
          </div>
          <DialogTitle className="font-serif text-2xl leading-tight tracking-tight text-balance">
            {headerTitle}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            {intent?.productTitle ? (
              <>
                Seleccionaste{" "}
                <span className="font-medium text-foreground">
                  {intent.productTitle}
                </span>
                .{" "}
              </>
            ) : null}
            {isLegacyIntent
              ? "Volverás al producto para consultar su precio y disponibilidad."
              : "Al confirmar tu acceso, agregaremos el producto a tu carrito. Podrás revisar el total antes de pagar."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 pt-2">
          <Button asChild size="lg" className="h-12 w-full justify-between">
            <Link href="/auth/login?role=client" onClick={() => setOpen(false)}>
              <span>Continuar e iniciar sesión</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full text-xs text-muted-foreground"
            onClick={() => setOpen(false)}
          >
            Seguir explorando
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
