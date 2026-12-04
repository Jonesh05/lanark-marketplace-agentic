"use client"

import { useState, useRef, useEffect, useId, type SVGProps } from "react"
import Link from "next/link"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport, type UIMessage } from "ai"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ChatIcon as Sparkles, CloseIcon as X } from "@/components/brand/icons"
import { useVoiceInput } from "@/hooks/use-voice-input"
import { extractAuthorizedOrderId } from "@/components/agent-checkout-settle"

function ChatGlyph({ kind, ...props }: SVGProps<SVGSVGElement> & { kind: "send" | "loading" | "mic" | "stop" | "lock" }) {
  const paths = {
    send: <path d="M12 19V5m-6 6 6-6 6 6" />,
    loading: <path d="M20 12a8 8 0 1 1-8-8" />,
    mic: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M6 11v1a6 6 0 0 0 12 0v-1M12 18v3m-3 0h6" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="1" />,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{paths[kind]}</svg>
}
const ArrowUp = (props: SVGProps<SVGSVGElement>) => <ChatGlyph kind="send" {...props} />
const Loader2 = (props: SVGProps<SVGSVGElement>) => <ChatGlyph kind="loading" {...props} />
const Mic = (props: SVGProps<SVGSVGElement>) => <ChatGlyph kind="mic" {...props} />
const Square = (props: SVGProps<SVGSVGElement>) => <ChatGlyph kind="stop" {...props} />
const Lock = (props: SVGProps<SVGSVGElement>) => <ChatGlyph kind="lock" {...props} />

const SUGGESTIONS_BY_ROLE: Record<"client" | "shopkeeper", string[]> = {
  client: [
    "Armar un pedido rápido",
    "Repetir mi último pedido",
    "Ver categorías disponibles",
    "¿Cómo pago con x402 o PSE?",
  ],
  shopkeeper: [
    "Subir lista de productos",
    "Resumen de caja y garantía",
    "Productos con stock bajo",
    "Ver mis pedidos pendientes",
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
    noMatch?: boolean
    vagueQuery?: boolean
    searchedQuery?: string
    x402Endpoint?: string
    manualCheckoutUrl?: string
    minipayAddCashUrl?: string
    amountUSDM?: string
    amountCOPm?: string
    alreadyPaid?: boolean
    orderId?: string
    purchaseRef?: string
    prepTimeMinutes?: number
    storeName?: string
    orderDate?: string
    total_USDM?: string | number
    total_COPM?: string | number
    orders?: ChatOrderSummaryItem[]
    items?: unknown[]
    quantity?: number
    addedQuantity?: number
    prompts?: string[]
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
                  ¿Qué necesitas resolver?
                </h2>
                <p className="text-sm text-muted-foreground">
                  {role === "shopkeeper"
                    ? "Consulta tu inventario, revisa ventas o prepara un cambio de precio."
                    : "Encuentra productos, compara precios y consulta tus pedidos."}{" "}
                  <span className="sr-only">
                  Acceso:{" "}
                  <span className="font-mono uppercase tracking-widest text-accent">
                    {isGuest ? "visitante" : role === "shopkeeper" ? "comerciante" : "comprador"}
                  </span>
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
              onReply={(text) => sendMessage({ text })}
              busy={isStreaming}
            />
          ))}

          {isStreaming && messages[messages.length - 1]?.role === "user" && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Consultando…
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              No pudimos completar la respuesta. Revisa tu carrito antes de repetir una compra.
              <Link href="/cart" className="ml-2 inline-flex min-h-11 items-center underline">Ver carrito</Link>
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
              placeholder={voice.listening ? "Escuchando tu voz…" : "¿En qué te ayudo?"}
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
            Tú revisas el pedido y confirmas el pago.
          </p>
        </div>
      </div>
    </div>
  )
}

function Message({
  message,
  onAuthorizedOrder,
  onReply,
  busy,
}: {
  message: UIMessage
  onAuthorizedOrder?: (orderId: string) => void
  onReply: (text: string) => void
  busy: boolean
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
  const lastPurchase = [...toolParts].reverse().find((part) =>
    part.type === "tool-addToCart" || part.type === "tool-checkoutCart",
  )
  const purchaseFailed = lastPurchase && !lastPurchase.output?.requiresAuth &&
    lastPurchase.output?.error !== "delivery_details_incomplete" &&
    (lastPurchase.state === "output-error" || Boolean(lastPurchase.output?.error) || lastPurchase.output?.ok === false)

  return (
    <div
      className={`flex flex-col gap-2 ${isUser ? "items-end" : "items-start"}`}
    >
      {toolParts.map((p, i) => (
        <ToolPart key={i} part={p} onAuthorizedOrder={onAuthorizedOrder} onReply={onReply} busy={busy} />
      ))}
      {text && (
        <div
          className={`min-w-0 max-w-[95%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-base leading-relaxed [overflow-wrap:anywhere] sm:max-w-[85%] ${
            isUser
              ? "bg-foreground text-background"
              : "bg-card text-foreground"
          }`}
        >
          {isUser ? text : <SafeAssistantText text={purchaseFailed
            ? "No pude confirmar esta acción. Revisa el carrito con las opciones de arriba antes de continuar; no se confirmó ningún pago."
            : text} />}
        </div>
      )}
    </div>
  )
}

/** Text only: no raw HTML, image loads, or arbitrary model-authored links. */
export function SafeAssistantText({ text }: { text: string }) {
  const clean = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_match, label: string) => /imagen|image|foto/i.test(label) ? "" : label)
    .replace(/https?:\/\/[^\s<>]+/g, "")
  return <>{clean.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**")
      ? <strong key={index} className="font-semibold">{part.slice(2, -2)}</strong>
      : <span key={index}>{part}</span>,
  )}</>
}

interface CatalogChoice {
  id: string
  title: string
  priceLabel: string
  storeName: string | null
  stock: number
  price: number
  purchasable: boolean
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function catalogChoices(items: unknown[] | undefined): CatalogChoice[] {
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    if (!item || typeof item !== "object") return []
    const row = item as Record<string, unknown>
    if (typeof row.id !== "string" || !UUID.test(row.id) || typeof row.title !== "string" ||
      typeof row.priceLabel !== "string" || typeof row.price !== "number" || !Number.isFinite(row.price) ||
      typeof row.stock !== "number" || !Number.isSafeInteger(row.stock)) return []
    return [{ id: row.id, title: row.title, priceLabel: row.priceLabel, price: row.price,
      stock: row.stock, purchasable: row.purchasable === true,
      storeName: typeof row.storeName === "string" ? row.storeName : null }]
  })
}

function ToolPart({
  part,
  onAuthorizedOrder,
  onReply,
  busy,
}: {
  part: ChatPartShape
  onAuthorizedOrder?: (orderId: string) => void
  onReply: (text: string) => void
  busy: boolean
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
    reviewDeliveryAddress: "Revisando datos de entrega",
    checkoutCart: "Creando tu orden",
    authorizeOrder: "Autorizando el pago",
    prepareX402Checkout: "Preparando pago x402",
    confirmOrder: "Confirmando tu orden",
    placeOffer: "Las contraofertas ya no están disponibles",
    getMyOffers: "Consultando el historial de ofertas",
    getMyOrders: "Consultando tus pedidos",
    decideOffer: "Las contraofertas ya no están disponibles",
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
    getSettlementConversionMetrics: "Revisando pagos confirmados",
  }
  const label = labels[name] ?? "Procesando"

  // Never render raw tool output (it may contain DB/SQL detail). Only show a
  // calm status; the assistant message carries the human explanation.
  const out = part.output
  const requiresAuth = Boolean(out?.requiresAuth)
  const isError = !requiresAuth && (state === "output-error" || Boolean(out?.error))

  const isOrderTool =
    part.type === "tool-checkoutCart" ||
    part.type === "tool-authorizeOrder" ||
    part.type === "tool-prepareX402Checkout"
  const orders = (out?.orders ?? (out?.orderId ? [{ orderId: out.orderId, purchaseRef: out.purchaseRef }] : []))
    .filter((order) => typeof order.orderId === "string" && UUID.test(order.orderId))
  const showOrderCard = isOrderTool && state === "output-available" && out?.ok === true
  const choices = name === "searchProducts" && state === "output-available" && !isError
    ? catalogChoices(out?.items) : []
  const isVagueSearch = name === "searchProducts" && Boolean(out?.vagueQuery)
  const isNoMatchSearch = name === "searchProducts" && Boolean(out?.noMatch)

  return (
    <div className="flex w-full min-w-0 max-w-2xl flex-col gap-3">
      <div className="border-l-2 border-accent/50 px-3 py-2 text-sm">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <span className="text-sm text-foreground">{label}</span>
          <span className="text-xs text-accent">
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

      {choices.length > 0 && (
        <ol aria-label="Productos encontrados" className="divide-y divide-border border-y border-border">
          {choices.map((product, index) => (
            <li key={product.id} className="min-w-0 py-4">
              <p className="mb-1 text-sm text-muted-foreground">Opción {index + 1} · {product.storeName || "Tienda sin nombre publicado"}</p>
              <Link href={`/marketplace/${product.id}`} className="inline-flex min-h-11 items-center break-words text-base font-medium underline-offset-4 hover:underline">{product.title}</Link>
              <p className="mt-1 break-words text-xl font-semibold">{product.priceLabel}</p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button type="button" disabled={busy || !product.purchasable}
                  onClick={() => onReply(`Elijo la opción ${index + 1}: «${product.title}»${product.storeName ? ` de «${product.storeName}»` : ""}. Quiero 1 unidad.`)}
                  className="min-h-11 rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground disabled:opacity-50">
                  {product.purchasable ? "Elegir 1 unidad" : product.price <= 0 ? "Precio no disponible" : "No disponible"}
                </button>
                <Link href={`/marketplace/${product.id}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">Ver producto</Link>
              </div>
            </li>
          ))}
        </ol>
      )}
      {name === "searchProducts" && state === "output-available" && !isError && choices.length === 0 && (
        <div className="rounded-lg border border-border/60 bg-card/40 px-3.5 py-2.5 text-sm text-muted-foreground">
          {isVagueSearch ? (
            <p>Indícame qué artículo, marca o categoría te interesa buscar (o pídelo como «ver categorías»).</p>
          ) : isNoMatchSearch ? (
            <p>
              No hay coincidencias publicadas para{out?.searchedQuery ? ` «${out.searchedQuery}»` : " esa búsqueda"} en este momento.
            </p>
          ) : (
            <p>No encontramos productos con esos filtros. Prueba otro nombre.</p>
          )}
        </div>
      )}
      {isError && (
        <div role="status" className="text-sm leading-relaxed text-muted-foreground">
          <p>No se completó esta acción. {name === "addToCart" ? "Revisa las unidades de tu carrito antes de volver a agregar el producto. No necesitas enviar tu dirección otra vez." : "Revisa la información antes de continuar."}</p>
          {(name === "addToCart" || name === "checkoutCart" || name === "viewCart") && (
            <div className="mt-2 flex flex-wrap gap-4">
              <Link href="/cart" className="inline-flex min-h-11 items-center text-accent underline underline-offset-4">Abrir carrito</Link>
              <button type="button" disabled={busy} onClick={() => onReply("Revisa mi carrito y dime las cantidades actuales. No agregues más productos ni crees una orden todavía.")} className="min-h-11 text-accent underline underline-offset-4 disabled:opacity-50">Revisar aquí</button>
            </div>
          )}
        </div>
      )}
      {name === "addToCart" && out?.ok === true && (
        <p role="status" className="text-sm">{out.addedQuantity} {out.addedQuantity === 1 ? "unidad agregada" : "unidades agregadas"}. <Link href="/cart" className="inline-flex min-h-11 items-center text-accent underline underline-offset-4">Revisar carrito</Link></p>
      )}
      {(name === "reviewDeliveryAddress" || out?.error === "delivery_details_incomplete") && state === "output-available" && (
        <div className="text-sm leading-relaxed text-muted-foreground">
          {out?.prompts?.map((prompt, index) => <p key={index} className="mb-2 text-base text-foreground">{prompt}</p>)}
          <p>Revisión de estructura únicamente; no confirma ubicación ni cobertura de entrega.</p>
        </div>
      )}
      {showOrderCard && orders.map((order) => (
        <div key={order.orderId} className="border-t border-border py-4">
          <p className="text-base font-medium">
            {out?.alreadyPaid ? "Pedido protegido en garantía" : "Pedido preparado"}
            {order.purchaseRef ? ` · ${order.purchaseRef}` : ""}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {out?.alreadyPaid
              ? "El depósito ya está asegurado en garantía on-chain."
              : "El pago sigue pendiente. Elige cómo prefieres pagar: directo con Agente x402 / MiniPay o desde el checkout manual (incluyendo recarga por PSE)."}
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            {(name === "authorizeOrder" || name === "prepareX402Checkout") && !out?.alreadyPaid && onAuthorizedOrder && (
              <button
                type="button"
                className="min-h-11 rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground hover:bg-accent/90"
                onClick={() => onAuthorizedOrder(order.orderId!)}
              >
                Pagar con Agente x402 / MiniPay
              </button>
            )}
            <Link
              href={`/dashboard?pay=${order.orderId}`}
              className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm text-foreground hover:border-accent"
            >
              Checkout manual / PSE
            </Link>
            {out?.minipayAddCashUrl && !out?.alreadyPaid && (
              <a
                href={out.minipayAddCashUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4"
              >
                Recargar MiniPay ↗
              </a>
            )}
          </div>
        </div>
      ))}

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
