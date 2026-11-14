import type { VaultPort, DeliveryVaultData } from "@/domain/ports/vault.port"
import {
  encryptVaultData,
  decryptVaultData,
  computeSaltedHash,
  normalizeAddress,
  normalizePhone,
  generateUserSalt,
  getVaultMasterKey,
  authorizeVaultAccess,
  generateReceptionPin,
  encryptReceptionPin,
  decryptReceptionPin,
  verifyReceptionPinConstantTime,
  MAX_PIN_ATTEMPTS,
  type EncryptedVaultPayload,
} from "./crypto"

export interface VaultStoreOptions {
  supabaseClient?: unknown
}

export class VaultService implements VaultPort {
  private masterKey: Buffer
  readonly maxPinAttempts = MAX_PIN_ATTEMPTS

  constructor(masterKey?: Buffer) {
    this.masterKey = masterKey ?? getVaultMasterKey()
  }

  computeSaltedHash(value: string, userSalt: string): string {
    return computeSaltedHash(value, userSalt)
  }

  generatePin(): string {
    return generateReceptionPin()
  }

  encryptPin(pin: string): EncryptedVaultPayload {
    return encryptReceptionPin(pin, this.masterKey)
  }

  decryptPin(ciphertext: string, iv: string, authTag: string): string {
    return decryptReceptionPin(ciphertext, iv, authTag, this.masterKey)
  }

  verifyPin(candidate: string, expected: string): boolean {
    return verifyReceptionPinConstantTime(candidate, expected)
  }

  async encryptAndStore(
    _userId: string,
    data: DeliveryVaultData,
    _orderId?: string,
  ): Promise<{ addressHash: string; contactHash: string; vaultId?: string }> {
    const userSalt = generateUserSalt()
    const normAddress = normalizeAddress(data.address)
    const normPhone = normalizePhone(data.phone)

    const addressHash = this.computeSaltedHash(normAddress, userSalt)
    const contactHash = this.computeSaltedHash(normPhone, userSalt)

    const encrypted = encryptVaultData(
      {
        ...data,
        normalizedAddress: normAddress,
        normalizedPhone: normPhone,
      },
      this.masterKey,
    )

    void encrypted

    // Note: Database persistence is performed by Server Actions in app/actions/vault.ts
    // or by Supabase repositories. Here we return the generated cryptographic hashes and metadata.
    return {
      addressHash,
      contactHash,
      vaultId: undefined,
    }
  }

  async retrieveDecrypted(
    _userId: string,
    _orderId?: string,
  ): Promise<DeliveryVaultData | null> {
    // When called standalone, Server Actions handle Supabase retrieval and call decryptRecord directly.
    return null
  }

  decryptRecord<T = DeliveryVaultData>(
    record: { ciphertext: string; iv: string; authTag: string },
  ): T {
    return decryptVaultData<T>(record, this.masterKey)
  }

  authorizeAccess(params: {
    role: string
    userId: string
    order: {
      id?: string
      client_id?: string
      buyer_id?: string
      shopkeeper_id?: string
      status: string
      fulfillment_status?: string | null
    }
  }) {
    return authorizeVaultAccess(params)
  }
}

export const vaultService = new VaultService()
