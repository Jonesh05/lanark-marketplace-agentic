/**
 * LANARK Phase 1+ Evolution — Test Fixtures & Domain Model Helpers
 * Shared domain logic, value objects, cryptographic adapters, and schemas
 * for the opaque-box test suite (node:test).
 */

import crypto from "node:crypto"
import { z } from "zod"
import { parseUnits, formatUnits, getAddress, isAddress, keccak256, stringToBytes, concat } from "viem"

// ============================================================================
// 1. Canonical Domain Constants (PROJECT.md & lib/celo.ts)
// ============================================================================
export const CELO_CHAIN_ID = 42220
export const CELO_SEPOLIA_CHAIN_ID = 11142220
export const CANONICAL_USDM_TOKEN = "0x765DE816845861e75A25fCA122bb6898B8B1282a"
export const CANONICAL_USDM_ADDRESS = CANONICAL_USDM_TOKEN
export const USDM_DECIMALS = 18
export const SETTLEMENT_SYMBOL = "USDm"
export const DEFAULT_COP_PER_USD = 4000
export const MICRO_TO_WEI_FACTOR = 1000000000000n // 10^12
export const EVM_TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/
export const COLOMBIAN_PHONE_RE = /^(\+57)?[3]\d{9}$/

// ============================================================================
// 2. Pricing & 18-Decimal Wei Math
// ============================================================================
export function USDMToWei(amount) {
  if (amount === null || amount === undefined || amount === "") {
    throw new Error("invalid_amount: amount is empty")
  }
  const s = typeof amount === "number" ? amount.toFixed(18) : String(amount).trim()
  const num = Number(s)
  if (!Number.isFinite(num) || num < 0) {
    throw new Error("invalid_amount: amount must be non-negative finite number")
  }
  return parseUnits(s, USDM_DECIMALS)
}

export function USDMWeiToHuman(wei) {
  if (wei === null || wei === undefined || wei === "") return "0.00"
  try {
    const v = typeof wei === "bigint" ? wei : BigInt(typeof wei === "number" ? Math.trunc(wei) : wei)
    return Number(formatUnits(v, USDM_DECIMALS)).toFixed(2)
  } catch {
    return "0.00"
  }
}

export function priceMajor(priceCents) {
  const n = Number(priceCents)
  return Number.isFinite(n) ? n / 100 : 0
}

export function productUSDM(priceCents, currency, priceUSDM, copRate = DEFAULT_COP_PER_USD) {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      return parseFloat(raw)
    }
  }
  const major = priceMajor(priceCents)
  const rate = currency === "COP" ? copRate : 1
  return major / rate
}

export function productUnitPriceWei(priceCents, currency, priceUSDM, copRate = DEFAULT_COP_PER_USD) {
  if (priceUSDM !== null && priceUSDM !== undefined && String(priceUSDM).trim() !== "") {
    const raw = String(priceUSDM).trim()
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      return parseUnits(raw, USDM_DECIMALS)
    }
  }
  const human = productUSDM(priceCents, currency, null, copRate)
  if (!Number.isFinite(human) || human < 0) {
    throw new Error("invalid_price: human amount is negative or non-finite")
  }
  if (human === 0) return 0n
  return USDMToWei(human)
}

export function microToWei(micro) {
  const v = typeof micro === "bigint" ? micro : BigInt(Math.round(Number(micro) || 0))
  return v * MICRO_TO_WEI_FACTOR
}

export function validateNegotiationBand(listWei, offerWei) {
  if (listWei <= 0n) {
    return { valid: false, reason: "unpriced_item", error: "Product has no valid listing price." }
  }
  if (offerWei <= 0n) {
    return { valid: false, reason: "non_positive_offer", error: "Offer must be greater than zero." }
  }
  const floorWei = (listWei * 82n) / 100n
  if (offerWei > listWei) {
    return {
      valid: false,
      reason: "above_list_price",
      error: `Tu oferta no puede superar el precio de lista (${formatUnits(listWei, USDM_DECIMALS)} USDm).`,
      floorWei,
      ceilingWei: listWei,
    }
  }
  if (offerWei < floorWei) {
    return {
      valid: false,
      reason: "below_floor",
      error: `La oferta mínima para este producto es ${formatUnits(floorWei, USDM_DECIMALS)} USDm (82% del precio de lista).`,
      floorWei,
      ceilingWei: listWei,
    }
  }
  return { valid: true, floorWei, ceilingWei: listWei }
}

// ============================================================================
// 3. x402 Protocol & Verification
// ============================================================================
export function isPaymentSpecSignable(spec) {
  if (!spec || typeof spec !== "object") return false
  if (!spec.payee || typeof spec.payee !== "string" || !isAddress(spec.payee)) return false
  const n = Number(spec.amount)
  return Number.isFinite(n) && n > 0
}

export function normalizePaymentSpec(raw) {
  const root = raw && (raw.payment_spec ?? raw.payment ?? raw)
  const spec = root && typeof root === "object" ? root : {}

  const amount = String(spec.amount ?? spec.value ?? spec.price ?? "0")
  const currency = String(spec.currency ?? spec.token ?? "USDm")
  const payee = String(spec.payee ?? spec.payee_address ?? spec.merchant ?? "")
  const facilitator = spec.facilitator ?? spec.facilitator_address
  const memo = spec.memo ?? spec.note

  return {
    amount,
    currency,
    payee,
    ...(facilitator ? { facilitator: String(facilitator) } : {}),
    ...(memo ? { memo: String(memo) } : {}),
    raw: spec,
  }
}

export function generateX402Challenge({
  orderId,
  amountWei,
  escrowAddress,
  memo = "LANARK Escrow Settlement",
  deadlineSeconds = 3600,
}) {
  if (!orderId || typeof orderId !== "string") {
    throw new Error("invalid_order_id: orderId must be a non-empty string")
  }
  const wei = typeof amountWei === "bigint" ? amountWei : BigInt(amountWei)
  if (wei <= 0n) {
    throw new Error("invalid_amount_wei: amountWei must be strictly greater than 0")
  }
  if (!escrowAddress || !isAddress(escrowAddress)) {
    throw new Error("invalid_escrow_address: escrowAddress must be a valid EVM address")
  }

  const checksummedPayee = getAddress(escrowAddress)
  const amountHuman = Number(formatUnits(wei, USDM_DECIMALS)).toFixed(2)
  const deadline = Math.floor(Date.now() / 1000) + deadlineSeconds

  const paymentSpec = {
    x402Version: "1.0",
    orderId,
    amountWei: wei.toString(),
    amountHuman,
    currency: "USDm",
    accepts: [
      {
        scheme: "exact",
        network: "celo",
        chainId: CELO_CHAIN_ID,
        token: CANONICAL_USDM_TOKEN,
        symbol: "USDm",
        decimals: USDM_DECIMALS,
        amountWei: wei.toString(),
        amountHuman,
        payee: checksummedPayee,
        orderId,
        deadline,
        memo,
      },
    ],
  }

  const encodedHeader = Buffer.from(JSON.stringify(paymentSpec)).toString("base64")

  return {
    status: 402,
    headers: {
      "Content-Type": "application/json",
      "PAYMENT-REQUIRED": encodedHeader,
    },
    body: paymentSpec,
  }
}

export function parsePaymentHeader(headerValue) {
  if (!headerValue || typeof headerValue !== "string" || !headerValue.trim()) {
    return { ok: false, error: "missing_payment_header" }
  }
  const trimmed = headerValue.trim()

  if (EVM_TX_HASH_RE.test(trimmed)) {
    return { ok: true, txHash: trimmed }
  }

  try {
    const parsed = JSON.parse(trimmed)
    if (parsed && typeof parsed === "object" && parsed.txHash && EVM_TX_HASH_RE.test(parsed.txHash)) {
      return { ok: true, txHash: parsed.txHash, payload: parsed }
    }
  } catch { }

  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8")
    const parsed = JSON.parse(decoded)
    if (parsed && typeof parsed === "object" && parsed.txHash && EVM_TX_HASH_RE.test(parsed.txHash)) {
      return { ok: true, txHash: parsed.txHash, payload: parsed }
    }
  } catch { }

  return { ok: false, error: "malformed_payment_header" }
}

export async function verifyPaymentProof({ order, headerValue, receiptOracle }) {
  if (order.status === "escrowed" || order.status === "settled") {
    return {
      status: 200,
      body: {
        ok: true,
        idempotent: true,
        orderId: order.id,
        orderStatus: order.status,
        txHash: order.deposit_tx_hash ?? order.tx_hash,
      },
    }
  }

  const parsed = parsePaymentHeader(headerValue)
  if (!parsed.ok) {
    if (parsed.error === "missing_payment_header") {
      const challenge = generateX402Challenge({
        orderId: order.id,
        amountWei: order.total_USDM_wei,
        escrowAddress: order.escrow_address,
      })
      return { status: 402, headers: challenge.headers, body: challenge.body }
    }
    return {
      status: 400,
      body: { ok: false, error: "invalid_payment_header", details: parsed.error },
    }
  }

  const { txHash } = parsed
  const receipt = await receiptOracle(txHash)
  if (!receipt) {
    return { status: 422, body: { ok: false, error: "transaction_not_found", txHash } }
  }

  if (receipt.status !== 1 && receipt.status !== "0x1") {
    return { status: 422, body: { ok: false, error: "transaction_reverted", txHash } }
  }

  const targetContract = getAddress(receipt.to)
  const expectedEscrow = getAddress(order.escrow_address)
  if (targetContract !== expectedEscrow) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "invalid_escrow_target",
        expected: expectedEscrow,
        actual: targetContract,
      },
    }
  }

  const depositedWei = BigInt(receipt.depositedAmountWei ?? "0")
  const expectedWei = BigInt(order.total_USDM_wei)
  if (depositedWei < expectedWei) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "insufficient_deposit_amount",
        expectedWei: expectedWei.toString(),
        depositedWei: depositedWei.toString(),
      },
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      orderId: order.id,
      status: "escrowed",
      txHash,
      escrowState: 1, // State.Funded
      verifiedAt: new Date().toISOString(),
    },
  }
}

// ============================================================================
// 4. Zero-PII Encrypted Delivery Vault
// ============================================================================
const VAULT_ALGORITHM = "aes-256-gcm"
const VAULT_IV_LENGTH = 12
const VAULT_AUTH_TAG_LENGTH = 16

export function normalizeAddress(addr) {
  if (!addr || typeof addr !== "string") return ""
  return addr.trim().toLowerCase().replace(/\s+/g, " ")
}

export function normalizePhone(phone) {
  if (!phone || typeof phone !== "string") return ""
  const cleaned = phone.trim().replace(/[\s\-\(\)]/g, "")
  if (cleaned.startsWith("+")) return cleaned
  if (/^3\d{9}$/.test(cleaned)) return `+57${cleaned}`
  return cleaned
}

export function computeSaltedHash(value, userSalt) {
  if (!userSalt || typeof userSalt !== "string" || userSalt.trim().length < 16) {
    throw new Error("invalid_salt: salt must be at least 16 characters")
  }
  if (!value || typeof value !== "string" || !value.trim()) {
    throw new Error("invalid_input: value to hash must be a non-empty string")
  }

  const saltBytes = stringToBytes(userSalt.trim())
  const valueBytes = stringToBytes(value.trim())
  const combined = concat([saltBytes, stringToBytes(":"), valueBytes])
  return keccak256(combined)
}

export function encryptVaultData(data, masterKey) {
  if (!masterKey || masterKey.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }
  if (!data || typeof data !== "object") {
    throw new Error("invalid_data: data must be a non-empty object")
  }

  const plaintext = JSON.stringify(data)
  const iv = crypto.randomBytes(VAULT_IV_LENGTH)
  const cipher = crypto.createCipheriv(VAULT_ALGORITHM, masterKey, iv, { authTagLength: VAULT_AUTH_TAG_LENGTH })

  let ciphertext = cipher.update(plaintext, "utf8", "hex")
  ciphertext += cipher.final("hex")
  const authTag = cipher.getAuthTag()

  return {
    ciphertext,
    iv: iv.toString("hex"),
    authTag: authTag.toString("hex"),
  }
}

export function decryptVaultData(encrypted, masterKey) {
  if (!masterKey || masterKey.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }
  const { ciphertext, iv, authTag } = encrypted
  if (!ciphertext || !iv || !authTag) {
    throw new Error("invalid_payload: ciphertext, iv, and authTag are required")
  }

  const ivBuf = Buffer.from(iv, "hex")
  const authTagBuf = Buffer.from(authTag, "hex")
  const decipher = crypto.createDecipheriv(VAULT_ALGORITHM, masterKey, ivBuf, { authTagLength: VAULT_AUTH_TAG_LENGTH })
  decipher.setAuthTag(authTagBuf)

  let plaintext = decipher.update(ciphertext, "hex", "utf8")
  plaintext += decipher.final("utf8")

  return JSON.parse(plaintext)
}

export function maskPhone(phone) {
  if (!phone || typeof phone !== "string") return "+57 *** ** **"
  const norm = normalizePhone(phone)
  if (norm.length <= 6) return norm
  const prefix = norm.slice(0, 3)
  const suffix = norm.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

export function maskAddress(_address) {
  return "Dirección guardada ✓"
}

export function authorizeVaultAccess({ role, userId, order }) {
  if (role === "client" && order.buyer_id === userId) {
    return { authorized: true }
  }
  if (role === "system_worker" || role === "arbiter") {
    return { authorized: true }
  }
  if (role === "shopkeeper" && order.shopkeeper_id === userId) {
    const fundedStates = ["escrowed", "packed", "dispatched", "delivered", "settled"]
    if (fundedStates.includes(order.status)) {
      return { authorized: true }
    }
    return {
      authorized: false,
      reason: "order_not_funded",
      error: "Delivery details are locked until order is funded in escrow.",
    }
  }
  return { authorized: false, reason: "unauthorized", error: "Unauthorized access to delivery vault." }
}

// ============================================================================
// 5. NotificationPort & ARC Webhooks
// ============================================================================
export const SUPPORTED_LIFECYCLE_EVENTS = [
  "order.accepted",
  "order.preparing",
  "order.packed",
  "order.dispatched",
  "order.delivered",
  "order.settled",
]

export function signArcPayload(payloadString, secret) {
  if (!secret || typeof secret !== "string" || !secret.trim()) {
    throw new Error("missing_webhook_secret: secret is required to sign webhook payload")
  }
  const hmac = crypto.createHmac("sha256", secret.trim())
  hmac.update(payloadString, "utf8")
  const digest = hmac.digest("hex")
  return `sha256=${digest}`
}

export function verifyArcSignature(payloadString, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false
  if (!signatureHeader.startsWith("sha256=")) return false

  const providedHex = signatureHeader.slice(7)
  if (providedHex.length !== 64) return false

  const hmac = crypto.createHmac("sha256", secret.trim())
  hmac.update(payloadString, "utf8")
  const expectedHex = hmac.digest("hex")

  try {
    const providedBuf = Buffer.from(providedHex, "hex")
    const expectedBuf = Buffer.from(expectedHex, "hex")
    if (providedBuf.length !== expectedBuf.length) return false
    return crypto.timingSafeEqual(providedBuf, expectedBuf)
  } catch {
    return false
  }
}

export function resolveHonestDeliveryStatus(notificationResult) {
  if (!notificationResult) return "Aviso no iniciado"
  if (notificationResult.ok && notificationResult.status === "dispatched") {
    return "Aviso enviado ✓"
  }
  if (notificationResult.status === "skipped" || notificationResult.error === "provider_not_configured") {
    return "Aviso pendiente (sin proveedor configurado)"
  }
  if (notificationResult.status === "failed") {
    return "Aviso no entregado (error de red)"
  }
  return "Aviso en cola"
}

export class ArcWebhookNotificationPort {
  constructor(config = {}) {
    this.webhookUrl = config.webhookUrl || null
    this.webhookSecret = config.webhookSecret || null
    this.transport = config.transport || (async () => ({ ok: true, status: 200 }))
  }

  async dispatch(event) {
    if (!event || typeof event !== "object") {
      return { ok: false, status: "failed", error: "invalid_event: event payload must be an object" }
    }
    if (!event.orderId) {
      return { ok: false, status: "failed", error: "invalid_event: missing orderId" }
    }
    if (!event.eventType || !SUPPORTED_LIFECYCLE_EVENTS.includes(event.eventType)) {
      return { ok: false, status: "failed", error: `invalid_event: unsupported eventType ${event.eventType}` }
    }

    if (!this.webhookUrl) {
      return {
        ok: false,
        status: "skipped",
        error: "provider_not_configured",
        details: "No ARC_WEBHOOK_URL configured; notifications recorded as queued/skipped.",
      }
    }

    const payload = {
      id: crypto.randomUUID(),
      timestamp: event.timestamp || new Date().toISOString(),
      eventType: event.eventType,
      orderId: event.orderId,
      status: event.status,
      escrowAddress: event.escrowAddress,
      amountWei: event.amountWei,
      metadata: event.metadata || {},
    }

    const payloadString = JSON.stringify(payload)
    const headers = { "Content-Type": "application/json" }

    if (this.webhookSecret) {
      headers["X-ARC-Signature"] = signArcPayload(payloadString, this.webhookSecret)
    }

    try {
      const res = await this.transport(this.webhookUrl, {
        method: "POST",
        headers,
        body: payloadString,
      })

      if (!res.ok) {
        return {
          ok: false,
          status: "failed",
          error: `webhook_endpoint_error: HTTP ${res.status}`,
        }
      }

      return {
        ok: true,
        status: "dispatched",
        eventId: payload.id,
        signature: headers["X-ARC-Signature"] ?? null,
      }
    } catch (err) {
      return {
        ok: false,
        status: "failed",
        error: err instanceof Error ? err.message : "network_dispatch_error",
      }
    }
  }
}

// ============================================================================
// 6. Shopkeeper Onboarding & BI AI Copilot Schemas
// ============================================================================
export const ShopkeeperStoreSchema = z.object({
  storeName: z.string().trim().min(3).max(60),
  category: z.enum(["bodega", "restaurante", "farmacia", "panaderia", "tecnologia", "moda", "otro"]),
  address: z.string().trim().min(5).max(150),
  phone: z.string().trim().refine((val) => COLOMBIAN_PHONE_RE.test(val.replace(/[\s\-]/g, "")), {
    message: "Debe ser un número móvil colombiano válido (+57 o 10 dígitos iniciando en 3)",
  }),
  payoutAddress: z.string().trim().refine((val) => isAddress(val), {
    message: "Debe ser una dirección EVM válida (0x... 40 caracteres)",
  }),
})

export const CatalogItemSchema = z.object({
  title: z.string().trim().min(2).max(100),
  priceCents: z.number().int().positive(),
  currency: z.enum(["COP", "USD"]),
  priceUSDM: z.string().trim().regex(/^\d+(\.\d{1,18})?$/).optional(),
  minNegotiationPct: z.number().min(82).max(100).default(82),
  stock: z.number().int().nonnegative().default(0),
})

export const GetStorePerformanceInputSchema = z.object({
  storeId: z.string().uuid(),
  timeRange: z.enum(["24h", "7d", "30d", "all"]),
})

export function calculateStorePerformance(orders, timeRange) {
  const filtered = orders.filter((o) => {
    if (timeRange === "all") return true
    const hours = (Date.now() - new Date(o.createdAt).getTime()) / (1000 * 60 * 60)
    if (timeRange === "24h") return hours <= 24
    if (timeRange === "7d") return hours <= 24 * 7
    if (timeRange === "30d") return hours <= 24 * 30
    return true
  })

  const totalOrders = filtered.length
  const settledOrders = filtered.filter((o) => o.status === "settled" || o.status === "escrowed")
  const gmvWei = settledOrders.reduce((sum, o) => sum + BigInt(o.totalUSDMWei || "0"), 0n)
  const gmvUSDM = Number(gmvWei / 10000000000000000n) / 100

  const aovUSDM = totalOrders > 0 ? Number((gmvUSDM / totalOrders).toFixed(2)) : 0
  const conversionRatePct = totalOrders > 0 ? Number(((settledOrders.length / totalOrders) * 100).toFixed(1)) : 0

  return {
    timeRange,
    totalOrders,
    settledCount: settledOrders.length,
    gmvUSDM,
    aovUSDM,
    conversionRatePct,
  }
}

export const AnalyzeMarginsInputSchema = z.object({
  storeId: z.string().uuid(),
  productId: z.string().uuid().optional(),
})

export function calculateProductMargin({ costUSDM, sellingPriceUSDM, targetMarginPct = 35 }) {
  if (sellingPriceUSDM <= 0) {
    throw new Error("invalid_price: selling price must be greater than zero")
  }
  const grossProfit = sellingPriceUSDM - costUSDM
  const grossMarginPct = Number(((grossProfit / sellingPriceUSDM) * 100).toFixed(1))
  const suggestedPriceUSDM = Number((costUSDM / (1 - targetMarginPct / 100)).toFixed(2))

  return {
    costUSDM,
    sellingPriceUSDM,
    grossProfit: Number(grossProfit.toFixed(2)),
    grossMarginPct,
    isHealthy: grossMarginPct >= targetMarginPct,
    targetMarginPct,
    suggestedPriceUSDM,
  }
}

export const GetStockVelocityInputSchema = z.object({
  storeId: z.string().uuid(),
  thresholdDays: z.number().int().min(1).max(90).default(7),
})

export function calculateStockVelocity({ currentStock, unitsSoldLast30Days, thresholdDays = 7 }) {
  const dailyRunRate = unitsSoldLast30Days / 30
  const runoutDays = dailyRunRate > 0 ? Number((currentStock / dailyRunRate).toFixed(1)) : 999

  let reorderUrgency = "low"
  if (currentStock === 0) {
    reorderUrgency = "critical_out_of_stock"
  } else if (runoutDays <= thresholdDays) {
    reorderUrgency = "high"
  } else if (runoutDays <= thresholdDays * 2) {
    reorderUrgency = "medium"
  }

  return {
    currentStock,
    dailyRunRate: Number(dailyRunRate.toFixed(2)),
    runoutDays,
    reorderUrgency,
  }
}

export const GetPricingBandAdviceInputSchema = z.object({
  productId: z.string().uuid(),
  currentPriceUSDM: z.number().positive(),
  competitorAvgUSDM: z.number().positive().optional(),
})

export function calculatePricingBandAdvice({ currentPriceUSDM, competitorAvgUSDM }) {
  const floor82 = Number((currentPriceUSDM * 0.82).toFixed(2))
  const ceiling100 = currentPriceUSDM

  let optimalPrice = currentPriceUSDM
  let expectedLiftPct = 0

  if (competitorAvgUSDM && competitorAvgUSDM < currentPriceUSDM) {
    const target = Math.max(floor82 * 1.05, competitorAvgUSDM)
    optimalPrice = Number(target.toFixed(2))
    expectedLiftPct = 18.5
  } else {
    expectedLiftPct = 5.0
  }

  return {
    floor82,
    ceiling100,
    optimalPrice,
    expectedLiftPct,
    negotiationBandActive: true,
  }
}

export const GetSettlementConversionMetricsInputSchema = z.object({
  storeId: z.string().uuid(),
})

export function calculateSettlementMetrics(orders) {
  const total = orders.length
  if (total === 0) {
    return {
      totalInitiated: 0,
      totalEscrowed: 0,
      totalSettled: 0,
      conversionRatePct: 0,
      disputeRatePct: 0,
      avgReleaseMinutes: 0,
    }
  }

  const escrowed = orders.filter((o) =>
    ["escrowed", "packed", "dispatched", "delivered", "settled", "disputed", "refunded"].includes(o.status),
  )
  const settled = orders.filter((o) => o.status === "settled")
  const disputed = orders.filter((o) => o.status === "disputed")

  const totalReleaseTimeMinutes = settled.reduce((sum, o) => {
    if (o.escrowedAt && o.settledAt) {
      const diffMs = new Date(o.settledAt).getTime() - new Date(o.escrowedAt).getTime()
      return sum + diffMs / (1000 * 60)
    }
    return sum
  }, 0)

  const avgReleaseMinutes = settled.length > 0 ? Number((totalReleaseTimeMinutes / settled.length).toFixed(1)) : 0
  const conversionRatePct = Number(((settled.length / total) * 100).toFixed(1))
  const disputeRatePct = Number(((disputed.length / total) * 100).toFixed(1))

  return {
    totalInitiated: total,
    totalEscrowed: escrowed.length,
    totalSettled: settled.length,
    conversionRatePct,
    disputeRatePct,
    avgReleaseMinutes,
  }
}
