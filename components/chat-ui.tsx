"use client"

import { useState, useRef, useEffect, useId } from "react"
import Link from "next/link"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport, type UIMessage } from "ai"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ArrowUp, Loader2, Sparkles, Wrench, Mic, Square, Lock, X } from "lucide-react"
import { useVoiceInput } from "@/hooks/use-voice-input"
import { extractAuthorizedOrderId } from "@/components/agent-checkout-settle"

const SUGGESTIONS_BY_ROLE: Record<"client" | "shopkeeper", string[]> = {
  client: [
    "Hazme la compra de un producto de la tienda",
    "¿Qué productos tienen disponibles hoy?",
    "Compra mi carrito automáticamente",
    "Muéstrame el estado de mi pedido",
    "¿Cuál es mi saldo en USDm?",
  ],
  shopkeeper: [
    "List my live inventory",
    "Update the price of my MacBook to 8,500,000 COP",
    "Set the stock of my first product to 10",
    "Show me pending offers on my listings",
    "Create a new product: 'Laptop Stand' for $49.99 USD",
  ],
}

interface ChatOrderSummaryItem {
  orderId?: string
  purchaseRef?: string
  total_USDM?: string | number
}

interface ChatPartShape {
  type?: string
  text?: string
  state?: "input-streaming" | "input-available" | "output-available" | "output-error"
  output?: {
    ok?: boolean
    error?: string
    requiresAuth?: boolean
    message?: string
    fallbackUsed?: boolean
    orderId?: string
    purchaseRef?: string
    prepTimeMinutes?: number
    storeName?: string
    orderDate?: string
    total_USDM?: string | number
    total_COPM?: string | number
    orders?: ChatOrderSummaryItem[]
  }
}

export function triggerAuthModal(reason = "Inicia sesión para confirmar tu pedido") {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("lanark:open-auth-modal", {
        detail: { message: reason, next: "/app" },
      }),
    )
  }
}

export function ChatUI({
  role,
  isGuest = false,
  embedded = false,
  onActivity,
  onAuthorizedOrder,
}: {
  role: "client" | "shopkeeper"
  isGuest?: boolean
  embedded?: boolean
  onActivity?: () => void
  onAuthorizedOrder?: (orderId: string) => void
}) {
  const [input, setInput] = useState("")
  const [authModalMessage, setAuthModalMessage] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const threadId = useId()

  const { messages, sendMessage, status, error } = useChat({
    id: threadId,
    transport: new DefaultChatTransport({ api: "/api/chat" }),
  })

  useEffect(() => {
    function handleOpenAuthModal(e: Event) {
      const custom = e as CustomEvent<{ message?: string }>
      setAuthModalMessage(
        custom.detail?.message ?? "Inicia sesión para confirmar tu pedido",
      )
    }
    window.addEventListener("lanark:open-auth-modal", handleOpenAuthModal)
    return () => {
      window.removeEventListener("lanark:open-auth-modal", handleOpenAuthModal)
    }
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    })
  }, [messages, status])

  // Whenever a tool result lands, the surface's state board / trace need
  // to refresh - the DB is the source of truth.
  const lastSig = useRef<string>("")
  const authPromptTriggered = useRef<string>("")
  useEffect(() => {
    const last = messages[messages.length - 1]
    if (!last) return
    const parts = (last.parts ?? []) as ChatPartShape[]
    const toolDone = parts.some(
      (p) =>
        typeof p.type === "string" &&
        p.type.startsWith("tool-") &&
        (p.state === "output-available" || p.state === "output-error"),
    )

    const authPart = parts.find(
      (p) =>
        typeof p.type === "string" &&
        p.type.startsWith("tool-") &&
        p.state === "output-available" &&
        p.output?.requiresAuth === true,
    )
    if (authPart && authPromptTriggered.current !== last.id) {
      authPromptTriggered.current = last.id
      triggerAuthModal(
        authPart.output?.message ?? "Inicia sesión para confirmar tu pedido",
      )
    }

    if (!onActivity) return
    const sig = `${last.id}:${parts.length}:${status}`
    if (toolDone && sig !== lastSig.current) {
      lastSig.current = sig
      onActivity()
    }
    // also fire when a message stream fully ends
    if (status === "ready" && sig !== lastSig.current) {
      lastSig.current = sig
      onActivity()
    }
  }, [messages, status, onActivity])

  // Auto-open wallet after agent authorizes payment on a new order.
  const payTriggered = useRef<string | null>(null)
  useEffect(() => {
    if (!onAuthorizedOrder) return
    const orderId = extractAuthorizedOrderId(messages)
    if (!orderId || payTriggered.current === orderId) return
    payTriggered.current = orderId
    onAuthorizedOrder(orderId)
  }, [messages, onAuthorizedOrder])

  const isStreaming = status === "streaming" || status === "submitted"
  const suggestions = SUGGESTIONS_BY_ROLE[role]

  const voice = useVoiceInput("es-ES")

  function submit() {
    const text = input.trim()
    if (!text || isStreaming) return
    sendMessage({ text })
    setInput("")
  }

  function toggleMic() {
    if (isStreaming) return
    // On a final transcript, send straight away for a frictionless voice
    // purchase; the recognized text is also announced via the live region.
    void voice.start((text) => {
      if (!text) return
      sendMessage({ text })
      setInput("")
    })
  }

  const micStatus = voice.error
    ? voice.error
    : voice.transcribing
      ? "Transcribiendo tu voz…"
      : voice.listening
        ? voice.interim
          ? `Escuchando: ${voice.interim}`
          : "Escuchando… habla ahora."
        : ""

  return (
    <div
      className={`relative flex flex-col ${embedded ? "h-full" : "h-[calc(100svh-3.5rem)]"}`}
    >
      {authModalMessage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="lanark-auth-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-accent/40 bg-card p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-accent">
                <Lock className="h-5 w-5" />
                <h3
                  id="lanark-auth-modal-title"
                  className="font-serif text-lg font-medium text-foreground"
                >
                  Inicia sesión para confirmar tu pedido
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAuthModalMessage(null)}
                aria-label="Cerrar"
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {authModalMessage}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAuthModalMessage(null)}
              >
                Seguir explorando
              </Button>
              <Button asChild size="sm">
                <Link href="/auth/login?next=/app">
                  Inicia sesión para confirmar tu pedido
                </Link>
              </Button>
            </div>
          </div>
        </div>
      )}

      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10">
          {messages.length === 0 && (
            <div className="flex flex-col items-center gap-5 py-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-accent/40 bg-accent/10 text-accent">
                <Sparkles className="h-5 w-5" />
              </div>
              <div className="flex flex-col gap-2">
                <h2 className="font-serif text-3xl tracking-tight">
                  How can the agent help?
                </h2>
                <p className="text-sm text-muted-foreground">
                  Ask about listings, place offers, or check on-chain balances.
                  The agent uses your{" "}
                  {isGuest ? "guest discovery" : "signed-in"} role:{" "}
                  <span className="font-mono uppercase tracking-widest text-accent">
                    {isGuest ? "guest · client" : role}
                  </span>
                </p>
              </div>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    onClick={() => sendMessage({ text: s })}
                    className="rounded-full border border-border/60 bg-card/40 px-3 py-1.5 text-xs text-muted-foreground transition hover:border-accent/40 hover:text-foreground"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <Message
              key={m.id}
              message={m}
              onAuthorizedOrder={onAuthorizedOrder}
            />
          ))}

          {isStreaming && messages[messages.length - 1]?.role === "user" && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Thinking…
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <strong>Error:</strong> {error.message ?? String(error)}
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto w-full max-w-3xl px-4 py-3">
          <div className="flex items-end gap-2 rounded-xl border border-border/60 bg-card/60 p-2 focus-within:border-accent/40">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder={voice.listening ? "Escuchando tu voz…" : "Escribe o habla al agente…"}
              rows={1}
              aria-label="Mensaje para el agente"
              className="min-h-9 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
            />
            {voice.supported && (
              <Button
                size="icon"
                type="button"
                variant={voice.listening ? "default" : "outline"}
                onClick={toggleMic}
                disabled={isStreaming || voice.transcribing}
                aria-label={voice.listening ? "Detener dictado por voz" : "Hablar al agente"}
                aria-pressed={voice.listening}
                title={voice.listening ? "Detener" : "Hablar"}
                className={voice.listening ? "animate-pulse" : ""}
              >
                {voice.transcribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : voice.listening ? (
                  <Square className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </Button>
            )}
            <Button
              size="icon"
              onClick={submit}
              disabled={!input.trim() || isStreaming}
              aria-label="Enviar"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          </div>

          {/* Accessible status: announced to screen readers; also visible. */}
          <p
            aria-live="polite"
            role="status"
            className={`mt-1.5 min-h-[1rem] text-center text-[11px] ${
              voice.error ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {micStatus}
          </p>

          <p className="text-center font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            voz · tools · supabase · viem · celo
          </p>
        </div>
      </div>
    </div>
  )
}

function Message({
  message,
  onAuthorizedOrder,
}: {
  message: UIMessage
  onAuthorizedOrder?: (orderId: string) => void
}) {
  const isUser = message.role === "user"
  const parts = (message.parts ?? []) as ChatPartShape[]
  const text = parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("")

  const toolParts = parts.filter(
    (p) => typeof p.type === "string" && p.type.startsWith("tool-"),
  )

  return (
    <div
      className={`flex flex-col gap-2 ${isUser ? "items-end" : "items-start"}`}
    >
      {toolParts.map((p, i) => (
        <ToolPart key={i} part={p} onAuthorizedOrder={onAuthorizedOrder} />
      ))}
      {text && (
        <div
          className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
            isUser
              ? "bg-foreground text-background"
              : "bg-card text-foreground"
          }`}
        >
          {text}
        </div>
      )}
    </div>
  )
}

function ToolPart({
  part,
  onAuthorizedOrder,
}: {
  part: ChatPartShape
  onAuthorizedOrder?: (orderId: string) => void
}) {
  const name = String(part.type ?? "").replace(/^tool-/, "")
  const state = part.state ?? "input-available"

  // Human-readable label per tool, so non-technical users see an action, not
  // an internal function name.
  const labels: Record<string, string> = {
    searchProducts: "Buscando productos",
    listCategories: "Revisando categorías",
    addToCart: "Agregando a tu carrito",
    viewCart: "Revisando tu carrito",
    buyNowDirect: "Preparando compra inmediata",
    checkoutCart: "Creando tu orden",
    authorizeOrder: "Autorizando el pago",
    confirmOrder: "Confirmando tu orden",
    placeOffer: "Enviando tu oferta",
    getMyOffers: "Consultando tus ofertas",
    getMyOrders: "Consultando tus pedidos",
    decideOffer: "Respondiendo la oferta",
    listMyInventory: "Revisando tu inventario",
    createProduct: "Publicando producto",
    updateProduct: "Actualizando producto",
    deleteProduct: "Quitando producto",
    getUSDMBalance: "Consultando tu saldo",
    openDispute: "Abriendo disputa",
    setReminder: "Programando recordatorio",
    getReputation: "Consultando reputación",
    getStorePerformance: "Analizando rendimiento de tienda",
    analyzeMargins: "Analizando márgenes",
    getStockVelocity: "Evaluando rotación de inventario",
    getPricingBandAdvice: "Calculando banda de precios",
    getSettlementConversionMetrics: "Auditando liquidación on-chain",
  }
  const label = labels[name] ?? "Procesando"

  // Never render raw tool output (it may contain DB/SQL detail). Only show a
  // calm status; the assistant message carries the human explanation.
  const out = part.output
  const requiresAuth = Boolean(out?.requiresAuth)
  const isError = !requiresAuth && (state === "output-error" || Boolean(out?.error))

  const isOrderTool =
    part.type === "tool-buyNowDirect" ||
    part.type === "tool-checkoutCart" ||
    part.type === "tool-authorizeOrder"
  const orderId = out?.orderId ?? out?.orders?.[0]?.orderId
  const showOrderCard =
    isOrderTool &&
    state === "output-available" &&
    out?.ok === true &&
    Boolean(orderId)

  const purchaseRef =
    out?.purchaseRef ??
    out?.orders?.[0]?.purchaseRef ??
    (orderId ? "LNK-" + String(orderId).slice(0, 8).toUpperCase() : "")
  const prepTimeMinutes = out?.prepTimeMinutes ?? 30
  const storeName = out?.storeName ?? "Comercio Verificado"
  const orderDate =
    out?.orderDate ??
    new Date().toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })
  const totalUsdm = out?.total_USDM ?? out?.orders?.[0]?.total_USDM
  const totalCopm = out?.total_COPM

  return (
    <div className="flex max-w-[85%] flex-col gap-2">
      <div className="rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Wrench className="h-3 w-3" />
          <span className="text-[11px] text-foreground">{label}</span>
          <span className="font-mono text-[9px] uppercase tracking-widest text-accent">
            {state === "output-available"
              ? requiresAuth
                ? "requiere ingreso"
                : isError
                  ? "sin éxito"
                  : "listo"
              : state === "output-error"
                ? "sin éxito"
                : "…"}
          </span>
        </div>
      </div>

      {showOrderCard && orderId && (
        <div className="flex flex-col gap-3 rounded-2xl border border-accent/50 bg-card/90 p-4 text-xs shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
            <span className="rounded-full bg-accent/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-accent">
              ORDEN GENERADA · {purchaseRef}
            </span>
            <span className="font-mono text-[10px] text-muted-foreground">
              ⏱ Tiempo estimado: ~{prepTimeMinutes} min
            </span>
          </div>

          <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-3">
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Tienda
              </span>
              <span className="font-medium text-foreground">{storeName}</span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Fecha
              </span>
              <span className="font-medium text-foreground">{orderDate}</span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Total
              </span>
              <span className="font-mono font-semibold text-foreground">
                {totalUsdm !== undefined ? `${totalUsdm} USDm` : "Pendiente"}
                {totalCopm !== undefined ? ` / ${totalCopm}` : ""}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-xl border border-border/50 bg-background/60 p-2.5 text-[11px] text-muted-foreground">
            <span>✓ Vendedor notificado (venta en preparación)</span>
            <span>📲 SMS / WhatsApp enviado a tu número registrado</span>
            <span>🔓 Orden liberada para pago único (sin duplicados)</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button asChild size="sm" className="h-8 text-xs">
              <Link href={"/dashboard?pay=" + orderId}>
                Ir a Pagar Orden ({purchaseRef}) ↗
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 border-accent/40 text-xs"
              onClick={() => onAuthorizedOrder?.(orderId)}
            >
              Pagar Aquí Ahora
            </Button>
          </div>
        </div>
      )}

      {requiresAuth && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-accent/40 bg-accent/10 p-3.5 text-xs">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <Lock className="h-3.5 w-3.5 text-accent" />
            <span>Inicia sesión para confirmar tu pedido</span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {out?.message ??
              "Inicia sesión para confirmar tu pedido o agregar productos a tu carrito."}
          </p>
          <div className="flex items-center gap-2">
            <Button
              asChild
              size="sm"
              className="h-7 text-[11px]"
              onClick={() =>
                triggerAuthModal(
                  out?.message ?? "Inicia sesión para confirmar tu pedido",
                )
              }
            >
              <Link href="/auth/login?next=/app">
                Inicia sesión para confirmar tu pedido
              </Link>
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
