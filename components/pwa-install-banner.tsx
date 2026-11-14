"use client"

import { useEffect, useState } from "react"
import { Download, PlusSquare, Share, Smartphone, X } from "lucide-react"
import { Button } from "@/components/ui/button"

const DISMISS_STORAGE_KEY = "lanark_pwa_banner_dismissed"

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[]
  readonly userChoice: Promise<{
    outcome: "accepted" | "dismissed"
    platform: string
  }>
  prompt(): Promise<void>
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean
}

function isBeforeInstallPromptEvent(
  event: Event,
): event is BeforeInstallPromptEvent {
  return (
    "prompt" in event &&
    typeof (event as BeforeInstallPromptEvent).prompt === "function"
  )
}

function isRunningStandalone(): boolean {
  if (typeof window === "undefined") return false
  const mediaStandalone = window.matchMedia(
    "(display-mode: standalone)",
  ).matches
  const iosStandalone =
    (window.navigator as NavigatorWithStandalone).standalone === true
  return mediaStandalone || iosStandalone
}

function readDismissedFlag(): boolean {
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem(DISMISS_STORAGE_KEY) === "1"
  } catch (err) {
    return Boolean(err) && false
  }
}

function writeDismissedFlag(): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(DISMISS_STORAGE_KEY, "1")
  } catch (err) {
    if (err instanceof Error) {
      // Storage quota or privacy mode restriction; fail gracefully in memory
    }
  }
}

export function PwaInstallBanner() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null)
  const [showIosPrompt, setShowIosPrompt] = useState(false)
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    if (isRunningStandalone() || readDismissedFlag()) {
      setDismissed(true)
      return
    }

    setDismissed(false)

    const ua = window.navigator.userAgent || ""
    const isIos = /iPhone|iPad|iPod/i.test(ua)

    if (isIos) {
      setShowIosPrompt(true)
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault()
      if (isBeforeInstallPromptEvent(event)) {
        setDeferredPrompt(event)
      }
    }

    const handleAppInstalled = () => {
      setDeferredPrompt(null)
      setShowIosPrompt(false)
      setDismissed(true)
    }

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt)
    window.addEventListener("appinstalled", handleAppInstalled)

    return () => {
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt,
      )
      window.removeEventListener("appinstalled", handleAppInstalled)
    }
  }, [])

  const handleDismiss = () => {
    writeDismissedFlag()
    setDismissed(true)
    setDeferredPrompt(null)
    setShowIosPrompt(false)
  }

  const handleInstallClick = async () => {
    if (!deferredPrompt) return
    try {
      await deferredPrompt.prompt()
      const choice = await deferredPrompt.userChoice
      setDeferredPrompt(null)
      if (choice.outcome === "accepted") {
        setDismissed(true)
      }
    } catch (err) {
      if (err instanceof Error) {
        setDeferredPrompt(null)
      }
    }
  }

  if (dismissed || (!deferredPrompt && !showIosPrompt)) {
    return null
  }

  return (
    <aside
      aria-label="Instalar aplicación LANARK"
      className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-50 mx-auto max-w-md rounded-2xl border border-border/80 bg-zinc-950/95 p-3.5 text-foreground shadow-2xl backdrop-blur-md md:bottom-5 md:right-5 md:left-auto"
    >
      {deferredPrompt ? (
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-card text-accent">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1 space-y-2.5">
            <p className="text-xs leading-relaxed text-zinc-200">
              Instala LANARK como aplicación en tu celular para comprar y
              gestionar pedidos más rápido
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={handleInstallClick}
                className="h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <Download className="h-3.5 w-3.5" />
                Instalar App
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleDismiss}
                className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Ahora no
              </Button>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Cerrar aviso de instalación"
            className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-card text-accent">
            <Share className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-xs leading-relaxed text-zinc-200">
              Para instalar LANARK como App en tu iPhone: toca Compartir [⎋] y
              luego &apos;Agregar a inicio&apos; [➕]
            </p>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Share className="h-3 w-3 text-accent" /> Compartir
              </span>
              <span className="inline-flex items-center gap-1">
                <PlusSquare className="h-3 w-3 text-accent" /> Agregar a inicio
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Cerrar aviso de instalación"
            className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </aside>
  )
}
