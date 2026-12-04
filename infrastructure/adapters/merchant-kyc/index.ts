import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { ColombianNit } from "@/domain/value-objects/colombian-nit"
import type {
  MerchantKycPort,
  MerchantKycProvider,
} from "@/domain/ports/merchant-kyc.port"
import {
  decryptVaultData,
  encryptVaultData,
  generateUserSalt,
} from "@/lib/vault/crypto"

export const MERCHANT_KYC_BUCKET = "merchant-kyc-docs"
export const KYC_SIGNED_URL_TTL_SECONDS = 60
export const MAX_KYC_DOC_BYTES = 5 * 1024 * 1024 // 5 MB

const DEV_FALLBACK_KYC_HASH_SECRET =
  "lanark-dev-kyc-hash-secret-do-not-use-in-production-0123456789abcdef"

const UUID_PATTERN =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"

const KYC_STORAGE_PATH_REGEX = new RegExp(
  `^(${UUID_PATTERN})/(rut|chamber)-${UUID_PATTERN}\\.(pdf|png|jpg|webp)$`,
  "i",
)

export type KycExternalProvider = Exclude<MerchantKycProvider, "lanark_internal">

export interface VerifiedKycDocumentFormat {
  readonly mime: "application/pdf" | "image/png" | "image/jpeg" | "image/webp"
  readonly ext: "pdf" | "png" | "jpg" | "webp"
}

export interface EncryptedNitRecord {
  readonly normalizedBase: string
  readonly verificationDigit: number
  readonly formatted: string
  readonly masked: string
  readonly hash: string
  readonly taxIdEncrypted: string
  readonly taxIdIv: string
  readonly taxIdAuthTag: string
  readonly taxIdSalt: string
}

export interface DecryptedNitPayload {
  readonly nit: string
  readonly baseDigits: string
  readonly verificationDigit: number
  readonly salt: string
}

function resolveKycHashSecret(): string {
  const secret =
    process.env.KYC_HASH_SECRET?.trim() ||
    process.env.VAULT_SERVER_SECRET?.trim() ||
    process.env.LANARK_VAULT_ENCRYPTION_KEY?.trim()

  if (secret) {
    return createHmac("sha256", secret)
      .update("lanark:merchant-kyc:nit-hash:v1")
      .digest("hex")
  }

  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "[merchant-kyc] KYC_HASH_SECRET, VAULT_SERVER_SECRET, or LANARK_VAULT_ENCRYPTION_KEY is required in production",
    )
  }

  return DEV_FALLBACK_KYC_HASH_SECRET
}

function resolveWebhookSecret(provider: KycExternalProvider): string | null {
  switch (provider) {
    case "truora":
      return process.env.TRUORA_WEBHOOK_SECRET?.trim() || null
    case "verifik":
      return process.env.VERIFIK_WEBHOOK_SECRET?.trim() || null
    case "metamap":
      return process.env.METAMAP_WEBHOOK_SECRET?.trim() || null
  }
}

/**
 * Inspects file magic bytes to validate KYC uploads (RUT / Cámara de Comercio).
 * Accepts strictly PDF, PNG, JPEG, and WebP; rejects SVG, HTML, text, and executables.
 */
export function detectKycDocumentMime(
  buffer: Uint8Array | Buffer,
): VerifiedKycDocumentFormat | null {
  if (!buffer || buffer.length < 3) return null

  // PDF: %PDF- (25 50 44 46 2D)
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { mime: "application/pdf", ext: "pdf" }
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" }
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" }
  }

  // WebP: RIFF....WEBP (52 49 46 46 .... 57 45 42 50)
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" }
  }

  return null
}

/**
 * Validates that a KYC document storage path strictly conforms to
 * `<ownerUuid>/<docKind>-<uuid>.<ext>` (blocking full URLs and path traversal).
 */
export function isValidKycStoragePath(
  storagePath: string | null | undefined,
  expectedOwnerId?: string,
): boolean {
  if (!storagePath || typeof storagePath !== "string") return false
  if (storagePath.includes("..") || storagePath.includes("://")) return false
  const match = KYC_STORAGE_PATH_REGEX.exec(storagePath)
  if (!match) return false
  if (expectedOwnerId && match[1].toLowerCase() !== expectedOwnerId.toLowerCase()) {
    return false
  }
  return true
}

/**
 * Constant-time check for the backend KYC reviewer bearer token.
 * Fails closed when LANARK_KYC_REVIEWER_TOKEN is unset.
 */
export function verifyReviewerToken(candidate: string | null | undefined): boolean {
  const configured = process.env.LANARK_KYC_REVIEWER_TOKEN?.trim()
  if (!configured || !candidate || typeof candidate !== "string") {
    return false
  }
  const trimmedCandidate = candidate.trim()
  if (!trimmedCandidate) return false

  const expectedDigest = createHash("sha256").update(configured, "utf8").digest()
  const candidateDigest = createHash("sha256").update(trimmedCandidate, "utf8").digest()
  return timingSafeEqual(expectedDigest, candidateDigest)
}

export class ColombianMerchantKycAdapter implements MerchantKycPort {
  validateAndHashNit(
    nit: string,
    storeSalt?: string,
  ): {
    readonly normalizedBase: string
    readonly verificationDigit: number
    readonly formatted: string
    readonly masked: string
    readonly hash: string
  } {
    const parsed = ColombianNit.parse(nit)
    const secret = resolveKycHashSecret()
    const scope = storeSalt?.trim() ? storeSalt.trim() : "global"
    const hash = createHmac("sha256", secret)
      .update(`${scope}:${parsed.formatted}`, "utf8")
      .digest("hex")

    return {
      normalizedBase: parsed.baseDigits,
      verificationDigit: parsed.verificationDigit,
      formatted: parsed.formatted,
      masked: parsed.masked,
      hash,
    }
  }

  encryptNitRecord(nit: string, storeSalt?: string): EncryptedNitRecord {
    const validated = this.validateAndHashNit(nit, storeSalt)
    const salt = generateUserSalt()
    const payload: DecryptedNitPayload = {
      nit: validated.formatted,
      baseDigits: validated.normalizedBase,
      verificationDigit: validated.verificationDigit,
      salt,
    }
    const encrypted = encryptVaultData(payload)

    return {
      normalizedBase: validated.normalizedBase,
      verificationDigit: validated.verificationDigit,
      formatted: validated.formatted,
      masked: validated.masked,
      hash: validated.hash,
      taxIdEncrypted: encrypted.ciphertext,
      taxIdIv: encrypted.iv,
      taxIdAuthTag: encrypted.authTag,
      taxIdSalt: salt,
    }
  }

  decryptNitRecord(encrypted: {
    readonly ciphertext: string
    readonly iv: string
    readonly authTag: string
  }): DecryptedNitPayload {
    return decryptVaultData<DecryptedNitPayload>(encrypted)
  }

  getProviderStatus(provider: MerchantKycProvider): {
    readonly provider: MerchantKycProvider
    readonly configured: boolean
  } {
    switch (provider) {
      case "lanark_internal":
        return { provider, configured: true }
      case "truora":
        return {
          provider,
          configured: Boolean(
            process.env.TRUORA_API_KEY?.trim() &&
              process.env.TRUORA_WEBHOOK_SECRET?.trim(),
          ),
        }
      case "verifik":
        return {
          provider,
          configured: Boolean(
            process.env.VERIFIK_API_KEY?.trim() &&
              process.env.VERIFIK_WEBHOOK_SECRET?.trim(),
          ),
        }
      case "metamap":
        return {
          provider,
          configured: Boolean(
            process.env.METAMAP_CLIENT_ID?.trim() &&
              process.env.METAMAP_WEBHOOK_SECRET?.trim(),
          ),
        }
    }
  }

  listProviderStatuses(): readonly {
    readonly provider: MerchantKycProvider
    readonly configured: boolean
  }[] {
    const providers: readonly MerchantKycProvider[] = [
      "lanark_internal",
      "truora",
      "verifik",
      "metamap",
    ]
    return providers.map((provider) => this.getProviderStatus(provider))
  }

  verifyWebhookSignature(params: {
    provider: KycExternalProvider
    rawBody: string
    signatureHeader: string | null
  }): boolean {
    const secret = resolveWebhookSecret(params.provider)
    if (!secret || !params.signatureHeader || !params.rawBody) {
      return false
    }

    const normalizedHeader = params.signatureHeader
      .trim()
      .replace(/^sha256=/i, "")
      .trim()

    if (!/^[0-9a-fA-F]{64}$/.test(normalizedHeader)) {
      return false
    }

    const expectedHex = createHmac("sha256", secret)
      .update(params.rawBody, "utf8")
      .digest("hex")

    const expectedBuf = Buffer.from(expectedHex, "hex")
    const providedBuf = Buffer.from(normalizedHeader, "hex")

    if (expectedBuf.length !== providedBuf.length) {
      return false
    }

    return timingSafeEqual(expectedBuf, providedBuf)
  }
}

let sharedAdapter: ColombianMerchantKycAdapter | null = null

export function getMerchantKycAdapter(): ColombianMerchantKycAdapter {
  if (sharedAdapter === null) {
    sharedAdapter = new ColombianMerchantKycAdapter()
  }
  return sharedAdapter
}

export function validateAndHashNit(nit: string, storeSalt?: string) {
  return getMerchantKycAdapter().validateAndHashNit(nit, storeSalt)
}

export function encryptNitRecord(nit: string, storeSalt?: string): EncryptedNitRecord {
  return getMerchantKycAdapter().encryptNitRecord(nit, storeSalt)
}

export function decryptNitRecord(encrypted: {
  readonly ciphertext: string
  readonly iv: string
  readonly authTag: string
}): DecryptedNitPayload {
  return getMerchantKycAdapter().decryptNitRecord(encrypted)
}

export function getProviderStatus(provider: MerchantKycProvider) {
  return getMerchantKycAdapter().getProviderStatus(provider)
}

export function verifyWebhookSignature(params: {
  provider: KycExternalProvider
  rawBody: string
  signatureHeader: string | null
}): boolean {
  return getMerchantKycAdapter().verifyWebhookSignature(params)
}
