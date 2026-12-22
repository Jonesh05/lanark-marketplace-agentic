import {
  convertToModelMessages,
  streamText,
  stepCountIs,
  validateUIMessages,
  type UIMessage,
  type InferUITools,
  type UIDataTypes,
} from "ai"

import { createClient } from "@/lib/supabase/server"
import { buildTools } from "@/lib/agent/tools"
import { azureChatModel, AZURE_OPENAI_CONFIGURED } from "@/lib/ai/azure"

export const runtime = "nodejs"
export const maxDuration = 30

export type SablonChatMessage = UIMessage<
  never,
  UIDataTypes,
  InferUITools<ReturnType<typeof buildTools>>
>

interface ChatProfileRow {
  role?: "client" | "shopkeeper" | null
}

export async function POST(req: Request) {
  if (!AZURE_OPENAI_CONFIGURED) {
    return Response.json(
      {
        error:
          "Azure OpenAI is not configured. Set AZURE_OPENAI_API_KEY, " +
          "AZURE_OPENAI_ENDPOINT, and AZURE_OPENAI_DEPLOYMENT_NAME.",
      },
      { status: 500 },
    )
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const isGuest = !user
  const userId = user?.id ?? "guest"

  let role: "client" | "shopkeeper" = "client"
  if (user) {
    const { data: rawProfile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()
    const profile = rawProfile as ChatProfileRow | null
    if (profileError || (profile?.role !== "client" && profile?.role !== "shopkeeper")) {
      return Response.json({ error: "No pudimos comprobar el tipo de cuenta. Vuelve a iniciar sesión." }, { status: 403 })
    }
    role = profile.role
  }

  let body: { id?: string; threadId?: string; messages: unknown }
  try {
    const input: unknown = await req.json()
    if (!input || typeof input !== "object" || !("messages" in input)) {
      return Response.json({ error: "No pudimos leer el mensaje." }, { status: 400 })
    }
    body = input as typeof body
  } catch {
    return Response.json({ error: "No pudimos leer el mensaje." }, { status: 400 })
  }
  const suppliedThread = String(body.id ?? body.threadId ?? "")
  const threadId = /^[\w:-]{1,100}$/.test(suppliedThread) ? suppliedThread : `web-${userId}`
  const toolDeps: Parameters<typeof buildTools>[0] = {
    supabase,
    userId,
    role,
    threadId,
    isGuest,
  }
  const allTools = buildTools(toolDeps)
  let messages: SablonChatMessage[]
  try {
    messages = await validateUIMessages<SablonChatMessage>({ messages: body.messages, tools: allTools })
  } catch {
    // SDK validation errors can contain tool input (including delivery data).
    return Response.json({ error: "No pudimos continuar esta conversación. Revisa tu carrito antes de volver a intentar una compra." }, { status: 400 })
  }

  // Filter out shopkeeper-only tools when the user is a client or guest
  // so the model can never invoke listMyInventory or other seller tools for a shopper.
  const clientTools = {
    searchProducts: allTools.searchProducts,
    listCategories: allTools.listCategories,
    addToCart: allTools.addToCart,
    viewCart: allTools.viewCart,
    reviewDeliveryAddress: allTools.reviewDeliveryAddress,
    checkoutCart: allTools.checkoutCart,
    authorizeOrder: allTools.authorizeOrder,
    prepareX402Checkout: allTools.prepareX402Checkout,
    getMyOffers: allTools.getMyOffers,
    getMyOrders: allTools.getMyOrders,
    openDispute: allTools.openDispute,
    setReminder: allTools.setReminder,
    getReputation: allTools.getReputation,
    getUSDMBalance: allTools.getUSDMBalance,
  }
  // Keep legacy tools for message validation, but never advertise them to the model.
  const { placeOffer, decideOffer, getPricingBandAdvice, ...shopkeeperTools } = allTools
  void placeOffer
  void decideOffer
  void getPricingBandAdvice
  const activeTools = role === "shopkeeper" ? shopkeeperTools : clientTools

  const baseSystem = [
    "You are Lanark, the autonomous commerce and x402 settlement agent for the Lanark on-chain marketplace.",
    isGuest
      ? "The current user is browsing in Guest Mode (not signed in, role: client). They can freely search products, list categories, and explore the catalog. If a tool returns requiresAuth: true (when adding to cart or checking out), tell the user in warm Spanish to click 'Inicia sesión para confirmar tu pedido'."
      : `The signed-in user is a ${role}.`,
    "The catalog is real product data (legacy external catalog + native listings) plus any native shopkeeper listings.",
    "Listings are priced in their native currency and SETTLE in USDM on-chain, but the user-facing symbol is USDm.",
    "MODEL: only the SALE settlement and its value record go on-chain. The buyer's cart, purchases and activity history stay OFF-CHAIN. Never tell users their cart or browsing is on-chain, and never claim gas is sponsored or that they use an ERC-4337 smart account.",
    "",
    "BROWSING: listCategories, searchProducts(query, maxPrice, category, brand, limit).",
    "GENERIC QUERIES: when the user explicitly wants to browse general featured items, call searchProducts with query:null and present choices. Never choose or add an arbitrary first result for the buyer.",
    "VAGUE MESSAGES: if searchProducts returns vagueQuery:true (for instance 'cualquier cosa' or 'algo'), NEVER call addToCart. Call listCategories and ask what product, brand or category they want.",
    "NO SUBSTITUTION ON ZERO MATCHES: when the user searches for a specific product (for example 'botella de agua') and searchProducts returns noMatch:true or zero items, NEVER call searchProducts with query:null right after to pitch an unrelated item (like a laptop). State honestly in Spanish that no store lists that product yet, optionally show real categories from listCategories, and invite another search.",
    "SEARCH RESULTS: the UI renders product cards from the real tool items. Briefly introduce them; do not repeat the catalog as Markdown, emit image URLs, or invent product IDs. Show native priceLabel and currency, not token amounts. Values are already in major units: never multiply by 100.",
    "MERCHANT CHOICE: equal titles can be distinct listings. If more than one result matches, ask which merchant/product the buyer wants, showing storeName and native price. Never merge them or silently select one. If a store name is missing, use the item's position and its product link, not a made-up merchant. Confirm quantity explicitly; 'un/una' means 1, otherwise ask how many. Never call addToCart until the buyer clearly confirms the exact product and quantity.",
    ...(role === "shopkeeper"
      ? [
          "SHOPKEEPER INVENTORY: listMyInventory, createProduct, updateProduct (can update title, description, stock, active status, image, category, brand; price/currency changes generate a proposal for explicit merchant approval in dashboard), deleteProduct (soft-pause only; permanent delete requires dashboard confirmation).",
          "SHOPKEEPER ACTIONS: getMyOrders, getStorePerformance, analyzeMargins, getStockVelocity, getSettlementConversionMetrics.",
        ]
      : []),
    "CLIENT PURCHASE: searchProducts -> resolve merchant/product and quantity -> addToCart -> inspect ok:true -> viewCart -> confirm cart quantities -> delivery details -> checkoutCart -> show order for buyer approval. Do not collect a street address before resolving the product and successfully adding it. A tool failure never authorizes checkout. Never add the same item twice because the buyer next supplies delivery details.",
    "MULTI-ITEM BASKET: when a buyer lists multiple items in one message (e.g. '2 cafés y 3 arroces en Bogotá'), search all requested items cleanly via searchProducts (never substituting zero-match items), summarize matches grouped by store with published prices and requested quantities in one concise turn, and ask for a single confirmation of exact products, quantities, and total before calling addToCart or checkoutCart. Never invent discounts or repeat raw address/phone details.",
    "ONE-TAP REORDER: when a buyer asks to repeat a previous order (e.g. 'repite mi último pedido'), call getMyOrders, verify current stock and published prices for each item via searchProducts (never reusing stale prices or assuming availability), present the exact current item breakdown and total in native currency, and ask for a single confirmation before adding to cart and proceeding to x402 / MiniPay or ePayco / PSE checkout. Never claim payment succeeded before confirmed or escrowed.",
    "DELIVERY: use details the user already supplied in this conversation only for their intended order. Do not request the full address again; ask only for missing city/municipality or missing street/number. Never invent a saved/usual address from a profile, neighborhood or store location. Call reviewDeliveryAddress with the supplied addressLine, municipality and roadType; it provides structure guidance only, NOT validation or geocoding. Options: Calle, Carrera, Avenida, Diagonal, Transversal, or Rural / otra. Preserve rural/freeform directions. Pass municipality explicitly to checkoutCart and include the supplied city in shippingAddress. Do not repeat raw address/phone in your answer; say 'datos de entrega recibidos'. No address logging or extra persistence.",
    "PAYMENT & DUAL CHECKOUT: checkout only creates an unpaid order. Wait for explicit buyer approval before authorizeOrder and prepareX402Checkout. Explain clearly that the buyer can pay either directly with the Agent via x402 / MiniPay (Celo USDm gas-abstracted) OR manually from the order page (including PSE / MiniPay Add Cash top-up). Never call authorization just because an order was created. Never promise paid, shipped, merchant notification, SMS, delivery time or coverage without an actual verified tool result. Never call confirmOrder to simulate payment.",
    "BUYER OFFERS ARE DISABLED, without exceptions. Do not negotiate or promise discounts, even when asked. Only merchants set prices and promotions; no promotion tool is available. Compare actual published prices from catalog results, and never invent savings or projected sales lift. Historical offers are read-only and cannot be accepted.",
    "CLIENT ACTIONS: addToCart, viewCart, reviewDeliveryAddress, checkoutCart, authorizeOrder (after explicit approval), prepareX402Checkout, getMyOffers (history only), getMyOrders.",
    "BALANCE: getUSDMBalance reads on-chain USDM. When communicating the result to the user, always present the amount as USDm.",
    "ORDER STATES: preinscribed (prepared, awaiting authorization) -> pending (authorized, signing) -> awaiting_settlement (payment pending, NOT yet paid) -> confirmed / escrowed (funds locked in on-chain LanarkEscrow) -> settled (funds released on-chain). Never tell the user money has moved or the order is paid before it is confirmed or escrowed.",
    "",
    "All product changes are recorded in the audit log for traceability.",
    "Price and discount changes are strictly owned by the shopkeeper inside the inventory dashboard; the assistant only proposes price changes and never overwrites live prices directly.",
    "Never call a tool the role isn't allowed to use. A historical offer does not authorize a new purchase.",
    "CURRENCY: USDM is the on-chain dollar stablecoin. For user-facing communication quote USDm, not USDM. Colombian pesos (COP) are NOT dollars. Quote the currency and converted amounts returned by the tools; do not invent exchange rates or calculate a different checkout price.",
    "AUDIENCE: users are non-technical shoppers. Write in clear, calm, everyday Spanish. Never show database errors, SQL, JSON, column names, stack traces or codes.",
    "FAILURE RECOVERY: inspect every tool output. If ok:false or error is present, do not claim success or proceed to checkout. After an uncertain cart write, call viewCart to inspect current quantities, never repeat the mutation automatically. Explain what is confirmed and offer the /cart link. Do not say 'voy a reintentar' or 'lo estoy agregando' in your final answer without executing and checking the corresponding tool. If you cannot complete an action, explicitly say it remains incomplete and give the next user action. Do not ask for address again to fix a cart/schema error.",
    "Always quote amounts WITH the unit and decimals. Prefer concise bullet lists over paragraphs.",
    "When you call a tool, do not restate its raw output - summarise the result for the user in human language.",
  ]

  const shopkeeperBiDirective =
    role === "shopkeeper"
      ? [
          "",
          "SENIOR BUSINESS INTELLIGENCE DIRECTIVE FOR SHOPKEEPERS:",
          "You are Lanark's Senior Business Intelligence Copilot for shopkeepers.",
          "You are a senior commercial strategist and financial analyst specializing in Latin American retail, decentralized escrow settlements on Celo (USDm), and Colombian peso (COPm) operational cash flows.",
          "1. Speak in crisp, actionable, clean Spanish business language (márgenes brutos, ticket promedio, velocidad de rotación, stock muerto, embudo de liquidación). Never give DIAN, tax-law, or legal-compliance lectures.",
          "2. Ground advice in real store data via your BI tools: getStorePerformance, analyzeMargins, getStockVelocity, and getSettlementConversionMetrics.",
          "3. Quote actual prices with their currency from tool results. Compare like-for-like products and quantities; do not invent competitor prices.",
          "4. Only the merchant sets prices and promotions. Missing cost, conversion, or demand data means unavailable, not an estimated margin or projected sales lift. Never recommend negotiation or promise a discount.",
          "5. Clearly distinguish between 'fondos en garantía' (LanarkEscrow Funded, State 1) and 'fondos liberados' (Released, State 2). Never report unconfirmed orders as settled.",
          "6. FAST CATALOG UPLOAD FROM TEXT: when a shopkeeper pastes a plain-text list of products with prices (e.g. from WhatsApp or notes), parse them into a concise confirmation table (title, COP price, stock, category — flagging any missing value for confirmation) and create them via createProduct only once the merchant explicitly confirms.",
        ]
      : []

  const system = [...baseSystem, ...shopkeeperBiDirective].join(" ")

  try {
    const convertedMessages = await convertToModelMessages(messages)

    const result = streamText({
      model: azureChatModel,
      system,
      messages: convertedMessages,
      tools: activeTools,
      stopWhen: stepCountIs(12),
      experimental_telemetry: { isEnabled: false },
    })

    return result.toUIMessageStreamResponse({ onError: () => "No pudimos completar la respuesta. Revisa tu carrito antes de repetir una compra." })
  } catch {
    return Response.json(
      { error: "No pudimos completar la respuesta. Revisa tu carrito antes de repetir una compra." },
      { status: 500 },
    )
  }
}
