import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import {
  assertNonBancolombiaProvider,
  ForbiddenBankProviderError,
} from "@/domain/ports/pse-ramp.port"
import {
  isPseSandboxEnabled,
  verifyPseSandboxToken,
  type PseSandboxTokenPayload,
} from "@/infrastructure/adapters/pse-ramp"
import {
  settlePseWebhookPayload,
  type PseWebhookPayload,
} from "@/app/api/payments/pse/webhook/route"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const SandboxCompleteSchema = z.object({
  token: z.string().trim().min(10, "Token de sandbox inválido"),
  outcome: z.enum(["approved", "failed"]),
})

export async function POST(req: Request) {
  if (!isPseSandboxEnabled()) {
    return NextResponse.json(
      {
        ok: false,
        error: "sandbox_disabled",
        message: "El modo sandbox PSE está deshabilitado en este entorno.",
      },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    )
  }

  try {
    let rawJson: unknown
    try {
      rawJson = await req.json()
    } catch {
      return NextResponse.json(
        { ok: false, error: "invalid_json", message: "Cuerpo JSON inválido." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const parsed = SandboxCompleteSchema.safeParse(rawJson)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_payload",
          message:
            parsed.error.issues[0]?.message ??
            "Parámetros de confirmación sandbox inválidos.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    let payload: PseSandboxTokenPayload | null = null
    try {
      payload = verifyPseSandboxToken(parsed.data.token)
    } catch (err: unknown) {
      console.warn(
        "[payments/pse/sandbox-complete] token verification blocked:",
        err instanceof Error ? err.message : String(err),
      )
      return NextResponse.json(
        {
          ok: false,
          error: "sandbox_disabled",
          message: "El modo sandbox PSE está deshabilitado en este entorno.",
        },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      )
    }

    if (!payload) {
      return NextResponse.json(
        {
          ok: false,
          error: "invalid_sandbox_token",
          message: "La sesión sandbox PSE expiró o la firma es inválida.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      )
    }

    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        {
          ok: false,
          error: "unauthorized",
          message: "Inicia sesión para completar la prueba bancaria PSE.",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      )
    }

    if (user.id !== payload.userId) {
      return NextResponse.json(
        {
          ok: false,
          error: "sandbox_user_mismatch",
          message: "Esta sesión de pago sandbox pertenece a otra cuenta.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      )
    }

    try {
      assertNonBancolombiaProvider({
        provider: payload.provider,
        bankCode: payload.bankCode,
        bankName: payload.bankName,
      })
    } catch (err: unknown) {
      if (err instanceof ForbiddenBankProviderError) {
        return NextResponse.json(
          { ok: false, error: err.code, message: err.message },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        )
      }
      throw err
    }

    const outcome = parsed.data.outcome
    const webhookPayload: PseWebhookPayload = {
      provider: payload.provider,
      eventId: `sandbox_${payload.externalRef}_${outcome}`,
      orderId: payload.orderId,
      orderRef: payload.orderRef,
      status: outcome === "approved" ? "settled" : "failed",
      amountCop: payload.copAmount,
      bankCode: payload.bankCode,
      bankName: payload.bankName,
      externalRef: payload.externalRef,
    }

    const rawBody = JSON.stringify({
      ...webhookPayload,
      sandbox: true,
    })

    const settlement = await settlePseWebhookPayload(webhookPayload, rawBody)
    if (!settlement.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: settlement.error,
          message: settlement.message,
        },
        { status: settlement.httpStatus, headers: { "Cache-Control": "no-store" } },
      )
    }

    const separator = payload.returnUrl.includes("?") ? "&" : "?"
    const returnUrl = `${payload.returnUrl}${separator}sandbox_result=${outcome}`

    return NextResponse.json(
      {
        ok: true,
        idempotent: settlement.idempotent,
        outcome,
        orderId: payload.orderId,
        orderRef: payload.orderRef,
        returnUrl,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  } catch (err: unknown) {
    if (err instanceof ForbiddenBankProviderError) {
      return NextResponse.json(
        { ok: false, error: err.code, message: err.message },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      )
    }
    const detail = err instanceof Error ? err.message : String(err)
    console.error("[payments/pse/sandbox-complete] unexpected POST error:", detail)
    return NextResponse.json(
      {
        ok: false,
        error: "sandbox_completion_failed",
        message: "Ocurrió un error inesperado al finalizar la prueba PSE.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
