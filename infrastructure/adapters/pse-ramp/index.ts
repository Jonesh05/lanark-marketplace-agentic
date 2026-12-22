import { createHmac, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"
import { z } from "zod"
import {
  assertNonBancolombiaProvider,
  COLOMBIAN_PSE_BANKS,
  ForbiddenBankProviderError,
  PSE_DIRECT_PROVIDERS,
  type ColombianPseBank,
  type PseDirectProviderId,
  type PseProviderAvailability,
  type PseRampInitiationInput,
  type PseRampInitiationResult,
  type PseRampPort,
} from "@/domain/ports/pse-ramp.port"
import { MINIPAY_ADD_CASH_URL } from "@/infrastructure/adapters/x402/celo-x402.adapter"

const EPAYCO_DEV_FALLBACK_IP = "190.0.0.1"

export interface PseSandboxTokenPayload {
  orderId: string
  orderRef: string
  userId: string
  provider: PseDirectProviderId
  bankCode: string
  bankName: string
  copAmount: number
  externalRef: string
  returnUrl: string
  exp: number
}

const PseSandboxTokenPayloadSchema = z.object({
  orderId: z.string().uuid(),
  orderRef: z.string().trim().min(1).max(120),
  userId: z.string().trim().min(1).max(128),
  provider: z.enum(PSE_DIRECT_PROVIDERS),
  bankCode: z.string().trim().min(2).max(16),
  bankName: z.string().trim().min(2).max(100),
  copAmount: z.number().finite().positive(),
  externalRef: z.string().trim().min(1).max(200),
  returnUrl: z.string().trim().min(1).max(1000),
  exp: z.number().int().positive(),
})

const KoyweAuthResponseSchema = z.object({
  token: z.string().optional(),
  accessToken: z.string().optional(),
  access_token: z.string().optional(),
})

const KoyweOrderResponseSchema = z.object({
  orderId: z.string().optional(),
  id: z.string().optional(),
  paymentUrl: z.string().url().optional(),
  checkoutUrl: z.string().url().optional(),
  redirectUrl: z.string().url().optional(),
})

const BlindPayPayinResponseSchema = z.object({
  id: z.string(),
  checkout_url: z.string().url().optional(),
  payment_url: z.string().url().optional(),
  hosted_url: z.string().url().optional(),
})

const EpaycoLoginDataSchema = z.object({
  token: z.string().trim().min(1).optional(),
  access_token: z.string().trim().min(1).optional(),
  bearer_token: z.string().trim().min(1).optional(),
  token_apify: z.string().trim().min(1).optional(),
  error: z.string().optional(),
  message: z.string().optional(),
  textResponse: z.string().optional(),
})

const EpaycoLoginSchema = z.object({
  token: z.string().trim().min(1).optional(),
  access_token: z.string().trim().min(1).optional(),
  bearer_token: z.string().trim().min(1).optional(),
  token_apify: z.string().trim().min(1).optional(),
  status: z.boolean().optional(),
  success: z.boolean().optional(),
  error: z.string().optional(),
  message: z.string().optional(),
  textResponse: z.string().optional(),
  titleResponse: z.string().optional(),
  data: z.unknown().optional(),
})

const EpaycoPseDataSchema = z.object({
  ref_payco: z.union([z.string(), z.number()]).optional(),
  urlbanco: z.string().trim().url().optional(),
  transactionID: z.union([z.string(), z.number()]).optional(),
  message: z.string().optional(),
  description: z.string().optional(),
  error: z.unknown().optional(),
  errors: z.unknown().optional(),
})

const EpaycoPseSchema = z.object({
  success: z.boolean().optional(),
  status: z.boolean().optional(),
  data: z.unknown().optional(),
  titleResponse: z.string().optional(),
  textResponse: z.string().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
})

function sanitizeEnvValue(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let value = raw.trim()
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1).trim()
  }
  return value || undefined
}

function readSanitizedEnvVar(name: string): string | undefined {
  return sanitizeEnvValue(process.env[name])
}

function sanitizeGatewayErrorText(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined
  const collapsed = raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [redacted]")
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, "Basic [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-jwt]")
    .replace(/\s+/g, " ")
    .trim()
  if (!collapsed) return undefined
  return collapsed.slice(0, 200)
}

function extractEpaycoNestedError(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw
  if (Array.isArray(raw)) {
    const items = Array.from(
      new Set(
        raw
          .map((item) => extractEpaycoNestedError(item))
          .filter((msg): msg is string => Boolean(msg))
          .map((msg) => msg.trim()),
      ),
    )
    return items.length > 0 ? items.join("; ") : undefined
  }
  if (!raw || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  if (typeof record.errorMessage === "string") return record.errorMessage
  if (typeof record.message === "string") return record.message
  if (Array.isArray(record.errores)) {
    const messages = Array.from(
      new Set(
        record.errores
          .map((item) => {
            if (typeof item === "string") return item
            if (item && typeof item === "object") {
              const entry = item as Record<string, unknown>
              if (typeof entry.errorMessage === "string") return entry.errorMessage
              if (typeof entry.message === "string") return entry.message
            }
            return undefined
          })
          .filter((msg): msg is string => Boolean(msg))
          .map((msg) => msg.trim()),
      ),
    )
    if (messages.length > 0) return messages.join("; ")
  }
  if (record.errors !== undefined) {
    const nested = extractEpaycoNestedError(record.errors)
    if (nested) return nested
  }
  // ePayco APIFY validation errors can be a map: { cellPhone: ["The cellPhone field is required."] }
  const fieldMessages: string[] = []
  for (const [key, val] of Object.entries(record)) {
    if (key === "totalErrors" || key === "codError") continue
    if (typeof val === "string" && val.trim()) {
      fieldMessages.push(`${key}: ${val.trim()}`)
    } else if (Array.isArray(val)) {
      const joined = val
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .join(", ")
      if (joined) fieldMessages.push(`${key}: ${joined}`)
    }
  }
  if (fieldMessages.length > 0) return fieldMessages.join("; ")
  return undefined
}

function envVarPresent(name: string): boolean {
  return Boolean(readSanitizedEnvVar(name))
}

function resolveKoyweSecret(): string | undefined {
  const primary = process.env.KOYWE_SECRET?.trim()
  if (primary) return primary
  const fallback = process.env.KOYWE_CLIENT_SECRET?.trim()
  return fallback || undefined
}

function formatGatewayError(err: unknown, providerLabel: string): string {
  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    return `${providerLabel} tardó demasiado en responder. Intenta nuevamente en unos segundos.`
  }
  return err instanceof Error ? err.message : `Error comunicando con ${providerLabel}`
}

function isLoopbackOrUnspecifiedIp(ip: string): boolean {
  const lower = ip.toLowerCase()
  return (
    lower === "127.0.0.1" ||
    lower.startsWith("127.") ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "::" ||
    lower === "0:0:0:0:0:0:0:1" ||
    lower === "0:0:0:0:0:0:0:0"
  )
}

function resolveEpaycoClientIp(rawIp?: string | null): string {
  const trimmed = rawIp?.trim()
  if (!trimmed) {
    return EPAYCO_DEV_FALLBACK_IP
  }
  const normalized = trimmed.toLowerCase().startsWith("::ffff:")
    ? trimmed.slice(7)
    : trimmed
  if (isIP(normalized) === 0 || isLoopbackOrUnspecifiedIp(normalized)) {
    return EPAYCO_DEV_FALLBACK_IP
  }
  return normalized
}

export function isPseSandboxEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.PSE_SANDBOX_MODE?.trim().toLowerCase() === "true"
  )
}

function resolvePseSandboxSecret(): string {
  if (process.env.NODE_ENV === "production") {
    throw new Error("PSE sandbox tokens are strictly forbidden in production.")
  }
  return (
    process.env.PSE_SANDBOX_SECRET?.trim() ||
    process.env.PSE_WEBHOOK_SECRET?.trim() ||
    process.env.VAULT_SERVER_SECRET?.trim() ||
    "lanark-dev-pse-sandbox-key"
  )
}

export function signPseSandboxToken(payload: PseSandboxTokenPayload): string {
  const secret = resolvePseSandboxSecret()
  assertNonBancolombiaProvider({
    provider: payload.provider,
    bankCode: payload.bankCode,
    bankName: payload.bankName,
  })
  const parsed = PseSandboxTokenPayloadSchema.parse(payload)
  const encoded = Buffer.from(JSON.stringify(parsed), "utf8").toString("base64url")
  const signature = createHmac("sha256", secret)
    .update(encoded, "utf8")
    .digest("base64url")
  return `${encoded}.${signature}`
}

export function verifyPseSandboxToken(
  token: string | null | undefined,
): PseSandboxTokenPayload | null {
  const secret = resolvePseSandboxSecret()
  if (!token || typeof token !== "string") {
    return null
  }
  const trimmed = token.trim()
  const parts = trimmed.split(".")
  if (parts.length !== 2) {
    return null
  }
  const [encoded, providedSig] = parts
  if (
    !encoded ||
    !providedSig ||
    !/^[A-Za-z0-9_-]+$/.test(encoded) ||
    !/^[A-Za-z0-9_-]+$/.test(providedSig)
  ) {
    return null
  }

  const expectedBuf = createHmac("sha256", secret)
    .update(encoded, "utf8")
    .digest()
  const providedBuf = Buffer.from(providedSig, "base64url")
  if (
    expectedBuf.length !== providedBuf.length ||
    providedBuf.toString("base64url") !== providedSig ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return null
  }

  let decoded: unknown
  try {
    const jsonText = Buffer.from(encoded, "base64url").toString("utf8")
    decoded = JSON.parse(jsonText)
  } catch {
    return null
  }

  const parsed = PseSandboxTokenPayloadSchema.safeParse(decoded)
  if (!parsed.success) {
    return null
  }
  if (parsed.data.exp <= Date.now()) {
    return null
  }

  try {
    assertNonBancolombiaProvider({
      provider: parsed.data.provider,
      bankCode: parsed.data.bankCode,
      bankName: parsed.data.bankName,
    })
  } catch {
    return null
  }

  return parsed.data
}

export function getPseProviderAvailability(): PseProviderAvailability[] {
  const epaycoMissing = ["EPAYCO_PUBLIC_KEY", "EPAYCO_PRIVATE_KEY"].filter(
    (k) => !envVarPresent(k),
  )
  const koyweMissing: string[] = []
  if (!envVarPresent("KOYWE_CLIENT_ID")) {
    koyweMissing.push("KOYWE_CLIENT_ID")
  }
  if (!resolveKoyweSecret()) {
    koyweMissing.push("KOYWE_SECRET")
  }
  const blindpayMissing = ["BLINDPAY_API_KEY", "BLINDPAY_INSTANCE_ID"].filter(
    (k) => !envVarPresent(k),
  )

  return [
    {
      id: "epayco_davivienda",
      label: "ePayco / Davivienda PSE",
      description:
        "Pasarela PSE directa vía ACH Colombia respaldada por Davivienda (sin Wompi).",
      configured: epaycoMissing.length === 0,
      missingEnvVars: epaycoMissing,
      requiresApiCredentials: true,
    },
    {
      id: "koywe",
      label: "Koywe PSE (Celo Directo)",
      description:
        "Recarga pesos por PSE (ACH Colombia) directo a USDm/USDC en Celo.",
      configured: koyweMissing.length === 0,
      missingEnvVars: koyweMissing,
      requiresApiCredentials: true,
    },
    {
      id: "blindpay",
      label: "BlindPay PSE",
      description:
        "Rampa estable COP → Celo vía PSE para billeteras MiniPay y cuentas en Colombia.",
      configured: blindpayMissing.length === 0,
      missingEnvVars: blindpayMissing,
      requiresApiCredentials: true,
    },
    {
      id: "eldorado_minipay",
      label: "MiniPay Add Cash / El Dorado P2P",
      description:
        "Recarga guiada de billetera Web3 dentro de MiniPay (no es pasarela bancaria PSE directa).",
      configured: true,
      missingEnvVars: [],
      requiresApiCredentials: false,
    },
  ]
}

async function initiateKoywePse(
  input: PseRampInitiationInput,
): Promise<PseRampInitiationResult> {
  const clientId = process.env.KOYWE_CLIENT_ID?.trim()
  const clientSecret = resolveKoyweSecret()
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      error: "provider_credentials_required",
      provider: "koywe",
      message:
        "Faltan credenciales de Koywe (KOYWE_CLIENT_ID y KOYWE_SECRET) para abrir PSE automatizado.",
      missingEnvVars: ["KOYWE_CLIENT_ID", "KOYWE_SECRET"],
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }

  const baseUrl = (
    process.env.KOYWE_API_URL?.trim() || "https://api.koywe.com"
  ).replace(/\/+$/, "")

  try {
    const authRes = await fetch(`${baseUrl}/rest/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId, secret: clientSecret }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    const authJson: unknown = await authRes.json().catch(() => null)
    const authParsed = KoyweAuthResponseSchema.safeParse(authJson)
    const bearer =
      authParsed.success
        ? authParsed.data.token ??
          authParsed.data.accessToken ??
          authParsed.data.access_token
        : undefined
    if (!authRes.ok || !bearer) {
      return {
        ok: false,
        error: "provider_api_error",
        provider: "koywe",
        message: "Koywe no pudo autenticar las credenciales configuradas.",
        fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
      }
    }

    const orderRef = input.orderRef?.trim() || undefined
    const externalId = orderRef || input.orderId
    const webhookUrl = input.webhookUrl?.trim() || undefined

    const orderRes = await fetch(`${baseUrl}/rest/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({
        amountIn: input.copAmount,
        symbolIn: "COP",
        symbolOut: "USDC",
        paymentMethodId: "PSE",
        bankCode: input.bankCode,
        destinationAddress: input.walletAddress || undefined,
        email: input.payerEmail,
        documentType: input.payerDocumentType,
        documentNumber: input.payerDocumentNumber,
        externalId,
        orderRef,
        redirectUrl: input.returnUrl,
        ...(webhookUrl ? { webhookUrl } : {}),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    const orderJson: unknown = await orderRes.json().catch(() => null)
    const orderParsed = KoyweOrderResponseSchema.safeParse(orderJson)
    const checkoutUrl = orderParsed.success
      ? orderParsed.data.paymentUrl ??
        orderParsed.data.checkoutUrl ??
        orderParsed.data.redirectUrl
      : undefined

    if (!orderRes.ok || !checkoutUrl) {
      return {
        ok: false,
        error: "provider_api_error",
        provider: "koywe",
        message: "Koywe no retornó una URL de pago PSE válida.",
        fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
      }
    }

    return {
      ok: true,
      mode: "provider_checkout",
      provider: "koywe",
      checkoutUrl,
      externalRef:
        (orderParsed.success && (orderParsed.data.orderId ?? orderParsed.data.id)) ||
        `koywe_${input.orderId}`,
      copAmount: input.copAmount,
      usdmAmount: input.usdmAmount,
    }
  } catch (err) {
    return {
      ok: false,
      error: "provider_api_error",
      provider: "koywe",
      message: formatGatewayError(err, "Koywe PSE"),
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }
}

async function initiateBlindPayPse(
  input: PseRampInitiationInput,
): Promise<PseRampInitiationResult> {
  const apiKey = process.env.BLINDPAY_API_KEY?.trim()
  const instanceId = process.env.BLINDPAY_INSTANCE_ID?.trim()
  if (!apiKey || !instanceId) {
    return {
      ok: false,
      error: "provider_credentials_required",
      provider: "blindpay",
      message:
        "Faltan credenciales de BlindPay (BLINDPAY_API_KEY y BLINDPAY_INSTANCE_ID) para abrir PSE.",
      missingEnvVars: ["BLINDPAY_API_KEY", "BLINDPAY_INSTANCE_ID"],
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }

  const baseUrl = (
    process.env.BLINDPAY_API_URL?.trim() || "https://api.blindpay.com/v1"
  ).replace(/\/+$/, "")

  try {
    const externalId = input.orderRef?.trim() || input.orderId
    const webhookUrl = input.webhookUrl?.trim() || undefined

    const res = await fetch(`${baseUrl}/instances/${instanceId}/payins`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        payment_method: "pse",
        currency: "COP",
        amount: Math.round(input.copAmount),
        bank_code: input.bankCode,
        network: "celo",
        token: "USDM",
        wallet_address: input.walletAddress || undefined,
        reference_id: input.orderId,
        externalId,
        redirect_url: input.returnUrl,
        ...(webhookUrl
          ? {
              webhookUrl,
              notification_url: webhookUrl,
            }
          : {}),
        payer: {
          email: input.payerEmail,
          document_type: input.payerDocumentType,
          document_number: input.payerDocumentNumber,
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    const json: unknown = await res.json().catch(() => null)
    const parsed = BlindPayPayinResponseSchema.safeParse(json)
    const url = parsed.success
      ? parsed.data.checkout_url ?? parsed.data.payment_url ?? parsed.data.hosted_url
      : undefined
    if (!res.ok || !url || !parsed.success) {
      return {
        ok: false,
        error: "provider_api_error",
        provider: "blindpay",
        message: "BlindPay no pudo generar el enlace de pago PSE.",
        fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
      }
    }
    return {
      ok: true,
      mode: "provider_checkout",
      provider: "blindpay",
      checkoutUrl: url,
      externalRef: parsed.data.id,
      copAmount: input.copAmount,
      usdmAmount: input.usdmAmount,
    }
  } catch (err) {
    return {
      ok: false,
      error: "provider_api_error",
      provider: "blindpay",
      message: formatGatewayError(err, "BlindPay PSE"),
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }
}

const EPAYCO_MERCHANT_ID_PATTERN = /^[0-9]{4,20}$/

const EpaycoSplitParamsSchema = z.object({
  grossCopAmount: z.number().finite().positive(),
  receiverMerchantId: z.string().trim().regex(EPAYCO_MERCHANT_ID_PATTERN),
  primaryMerchantId: z.string().trim().regex(EPAYCO_MERCHANT_ID_PATTERN),
  feeBps: z.number().int().min(0).max(9_999),
})

export interface EpaycoSplitReceiver {
  id: string
  total: string
  iva: string
  base_iva: string
  fee: string
}

export interface EpaycoSplitPayload {
  splitpayment: "true"
  split_app_id: string
  split_merchant_id: string
  split_type: "01"
  split_primary_receiver: string
  split_primary_receiver_fee: string
  split_rule: "multiple"
  split_receivers: [EpaycoSplitReceiver]
}

export interface BuildEpaycoSplitPayloadParams {
  grossCopAmount: number
  /** Authoritative net order COP (excluding PSE network gateway surcharge). When supplied, platform feeBps is calculated strictly over netOrderCop. */
  netOrderCop?: number | null
  receiverMerchantId?: string | null
  primaryMerchantId?: string | null
  feeBps?: number
  enabled?: boolean
}

export type EpaycoPseInitiationInput = PseRampInitiationInput & {
  splitReceiverMerchantId?: string | null
}

/**
 * Builds ePayco's official Split Payments payload (`split_type: "01"`, fixed COP)
 * when Split Payments are explicitly enabled and both platform (`EPAYCO_P_CUST_ID`)
 * and merchant receiver IDs are valid numeric ePayco merchant IDs.
 * Returns `null` when disabled or incomplete so single-account PSE works unchanged.
 */
export function buildEpaycoSplitPayload(
  params: BuildEpaycoSplitPayloadParams,
): EpaycoSplitPayload | null {
  const isEnabled =
    params.enabled ?? process.env.EPAYCO_SPLIT_ENABLED?.trim() === "true"
  if (!isEnabled) return null

  const parsed = EpaycoSplitParamsSchema.safeParse({
    grossCopAmount: params.grossCopAmount,
    receiverMerchantId: params.receiverMerchantId ?? "",
    primaryMerchantId:
      params.primaryMerchantId ?? readSanitizedEnvVar("EPAYCO_P_CUST_ID") ?? "",
    feeBps: params.feeBps ?? 100,
  })
  if (!parsed.success) return null

  const grossCop = Math.round(parsed.data.grossCopAmount)
  if (grossCop <= 0) return null

  const feeBaseCop =
    typeof params.netOrderCop === "number" &&
    Number.isFinite(params.netOrderCop) &&
    params.netOrderCop > 0
      ? Math.min(Math.round(params.netOrderCop), grossCop)
      : grossCop

  const platformFeeCop = Math.round((feeBaseCop * parsed.data.feeBps) / 10_000)
  const merchantNetCop = grossCop - platformFeeCop
  if (
    platformFeeCop < 0 ||
    merchantNetCop <= 0 ||
    merchantNetCop + platformFeeCop !== grossCop
  ) {
    return null
  }

  const primaryId = parsed.data.primaryMerchantId
  const receiverId = parsed.data.receiverMerchantId

  return {
    splitpayment: "true",
    split_app_id: primaryId,
    split_merchant_id: primaryId,
    split_type: "01",
    split_primary_receiver: primaryId,
    split_primary_receiver_fee: String(platformFeeCop),
    split_rule: "multiple",
    split_receivers: [
      {
        id: receiverId,
        total: String(merchantNetCop),
        iva: "0",
        base_iva: String(merchantNetCop),
        fee: String(platformFeeCop),
      },
    ],
  }
}

const EPAYCO_APIFY_LOGIN_URL = "https://apify.epayco.co/login"
const EPAYCO_SECURE_AUTH_LOGIN_URL = "https://api.secure.payco.co/v1/auth/login"

function extractEpaycoLoginResult(loginJson: unknown): {
  jwt: string | undefined
  detail: string | undefined
} {
  const loginParsed = EpaycoLoginSchema.safeParse(loginJson)
  if (!loginParsed.success) {
    return { jwt: undefined, detail: undefined }
  }
  const loginDataParsed =
    loginParsed.data.data !== undefined
      ? EpaycoLoginDataSchema.safeParse(loginParsed.data.data)
      : null
  const loginData = loginDataParsed?.success ? loginDataParsed.data : undefined
  const jwt =
    loginParsed.data.token ??
    loginParsed.data.access_token ??
    loginParsed.data.bearer_token ??
    loginParsed.data.token_apify ??
    loginData?.token ??
    loginData?.access_token ??
    loginData?.bearer_token ??
    loginData?.token_apify

  const rawError =
    loginParsed.data.textResponse ??
    loginParsed.data.message ??
    loginParsed.data.error ??
    loginData?.textResponse ??
    loginData?.message ??
    loginData?.error ??
    loginParsed.data.titleResponse

  return {
    jwt,
    detail: sanitizeGatewayErrorText(rawError),
  }
}

function detectEpaycoKeyMisconfiguration(
  pubKey: string,
  privKey: string,
): string | undefined {
  const pCustId = readSanitizedEnvVar("EPAYCO_P_CUST_ID")
  const pKey = readSanitizedEnvVar("EPAYCO_P_KEY")

  if (pubKey === privKey) {
    return "EPAYCO_PUBLIC_KEY y EPAYCO_PRIVATE_KEY tienen el mismo valor. Copia el par PUBLIC_KEY y PRIVATE_KEY por separado desde Dashboard ePayco → Integraciones → Llaves API."
  }
  if (
    (pCustId && (pubKey === pCustId || privKey === pCustId)) ||
    (pKey && (pubKey === pKey || privKey === pKey))
  ) {
    return "Detectamos que EPAYCO_P_CUST_ID o EPAYCO_P_KEY fue colocado en EPAYCO_PUBLIC_KEY / EPAYCO_PRIVATE_KEY. Usa las llaves PUBLIC_KEY y PRIVATE_KEY de Integraciones → Llaves API (no P_CUST_ID ni P_KEY)."
  }
  if (EPAYCO_MERCHANT_ID_PATTERN.test(pubKey)) {
    return "EPAYCO_PUBLIC_KEY tiene formato numérico (parece EPAYCO_P_CUST_ID). Usa la PUBLIC_KEY alfanumérica de Dashboard ePayco → Integraciones → Llaves API."
  }
  return undefined
}

async function initiateEpaycoPse(
  input: EpaycoPseInitiationInput,
): Promise<PseRampInitiationResult> {
  const pubKey = readSanitizedEnvVar("EPAYCO_PUBLIC_KEY")
  const privKey = readSanitizedEnvVar("EPAYCO_PRIVATE_KEY")
  if (!pubKey || !privKey) {
    return {
      ok: false,
      error: "provider_credentials_required",
      provider: "epayco_davivienda",
      message:
        "Faltan llaves de ePayco / Davivienda (EPAYCO_PUBLIC_KEY y EPAYCO_PRIVATE_KEY) para procesar PSE.",
      missingEnvVars: ["EPAYCO_PUBLIC_KEY", "EPAYCO_PRIVATE_KEY"],
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }

  try {
    const basicToken = Buffer.from(`${pubKey}:${privKey}`).toString("base64")
    const loginRes = await fetch(EPAYCO_APIFY_LOGIN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Basic ${basicToken}`,
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    const loginJson: unknown = await loginRes.json().catch(() => null)
    const primaryAuth = extractEpaycoLoginResult(loginJson)
    let jwt = loginRes.ok ? primaryAuth.jwt : undefined
    let fallbackStatus: number | undefined
    let fallbackDetail: string | undefined

    if (!jwt) {
      const fallbackRes = await fetch(EPAYCO_SECURE_AUTH_LOGIN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          public_key: pubKey,
          private_key: privKey,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      })
      fallbackStatus = fallbackRes.status
      const fallbackJson: unknown = await fallbackRes.json().catch(() => null)
      const fallbackAuth = extractEpaycoLoginResult(fallbackJson)
      fallbackDetail = fallbackAuth.detail
      if (fallbackRes.ok && fallbackAuth.jwt) {
        jwt = fallbackAuth.jwt
      }
    }

    if (!jwt) {
      const sanitizedError = primaryAuth.detail ?? fallbackDetail
      const keyHint = detectEpaycoKeyMisconfiguration(pubKey, privKey)
      console.warn("[epayco] login failed:", {
        status: loginRes.status,
        fallbackStatus: fallbackStatus ?? null,
        hasToken: false,
        detail: sanitizedError ?? null,
      })

      let loginMessage: string
      if (keyHint) {
        loginMessage = sanitizedError
          ? `${keyHint} (${sanitizedError}).`
          : keyHint
      } else if (sanitizedError && /invalid client/i.test(sanitizedError)) {
        loginMessage = `ePayco rechazó las credenciales en APIFY y Auth v1 (${sanitizedError}). Verifica que EPAYCO_PUBLIC_KEY y EPAYCO_PRIVATE_KEY correspondan a Integraciones → Llaves API (no P_CUST_ID/P_KEY), sin orden invertido ni mezcla entre pruebas y producción.`
      } else if (loginRes.status === 401 || loginRes.status === 403) {
        loginMessage = `No fue posible autenticar las credenciales de ePayco / Davivienda (HTTP ${loginRes.status}). Verifica EPAYCO_PUBLIC_KEY y EPAYCO_PRIVATE_KEY y que el entorno APIFY esté activo en el panel de ePayco.`
      } else if (!loginRes.ok) {
        loginMessage = sanitizedError
          ? `No fue posible autenticar con ePayco / Davivienda (HTTP ${loginRes.status}: ${sanitizedError}).`
          : `No fue posible autenticar con ePayco / Davivienda (HTTP ${loginRes.status}).`
      } else {
        loginMessage = sanitizedError
          ? `ePayco / Davivienda no retornó un token de sesión válido (${sanitizedError}).`
          : "ePayco / Davivienda no retornó un token de sesión válido."
      }

      return {
        ok: false,
        error: "provider_api_error",
        provider: "epayco_davivienda",
        message: loginMessage,
        fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
      }
    }

    const invoice = input.orderRef?.trim() || `LNK-${input.orderId.slice(0, 8)}`
    const webhookUrl = input.webhookUrl?.trim() || undefined
    const clientIp = resolveEpaycoClientIp(input.clientIp)
    const testModeEnv = readSanitizedEnvVar("EPAYCO_TEST_MODE")?.toLowerCase()
    const testModePayload =
      testModeEnv === "true"
        ? { testMode: true }
        : testModeEnv === "false"
          ? { testMode: false }
          : {}
    const splitPayload = buildEpaycoSplitPayload({
      grossCopAmount: input.copAmount,
      netOrderCop: input.netOrderCop ?? null,
      receiverMerchantId: input.splitReceiverMerchantId,
    })

    const pseRes = await fetch("https://apify.epayco.co/payment/process/pse", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        bank: input.bankCode,
        invoice,
        description: `Compra LANARK ${invoice}`,
        value: String(Math.round(input.copAmount)),
        tax: 0,
        taxBase: Math.round(input.copAmount),
        taxIco: 0,
        currency: "COP",
        typePerson: "0",
        docType: input.payerDocumentType,
        docNumber: input.payerDocumentNumber,
        name: input.payerEmail.split("@")[0]?.trim() || "Comprador",
        lastName: "LANARK",
        email: input.payerEmail,
        cellPhone: "3000000000",
        country: "CO",
        urlResponse: input.returnUrl,
        url_response: input.returnUrl,
        ...(webhookUrl
          ? {
              urlConfirmation: webhookUrl,
              methodConfirmation: "POST",
              url_confirmation: webhookUrl,
              method_confirmation: "POST",
            }
          : {}),
        ip: clientIp,
        ...testModePayload,
        ...(splitPayload ?? {}),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    })
    const pseJson: unknown = await pseRes.json().catch(() => null)
    const pseParsed = EpaycoPseSchema.safeParse(pseJson)
    const pseDataParsed =
      pseParsed.success && pseParsed.data.data !== undefined
        ? EpaycoPseDataSchema.safeParse(pseParsed.data.data)
        : null
    const pseData = pseDataParsed?.success ? pseDataParsed.data : undefined
    const urlBanco = pseData?.urlbanco
    if (!pseRes.ok || !urlBanco || !pseParsed.success) {
      const rawPseError = pseParsed.success
        ? extractEpaycoNestedError(pseData?.errors) ??
          extractEpaycoNestedError(pseData?.error) ??
          extractEpaycoNestedError(pseParsed.data.data) ??
          pseData?.description ??
          pseData?.message ??
          pseParsed.data.textResponse ??
          pseParsed.data.message ??
          pseParsed.data.error ??
          pseParsed.data.titleResponse
        : undefined
      const sanitizedPseError = sanitizeGatewayErrorText(rawPseError)
      console.warn("[epayco] pse initiation failed:", {
        status: pseRes.status,
        bank: input.bankCode,
        hasUrlBanco: Boolean(urlBanco),
        detail: sanitizedPseError ?? null,
      })
      return {
        ok: false,
        error: "provider_api_error",
        provider: "epayco_davivienda",
        message:
          sanitizedPseError ||
          "ePayco no retornó enlace de redirección al banco PSE.",
        fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
      }
    }

    const ref =
      pseData?.ref_payco ??
      pseData?.transactionID ??
      `epayco_${input.orderId}`
    return {
      ok: true,
      mode: "provider_checkout",
      provider: "epayco_davivienda",
      checkoutUrl: urlBanco,
      externalRef: String(ref),
      copAmount: input.copAmount,
      usdmAmount: input.usdmAmount,
    }
  } catch (err) {
    return {
      ok: false,
      error: "provider_api_error",
      provider: "epayco_davivienda",
      message: formatGatewayError(err, "ePayco / Davivienda PSE"),
      fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
    }
  }
}

export class ColombiaPseRampAdapter implements PseRampPort {
  listProviders(): PseProviderAvailability[] {
    return getPseProviderAvailability()
  }

  listBanks(): readonly ColombianPseBank[] {
    return COLOMBIAN_PSE_BANKS
  }

  async initiatePseOnRamp(
    input: EpaycoPseInitiationInput,
  ): Promise<PseRampInitiationResult> {
    try {
      assertNonBancolombiaProvider({
        provider: input.provider,
        bankCode: input.bankCode,
        bankName: input.bankName,
      })
    } catch (err) {
      if (err instanceof ForbiddenBankProviderError) {
        return {
          ok: false,
          error: "bancolombia_provider_forbidden",
          provider: input.provider,
          message: err.message,
          fallbackAddCashUrl: MINIPAY_ADD_CASH_URL,
        }
      }
      throw err
    }

    if (input.provider === "eldorado_minipay") {
      return {
        ok: true,
        mode: "minipay_add_cash_redirect",
        provider: "eldorado_minipay",
        checkoutUrl: MINIPAY_ADD_CASH_URL,
        externalRef: `minipay_addcash_${input.orderId}`,
        copAmount: input.copAmount,
        usdmAmount: input.usdmAmount,
      }
    }

    if (input.provider === "koywe") {
      return initiateKoywePse(input)
    }

    if (input.provider === "blindpay") {
      return initiateBlindPayPse(input)
    }

    return initiateEpaycoPse(input)
  }
}
