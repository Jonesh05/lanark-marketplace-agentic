import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"
import { formatUnits } from "viem"
import { z } from "zod"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  assertNonBancolombiaProvider,
  ForbiddenBankProviderError,
  PSE_SUPPORTED_PROVIDERS,
} from "@/domain/ports/pse-ramp.port"
import {
  calculatePseGatewayFee,
  verifyPseGatewayGrossAmount,
} from "@/domain/value-objects/pse-fee"
import { COP_PER_USD, DEFAULT_PROTOCOL_FEE_BPS } from "@/lib/pricing"
import { calculateCopFeeSplit } from "@/lib/metrics/daily-store-metrics"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const CONFIRMED_WEBHOOK_STATUSES: ReadonlySet<string> = new Set([
  "paid",
  "settled",
  "approved",
])

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const PseWebhookPayloadSchema = z
  .object({
    provider: z.enum(PSE_SUPPORTED_PROVIDERS),
    eventId: z.string().trim().min(1, "eventId requerido").max(200),
    orderId: z.string().uuid("orderId inválido").optional(),
    orderRef: z.string().trim().min(3, "orderRef inválido").max(120).optional(),
    status: z.enum(["paid", "settled", "approved", "pending", "failed", "expired"]),
    amountCop: z.coerce.number().finite().positive("amountCop debe ser positivo"),
    bankCode: z.string().trim().max(32).optional().nullable(),
    bankName: z.string().trim().max(120).optional().nullable(),
    externalRef: z.string().trim().max(200).optional().nullable(),
  })
  .refine((data) => Boolean(data.orderId || data.orderRef), {
    message: "Se requiere orderId u orderRef para conciliar el pago PSE.",
    path: ["orderRef"],
  })

const EpaycoScalarString = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim())

const EpaycoConfirmationPayloadSchema = z.object({
  x_cust_id_cliente: EpaycoScalarString.optional(),
  x_ref_payco: EpaycoScalarString.refine((v) => v.length > 0, "x_ref_payco requerido"),
  x_id_invoice: EpaycoScalarString.optional(),
  x_extra1: EpaycoScalarString.optional(),
  x_transaction_id: EpaycoScalarString.refine((v) => v.length > 0, "x_transaction_id requerido"),
  x_amount: EpaycoScalarString.refine(
    (v) => v.length > 0 && Number.isFinite(Number(v)) && Number(v) > 0,
    "x_amount debe ser positivo",
  ),
  x_currency_code: z.string().trim().min(1, "x_currency_code requerido").max(16),
  x_cod_response: EpaycoScalarString.refine((v) => v.length > 0, "x_cod_response requerido"),
  x_signature: z.string().trim().min(1, "x_signature requerido"),
  x_franchise: z.string().trim().max(64).optional().nullable(),
  x_bank_name: z.string().trim().max(120).optional().nullable(),
  x_bank_code: z.string().trim().max(32).optional().nullable(),
})

export type EpaycoConfirmationPayload = z.infer<typeof EpaycoConfirmationPayloadSchema>
export type EpaycoMappedStatus = "paid" | "failed" | "pending"

export interface EpaycoSignaturePayload {
  x_cust_id_cliente?: string | number | null
  x_ref_payco?: string | number | null
  x_transaction_id?: string | number | null
  x_amount?: string | number | null
  x_currency_code?: string | null
  x_signature?: string | null
}

export type PseWebhookPayload = z.infer<typeof PseWebhookPayloadSchema>

export type PseWebhookSettlementResult =
  | {
      ok: true
      httpStatus: 200
      idempotent: true
      alreadySettled?: boolean
      orderId: string
      eventId?: string
      externalRef?: string
      status?: string
    }
  | {
      ok: true
      httpStatus: 200
      idempotent: false
      orderId: string
      status: "settled"
      paymentRail: "pse_colombia"
      externalRef: string
      grossCop: number
      protocolFeeBps: number
      protocolFeeCop: number
      sellerNetCop: number
    }
  | {
      ok: true
      httpStatus: 200
      idempotent: false
      orderId: string
      status: "pending" | "failed" | "expired"
      paymentRail: "pse_colombia"
    }
  | {
      ok: false
      httpStatus: 403 | 404 | 422 | 500
      error:
        | "bancolombia_provider_forbidden"
        | "order_lookup_failed"
        | "order_not_found"
        | "webhook_ledger_error"
        | "amount_mismatch"
        | "order_settlement_failed"
      message: string
    }

interface MatchedOrderRow {
  id: string
  client_id: string | null
  shopkeeper_id: string
  status: string
  purchase_ref: string | null
  external_payment_ref: string | null
  total_USDM_wei?: string | number | null
  amount_USDM_wei?: string | number | null
}

function resolveNetOrderCopFromRow(order: MatchedOrderRow): number | null {
  const raw = order.total_USDM_wei ?? order.amount_USDM_wei
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim().split(".")[0]
  if (!text || !/^\d+$/.test(text)) return null
  const wei = BigInt(text)
  if (wei <= BigInt(0)) return null
  const usdm = Number(formatUnits(wei, 18))
  if (!Number.isFinite(usdm) || usdm <= 0) return null
  return Math.max(1000, Math.round(usdm * COP_PER_USD))
}

function resolveWebhookSecret(provider?: string | null): string | null {
  const normalized = (provider ?? "").trim().toLowerCase()
  const providerSpecific =
    normalized === "koywe"
      ? process.env.KOYWE_WEBHOOK_SECRET
      : normalized === "blindpay"
        ? process.env.BLINDPAY_WEBHOOK_SECRET
        : normalized === "epayco_davivienda"
          ? process.env.EPAYCO_WEBHOOK_SECRET
          : undefined

  const secret = providerSpecific?.trim() || process.env.PSE_WEBHOOK_SECRET?.trim() || ""
  return secret.length > 0 ? secret : null
}

function extractSignatureHeader(req: Request): string | null {
  const headerCandidates = [
    "x-lanark-signature",
    "x-pse-signature",
    "x-webhook-signature",
    "x-koywe-signature",
    "x-blindpay-signature",
    "x-epayco-signature",
    "x-signature",
  ]
  for (const name of headerCandidates) {
    const val = req.headers.get(name)?.trim()
    if (val) return val
  }
  return null
}

/**
 * Cryptographic HMAC-SHA256 webhook signature verifier (fail-closed).
 * Uses `crypto.timingSafeEqual` over decoded digest bytes to avoid timing side-channels.
 */
export function verifyPseWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  provider?: string | null,
  secretOverride?: string | null,
): boolean {
  const secret = secretOverride?.trim() || resolveWebhookSecret(provider)
  if (!secret || !signatureHeader) {
    return false
  }

  const normalized = signatureHeader
    .trim()
    .replace(/^(?:hmac-)?sha256=/i, "")
    .trim()
    .toLowerCase()

  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    return false
  }

  const expectedHex = createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex")

  const expectedBuf = Buffer.from(expectedHex, "hex")
  const providedBuf = Buffer.from(normalized, "hex")
  if (expectedBuf.length !== providedBuf.length) {
    return false
  }
  return timingSafeEqual(expectedBuf, providedBuf)
}

/**
 * Maps ePayco `x_cod_response` confirmation codes to LANARK PSE webhook statuses:
 * - "1" / 1 -> "paid"    (Aceptada)
 * - "2" / 2 -> "failed"  (Rechazada)
 * - "3" / 3 -> "pending" (Pendiente)
 * - "4" / 4 -> "failed"  (Fallida)
 */
export function mapEpaycoResponseCode(
  code: string | number | null | undefined,
): EpaycoMappedStatus | null {
  if (code === null || code === undefined) {
    return null
  }
  const normalized = String(code).trim()
  switch (normalized) {
    case "1":
      return "paid"
    case "2":
      return "failed"
    case "3":
      return "pending"
    case "4":
      return "failed"
    default:
      return null
  }
}

/**
 * Cryptographic SHA-256 verification for native ePayco `url_confirmation` webhooks (fail-closed).
 * Computes `sha256("${custId}^${pKey}^${x_ref_payco}^${x_transaction_id}^${x_amount}^${x_currency_code}")`
 * and compares against `payload.x_signature` using `crypto.timingSafeEqual`.
 * Reads `EPAYCO_P_CUST_ID` and `EPAYCO_P_KEY` from `process.env` when not passed explicitly.
 */
export function verifyEpaycoConfirmationSignature(
  payload: EpaycoSignaturePayload,
  custId?: string | null,
  pKey?: string | null,
): boolean {
  const resolvedCustId = (custId ?? process.env.EPAYCO_P_CUST_ID ?? "").trim()
  const resolvedPKey = (pKey ?? process.env.EPAYCO_P_KEY ?? "").trim()

  if (!resolvedCustId || !resolvedPKey) {
    return false
  }

  if (
    payload.x_cust_id_cliente !== undefined &&
    payload.x_cust_id_cliente !== null &&
    String(payload.x_cust_id_cliente).trim().length > 0 &&
    String(payload.x_cust_id_cliente).trim() !== resolvedCustId
  ) {
    return false
  }

  const refPayco =
    payload.x_ref_payco !== undefined && payload.x_ref_payco !== null
      ? String(payload.x_ref_payco).trim()
      : ""
  const transactionId =
    payload.x_transaction_id !== undefined && payload.x_transaction_id !== null
      ? String(payload.x_transaction_id).trim()
      : ""
  const amount =
    payload.x_amount !== undefined && payload.x_amount !== null
      ? String(payload.x_amount).trim()
      : ""
  const currencyCode =
    typeof payload.x_currency_code === "string" ? payload.x_currency_code.trim() : ""
  const providedSignature =
    typeof payload.x_signature === "string" ? payload.x_signature.trim().toLowerCase() : ""

  if (!refPayco || !transactionId || !amount || !currencyCode || !providedSignature) {
    return false
  }

  if (!/^[0-9a-f]{64}$/.test(providedSignature)) {
    return false
  }

  const preimage = `${resolvedCustId}^${resolvedPKey}^${refPayco}^${transactionId}^${amount}^${currencyCode}`
  const expectedHex = createHash("sha256").update(preimage, "utf8").digest("hex")

  const expectedBuf = Buffer.from(expectedHex, "hex")
  const providedBuf = Buffer.from(providedSignature, "hex")
  if (expectedBuf.length !== providedBuf.length) {
    return false
  }
  return timingSafeEqual(expectedBuf, providedBuf)
}

function isEpaycoNativePayload(rawObj: Record<string, unknown>): boolean {
  return (
    rawObj.x_ref_payco !== undefined ||
    rawObj.x_signature !== undefined ||
    rawObj.x_cod_response !== undefined ||
    rawObj.x_transaction_id !== undefined
  )
}

function parseWebhookBody(
  rawBody: string,
  contentType: string | null,
):
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: "invalid_json" | "invalid_form"; message: string } {
  const normalizedType = (contentType ?? "").toLowerCase()
  if (rawBody.trim().length === 0) {
    return { ok: false, error: "invalid_json", message: "El cuerpo del webhook está vacío." }
  }

  if (normalizedType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(rawBody)
    const formObj: Record<string, unknown> = {}
    for (const [key, value] of params.entries()) {
      formObj[key] = value
    }
    if (Object.keys(formObj).length === 0) {
      return {
        ok: false,
        error: "invalid_form",
        message: "Formulario de webhook vacío o inválido.",
      }
    }
    return { ok: true, data: formObj }
  }

  try {
    const parsedJson: unknown = JSON.parse(rawBody)
    if (typeof parsedJson !== "object" || parsedJson === null || Array.isArray(parsedJson)) {
      return {
        ok: false,
        error: "invalid_json",
        message: "El cuerpo del webhook debe ser un objeto JSON.",
      }
    }
    return { ok: true, data: parsedJson as Record<string, unknown> }
  } catch (err) {
    if (!normalizedType.includes("application/json") && rawBody.includes("=")) {
      const params = new URLSearchParams(rawBody)
      const formObj: Record<string, unknown> = {}
      for (const [key, value] of params.entries()) {
        formObj[key] = value
      }
      if (Object.keys(formObj).length > 0) {
        return { ok: true, data: formObj }
      }
    }
    console.warn(
      "[payments/pse/webhook] body parse failed:",
      err instanceof Error ? err.message : String(err),
    )
    return { ok: false, error: "invalid_json", message: "Cuerpo JSON inválido." }
  }
}

/**
 * Executes the idempotent PSE webhook settlement pipeline:
 * 1. Enforces non-Bancolombia/Wompi/Nequi/1007 policy (defense in depth).
 * 2. Resolves target order by UUID (`orderId`) or `purchase_ref` (`orderRef`).
 * 3. Records strict idempotency in `pse_webhook_events` (`UNIQUE(provider, event_id)`).
 * 4. Settles unpaid orders with `payment_rail = 'pse_colombia'` and 100 bps COP fee split.
 * 5. Updates `pse_ramp_sessions` and appends immutable audit logs in `order_events`.
 */
export async function settlePseWebhookPayload(
  payload: PseWebhookPayload,
  rawBody: string,
): Promise<PseWebhookSettlementResult> {
  try {
    assertNonBancolombiaProvider({
      provider: payload.provider,
      bankCode: payload.bankCode ?? null,
      bankName: payload.bankName ?? null,
    })
  } catch (err) {
    if (err instanceof ForbiddenBankProviderError) {
      return {
        ok: false,
        httpStatus: 403,
        error: err.code,
        message: err.message,
      }
    }
    throw err
  }

  const admin = createAdminClient()

  // Locate target order by UUID (`orderId`) or `purchase_ref` (`orderRef`).
  let order: MatchedOrderRow | null = null
  if (payload.orderId) {
    const { data, error } = await admin
      .from("orders")
      .select("id, client_id, shopkeeper_id, status, purchase_ref, external_payment_ref, total_USDM_wei, amount_USDM_wei")
      .eq("id", payload.orderId)
      .maybeSingle()
    if (error) {
      console.warn("[payments/pse/webhook] order lookup by id failed:", error.message)
      return {
        ok: false,
        httpStatus: 500,
        error: "order_lookup_failed",
        message: "No se pudo consultar la orden.",
      }
    }
    order = (data as MatchedOrderRow | null) ?? null
  }

  if (!order && payload.orderRef) {
    const { data, error } = await admin
      .from("orders")
      .select("id, client_id, shopkeeper_id, status, purchase_ref, external_payment_ref, total_USDM_wei, amount_USDM_wei")
      .eq("purchase_ref", payload.orderRef)
      .maybeSingle()
    if (error) {
      console.warn("[payments/pse/webhook] order lookup by purchase_ref failed:", error.message)
      return {
        ok: false,
        httpStatus: 500,
        error: "order_lookup_failed",
        message: "No se pudo consultar la orden.",
      }
    }
    order = (data as MatchedOrderRow | null) ?? null
  }

  if (!order) {
    return {
      ok: false,
      httpStatus: 404,
      error: "order_not_found",
      message: "No se encontró la orden asociada al webhook PSE.",
    }
  }

  const payloadHash = createHash("sha256").update(rawBody, "utf8").digest("hex")
  const externalRef = payload.externalRef?.trim() || payload.eventId

  // Strict webhook idempotency ledger: UNIQUE(provider, event_id).
  const { error: webhookInsertErr } = await admin.from("pse_webhook_events").insert({
    provider: payload.provider,
    event_id: payload.eventId,
    order_id: order.id,
    external_ref: externalRef,
    status: payload.status,
    amount_cop: payload.amountCop,
    payload_hash: payloadHash,
  })

  if (webhookInsertErr) {
    if (webhookInsertErr.code === "23505") {
      return {
        ok: true,
        httpStatus: 200,
        idempotent: true,
        orderId: order.id,
        eventId: payload.eventId,
      }
    }
    console.warn("[payments/pse/webhook] pse_webhook_events insert failed:", webhookInsertErr.message)
    return {
      ok: false,
      httpStatus: 500,
      error: "webhook_ledger_error",
      message: "No se pudo registrar la idempotencia del webhook PSE.",
    }
  }

  // Already settled/confirmed orders are idempotent no-ops (never double-credit).
  if (order.status === "settled" || order.status === "confirmed") {
    return {
      ok: true,
      httpStatus: 200,
      idempotent: true,
      alreadySettled: true,
      orderId: order.id,
      status: order.status,
    }
  }

  const nowIso = new Date().toISOString()

  if (CONFIRMED_WEBHOOK_STATUSES.has(payload.status)) {
    const expectedNetOrderCop = resolveNetOrderCopFromRow(order)
    let settlementNetCop = payload.amountCop
    let gatewayFeeCop = 0

    if (expectedNetOrderCop !== null) {
      const expectedFee = calculatePseGatewayFee(expectedNetOrderCop)
      const matchesGross = verifyPseGatewayGrossAmount(
        expectedNetOrderCop,
        payload.amountCop,
      )
      const matchesLegacyNet =
        Math.abs(Math.round(payload.amountCop) - expectedNetOrderCop) <= 2

      if (
        payload.provider === "epayco_davivienda" &&
        !matchesGross &&
        !matchesLegacyNet &&
        payload.amountCop < expectedNetOrderCop
      ) {
        return {
          ok: false,
          httpStatus: 422,
          error: "amount_mismatch",
          message:
            "El monto recibido por PSE no coincide con el total esperado de la orden.",
        }
      }

      // Keep netOrderCop as the order's real settlement base for the shopkeeper and Lanark fee.
      settlementNetCop = expectedNetOrderCop
      gatewayFeeCop = matchesGross
        ? expectedFee.gatewayFeeCop
        : Math.max(0, Math.round(payload.amountCop) - expectedNetOrderCop)
    }

    const feeBps = Number(DEFAULT_PROTOCOL_FEE_BPS)
    const split = calculateCopFeeSplit(settlementNetCop, feeBps)

    const { data: updatedOrder, error: updateErr } = await admin
      .from("orders")
      .update({
        status: "settled",
        payment_rail: "pse_colombia",
        protocol_fee_bps: split.feeBps,
        external_payment_ref: externalRef,
        gross_cop: split.grossCop,
        protocol_fee_cop: split.protocolFeeCop,
        seller_net_cop: split.sellerNetCop,
        settled_at: nowIso,
        confirmed_at: nowIso,
      })
      .eq("id", order.id)
      .not("status", "in", "(settled,confirmed)")
      .select("id, status")
      .maybeSingle()

    if (updateErr) {
      if (updateErr.code === "23505") {
        return {
          ok: true,
          httpStatus: 200,
          idempotent: true,
          orderId: order.id,
          externalRef,
        }
      }
      console.warn("[payments/pse/webhook] order settlement update failed:", updateErr.message)
      return {
        ok: false,
        httpStatus: 500,
        error: "order_settlement_failed",
        message: "No se pudo liquidar la orden tras el webhook PSE.",
      }
    }

    if (!updatedOrder) {
      return {
        ok: true,
        httpStatus: 200,
        idempotent: true,
        alreadySettled: true,
        orderId: order.id,
      }
    }

    // Update matching pse_ramp_sessions row if present.
    const { error: sessionErr } = await admin
      .from("pse_ramp_sessions")
      .update({ status: "completed", updated_at: nowIso })
      .eq("order_id", order.id)
    if (sessionErr) {
      if (sessionErr.code === "23514") {
        // Legacy check constraint allows 'credited' instead of 'completed'.
        const { error: fallbackErr } = await admin
          .from("pse_ramp_sessions")
          .update({ status: "credited", updated_at: nowIso })
          .eq("order_id", order.id)
        if (fallbackErr) {
          console.warn(
            "[payments/pse/webhook] pse_ramp_sessions credited fallback warning:",
            fallbackErr.message,
          )
        }
      } else {
        console.warn("[payments/pse/webhook] pse_ramp_sessions update warning:", sessionErr.message)
      }
    }

    // Append immutable audit log entry on order_events.
    const { error: auditErr } = await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: order.client_id,
      event_type: "settled",
      payload: {
        payment_rail: "pse_colombia",
        provider: payload.provider,
        event_id: payload.eventId,
        external_payment_ref: externalRef,
        bank_code: payload.bankCode ?? null,
        bank_name: payload.bankName ?? null,
        gross_cop: split.grossCop,
        bank_gross_cop: Math.round(payload.amountCop),
        gateway_fee_cop: gatewayFeeCop,
        protocol_fee_bps: split.feeBps,
        protocol_fee_cop: split.protocolFeeCop,
        seller_net_cop: split.sellerNetCop,
      },
    })
    if (auditErr) {
      console.warn("[payments/pse/webhook] order_events insert warning:", auditErr.message)
    }

    return {
      ok: true,
      httpStatus: 200,
      idempotent: false,
      orderId: order.id,
      status: "settled",
      paymentRail: "pse_colombia",
      externalRef,
      grossCop: split.grossCop,
      protocolFeeBps: split.feeBps,
      protocolFeeCop: split.protocolFeeCop,
      sellerNetCop: split.sellerNetCop,
    }
  }

  if (payload.status === "pending") {
    const { error: pendingAuditErr } = await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: order.client_id,
      event_type: "pending",
      payload: {
        payment_rail: "pse_colombia",
        provider: payload.provider,
        event_id: payload.eventId,
        external_payment_ref: externalRef,
        amount_cop: payload.amountCop,
      },
    })
    if (pendingAuditErr) {
      console.warn(
        "[payments/pse/webhook] order_events pending insert warning:",
        pendingAuditErr.message,
      )
    }

    return {
      ok: true,
      httpStatus: 200,
      idempotent: false,
      orderId: order.id,
      status: "pending",
      paymentRail: "pse_colombia",
    }
  }

  const terminalStatus: "failed" | "expired" =
    payload.status === "expired" ? "expired" : "failed"

  // Non-confirmed terminal attempt statuses (`failed` | `expired`): update session & audit only.
  const { error: failSessionErr } = await admin
    .from("pse_ramp_sessions")
    .update({ status: terminalStatus, updated_at: nowIso })
    .eq("order_id", order.id)
  if (failSessionErr) {
    console.warn("[payments/pse/webhook] pse_ramp_sessions failure update warning:", failSessionErr.message)
  }

  const { error: failAuditErr } = await admin.from("order_events").insert({
    order_id: order.id,
    actor_id: order.client_id,
    event_type: terminalStatus,
    payload: {
      payment_rail: "pse_colombia",
      provider: payload.provider,
      event_id: payload.eventId,
      external_payment_ref: externalRef,
      amount_cop: payload.amountCop,
    },
  })
  if (failAuditErr) {
    console.warn("[payments/pse/webhook] order_events failure insert warning:", failAuditErr.message)
  }

  return {
    ok: true,
    httpStatus: 200,
    idempotent: false,
    orderId: order.id,
    status: terminalStatus,
    paymentRail: "pse_colombia",
  }
}

export async function POST(req: Request) {
  let rawBody = ""
  try {
    rawBody = await req.text()
  } catch (err) {
    console.warn(
      "[payments/pse/webhook] failed to read body:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "No se pudo leer el cuerpo del webhook." },
      { status: 400 },
    )
  }

  const bodyParsed = parseWebhookBody(rawBody, req.headers.get("content-type"))
  if (!bodyParsed.ok) {
    return NextResponse.json(
      { ok: false, error: bodyParsed.error, message: bodyParsed.message },
      { status: 400 },
    )
  }
  const rawObj = bodyParsed.data

  // Branch 1: Native ePayco confirmation webhook (`url_confirmation` JSON or form-urlencoded).
  if (isEpaycoNativePayload(rawObj)) {
    const rawEpaycoBankCode =
      typeof rawObj.x_bank_code === "string" ? rawObj.x_bank_code : null
    const rawEpaycoBankName =
      [
        typeof rawObj.x_bank_name === "string" ? rawObj.x_bank_name : "",
        typeof rawObj.x_franchise === "string" ? rawObj.x_franchise : "",
      ]
        .filter((part) => part.trim().length > 0)
        .join(" / ") || null

    try {
      assertNonBancolombiaProvider({
        provider: "epayco_davivienda",
        bankCode: rawEpaycoBankCode,
        bankName: rawEpaycoBankName,
      })
    } catch (err) {
      if (err instanceof ForbiddenBankProviderError) {
        return NextResponse.json(
          { ok: false, error: err.code, message: err.message },
          { status: 403 },
        )
      }
      throw err
    }

    const signaturePayload: EpaycoSignaturePayload = {
      x_cust_id_cliente:
        typeof rawObj.x_cust_id_cliente === "string" ||
        typeof rawObj.x_cust_id_cliente === "number"
          ? rawObj.x_cust_id_cliente
          : null,
      x_ref_payco:
        typeof rawObj.x_ref_payco === "string" || typeof rawObj.x_ref_payco === "number"
          ? rawObj.x_ref_payco
          : null,
      x_transaction_id:
        typeof rawObj.x_transaction_id === "string" ||
        typeof rawObj.x_transaction_id === "number"
          ? rawObj.x_transaction_id
          : null,
      x_amount:
        typeof rawObj.x_amount === "string" || typeof rawObj.x_amount === "number"
          ? rawObj.x_amount
          : null,
      x_currency_code:
        typeof rawObj.x_currency_code === "string" ? rawObj.x_currency_code : null,
      x_signature: typeof rawObj.x_signature === "string" ? rawObj.x_signature : null,
    }

    if (!verifyEpaycoConfirmationSignature(signaturePayload)) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_webhook_signature",
          message: "Firma SHA-256 de confirmación ePayco inválida o credenciales ausentes.",
        },
        { status: 401 },
      )
    }

    const parsedEpayco = EpaycoConfirmationPayloadSchema.safeParse(rawObj)
    if (!parsedEpayco.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message:
            parsedEpayco.error.issues[0]?.message ?? "Payload de confirmación ePayco inválido.",
        },
        { status: 400 },
      )
    }

    const mappedStatus = mapEpaycoResponseCode(parsedEpayco.data.x_cod_response)
    if (!mappedStatus) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message: `Código x_cod_response de ePayco no soportado: ${parsedEpayco.data.x_cod_response}`,
        },
        { status: 400 },
      )
    }

    const invoiceRef = (
      parsedEpayco.data.x_id_invoice ||
      parsedEpayco.data.x_extra1 ||
      ""
    ).trim()

    const normalizedEpaycoPayload = PseWebhookPayloadSchema.safeParse({
      provider: "epayco_davivienda",
      eventId: `epayco:${parsedEpayco.data.x_ref_payco}:${parsedEpayco.data.x_transaction_id}:${parsedEpayco.data.x_cod_response}`,
      orderId: UUID_REGEX.test(invoiceRef) ? invoiceRef : undefined,
      orderRef: invoiceRef.length > 0 && !UUID_REGEX.test(invoiceRef) ? invoiceRef : undefined,
      status: mappedStatus,
      amountCop: Number(parsedEpayco.data.x_amount),
      bankCode: parsedEpayco.data.x_bank_code ?? null,
      bankName: rawEpaycoBankName,
      externalRef: parsedEpayco.data.x_ref_payco,
    })

    if (!normalizedEpaycoPayload.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message:
            normalizedEpaycoPayload.error.issues[0]?.message ??
            "Referencia de orden ePayco inválida.",
        },
        { status: 400 },
      )
    }

    const settlement = await settlePseWebhookPayload(normalizedEpaycoPayload.data, rawBody)
    const { httpStatus, ...responseBody } = settlement
    return NextResponse.json(responseBody, { status: httpStatus })
  }

  // Branch 2: Generic / Koywe / BlindPay HMAC-SHA256 signed webhook.
  const rawProvider =
    typeof rawObj.provider === "string"
      ? rawObj.provider
      : req.headers.get("x-pse-provider")
  const rawBankCode = typeof rawObj.bankCode === "string" ? rawObj.bankCode : null
  const rawBankName = typeof rawObj.bankName === "string" ? rawObj.bankName : null

  // Enforce strict Bancolombia / Wompi / Nequi / 1007 prohibition before enum narrowing.
  try {
    assertNonBancolombiaProvider({
      provider: rawProvider,
      bankCode: rawBankCode,
      bankName: rawBankName,
    })
  } catch (err) {
    if (err instanceof ForbiddenBankProviderError) {
      return NextResponse.json(
        { ok: false, error: err.code, message: err.message },
        { status: 403 },
      )
    }
    throw err
  }

  // Fail-closed cryptographic HMAC-SHA256 verification before any DB mutation.
  const signatureHeader = extractSignatureHeader(req)
  if (!verifyPseWebhookSignature(rawBody, signatureHeader, rawProvider)) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_webhook_signature",
        message: "Firma HMAC-SHA256 del webhook PSE inválida o ausente.",
      },
      { status: 401 },
    )
  }

  const parsed = PseWebhookPayloadSchema.safeParse(rawObj)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_payload",
        message: parsed.error.issues[0]?.message ?? "Payload de webhook PSE inválido.",
      },
      { status: 400 },
    )
  }

  const settlement = await settlePseWebhookPayload(parsed.data, rawBody)
  const { httpStatus, ...responseBody } = settlement
  return NextResponse.json(responseBody, { status: httpStatus })
}
