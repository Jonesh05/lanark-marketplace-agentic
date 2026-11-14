export interface DeliveryVaultData {
  address: string
  phone: string
  notes?: string
  recipientName?: string
  complement?: string
  city?: string
  department?: string
  postalCode?: string
}

export interface EncryptedVaultRecord {
  vaultId: string
  userId: string
  orderId?: string | null
  userSalt: string
  addressHash: string
  contactHash: string
  ciphertext: string
  iv: string
  authTag: string
  createdAt?: string
}

export interface MaskedDeliveryProfile {
  addressSummary: string // "Dirección guardada ✓"
  maskedPhone: string    // "+57 *** ** 40"
  hasInstructions: boolean
}

export interface VaultPort {
  encryptAndStore(
    userId: string,
    data: DeliveryVaultData,
    orderId?: string,
  ): Promise<{ addressHash: string; contactHash: string; vaultId?: string }>

  retrieveDecrypted(
    userId: string,
    orderId?: string,
  ): Promise<DeliveryVaultData | null>

  computeSaltedHash(value: string, userSalt: string): string
}
