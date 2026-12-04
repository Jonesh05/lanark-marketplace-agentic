"use client"

import { useEffect, useState } from "react"
import Link from "next/link"

type Action = {
  id: string
  step: "decide" | "execute" | "confirm" | "error"
  kind: string
  status: "ok" | "failed" | "pending"
  created_at: string
}

// Adaptive polling schedule (ms). Every poll is a Vercel Function invocation,
// so a fixed 4s interval billed ~15 invocations/min per open tab, 24/7, and
// drained the Fluid Active CPU quota. We poll fast only right after activity
// and back off when the agent is idle; hidden tabs never poll.
const FAST_MS = 4_000
const BACKOFF_MS = [15_000, 30_000, 60_000] as const
const ACTIVE_WINDOW_MS = 60_000
const MAX_CONSECUTIVE_ERRORS = 3

const KIND_LABELS: Record<string, string> = {
  search_products: "Buscando catálogo",
  list_categories: "Revisando categorías",
  add_to_cart: "Carrito",
  view_cart: "Revisando carrito",
  checkout_cart: "Creando pedido",
  authorize_order: "Autorizando pago",
  prepare_x402_checkout: "Pago x402",
  get_USDM_balance: "Consultando saldo",
  get_my_orders: "Tus pedidos",
  get_my_offers: "Historial",
  get_store_performance: "Analítica tienda",
}

const STEP_LABELS: Record<Action["step"], string> = {
  decide: "analizando",
  execute: "activo",
  confirm: "listo",
  error: "atención",
}

/**
 * Live indicator of recent agent activity. Polls /api/trace and pulses
 * green when fresh actions land. Makes the agentic operation visible
 * from anywhere in the app.
 */
export function AgentPulse() {
  const [last, setLast] = useState<Action | null>(null)
  const [glow, setGlow] = useState(false)

  useEffect(() => {
    let stopped = false
    let timer: number | null = null
    let prevId: string | null = null
    let lastActivityAt = 0
    let idleStep = 0
    let errors = 0

    function clear(): void {
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }

    function nextDelay(): number {
      if (Date.now() - lastActivityAt < ACTIVE_WINDOW_MS) return FAST_MS
      const delay = BACKOFF_MS[Math.min(idleStep, BACKOFF_MS.length - 1)]
      idleStep += 1
      return delay
    }

    function schedule(): void {
      clear()
      if (stopped || document.visibilityState === "hidden") return
      timer = window.setTimeout(tick, nextDelay())
    }

    async function tick(): Promise<void> {
      if (stopped || document.visibilityState === "hidden") return
      try {
        const res = await fetch("/api/trace?limit=1", { cache: "no-store" })
        if (res.status === 401) {
          // Signed out: nothing to watch. Stop permanently for this mount.
          stopped = true
          return
        }
        if (!res.ok) throw new Error(`trace ${res.status}`)
        errors = 0
        const json = (await res.json()) as { items?: Action[] }
        const next = json.items?.[0] ?? null
        if (next && next.id !== prevId) {
          const isFirstLoad = prevId === null
          prevId = next.id
          setLast(next)
          if (!isFirstLoad) {
            lastActivityAt = Date.now()
            idleStep = 0
            setGlow(true)
            window.setTimeout(() => !stopped && setGlow(false), 1200)
          }
        }
      } catch {
        errors += 1
        if (errors >= MAX_CONSECUTIVE_ERRORS) {
          stopped = true
          return
        }
      }
      schedule()
    }

    function onVisibility(): void {
      if (document.visibilityState === "visible") {
        // Returning to the tab: refresh once, then resume the idle backoff.
        idleStep = 0
        clear()
        void tick()
      } else {
        clear()
      }
    }

    document.addEventListener("visibilitychange", onVisibility)
    void tick()

    return () => {
      stopped = true
      clear()
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])

  return (
    <Link
      href="/app"
      className="hidden items-center gap-2 rounded-full border border-border/60 bg-card/40 px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground transition hover:border-accent/40 hover:text-foreground md:inline-flex"
    >
      <span
        className={`block h-1.5 w-1.5 rounded-full transition-all ${
          glow
            ? "bg-accent shadow-[0_0_12px_2px_oklch(0.84_0.18_142_/_0.6)]"
            : last
              ? "bg-accent"
              : "bg-muted-foreground/40"
        }`}
      />
      <span className="text-foreground">
        {last ? (KIND_LABELS[last.kind] ?? last.kind.replace(/_/g, " ")) : "Agente listo"}
      </span>
      {last && (
        <span className="text-muted-foreground">{STEP_LABELS[last.step] ?? last.step}</span>
      )}
    </Link>
  )
}
