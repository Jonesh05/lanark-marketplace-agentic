/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tier 1 & Tier 2)
 * Zero-PII Encrypted Delivery Vault (AES-256-GCM & Salted Keccak256 Hashing)
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R3, Acceptance Criteria § Payment Agent, PayBox x402 Plugin & Zero-PII Delivery Vault
 * - PROJECT.md § F4 (Zero-PII Encrypted Delivery Vault) & § Interface Contracts (VaultPort)
 * - Security: Authenticated AES-256-GCM, salted keccak256(userSalt || normalized), zero raw PII leakage
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { keccak256, toHex, stringToBytes, concat } from "viem"

// ============================================================================
// Zero-PII Vault Implementation Under Test (Opaque-box Verification)
// ============================================================================

import createJiti from "jiti"
import { fileURLToPath } from "node:url"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
export const {
  normalizeAddress,
  normalizePhone,
  computeSaltedHash,
  encryptVaultData,
  decryptVaultData,
  maskPhone,
  maskAddress,
  authorizeVaultAccess,
} = jiti("../lib/vault/crypto.ts")

// ============================================================================
// Test Suite: Tier 1 — Feature Coverage
// ============================================================================

describe("Tier 1: Zero-PII AES-256-GCM Encryption & Decryption", () => {
  const masterKey = crypto.randomBytes(32)
  const deliveryData = {
    address: "Calle 72 # 10-34, Apt 401, Bogotá, Colombia",
    phone: "+573001234567",
    notes: "Dejar en portería con el celador de turno",
    recipient_name: "Carlos Mendoza",
  }

  it("encrypts and decrypts delivery data successfully round-trip", () => {
    const encrypted = encryptVaultData(deliveryData, masterKey)

    assert.ok(encrypted.ciphertext)
    assert.equal(Buffer.from(encrypted.iv, "hex").length, 12) // 96-bit IV
    assert.equal(Buffer.from(encrypted.authTag, "hex").length, 16) // 128-bit auth tag

    const decrypted = decryptVaultData(encrypted, masterKey)
    assert.deepEqual(decrypted, deliveryData)
  })

  it("produces non-deterministic ciphertexts for identical plaintext (IV randomness)", () => {
    const enc1 = encryptVaultData(deliveryData, masterKey)
    const enc2 = encryptVaultData(deliveryData, masterKey)

    assert.notEqual(enc1.iv, enc2.iv)
    assert.notEqual(enc1.ciphertext, enc2.ciphertext)
    assert.notEqual(enc1.authTag, enc2.authTag)

    // Both decrypt to identical plaintext
    assert.deepEqual(decryptVaultData(enc1, masterKey), deliveryData)
    assert.deepEqual(decryptVaultData(enc2, masterKey), deliveryData)
  })

  it("computes deterministic salted keccak256 hashes", () => {
    const userSalt = "e9a0c1b2d3f4e5a6b7c8d9e0f1a2b3c4"
    const normalizedAddr = normalizeAddress(deliveryData.address)
    const normalizedPhone = normalizePhone(deliveryData.phone)

    const hash1 = computeSaltedHash(normalizedAddr, userSalt)
    const hash2 = computeSaltedHash(normalizedAddr, userSalt)
    assert.equal(hash1, hash2)
    assert.match(hash1, /^0x[0-9a-fA-F]{64}$/)

    const phoneHash = computeSaltedHash(normalizedPhone, userSalt)
    assert.match(phoneHash, /^0x[0-9a-fA-F]{64}$/)
    assert.notEqual(hash1, phoneHash)
  })

  it("enforces salt isolation: different salts produce distinct hashes", () => {
    const saltA = "salt_alice_1234567890abcdef"
    const saltB = "salt_bob_0987654321fedcba"
    const address = "carrera 7 # 32-16 bogota"

    const hashA = computeSaltedHash(address, saltA)
    const hashB = computeSaltedHash(address, saltB)
    assert.notEqual(hashA, hashB)
  })

  it("masks phone and address correctly by default for presentation surfaces", () => {
    assert.equal(maskPhone("+573001234567"), "+57 *** ** 67")
    assert.equal(maskPhone("3001234567"), "+57 *** ** 67")
    assert.equal(maskAddress("Calle 72 # 10-34"), "Dirección guardada ✓")
  })

  it("enforces role-locking on vault decryption access", () => {
    const order = {
      id: "order-1",
      buyer_id: "user-buyer",
      shopkeeper_id: "user-merchant",
      status: "escrowed",
    }

    // Buyer accessing their own order
    assert.equal(
      authorizeVaultAccess({ role: "client", userId: "user-buyer", order }).authorized,
      true,
    )

    // Bound shopkeeper accessing escrowed order
    assert.equal(
      authorizeVaultAccess({ role: "shopkeeper", userId: "user-merchant", order }).authorized,
      true,
    )

    // Unauthorized third party
    assert.equal(
      authorizeVaultAccess({ role: "client", userId: "user-intruder", order }).authorized,
      false,
    )
  })
})

// ============================================================================
// Test Suite: Tier 2 — Boundary, Corner & Adversarial Tamper Resistance
// ============================================================================

describe("Tier 2: Delivery Vault Tamper Resistance & Edge Cases", () => {
  const masterKey = crypto.randomBytes(32)
  const deliveryData = {
    address: "Calle 100 # 15-20, Bogotá",
    phone: "+573159876543",
    notes: "Piso 5",
  }

  it("tamper resistance: flips a single bit in ciphertext and fails authentication", () => {
    const encrypted = encryptVaultData(deliveryData, masterKey)
    const ctBuf = Buffer.from(encrypted.ciphertext, "hex")

    // Flip the first bit of the first byte
    ctBuf[0] ^= 1
    const tamperedEncrypted = {
      ...encrypted,
      ciphertext: ctBuf.toString("hex"),
    }

    assert.throws(
      () => decryptVaultData(tamperedEncrypted, masterKey),
      /Unsupported state or unable to authenticate data/,
    )
  })

  it("tamper resistance: corrupts auth tag and fails authentication", () => {
    const encrypted = encryptVaultData(deliveryData, masterKey)
    const tagBuf = Buffer.from(encrypted.authTag, "hex")

    // Alter last byte of tag
    tagBuf[tagBuf.length - 1] ^= 0xff
    const tamperedTag = {
      ...encrypted,
      authTag: tagBuf.toString("hex"),
    }

    assert.throws(
      () => decryptVaultData(tamperedTag, masterKey),
      /Unsupported state or unable to authenticate data/,
    )
  })

  it("tamper resistance: fails decryption when using wrong 32-byte key", () => {
    const wrongKey = crypto.randomBytes(32)
    const encrypted = encryptVaultData(deliveryData, masterKey)

    assert.throws(
      () => decryptVaultData(encrypted, wrongKey),
      /Unsupported state or unable to authenticate data/,
    )
  })

  it("rejects empty or weak salts under 16 characters in computeSaltedHash", () => {
    assert.throws(() => computeSaltedHash("Calle 10", ""), /invalid_salt/)
    assert.throws(() => computeSaltedHash("Calle 10", "short_salt"), /invalid_salt/)
    assert.throws(() => computeSaltedHash("Calle 10", null), /invalid_salt/)
  })

  it("rejects empty inputs to computeSaltedHash", () => {
    const salt = "12345678901234567890"
    assert.throws(() => computeSaltedHash("", salt), /invalid_input/)
    assert.throws(() => computeSaltedHash("   ", salt), /invalid_input/)
    assert.throws(() => computeSaltedHash(null, salt), /invalid_input/)
  })

  it("normalizes irregular addresses and phones consistently", () => {
    const messyAddr = "   Calle   72   # 10-34,   BOGOTA   "
    const cleanAddr = "calle 72 # 10-34, bogota"
    assert.equal(normalizeAddress(messyAddr), cleanAddr)

    const messyPhone = "+57 (300) 123-4567"
    assert.equal(normalizePhone(messyPhone), "+573001234567")

    // Both hash to the same value
    const salt = "shared_salt_1234567890"
    assert.equal(
      computeSaltedHash(normalizeAddress(messyAddr), salt),
      computeSaltedHash(cleanAddr, salt),
    )
  })

  it("blocks shopkeeper access when order is not yet funded (e.g. pending / awaiting_settlement)", () => {
    const unfundedOrder = {
      id: "order-2",
      buyer_id: "user-buyer",
      shopkeeper_id: "user-merchant",
      status: "awaiting_settlement", // Not yet paid on-chain!
    }

    const res = authorizeVaultAccess({
      role: "shopkeeper",
      userId: "user-merchant",
      order: unfundedOrder,
    })

    assert.equal(res.authorized, false)
    assert.equal(res.reason, "order_not_funded")
  })

  it("handles large notes and unicode emojis in vault payload", () => {
    const richPayload = {
      address: "Transversal 23 # 97-40, Chicó Norte, Bogotá",
      phone: "+573105556677",
      notes: "🏢 Edificio Quantum, Torre B, Apto 902. 🔔 Tocar dos veces. ⚠️ Cuidado con el perro 🐕".repeat(20),
    }

    const encrypted = encryptVaultData(richPayload, masterKey)
    const decrypted = decryptVaultData(encrypted, masterKey)
    assert.deepEqual(decrypted, richPayload)
  })
})
