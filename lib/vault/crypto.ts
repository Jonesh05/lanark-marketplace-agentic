import crypto from "node:crypto"
import { keccak256, stringToBytes, concat, type Hex } from "viem"

export const VAULT_ALGORITHM = "aes-256-gcm"
export const VAULT_IV_LENGTH = 12 // 96-bit IV recommended for AES-GCM
export const VAULT_AUTH_TAG_LENGTH = 16 // 128-bit authentication tag
export const MAX_PIN_ATTEMPTS = 5

export interface EncryptedVaultPayload {
  ciphertext: string
  iv: string
  authTag: string
}

export interface AuthorizeVaultAccessParams {
  role: string
  userId?: string | null
  order: {
    id?: string
    client_id?: string
    buyer_id?: string
    shopkeeper_id?: string
    status: string
    fulfillment_status?: string | null
  }
}

export interface AuthorizeVaultAccessResult {
  authorized: boolean
  reason?: "order_not_funded" | "unauthorized" | "unauthenticated"
  error?: string
}

/**
 * Resolves the 32-byte master encryption key for AES-256-GCM.
 * Reads LANARK_VAULT_ENCRYPTION_KEY from environment or returns a fallback for test/dev.
 */
export function getVaultMasterKey(): Buffer {
  const envKey = process.env.LANARK_VAULT_ENCRYPTION_KEY?.trim()
  if (envKey) {
    if (envKey.length === 64 && /^[0-9a-fA-F]{64}$/.test(envKey)) {
      return Buffer.from(envKey, "hex")
    }
    if (Buffer.byteLength(envKey, "utf8") === 32) {
      return Buffer.from(envKey, "utf8")
    }
    throw new Error(
      "[vault/crypto] LANARK_VAULT_ENCRYPTION_KEY must be 64 hex chars or 32 UTF-8 bytes",
    )
  }

  // Fallback to VAULT_SERVER_SECRET (derived deterministically to 32 bytes)
  // so environments that already set VAULT_SERVER_SECRET work consistently.
  const vaultSecret = process.env.VAULT_SERVER_SECRET?.trim()
  if (vaultSecret && vaultSecret.length >= 16) {
    return crypto
      .createHash("sha256")
      .update(`lanark:vault:aes256gcm:v1:${vaultSecret}`)
      .digest()
  }

  // Fail closed in live production runtime — never silently encrypt PII with a public fallback key.
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error("[vault/crypto] LANARK_VAULT_ENCRYPTION_KEY is required in production")
  }

  // Deterministic 32-byte fallback key for local dev and unit tests when env is unset
  return Buffer.from("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "hex")
}

/**
 * Normalizes postal and street addresses for consistent salted hashing.
 */
export function normalizeAddress(addr: string | null | undefined): string {
  if (!addr || typeof addr !== "string") return ""
  return addr
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
}

/**
 * Normalizes phone numbers to standard E.164 format.
 */
export function normalizePhone(phone: string | null | undefined): string {
  if (!phone || typeof phone !== "string") return ""
  const cleaned = phone.trim().replace(/[\s\-\(\)]/g, "")
  if (cleaned.startsWith("+")) return cleaned
  if (/^3\d{9}$/.test(cleaned)) return `+57${cleaned}`
  return cleaned
}

/**
 * Generates a cryptographically secure 32-byte user salt in hex format.
 */
export function generateUserSalt(): string {
  return crypto.randomBytes(32).toString("hex")
}

/**
 * Computes non-reversible salted keccak256 hash.
 * Formula: keccak256(userSalt || normalized(value))
 */
export function computeSaltedHash(value: string, userSalt: string): Hex {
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

/**
 * Encrypts arbitrary structured delivery data using AES-256-GCM.
 */
export function encryptVaultData(
  data: Record<string, unknown> | object,
  masterKey?: Buffer,
): EncryptedVaultPayload {
  const key = masterKey ?? getVaultMasterKey()
  if (!key || key.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }
  if (!data || typeof data !== "object") {
    throw new Error("invalid_data: data must be a non-empty object")
  }

  const plaintext = JSON.stringify(data)
  const iv = crypto.randomBytes(VAULT_IV_LENGTH)
  const cipher = crypto.createCipheriv(VAULT_ALGORITHM, key, iv, {
    authTagLength: VAULT_AUTH_TAG_LENGTH,
  })

  let ciphertext = cipher.update(plaintext, "utf8", "hex")
  ciphertext += cipher.final("hex")
  const authTag = cipher.getAuthTag()

  return {
    ciphertext,
    iv: iv.toString("hex"),
    authTag: authTag.toString("hex"),
  }
}

/**
 * Decrypts AES-256-GCM ciphertext and validates integrity tag.
 */
export function decryptVaultData<T = Record<string, unknown>>(
  encrypted: { ciphertext: string; iv: string; authTag: string },
  masterKey?: Buffer,
): T {
  const key = masterKey ?? getVaultMasterKey()
  if (!key || key.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }
  const { ciphertext, iv, authTag } = encrypted
  if (!ciphertext || !iv || !authTag) {
    throw new Error("invalid_payload: ciphertext, iv, and authTag are required")
  }

  const ivBuf = Buffer.from(iv, "hex")
  const authTagBuf = Buffer.from(authTag, "hex")
  const decipher = crypto.createDecipheriv(VAULT_ALGORITHM, key, ivBuf, {
    authTagLength: VAULT_AUTH_TAG_LENGTH,
  })
  decipher.setAuthTag(authTagBuf)

  let plaintext = decipher.update(ciphertext, "hex", "utf8")
  plaintext += decipher.final("utf8")

  return JSON.parse(plaintext) as T
}

/**
 * Formats E.164 phone into privacy-preserving display string: "+57 *** ** 67".
 */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone || typeof phone !== "string") return "+57 *** ** **"
  const norm = normalizePhone(phone)
  if (norm.length <= 6) return norm
  const prefix = norm.slice(0, 3) // "+57"
  const suffix = norm.slice(-2)
  return `${prefix} *** ** ${suffix}`
}

/**
 * Returns privacy-preserving masked address label.
 */
export function maskAddress(_address?: string | null): string {
  return "Dirección guardada ✓"
}

/**
 * Generates a cryptographically secure 4-digit reception PIN ("1000"–"9999").
 */
export function generateReceptionPin(): string {
  return crypto.randomInt(1000, 10000).toString()
}

/**
 * Encrypts a 4-digit reception PIN using the AES-256-GCM vault master key.
 */
export function encryptReceptionPin(
  pin: string,
  masterKey?: Buffer,
): EncryptedVaultPayload {
  const normalizedPin = typeof pin === "string" ? pin.trim() : ""
  if (!/^\d{4}$/.test(normalizedPin)) {
    throw new Error("invalid_pin: reception PIN must be a 4-digit numeric string")
  }

  const key = masterKey ?? getVaultMasterKey()
  if (!key || key.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }

  const iv = crypto.randomBytes(VAULT_IV_LENGTH)
  const cipher = crypto.createCipheriv(VAULT_ALGORITHM, key, iv, {
    authTagLength: VAULT_AUTH_TAG_LENGTH,
  })

  let ciphertext = cipher.update(normalizedPin, "utf8", "hex")
  ciphertext += cipher.final("hex")
  const authTag = cipher.getAuthTag()

  return {
    ciphertext,
    iv: iv.toString("hex"),
    authTag: authTag.toString("hex"),
  }
}

/**
 * Decrypts a 4-digit reception PIN from AES-256-GCM ciphertext, IV, and authentication tag.
 */
export function decryptReceptionPin(
  ciphertext: string,
  iv: string,
  authTag: string,
  masterKey?: Buffer,
): string {
  const key = masterKey ?? getVaultMasterKey()
  if (!key || key.length !== 32) {
    throw new Error("invalid_key: masterKey must be exactly 32 bytes for AES-256-GCM")
  }
  if (!ciphertext || !iv || !authTag) {
    throw new Error("invalid_payload: ciphertext, iv, and authTag are required")
  }

  const ivBuf = Buffer.from(iv, "hex")
  const authTagBuf = Buffer.from(authTag, "hex")
  const decipher = crypto.createDecipheriv(VAULT_ALGORITHM, key, ivBuf, {
    authTagLength: VAULT_AUTH_TAG_LENGTH,
  })
  decipher.setAuthTag(authTagBuf)

  let plaintext = decipher.update(ciphertext, "hex", "utf8")
  plaintext += decipher.final("utf8")

  const pin = plaintext.trim()
  if (!/^\d{4}$/.test(pin)) {
    throw new Error("invalid_pin: decrypted value is not a valid 4-digit PIN")
  }

  return pin
}

/**
 * Constant-time verification of a 4-digit reception PIN using crypto.timingSafeEqual.
 */
export function verifyReceptionPinConstantTime(
  candidate: string,
  expected: string,
): boolean {
  if (typeof candidate !== "string" || typeof expected !== "string") {
    return false
  }
  const candClean = candidate.trim()
  const expClean = expected.trim()
  if (!/^\d{4}$/.test(candClean) || !/^\d{4}$/.test(expClean)) {
    return false
  }

  const candBuf = Buffer.from(candClean, "utf8")
  const expBuf = Buffer.from(expClean, "utf8")
  if (candBuf.length !== expBuf.length) {
    return false
  }

  return crypto.timingSafeEqual(candBuf, expBuf)
}

/**
 * Enforces role-based access control for decrypting sensitive delivery profiles.
 */
export function authorizeVaultAccess(
  params: AuthorizeVaultAccessParams,
): AuthorizeVaultAccessResult {
  const { role, userId, order } = params

  if (!userId || typeof userId !== "string" || !userId.trim()) {
    return {
      authorized: false,
      reason: "unauthenticated",
      error: "Caller identity must be provided to access delivery vault.",
    }
  }

  const buyerId = order.buyer_id ?? order.client_id

  // Client/Buyer can always access their own delivery profile
  if (role === "client" && buyerId === userId) {
    return { authorized: true }
  }

  // System worker or admin/arbiter can access for settlement operations
  if (role === "system_worker" || role === "arbiter" || role === "admin") {
    return { authorized: true }
  }

  // Shopkeeper can access ONLY if bound to order AND order is funded in escrow
  if (role === "shopkeeper" && order.shopkeeper_id === userId) {
    const fundedStates = [
      "funded",
      "escrowed",
      "packed",
      "preparing",
      "shipped",
      "dispatched",
      "delivered",
      "settled",
      "confirmed",
    ]
    if (
      fundedStates.includes(order.status) ||
      (order.fulfillment_status != null &&
        ["shipped", "dispatched", "delivered"].includes(order.fulfillment_status))
    ) {
      return { authorized: true }
    }
    return {
      authorized: false,
      reason: "order_not_funded",
      error: "Delivery details are locked until order is funded in escrow.",
    }
  }

  return {
    authorized: false,
    reason: "unauthorized",
    error: "Unauthorized access to delivery vault.",
  }
}
