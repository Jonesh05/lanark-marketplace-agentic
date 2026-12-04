import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import type {
  ColombianDocumentType,
  HumanVerificationStatus,
} from "@/domain/ports/human-verification.port"
import {
  ColombianHumanVerificationAdapter,
  HUMAN_COOKIE_NAME,
  HUMAN_COOKIE_TTL_SEC,
  hashKycDocument,
  isHumanGateCookieValid,
  maskKycDocument,
  signHumanGateCookie,
  validateColombianKycInput,
  verifyTurnstileToken,
} from "@/infrastructure/adapters/human-verification"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ChallengeResponseSchema = z.object({
  nonce: z.string().min(8),
  a: z.number().int(),
  b: z.number().int(),
  answer: z.string().min(1),
  issuedAt: z.number().int(),
  expiresAt: z.number().int(),
  signature: z.string().min(16),
})

const PowSolutionSchema = z.object({
  nonce: z.string().min(8),
  salt: z.string().min(8),
  difficulty: z.number().int().min(2).max(5),
  issuedAt: z.number().int(),
  expiresAt: z.number().int(),
  signature: z.string().min(16),
  solution: z.number().int().min(0).max(2_000_000),
})

const PostBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("verify_human"),
    turnstileToken: z.string().optional(),
    pow: PowSolutionSchema.optional(),
    challenge: ChallengeResponseSchema.optional(),
  }),
  z.object({
    action: z.literal("submit_kyc"),
    turnstileToken: z.string().optional(),
    pow: PowSolutionSchema.optional(),
    challenge: ChallengeResponseSchema.optional(),
    kyc: z.unknown(),
  }),
])

export async function GET() {
  const adapter = new ColombianHumanVerificationAdapter()
  const caps = adapter.getCapabilities()
  const challenge = adapter.issueChallenge()
  const powChallenge = adapter.issuePowChallenge()

  const jar = await cookies()
  const cookieValid = isHumanGateCookieValid(jar.get(HUMAN_COOKIE_NAME)?.value)

  let level: HumanVerificationStatus["level"] = cookieValid
    ? "human_checked"
    : "none"
  let kycCompleted = false
  let documentType: ColombianDocumentType | null = null
  let maskedDocument: string | null = null
  let fullName: string | null = null
  let verifiedAt: string | null = null

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (user) {
      const admin = createAdminClient()
      const { data: hv, error: hvErr } = await admin
        .from("human_verifications")
        .select("level, document_type, masked_document, full_name, verified_at")
        .eq("user_id", user.id)
        .maybeSingle()

      if (!hvErr && hv) {
        if (
          hv.level === "human_checked" ||
          hv.level === "basic_kyc" ||
          hv.level === "verified_self"
        ) {
          level = hv.level
        }
        kycCompleted = hv.level === "basic_kyc" || hv.level === "verified_self"
        documentType = (hv.document_type as ColombianDocumentType | null) ?? null
        maskedDocument = hv.masked_document ?? null
        fullName = hv.full_name ?? null
        verifiedAt = hv.verified_at ?? null
      }
    }
  } catch (err) {
    console.warn(
      "[human-check GET] DB lookup warning:",
      err instanceof Error ? err.message : String(err),
    )
  }

  const status: HumanVerificationStatus = {
    level,
    humanChecked: cookieValid || level !== "none",
    kycCompleted,
    documentType,
    maskedDocument,
    fullName,
    turnstileConfigured: caps.turnstileConfigured,
    turnstileSiteKey: caps.turnstileSiteKey,
    selfProtocolConfigured: caps.selfProtocolConfigured,
    verifiedAt,
  }

  return NextResponse.json(
    { ok: true, status, challenge, powChallenge },
    { status: 200 },
  )
}

export async function POST(req: Request) {
  let raw: unknown = {}
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      { ok: false, error: "Cuerpo JSON inválido" },
      { status: 400 },
    )
  }

  const parsed = PostBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Solicitud inválida",
      },
      { status: 400 },
    )
  }

  const adapter = new ColombianHumanVerificationAdapter()
  const caps = adapter.getCapabilities()
  const jar = await cookies()
  const hasValidCookie = isHumanGateCookieValid(
    jar.get(HUMAN_COOKIE_NAME)?.value,
  )

  let verifiedHuman = false
  let methodUsed: "turnstile" | "hmac_human_challenge" = "hmac_human_challenge"

  if (caps.turnstileConfigured && parsed.data.turnstileToken) {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null
    const turnstile = await verifyTurnstileToken(parsed.data.turnstileToken, ip)
    if (turnstile.ok) {
      verifiedHuman = true
      methodUsed = "turnstile"
    } else if (!parsed.data.pow && !parsed.data.challenge) {
      return NextResponse.json(
        {
          ok: false,
          error: turnstile.error ?? "No se pudo validar Cloudflare Turnstile.",
        },
        { status: 403 },
      )
    }
  }

  if (!verifiedHuman && parsed.data.pow) {
    if (adapter.verifyPowChallenge(parsed.data.pow)) {
      verifiedHuman = true
      methodUsed = "hmac_human_challenge"
    } else {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Prueba de seguridad expirada o inválida. Intenta nuevamente.",
        },
        { status: 403 },
      )
    }
  }

  if (!verifiedHuman && parsed.data.challenge) {
    if (adapter.verifyChallengeResponse(parsed.data.challenge)) {
      verifiedHuman = true
      methodUsed = "hmac_human_challenge"
    } else {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Respuesta anti-bot incorrecta o expirada. Intenta nuevamente.",
        },
        { status: 403 },
      )
    }
  }

  if (!verifiedHuman && !(parsed.data.action === "submit_kyc" && hasValidCookie)) {
    return NextResponse.json(
      {
        ok: false,
        error: "Debes completar la verificación humana antes de continuar.",
      },
      { status: 403 },
    )
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const expMs = Date.now() + HUMAN_COOKIE_TTL_SEC * 1000
  const cookieNonce =
    parsed.data.pow?.nonce ??
    parsed.data.challenge?.nonce ??
    `turnstile-${Date.now()}`
  const cookieToken = signHumanGateCookie(cookieNonce, expMs)

  if (parsed.data.action === "verify_human") {
    let effectiveLevel: HumanVerificationStatus["level"] = "human_checked"

    if (user) {
      try {
        const admin = createAdminClient()
        const { data: existingHv } = await admin
          .from("human_verifications")
          .select("level")
          .eq("user_id", user.id)
          .maybeSingle()

        const existingLevel = existingHv?.level
        const preserveHigherLevel =
          existingLevel === "basic_kyc" || existingLevel === "verified_self"

        if (preserveHigherLevel) {
          effectiveLevel = existingLevel
          await admin
            .from("human_verifications")
            .update({
              updated_at: new Date().toISOString(),
            })
            .eq("user_id", user.id)
        } else {
          await admin.from("human_verifications").upsert(
            {
              user_id: user.id,
              method: methodUsed,
              level: "human_checked",
              verified_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
            { onConflict: "user_id" },
          )
        }
      } catch (dbErr) {
        console.warn(
          "[human-check POST] human_verifications upsert warning:",
          dbErr instanceof Error ? dbErr.message : String(dbErr),
        )
      }
    }

    const res = NextResponse.json({
      ok: true,
      humanChecked: true,
      level: effectiveLevel,
      method: methodUsed,
    })
    res.cookies.set(HUMAN_COOKIE_NAME, cookieToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: HUMAN_COOKIE_TTL_SEC,
    })
    return res
  }

  // submit_kyc
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "Inicia sesión para completar tu KYC básico." },
      { status: 401 },
    )
  }

  const kycValidation = validateColombianKycInput(parsed.data.kyc)
  if (!kycValidation.ok) {
    return NextResponse.json(
      { ok: false, error: kycValidation.error },
      { status: 400 },
    )
  }

  const kyc = kycValidation.data
  const docHash = hashKycDocument(user.id, kyc.documentType, kyc.documentNumber)
  const maskedDoc = maskKycDocument(kyc.documentType, kyc.documentNumber)
  const nowIso = new Date().toISOString()

  let effectiveKycLevel: HumanVerificationStatus["level"] = "basic_kyc"
  try {
    const admin = createAdminClient()
    const { data: existingHv } = await admin
      .from("human_verifications")
      .select("level")
      .eq("user_id", user.id)
      .maybeSingle()

    if (existingHv?.level === "verified_self") {
      effectiveKycLevel = "verified_self"
    }

    await admin
      .from("profiles")
      .update({ full_name: kyc.fullName, phone: kyc.phone })
      .eq("id", user.id)

    const { error: upsertErr } = await admin.from("human_verifications").upsert(
      {
        user_id: user.id,
        method: "cedula_kyc",
        level: effectiveKycLevel,
        document_type: kyc.documentType,
        document_hash: docHash,
        masked_document: maskedDoc,
        full_name: kyc.fullName,
        phone_last4: kyc.phone.slice(-4),
        verified_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: "user_id" },
    )

    if (upsertErr) {
      console.error(
        "[human-check submit_kyc] DB upsert failed:",
        upsertErr.message,
      )
      return NextResponse.json(
        {
          ok: false,
          error: "No pudimos guardar tu verificación KYC. Intenta nuevamente.",
        },
        { status: 500 },
      )
    }
  } catch (err) {
    console.error(
      "[human-check submit_kyc] DB persistence error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      {
        ok: false,
        error: "No pudimos guardar tu verificación KYC. Intenta nuevamente.",
      },
      { status: 500 },
    )
  }

  const res = NextResponse.json({
    ok: true,
    persisted: true,
    status: {
      level: effectiveKycLevel,
      humanChecked: true,
      kycCompleted: true,
      documentType: kyc.documentType,
      maskedDocument: maskedDoc,
      fullName: kyc.fullName,
      turnstileConfigured: caps.turnstileConfigured,
      turnstileSiteKey: caps.turnstileSiteKey,
      selfProtocolConfigured: caps.selfProtocolConfigured,
      verifiedAt: nowIso,
    } satisfies HumanVerificationStatus,
  })
  res.cookies.set(HUMAN_COOKIE_NAME, cookieToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: HUMAN_COOKIE_TTL_SEC,
  })
  return res
}
