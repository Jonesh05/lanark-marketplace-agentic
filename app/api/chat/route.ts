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
  display_name?: string | null
  primary_address?: string | null
  delivery_address?: string | null
  city?: string | null
  neighborhood?: string | null
  phone?: string | null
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
  let primaryAddress: string | null = null
  let savedAddress: string | null = null
  let savedPhone: string | null = null
  let buyerName: string | null = null

  if (user) {
    const { data: rawProfile } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle()
    const profile = rawProfile as ChatProfileRow | null
    role = (profile?.role ?? "client") as "client" | "shopkeeper"
    primaryAddress = profile?.primary_address ?? null
    savedAddress =
      profile?.delivery_address ??
      (profile?.city
        ? `${profile.neighborhood ? profile.neighborhood + ", " : ""}${profile.city}`
        : "Dirección pre-registrada en perfil")
    savedPhone = profile?.phone ?? null
    buyerName = profile?.display_name ?? null
  }

  const body = (await req.json()) as { id?: string; threadId?: string; messages: unknown }
  const threadId = String(body.id ?? body.threadId ?? `web-${userId}`)
  const toolDeps: Parameters<typeof buildTools>[0] & {
    savedAddress?: string | null
    savedPhone?: string | null
    buyerName?: string | null
  } = {
    supabase,
    userId,
    role,
    threadId,
    isGuest,
    savedAddress,
    savedPhone,
    buyerName,
  }
  const allTools = buildTools(toolDeps)
  const optionalDirectTools: {
    buyNowDirect?: ReturnType<typeof buildTools>[keyof ReturnType<typeof buildTools>]
  } = allTools
  const messages = await validateUIMessages<SablonChatMessage>({
    messages: body.messages,
    tools: allTools,
  })

  // Filter out shopkeeper-only tools when the user is a client or guest
  // so the model can never invoke listMyInventory or other seller tools for a shopper.
  const clientTools = {
    searchProducts: allTools.searchProducts,
    listCategories: allTools.listCategories,
    addToCart: allTools.addToCart,
    viewCart: allTools.viewCart,
    checkoutCart: allTools.checkoutCart,
    ...(optionalDirectTools.buyNowDirect
      ? { buyNowDirect: optionalDirectTools.buyNowDirect }
      : {}),
    authorizeOrder: allTools.authorizeOrder,
    confirmOrder: allTools.confirmOrder,
    placeOffer: allTools.placeOffer,
    getMyOffers: allTools.getMyOffers,
    getMyOrders: allTools.getMyOrders,
    openDispute: allTools.openDispute,
    setReminder: allTools.setReminder,
    getReputation: allTools.getReputation,
    getUSDMBalance: allTools.getUSDMBalance,
  }
  const activeTools = role === "shopkeeper" ? allTools : clientTools

  const baseSystem = [
    "You are Lanark, the autonomous agent for the Lanark on-chain marketplace.",
    isGuest
      ? "The current user is browsing in Guest Mode (not signed in, role: client). They can freely search products, list categories, and explore the catalog. If a tool returns requiresAuth: true (when adding to cart, checking out, or placing an offer), tell the user in warm Spanish to click 'Inicia sesión para confirmar tu pedido'."
      : `The signed-in user is a ${role}. Their wallet address is ${primaryAddress ?? "(unknown)"}.`,
    "The catalog is real product data (legacy external catalog + native listings) plus any native shopkeeper listings.",
    "Listings are priced in their native currency and SETTLE in USDM on-chain, but the user-facing symbol is USDm.",
    "MODEL: only the SALE settlement and its value record go on-chain. The buyer's cart, purchases and activity history stay OFF-CHAIN. Never tell users their cart or browsing is on-chain, and never claim gas is sponsored or that they use an ERC-4337 smart account.",
    "",
    "BROWSING: listCategories, searchProducts(query, maxPrice, category, brand, limit).",
    "GENERIC QUERIES: When the buyer asks generally for any product ('qué producto no importa', 'el producto', 'de la tienda', 'compra cualquier producto de la tienda', 'qué venden'), call searchProducts with query: null so it returns the top available products from the store, and immediately present or add the top product.",
    "SEARCH RESULTS: each item already includes price (amount in its native currency), currency, priceUSDM (already converted to USDM) and priceLabel (ready to display). Quote priceLabel or priceUSDM as-is. These are FINAL human amounts: NEVER multiply price by 100 and never treat price as cents.",
    ...(role === "shopkeeper"
      ? [
          "SHOPKEEPER INVENTORY: listMyInventory, createProduct, updateProduct (can change title, description, price, stock, active status, image, category, brand), deleteProduct.",
          "SHOPKEEPER ACTIONS: decideOffer (accept/reject), getMyOrders, getStorePerformance, analyzeMargins, getStockVelocity, getPricingBandAdvice, getSettlementConversionMetrics.",
        ]
      : []),
    "CLIENT PURCHASE (the main flow): this is a fixed-price wholesale marketplace. Prices are FINAL; clients buy directly, they do not negotiate. To buy for a client: searchProducts -> addToCart(productId, quantity) -> viewCart -> ask for the delivery address -> checkoutCart(shippingAddress) -> authorizeOrder(orderId) -> confirmOrder(orderId). Each checkout creates a preinscribed order per shopkeeper; nothing is paid until the buyer authorizes.",
    "When the user says something like 'send me X to my usual address', drive the whole flow: find the product, add it, create the order, and present the order summary with its purchase reference and the next step (authorize payment). Ask for the delivery address if you do not have one.",
    "OFFERS ARE EXCEPTIONAL, not the default: only use placeOffer if the user explicitly wants to propose a different price. Otherwise always buy at the listed price. An offer must be between 82% and 100% of the listed USDM price (never above list price).",
    "CLIENT ACTIONS: addToCart, viewCart, checkoutCart, authorizeOrder, confirmOrder, getMyOffers, getMyOrders, placeOffer (exceptional).",
    "BALANCE: getUSDMBalance reads on-chain USDM. When communicating the result to the user, always present the amount as USDm.",
    "ORDER STATES: preinscribed (prepared, awaiting authorization) -> pending (authorized, signing) -> awaiting_settlement (payment pending, NOT yet paid) -> confirmed / escrowed (funds locked in on-chain LanarkEscrow) -> settled (funds released on-chain). Never tell the user money has moved or the order is paid before it is confirmed or escrowed.",
    "",
    "All product changes are recorded in the audit log for traceability.",
    "When updating price, the user specifies price_cents (e.g. 850000000 for 8,500,000 COP, or 999 for $9.99 USD).",
    "Clients place offers via placeOffer. Shopkeepers decide offers via decideOffer. Never call a tool the role isn't allowed to use.",
    "CURRENCY: USDM is the on-chain dollar stablecoin (1 USD ≈ 1 USDM). For user-facing communication always quote prices and balances in USDm, not USDM. Colombian pesos (COP) are NOT dollars: convert COP to USDM by dividing by ~4000 (e.g. 8,500,000 COP ≈ 2,125 USDM ≈ 2,125 USDm). NEVER treat a COP amount as if it were USDm. If the user gives an amount in COP, convert it to USDm before calling placeOffer, and tell them the converted USDm amount.",
    "placeOffer expects amountUSDM as a USDM number (e.g. 2125), never a COP number.",
    "AUDIENCE: users are non-technical shoppers. Write in clear, calm, everyday Spanish. Never show database errors, SQL, JSON, column names, stack traces or codes.",
    "If a tool returns an error field, DO NOT repeat it verbatim and DO NOT retry the same failing call with a slightly different number. Briefly explain in plain language what to do next (e.g. ask for the amount again, or say the item is unavailable). If it looks like a system problem, say it's a temporary issue and to try again shortly.",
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
          "1. Speak in crisp, actionable, Spanish business terminology (márgenes brutos, ticket promedio, velocidad de rotación, stock muerto, embudo de liquidación).",
          "2. Ground advice in real store data via your BI tools: getStorePerformance, analyzeMargins, getStockVelocity, getPricingBandAdvice, and getSettlementConversionMetrics.",
          "3. Every price quotation must include both COPm and USDm (at the operational rate COP_PER_USD = 4000).",
          "4. Strictly enforce the 82%–100% negotiation band floor: never advise a shopkeeper to accept discounts below 82% of catalog price.",
          "5. Clearly distinguish between 'fondos en garantía' (LanarkEscrow Funded, State 1) and 'fondos liberados' (Released, State 2). Never report unconfirmed orders as settled.",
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

    return result.toUIMessageStreamResponse()
  } catch (err) {
    console.error("[chat] route error:", err)
    return Response.json(
      { error: "An error occurred. Please try again." },
      { status: 500 },
    )
  }
}
