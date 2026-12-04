import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import type {
  ColombianDocumentType,
  ColombianKycSubmission,
  HumanChallengeToken,
  HumanVerificationPort,
  PowChallengeSolution,
  PowChallengeToken,
} from "@/domain/ports/human-verification.port"

const EPHEMERAL_RUNTIME_SECRET = randomBytes(32).toString("hex")
const CHALLENGE_TTL_MS = 10 * 60 * 1000
const POW_CHALLENGE_TTL_MS = 5 * 60 * 1000
const POW_DEFAULT_DIFFICULTY = 3
const POW_MIN_DIFFICULTY = 2
const POW_MAX_DIFFICULTY = 5
const POW_MAX_SOLUTION = 2_000_000
const MAX_SPENT_NONCES = 2000
const spentChallengeNonces = new Set<string>()
export const HUMAN_COOKIE_NAME = "lanark_human_ok"
export const HUMAN_COOKIE_TTL_SEC = 60 * 60 * 12

function deriveDomainSecret(rawKey: string, domain: string): string {
  return createHmac("sha256", rawKey).update(domain).digest("hex")
}

function cookieSecret(): string {
  const explicit =
    process.env.HUMAN_CHALLENGE_SECRET?.trim() ||
    process.env.VAULT_SERVER_SECRET?.trim()
  if (explicit) return explicit

  const vaultKey = process.env.LANARK_VAULT_ENCRYPTION_KEY?.trim()
  if (vaultKey) return deriveDomainSecret(vaultKey, "lanark:human-gate:cookie:v1")

  const authSecret =
    process.env.NEXTAUTH_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim()
  if (authSecret) return deriveDomainSecret(authSecret, "lanark:human-gate:cookie:v1")

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (serviceRoleKey) {
    return deriveDomainSecret(serviceRoleKey, "lanark:human-gate:cookie:v1")
  }

  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    console.warn(
      "[human-verification] Using ephemeral runtime secret: configure HUMAN_CHALLENGE_SECRET in production for cross-instance stateless PoW verification.",
    )
  }
  return EPHEMERAL_RUNTIME_SECRET
}

export function signHumanGateCookie(nonce: string, expiresAt: number): string {
  const payload = `${nonce}:${expiresAt}`
  const sig = createHmac("sha256", cookieSecret()).update(payload).digest("hex")
  return `${payload}:${sig}`
}

export function isHumanGateCookieValid(raw: string | undefined): boolean {
  if (!raw) return false
  const parts = raw.split(":")
  if (parts.length !== 3) return false
  const [nonce, expStr, sig] = parts
  const expiresAt = Number(expStr)
  if (!nonce || !expStr || !sig || !Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return false
  }
  const expected = signHumanGateCookie(nonce, expiresAt)
  const rawBuf = Buffer.from(raw, "utf8")
  const expectedBuf = Buffer.from(expected, "utf8")
  if (rawBuf.length !== expectedBuf.length) {
    return false
  }
  return timingSafeEqual(rawBuf, expectedBuf)
}

function resolveChallengeSecret(overrideSecret?: string): string {
  if (overrideSecret) return overrideSecret
  return cookieSecret()
}

function signChallengePayload(
  payload: { nonce: string; a: number; b: number; issuedAt: number; expiresAt: number },
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(`${payload.nonce}:${payload.a}:${payload.b}:${payload.issuedAt}:${payload.expiresAt}`)
    .digest("hex")
}

function signPowChallengePayload(
  payload: {
    nonce: string
    salt: string
    difficulty: number
    issuedAt: number
    expiresAt: number
  },
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(
      `${payload.nonce}:${payload.salt}:${payload.difficulty}:${payload.issuedAt}:${payload.expiresAt}`,
    )
    .digest("hex")
}

export function issuePowChallenge(
  difficulty: number = POW_DEFAULT_DIFFICULTY,
  overrideSecret?: string,
): PowChallengeToken {
  const safeDifficulty = Number.isInteger(difficulty)
    ? Math.min(POW_MAX_DIFFICULTY, Math.max(POW_MIN_DIFFICULTY, difficulty))
    : POW_DEFAULT_DIFFICULTY
  const nonce = randomBytes(12).toString("hex")
  const salt = randomBytes(12).toString("hex")
  const issuedAt = Date.now()
  const expiresAt = issuedAt + POW_CHALLENGE_TTL_MS
  const secret = resolveChallengeSecret(overrideSecret)
  const signature = signPowChallengePayload(
    { nonce, salt, difficulty: safeDifficulty, issuedAt, expiresAt },
    secret,
  )
  return {
    nonce,
    salt,
    difficulty: safeDifficulty,
    issuedAt,
    expiresAt,
    signature,
  }
}

export function verifyPowChallenge(
  input: PowChallengeSolution,
  overrideSecret?: string,
): boolean {
  const now = Date.now()
  if (
    !input.nonce ||
    !input.salt ||
    !input.signature ||
    spentChallengeNonces.has(input.nonce) ||
    !Number.isInteger(input.difficulty) ||
    input.difficulty < POW_MIN_DIFFICULTY ||
    input.difficulty > POW_MAX_DIFFICULTY ||
    !Number.isFinite(input.issuedAt) ||
    !Number.isFinite(input.expiresAt) ||
    now > input.expiresAt ||
    !Number.isInteger(input.solution) ||
    input.solution < 0 ||
    input.solution > POW_MAX_SOLUTION
  ) {
    return false
  }

  const secret = resolveChallengeSecret(overrideSecret)
  const expectedSig = signPowChallengePayload(
    {
      nonce: input.nonce,
      salt: input.salt,
      difficulty: input.difficulty,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    },
    secret,
  )
  const expectedBuf = Buffer.from(expectedSig, "utf8")
  const receivedBuf = Buffer.from(input.signature, "utf8")
  if (
    expectedBuf.length === 0 ||
    expectedBuf.length !== receivedBuf.length ||
    !timingSafeEqual(expectedBuf, receivedBuf)
  ) {
    return false
  }

  const hashHex = createHash("sha256")
    .update(`${input.salt}:${input.nonce}:${input.solution}`)
    .digest("hex")
  if (!hashHex.startsWith("0".repeat(input.difficulty))) {
    return false
  }

  if (spentChallengeNonces.size >= MAX_SPENT_NONCES) {
    spentChallengeNonces.clear()
  }
  spentChallengeNonces.add(input.nonce)
  return true
}

export const ColombianKycSchema = z
  .object({
    documentType: z.enum(["CC", "CE", "PPT", "PASAPORTE"]),
    documentNumber: z
      .string()
      .trim()
      .min(6, "El número de documento debe tener al menos 6 caracteres")
      .max(16, "El número de documento es demasiado largo")
      .regex(/^[A-Za-z0-9-]+$/, "Usa solo letras, números o guiones sin espacios"),
    fullName: z
      .string()
      .trim()
      .min(4, "Ingresa tu nombre completo tal como aparece en el documento")
      .max(90, "El nombre es demasiado largo")
      .refine((v) => v.split(/\s+/).filter(Boolean).length >= 2, {
        message: "Ingresa al menos nombre y apellido",
      }),
    phone: z
      .string()
      .trim()
      .transform((val) => val.replace(/[\s()-]/g, ""))
      .refine((val) => /^(?:\+?57)?3\d{9}$/.test(val), {
        message: "Ingresa un celular colombiano válido (ej. +573101234567 o 3101234567)",
      })
      .transform((val) => {
        const digits = val.replace(/^\+?57/, "")
        return `+57${digits}`
      }),
    acceptDataPolicy: z.literal(true, {
      error: "Debes autorizar el tratamiento de tus datos de verificación.",
    }),
  })
  .superRefine((val, ctx) => {
    const normalizedDoc = val.documentNumber.replace(/[-\s]/g, "")
    if (val.documentType === "CC" && !/^\d{6,10}$/.test(normalizedDoc)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["documentNumber"],
        message: "La Cédula de Ciudadanía debe tener entre 6 y 10 dígitos numéricos",
      })
    }
    if (val.documentType === "PPT" && !/^\d{6,12}$/.test(normalizedDoc)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["documentNumber"],
        message: "El PPT debe contener entre 6 y 12 dígitos numéricos",
      })
    }
  })

export function validateColombianKycInput(
  raw: unknown,
): { ok: true; data: ColombianKycSubmission } | { ok: false; error: string } {
  const parsed = ColombianKycSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Datos de identificación inválidos",
    }
  }
  return { ok: true, data: parsed.data }
}

export function maskKycDocument(
  docType: ColombianDocumentType,
  docNumber: string,
): string {
  const clean = docNumber.replace(/\s+/g, "").toUpperCase()
  const tail = clean.slice(-4)
  return `${docType} ••••${tail}`
}

export function hashKycDocument(
  userId: string,
  docType: ColombianDocumentType,
  docNumber: string,
  overrideSecret?: string,
): string {
  const clean = docNumber.replace(/[-\s]+/g, "").toUpperCase()
  const secret = resolveChallengeSecret(overrideSecret)
  return createHmac("sha256", secret)
    .update(`lanark-kyc:${userId}:${docType}:${clean}`)
    .digest("hex")
}

export async function verifyTurnstileToken(
  token: string,
  remoteIp?: string | null,
): Promise<{ configured: boolean; ok: boolean; error?: string }> {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (!secretKey) {
    return {
      configured: false,
      ok: false,
      error: "turnstile_not_configured",
    }
  }
  if (!token || token.trim().length < 8) {
    return {
      configured: true,
      ok: false,
      error: "Token Turnstile faltante o inválido",
    }
  }

  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token.trim(),
    })
    if (remoteIp) body.set("remoteip", remoteIp)

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
    })
    const json = (await res.json().catch(() => null)) as {
      success?: boolean
      "error-codes"?: string[]
    } | null
    if (!res.ok || !json?.success) {
      return {
        configured: true,
        ok: false,
        error: json?.["error-codes"]?.[0] ?? "Verificación Turnstile rechazada",
      }
    }
    return { configured: true, ok: true }
  } catch (err) {
    return {
      configured: true,
      ok: false,
      error: err instanceof Error ? err.message : "Error validando Turnstile",
    }
  }
}

export class ColombianHumanVerificationAdapter implements HumanVerificationPort {
  private readonly secretOverride?: string

  constructor(secretOverride?: string) {
    this.secretOverride = secretOverride
  }

  getCapabilities() {
    const turnstileSiteKey =
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || null
    const turnstileConfigured = Boolean(
      turnstileSiteKey && process.env.TURNSTILE_SECRET_KEY?.trim(),
    )
    const selfProtocolConfigured = Boolean(
      process.env.SELF_PROTOCOL_APP_ID?.trim() ||
        process.env.NEXT_PUBLIC_SELF_APP_ID?.trim(),
    )
    return {
      turnstileConfigured,
      turnstileSiteKey,
      selfProtocolConfigured,
    }
  }

  issueChallenge(): HumanChallengeToken {
    const a = randomInt(3, 19)
    const b = randomInt(2, 17)
    const issuedAt = Date.now()
    const expiresAt = issuedAt + CHALLENGE_TTL_MS
    const nonce = randomBytes(12).toString("hex")
    const secret = resolveChallengeSecret(this.secretOverride)
    const signature = signChallengePayload(
      { nonce, a, b, issuedAt, expiresAt },
      secret,
    )
    return {
      nonce,
      prompt: `¿Cuánto es ${a} + ${b}?`,
      a,
      b,
      issuedAt,
      expiresAt,
      signature,
    }
  }

  verifyChallengeResponse(input: {
    nonce: string
    a: number
    b: number
    answer: string
    issuedAt: number
    expiresAt: number
    signature: string
  }): boolean {
    const now = Date.now()
    if (
      !input.nonce ||
      spentChallengeNonces.has(input.nonce) ||
      !Number.isFinite(input.a) ||
      !Number.isFinite(input.b) ||
      !Number.isFinite(input.expiresAt) ||
      now > input.expiresAt
    ) {
      return false
    }

    const secret = resolveChallengeSecret(this.secretOverride)
    const expectedSig = signChallengePayload(
      {
        nonce: input.nonce,
        a: input.a,
        b: input.b,
        issuedAt: input.issuedAt,
        expiresAt: input.expiresAt,
      },
      secret,
    )
    const expectedBuf = Buffer.from(expectedSig, "hex")
    const receivedBuf = Buffer.from(input.signature, "hex")
    if (
      expectedBuf.length === 0 ||
      expectedBuf.length !== receivedBuf.length ||
      !timingSafeEqual(expectedBuf, receivedBuf)
    ) {
      return false
    }

    const numericAnswer = Number(input.answer.trim())
    const isCorrect =
      Number.isInteger(numericAnswer) && numericAnswer === input.a + input.b
    if (!isCorrect) return false

    if (spentChallengeNonces.size >= MAX_SPENT_NONCES) {
      spentChallengeNonces.clear()
    }
    spentChallengeNonces.add(input.nonce)
    return true
  }

  issuePowChallenge(difficulty: number = POW_DEFAULT_DIFFICULTY): PowChallengeToken {
    return issuePowChallenge(difficulty, this.secretOverride)
  }

  verifyPowChallenge(input: PowChallengeSolution): boolean {
    return verifyPowChallenge(input, this.secretOverride)
  }
}
