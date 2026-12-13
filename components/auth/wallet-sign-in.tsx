"use client"

import { useEffect, useState } from "react"
import { useAccount, useDisconnect, useSignMessage } from "wagmi"
import { useAppKit } from "@reown/appkit/react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Wallet, Loader2, ArrowRight, Power, ShoppingCart } from "lucide-react"
import { shortAddress } from "@/lib/format"
import { useIsMiniPay } from "@/hooks/use-minipay"
import { projectId } from "@/lib/reown/config"
import type { Role } from "@/lib/types"
import {
  OPEN_AUTH_MODAL_EVENT,
  consumeCartIntent,
  dispatchOptimisticCartDelta,
  peekCartIntent,
  type PendingCartIntent,
} from "@/hooks/use-cart-intent"

function buildMessage(address: string, nonce: string) {
  return [
    "Sign in to Lanark Marketplace",
    "",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Issued: ${new Date().toISOString()}`,
  ].join("\n")
}

function withSellerOnboarding(path: string): string {
  try {
    const url = new URL(path, "https://lanark.local")
    if (url.pathname !== "/profile/seller") return path
    if (!url.searchParams.has("onboarding")) {
      url.searchParams.set("onboarding", "1")
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return path
  }
}

function resolvePostLoginDestination(
  role: Role,
  nextPath: string | null | undefined,
): string {
  const safeNext =
    typeof nextPath === "string" &&
    nextPath.startsWith("/") &&
    !nextPath.startsWith("//")
      ? nextPath
      : null
  if (role === "shopkeeper") {
    return safeNext
      ? withSellerOnboarding(safeNext)
      : "/profile/seller?onboarding=1"
  }
  return safeNext ?? "/dashboard"
}

export function WalletSignIn({
  role,
  onSuccess,
  nextPath = null,
}: {
  role: Role
  onSuccess?: () => void
  nextPath?: string | null
}) {
  // Call useAppKit unconditionally but catch if it throws (safe during init race)
  let appKit: ReturnType<typeof useAppKit> | null = null
  try {
    appKit = useAppKit()
  } catch {
    appKit = null
  }

  const { address, isConnected, connector, chainId } = useAccount()
  const { disconnectAsync } = useDisconnect()
  const { signMessageAsync } = useSignMessage()
  const isMiniPay = useIsMiniPay()

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onSign() {
    if (!address) return
    setSubmitting(true)
    setError(null)
    let step: "nonce" | "sign" | "verify" = "nonce"
    try {
      const nres = await fetch(
        `/api/auth/nonce?address=${encodeURIComponent(address)}`,
        {
          credentials: "same-origin",
          cache: "no-store",
        },
      )
      const njson = (await nres.json().catch(() => ({}))) as { nonce?: string }
      if (!nres.ok || !njson?.nonce) {
        throw new Error("No se pudo iniciar la sesión. Intenta de nuevo.")
      }
      const nonce = njson.nonce
      const message = buildMessage(address, nonce)

      step = "sign"
      const signature = await signMessageAsync({
        account: address,
        connector,
        message,
      })

      // AppKit's embedded (email/social) wallet is a smart account. Its
      // connector id is "AUTH" in AppKit v1.8 (older builds used "w3mAuth").
      // Mislabeling it as an EOA makes the server attempt ECDSA recovery and
      // reject the sign-in, which would lock out non-technical social users.
      const cid = connector?.id?.toLowerCase() ?? ""
      const cname = connector?.name?.toLowerCase() ?? ""
      const isSCA =
        cid === "auth" ||
        cid === "w3mauth" ||
        cname.includes("appkit") ||
        cname.includes("social") ||
        cname.includes("email")

      step = "verify"
      const res = await fetch("/api/auth/wallet", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address,
          signature,
          message,
          nonce,
          role,
          kind: isSCA ? "sca" : "eoa",
          ...(typeof chainId === "number" ? { chainId } : {}),
        }),
      })

      const raw = await res.text()
      let json: { ok?: boolean; error?: string; isNewUser?: boolean; role?: string } = {}
      if (raw) {
        try {
          json = JSON.parse(raw) as typeof json
        } catch {
          json = { ok: false, error: `Error del servidor (HTTP ${res.status}).` }
        }
      }

      if (!res.ok || !json.ok) {
        throw new Error(json.error ?? "No se pudo iniciar sesión")
      }

      const intent = consumeCartIntent()
      if (intent?.action === "add_to_cart") {
        try {
          const cartRes = await fetch("/api/shopping-list", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              product_id: intent.productId,
              quantity: intent.quantity,
            }),
          })
          const cartJson = (await cartRes.json().catch(() => ({}))) as {
            ok?: boolean
            error?: string
          }
          if (cartRes.ok && cartJson.ok) {
            dispatchOptimisticCartDelta(intent.quantity)
            toast.success("Producto agregado a tu carrito ✓")
          } else {
            toast.error(
              cartJson.error ??
                "Sesión iniciada, pero no se pudo agregar el producto.",
            )
          }
        } catch (cartErr) {
          console.error("[wallet-sign-in] Deferred cart add failed:", cartErr)
          toast.error("Sesión iniciada, pero ocurrió un error al actualizar el carrito.")
        }
        onSuccess?.()
        window.location.assign("/cart")
        return
      }

      if (intent?.action === "negotiate") {
        toast.info("Este producto se compra al precio publicado.")
        onSuccess?.()
        window.location.assign(`/marketplace/${intent.productId}`)
        return
      }

      const signedInRole: Role =
        json.role === "shopkeeper"
          ? "shopkeeper"
          : json.role === "client"
            ? "client"
            : role

      const roleLabel = signedInRole === "shopkeeper" ? "comercio" : "comprador"
      toast.success(
        json.isNewUser
          ? `Bienvenido a LANARK, ${roleLabel}.`
          : `Bienvenido de nuevo, ${roleLabel}.`,
      )
      onSuccess?.()
      window.location.assign(
        resolvePostLoginDestination(signedInRole, nextPath),
      )
    } catch (err: unknown) {
      const errorObj = err as { shortMessage?: string; message?: string } | null
      const rawMsg = errorObj?.shortMessage ?? errorObj?.message ?? "Confirmación cancelada"
      const isNetworkFailure = /failed to fetch|networkerror|load failed/i.test(rawMsg)
      const msg = isNetworkFailure
        ? step === "sign"
          ? "No se pudo confirmar tu acceso. Vuelve a intentarlo o recarga la página."
          : "No hubo respuesta del servidor de acceso. Intenta de nuevo en unos segundos."
        : rawMsg
      setError(msg)
      toast.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  // Show disabled initializer while AppKit isn't ready
  if (!appKit) {
    const missingConfig = !projectId
    return (
      <Button
        size="lg"
        className="h-12 w-full justify-center gap-3"
        disabled={true}
        type="button"
      >
        {missingConfig ? (
          <>Configuración incompleta</>
        ) : (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Inicializando…
          </>
        )}
      </Button>
    )
  }

  if (!isConnected || !address) {
    // Inside MiniPay we use only the embedded wallet (MiniPayAutoConnect runs
    // the injected connect), so the "Connect Wallet" / social-login button is
    // hidden and we just show the auto-connect state.
    if (isMiniPay) {
      return (
        <Button size="lg" className="h-12 w-full justify-center gap-3" disabled>
          <Loader2 className="h-4 w-4 animate-spin" />
          Conectando con MiniPay…
        </Button>
      )
    }

    const openWallet = () => {
      try {
        appKit?.open?.()
      } catch (e) {
        console.warn("appKit.open failed", e)
      }
    }

    return (
      <Button
        size="lg"
        className="h-12 w-full justify-between gap-3"
        onClick={openWallet}
        type="button"
      >
        <span className="flex items-center gap-3">
          <Wallet className="h-4 w-4" /> Continuar con correo o Google
        </span>
        <ArrowRight className="h-4 w-4 opacity-60" />
      </Button>
    )
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-accent/30 bg-accent/5 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="block h-1.5 w-1.5 rounded-full bg-accent" />
          <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
            Conectado
          </span>
          <span className="font-mono text-[11px] text-foreground">
            {shortAddress(address)}
          </span>
        </div>
        {!isMiniPay && (
          <button
            type="button"
            onClick={() => disconnectAsync()}
            className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground transition hover:text-foreground"
          >
            <Power className="h-3 w-3" /> Cambiar
          </button>
        )}
      </div>
      <Button
        size="lg"
        className="h-12 w-full justify-between gap-3"
        onClick={onSign}
        disabled={submitting}
        type="button"
      >
        <span className="flex items-center gap-3">
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Wallet className="h-4 w-4" />
          )}
          {submitting
            ? "Confirmando tu acceso…"
            : role === "shopkeeper"
              ? "Ingresar como comercio"
              : "Ingresar como comprador"}
        </span>
        {!submitting && <ArrowRight className="h-4 w-4 opacity-60" />}
      </Button>
      {error && (
        <p className="font-mono text-[10px] uppercase text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

type ModalSubscriber = (intent: PendingCartIntent | null) => void
const modalSubscribers: ModalSubscriber[] = []

/**
 * Singleton Deferred-Intent Auth Modal.
 * Can be mounted inside `AddToListButton` across multiple ProductCards; only
 * the first active subscriber opens a Dialog when `lanark:open-auth-modal` is
 * dispatched, preventing duplicate modals without touching `app/layout.tsx`.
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

        <div className="pt-2">
          <WalletSignIn role="client" onSuccess={() => setOpen(false)} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
