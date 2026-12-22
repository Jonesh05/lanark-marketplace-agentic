import { randomUUID } from "node:crypto"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { formatUnits } from "viem"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { buildPseReturnUrl } from "@/lib/pse-return"
import {
  assertNonBancolombiaProvider,
  COLOMBIAN_PSE_BANKS,
  ForbiddenBankProviderError,
  PSE_SUPPORTED_PROVIDERS,
  type PseDirectProviderId,
  type PseProviderAvailability,
} from "@/domain/ports/pse-ramp.port"
import {
  ColombiaPseRampAdapter,
  isPseSandboxEnabled,
  signPseSandboxToken,
} from "@/infrastructure/adapters/pse-ramp"
import { MINIPAY_ADD_CASH_URL } from "@/infrastructure/adapters/x402/celo-x402.adapter"
import { COP_PER_USD } from "@/lib/pricing"
import { calculatePseGatewayFee } from "@/domain/value-objects/pse-fee"
import {
  HUMAN_COOKIE_NAME,
  isHumanGateCookieValid,
} from "@/infrastructure/adapters/human-verification"
import {
  extractClientIp,
  resolveCanonicalOrigin,
} from "@/lib/security/http-hardening.mjs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const PsePostSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  provider: z.enum(PSE_SUPPORTED_PROVIDERS),
  bankCode: z.string().trim().min(2, "Selecciona un banco PSE válido").max(16),
  bankName: z.string().trim().min(2, "Nombre de banco requerido").max(100),
  payerEmail: z.string().trim().email("Correo electrónico inválido"),
  payerDocumentType: z.enum(["CC", "CE", "PPT", "PASAPORTE"]),
  payerDocumentNumber: z
    .string()
    .trim()
    .min(6, "Número de documento inválido")
    .max(16)
    .regex(/^[A-Za-z0-9-]+$/, "Documento inválido"),
  walletAddress: z.string().trim().optional().nullable(),
})

const MAX_SCIENTIFIC_EXPONENT = 78

type NumericWeiField = bigint | string | number | null | undefined

interface PseOrderRow {
  id: string
  client_id: string | null
  shopkeeper_id?: string | null
  status: string
  purchase_ref: string | null
  total_USDM_wei?: NumericWeiField
  amount_USDM_wei?: NumericWeiField
  total_cusd_wei?: NumericWeiField
  amount_cusd_wei?: NumericWeiField
}

const NON_PAYABLE_ORDER_STATUSES: ReadonlySet<string> = new Set([
  "escrowed",
  "confirmed",
  "funded",
  "settled",
  "cancelled",
  "disputed",
])

/**
 * Safely parses numeric wei values returned by PostgreSQL/PostgREST in any form:
 * bigint, integer string, decimal string ("3000000000000000000.00"),
 * JS number (3e+18), or scientific-notation string ("3e+18", "1.5e+18").
 * Negative, zero, nullish, or invalid values normalize to 0n without throwing.
 */
export function parseNumericWei(value: NumericWeiField): bigint {
  if (value === null || value === undefined) {
    return BigInt(0)
  }
  if (typeof value === "bigint") {
    return value > BigInt(0) ? value : BigInt(0)
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return BigInt(0)
    }
    return parseNumericWei(String(value))
  }
  if (typeof value !== "string") {
    return BigInt(0)
  }

  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128 || trimmed.startsWith("-")) {
    return BigInt(0)
  }

  // Fast path: plain non-negative integer string
  if (/^\+?\d+$/.test(trimmed)) {
    const digits = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed
    const parsed = BigInt(digits)
    return parsed > BigInt(0) ? parsed : BigInt(0)
  }

  // Decimal or scientific notation (e.g. "3000000000000000000.00", "3e+18", "1.5e+18")
  const match = /^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(trimmed)
  if (!match) {
    return BigInt(0)
  }

  const intPart = match[1] ?? ""
  const fracPart = match[2] ?? match[3] ?? ""
  const expStr = match[4]
  const exp = expStr !== undefined ? Number.parseInt(expStr, 10) : 0

  if (!Number.isSafeInteger(exp) || exp > MAX_SCIENTIFIC_EXPONENT) {
    return BigInt(0)
  }

  const digits = `${intPart}${fracPart}`
  if (!digits) {
    return BigInt(0)
  }

  const pointPos = intPart.length + exp
  if (pointPos <= 0) {
    return BigInt(0)
  }

  const wholeStr =
    pointPos >= digits.length
      ? `${digits}${"0".repeat(pointPos - digits.length)}`
      : digits.slice(0, pointPos)

  if (!/^\d+$/.test(wholeStr)) {
    return BigInt(0)
  }

  const parsed = BigInt(wholeStr)
  return parsed > BigInt(0) ? parsed : BigInt(0)
}

function isMissingColumnError(
  err: { code?: string | null; message?: string | null } | null,
): boolean {
  if (!err) return false
  const code = err.code ?? ""
  const message = err.message ?? ""
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column|does not exist|schema cache/i.test(message)
  )
}

function resolveOrderAmountWei(order: PseOrderRow): bigint {
  const candidates: NumericWeiField[] = [
    order.total_USDM_wei,
    order.amount_USDM_wei,
    order.total_cusd_wei,
    order.amount_cusd_wei,
  ]
  for (const candidate of candidates) {
    const parsedWei = parseNumericWei(candidate)
    if (parsedWei > BigInt(0)) {
      return parsedWei
    }
  }
  return BigInt(0)
}

function formatCopPesos(amount: number): string {
  const safe = Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0
  return `$ ${safe.toLocaleString("es-CO", { maximumFractionDigits: 0 })}`
}

function nonPayableOrderMessage(status: string): string {
  if (status === "cancelled") {
    return "Esta orden fue cancelada y ya no se puede pagar por PSE."
  }
  if (status === "disputed") {
    return "Esta orden se encuentra en disputa y no admite un nuevo pago PSE."
  }
  return "Esta orden ya fue pagada o liquidada y no requiere un nuevo pago PSE."
}

const PSE_SANDBOX_TTL_MS = 15 * 60 * 1000

function toPublicProviderMeta(p: PseProviderAvailability) {
  return {
    id: p.id,
    label: p.label,
    description: p.description,
    configured: p.configured,
    requiresApiCredentials: p.requiresApiCredentials,
  }
}

export async function GET() {
  try {
    const adapter = new ColombiaPseRampAdapter()
    const allProviders = adapter.listProviders()
    const directProviders = allProviders
      .filter((p) => p.id !== "eldorado_minipay" && p.configured)
      .map(toPublicProviderMeta)
    const operationalProviders = allProviders
      .filter((p) => p.configured)
      .map(toPublicProviderMeta)

    return NextResponse.json(
      {
        ok: true,
        directProviders,
        directPseConfigured: directProviders.length > 0,
        primaryProvider: "epayco_davivienda",
        sandboxAvailable: isPseSandboxEnabled(),
        banks: adapter.listBanks(),
        providers: operationalProviders,
        minipayAddCashUrl: MINIPAY_ADD_CASH_URL,
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err)
    console.error("[payments/pse] unexpected GET error:", detail)
    return NextResponse.json(
      {
        ok: false,
        error: "pse_initiation_failed",
        message: "No pudimos cargar las opciones de pago PSE en este momento.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}

export async function POST(req: Request) {
  try {
    let rawBody: Record<string, unknown> = {}
    try {
      const parsedJson: unknown = await req.json()
      if (typeof parsedJson === "object" && parsedJson !== null) {
        rawBody = parsedJson as Record<string, unknown>
      }
    } catch {
      return NextResponse.json(
        { ok: false, error: "invalid_json", message: "Cuerpo JSON inválido" },
        { status: 400 },
      )
    }

    // Enforce strict Bancolombia/Wompi/Nequi policy FIRST before enum narrowing
    try {
      assertNonBancolombiaProvider({
        provider: typeof rawBody.provider === "string" ? rawBody.provider : null,
        bankCode: typeof rawBody.bankCode === "string" ? rawBody.bankCode : null,
        bankName: typeof rawBody.bankName === "string" ? rawBody.bankName : null,
      })
    } catch (err: unknown) {
      if (err instanceof ForbiddenBankProviderError) {
        return NextResponse.json(
          { ok: false, error: err.code, message: err.message },
          { status: 403 },
        )
      }
      throw err
    }

    const parsed = PsePostSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message: parsed.error.issues[0]?.message ?? "Datos de pago PSE inválidos",
        },
        { status: 400 },
      )
    }

    if (parsed.data.provider === "eldorado_minipay") {
      return NextResponse.json(
        {
          ok: false,
          error: "minipay_not_pse_gateway",
          message:
            "MiniPay es una recarga de billetera Web3, no una pasarela PSE bancaria. Usa el botón Billetera o configura una pasarela PSE Colombia.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const directProvider: PseDirectProviderId = parsed.data.provider

    const bankSupported = COLOMBIAN_PSE_BANKS.some(
      (b) => b.code === parsed.data.bankCode,
    )
    if (!bankSupported) {
      return NextResponse.json(
        {
          ok: false,
          error: "unsupported_bank",
          message:
            "El banco seleccionado no está habilitado en nuestra lista de bancos PSE Colombia.",
        },
        { status: 400 },
      )
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json(
        { ok: false, error: "unauthorized", message: "Inicia sesión para pagar por PSE." },
        { status: 401 },
      )
    }

    const jar = await cookies()
    const cookieVerified = isHumanGateCookieValid(
      jar.get(HUMAN_COOKIE_NAME)?.value,
    )

    const admin = createAdminClient()
    if (!cookieVerified) {
      const { data: hv } = await admin
        .from("human_verifications")
        .select("level")
        .eq("user_id", user.id)
        .maybeSingle()
      if (!hv) {
        return NextResponse.json(
          {
            ok: false,
            error: "human_verification_required",
            message:
              "Completa primero la verificación humana anti-bot antes de iniciar pago PSE.",
          },
          { status: 403 },
        )
      }
    }

    // Query orders with tolerant fallback for legacy *_cusd_wei schemas
    const primaryQuery = await admin
      .from("orders")
      .select("id, client_id, shopkeeper_id, status, purchase_ref, total_USDM_wei, amount_USDM_wei")
      .eq("id", parsed.data.orderId)
      .maybeSingle<PseOrderRow>()

    let order: PseOrderRow | null = primaryQuery.data
    let orderErr = primaryQuery.error

    if (orderErr && isMissingColumnError(orderErr)) {
      const legacyQuery = await admin
        .from("orders")
        .select("id, client_id, shopkeeper_id, status, purchase_ref, total_cusd_wei, amount_cusd_wei")
        .eq("id", parsed.data.orderId)
        .maybeSingle<PseOrderRow>()
      order = legacyQuery.data
      orderErr = legacyQuery.error
    }

    if (orderErr || !order || order.client_id !== user.id) {
      return NextResponse.json(
        { ok: false, error: "order_not_found", message: "No encontramos tu orden." },
        { status: 404 },
      )
    }

    if (NON_PAYABLE_ORDER_STATUSES.has(order.status)) {
      return NextResponse.json(
        {
          ok: false,
          error: "order_not_payable",
          orderStatus: order.status,
          message: nonPayableOrderMessage(order.status),
        },
        { status: 409 },
      )
    }

    const amountWei = resolveOrderAmountWei(order)
    if (amountWei <= BigInt(0)) {
      return NextResponse.json(
        { ok: false, error: "invalid_order_amount", message: "El monto de la orden es cero." },
        { status: 400 },
      )
    }

    const rawUsdm = Number(formatUnits(amountWei, 18))
    if (!Number.isFinite(rawUsdm) || rawUsdm <= 0) {
      return NextResponse.json(
        { ok: false, error: "invalid_order_amount", message: "El monto de la orden es inválido." },
        { status: 400 },
      )
    }

    const usdmAmount = Math.max(0.000001, Number(rawUsdm.toFixed(6)))
    const netOrderCop = Math.max(1000, Math.round(usdmAmount * COP_PER_USD))
    const feeBreakdown = calculatePseGatewayFee(netOrderCop)
    const copAmount = feeBreakdown.grossTotalCop

    // Automatically authorize buyer's own preinscribed order so checkout is never blocked
    let orderStatus = order.status
    if (orderStatus === "preinscribed") {
      const { error: authErr } = await admin
        .from("orders")
        .update({ status: "pending" })
        .eq("id", order.id)
        .eq("client_id", user.id)
        .eq("status", "preinscribed")

      if (authErr) {
        console.warn(
          "[payments/pse] preinscribed->pending update warning:",
          authErr.message,
        )
      } else {
        orderStatus = "pending"
      }

      try {
        const { error: eventErr } = await admin.from("order_events").insert({
          order_id: order.id,
          actor_id: user.id,
          event_type: "authorized",
          payload: {
            source: "pse_initiation",
            previous_status: "preinscribed",
            new_status: "pending",
            provider: parsed.data.provider,
          },
        })
        if (eventErr) {
          console.warn(
            "[payments/pse] order_events authorized insert warning:",
            eventErr.message,
          )
        }
      } catch (auditErr: unknown) {
        console.warn(
          "[payments/pse] order_events authorized exception:",
          auditErr instanceof Error ? auditErr.message : String(auditErr),
        )
      }
    }

    const origin = resolveCanonicalOrigin(req.url)
    const returnUrl = buildPseReturnUrl(origin, order.id)
    const webhookUrl = `${origin}/api/payments/pse/webhook`
    const clientIp = extractClientIp(req.headers)
    const orderRef =
      order.purchase_ref?.trim() || `LNK-${order.id.slice(0, 8).toUpperCase()}`
    const formattedCop = formatCopPesos(copAmount)

    const adapter = new ColombiaPseRampAdapter()
    const selectedProviderMeta = adapter
      .listProviders()
      .find((p) => p.id === directProvider)
    const isDirectProviderConfigured = Boolean(selectedProviderMeta?.configured)

    if (!isDirectProviderConfigured && isPseSandboxEnabled()) {
      const externalRef = `pse_sandbox_${randomUUID().slice(0, 12)}`
      const token = signPseSandboxToken({
        orderId: order.id,
        orderRef,
        userId: user.id,
        provider: directProvider,
        bankCode: parsed.data.bankCode,
        bankName: parsed.data.bankName,
        copAmount,
        externalRef,
        returnUrl,
        exp: Date.now() + PSE_SANDBOX_TTL_MS,
      })
      const checkoutUrl = `${origin}/payments/pse-sandbox?token=${encodeURIComponent(token)}`

      try {
        const { error: sessionErr } = await admin.from("pse_ramp_sessions").insert({
          order_id: order.id,
          user_id: user.id,
          provider: directProvider,
          bank_code: parsed.data.bankCode,
          bank_name: parsed.data.bankName,
          cop_amount: copAmount,
          usdm_amount: usdmAmount,
          external_ref: externalRef,
          checkout_url: checkoutUrl,
          status: "initiated",
        })
        if (sessionErr) {
          console.warn(
            "[payments/pse] pse_ramp_sessions sandbox insert warning:",
            sessionErr.message,
          )
        }
      } catch (dbErr: unknown) {
        console.warn(
          "[payments/pse] pse_ramp_sessions sandbox insert warning:",
          dbErr instanceof Error ? dbErr.message : String(dbErr),
        )
      }

      return NextResponse.json(
        {
          ok: true,
          mode: "sandbox_checkout",
          sandbox: true,
          provider: directProvider,
          checkoutUrl,
          externalRef,
          netOrderCop: feeBreakdown.netOrderCop,
          gatewayFeeCop: feeBreakdown.gatewayFeeCop,
          grossTotalCop: feeBreakdown.grossTotalCop,
          copAmount,
          formattedCop,
          usdmAmount,
          orderRef,
          orderStatus,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      )
    }

    let splitReceiverMerchantId: string | null = null
    if (order.shopkeeper_id) {
      const { data: merchantStore } = await admin
        .from("stores")
        .select("epayco_merchant_id")
        .eq("owner_id", order.shopkeeper_id)
        .eq("active", true)
        .maybeSingle<{ epayco_merchant_id?: string | null }>()
      splitReceiverMerchantId = merchantStore?.epayco_merchant_id?.trim() || null
    }

    const result = await adapter.initiatePseOnRamp({
      orderId: order.id,
      orderRef,
      userId: user.id,
      provider: directProvider,
      bankCode: parsed.data.bankCode,
      bankName: parsed.data.bankName,
      copAmount,
      netOrderCop: feeBreakdown.netOrderCop,
      usdmAmount,
      splitReceiverMerchantId,
      payerEmail: parsed.data.payerEmail,
      payerDocumentType: parsed.data.payerDocumentType,
      payerDocumentNumber: parsed.data.payerDocumentNumber,
      walletAddress: parsed.data.walletAddress ?? null,
      clientIp,
      webhookUrl,
      returnUrl,
    })

    if (!result.ok) {
      const status =
        result.error === "bancolombia_provider_forbidden"
          ? 403
          : result.error === "provider_credentials_required"
            ? 424
            : 502
      if (result.error === "provider_credentials_required") {
        return NextResponse.json(
          {
            ok: false,
            error: result.error,
            provider: directProvider,
            message:
              "La pasarela bancaria PSE Colombia no tiene credenciales configuradas en este entorno. Configura ePayco / Davivienda, Koywe o BlindPay para habilitar pagos PSE directos.",
          },
          { status, headers: { "Cache-Control": "no-store" } },
        )
      }
      return NextResponse.json(
        {
          ok: false,
          error: result.error,
          provider: result.provider,
          message: result.message,
        },
        { status, headers: { "Cache-Control": "no-store" } },
      )
    }

    // Record audit trail for real PSE session initiation (never marks order paid prematurely)
    try {
      const { error: sessionErr } = await admin.from("pse_ramp_sessions").insert({
        order_id: order.id,
        user_id: user.id,
        provider: result.provider,
        bank_code: parsed.data.bankCode,
        bank_name: parsed.data.bankName,
        cop_amount: result.copAmount,
        usdm_amount: result.usdmAmount,
        external_ref: result.externalRef,
        checkout_url: result.checkoutUrl,
        status: "initiated",
      })
      if (sessionErr) {
        console.warn("[payments/pse] pse_ramp_sessions insert warning:", sessionErr.message)
      }
    } catch (dbErr: unknown) {
      console.warn(
        "[payments/pse] pse_ramp_sessions insert warning:",
        dbErr instanceof Error ? dbErr.message : String(dbErr),
      )
    }

    return NextResponse.json(
      {
        ok: true,
        checkoutUrl: result.checkoutUrl,
        provider: result.provider,
        mode: result.mode,
        externalRef: result.externalRef,
        netOrderCop: feeBreakdown.netOrderCop,
        gatewayFeeCop: feeBreakdown.gatewayFeeCop,
        grossTotalCop: feeBreakdown.grossTotalCop,
        copAmount: result.copAmount,
        formattedCop: formatCopPesos(result.copAmount),
        usdmAmount: result.usdmAmount,
        orderRef,
        orderStatus,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  } catch (err: unknown) {
    if (err instanceof ForbiddenBankProviderError) {
      return NextResponse.json(
        { ok: false, error: err.code, message: err.message },
        { status: 403 },
      )
    }
    const detail = err instanceof Error ? err.message : String(err)
    console.error("[payments/pse] unexpected POST error:", detail)
    return NextResponse.json(
      {
        ok: false,
        error: "pse_initiation_failed",
        message:
          "Ocurrió un error inesperado al iniciar tu pago bancario PSE. Intenta nuevamente en unos segundos.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
