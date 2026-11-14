/**
 * Pure Domain Value Object: VaultHash
 *
 * Implements salted keccak256 hashing for Zero-PII delivery vault records.
 * Formula: keccak256(userSalt || normalized(value))
 *
 * Invariants:
 *  - Persists ONLY salted hashes, NEVER bare keccak256 (prevents dictionary attacks).
 *  - Enforces minimum 16-character user salt.
 *  - Strict normalization of addresses and E.164 phone numbers.
 */

import { keccak256, stringToBytes, concat, type Hex } from "viem"

export class VaultHash {
  readonly value: Hex

  private constructor(hash: Hex) {
    this.value = hash
  }

  static normalizeAddress(addr: string): string {
    if (!addr || typeof addr !== "string") return ""
    return addr
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
  }

  static normalizePhone(phone: string): string {
    if (!phone || typeof phone !== "string") return ""
    const cleaned = phone.trim().replace(/[\s\-\(\)]/g, "")
    if (cleaned.startsWith("+")) return cleaned
    if (/^3\d{9}$/.test(cleaned)) return `+57${cleaned}`
    return cleaned
  }

  static compute(value: string, userSalt: string): VaultHash {
    if (!userSalt || typeof userSalt !== "string" || userSalt.trim().length < 16) {
      throw new Error("invalid_salt: salt must be at least 16 characters")
    }
    if (!value || typeof value !== "string" || !value.trim()) {
      throw new Error("invalid_input: value to hash must be a non-empty string")
    }

    const saltBytes = stringToBytes(userSalt.trim())
    const valueBytes = stringToBytes(value.trim())
    const combined = concat([saltBytes, stringToBytes(":"), valueBytes])
    const digest = keccak256(combined)
    return new VaultHash(digest)
  }

  static fromExisting(hash: string): VaultHash {
    const formatted = (hash.startsWith("0x") ? hash : `0x${hash}`) as Hex
    if (!/^0x[0-9a-fA-F]{64}$/.test(formatted)) {
      throw new Error(`Invalid keccak256 hash format: ${hash}`)
    }
    return new VaultHash(formatted)
  }

  matches(value: string, userSalt: string): boolean {
    try {
      const computed = VaultHash.compute(value, userSalt)
      return computed.value.toLowerCase() === this.value.toLowerCase()
    } catch {
      return false
    }
  }

  toString(): string {
    return this.value
  }

  toHex(): Hex {
    return this.value
  }
}
