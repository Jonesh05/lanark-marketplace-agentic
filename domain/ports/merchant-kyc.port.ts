export type StoreKycStatus = "pending" | "under_review" | "verified" | "rejected"

export type MerchantKycProvider =
  | "lanark_internal"
  | "truora"
  | "verifik"
  | "metamap"

export interface MerchantKycSubmission {
  readonly storeId: string
  readonly ownerId: string
  readonly nit: string
  readonly countryCode: string
  readonly departmentCode: string
  readonly municipalityCode: string
  readonly acceptLey1581: true
  readonly consentVersion: string
  readonly provider?: MerchantKycProvider
  readonly rutStoragePath?: string | null
  readonly chamberStoragePath?: string | null
}

export interface MerchantKycSummary {
  readonly storeId: string
  readonly reviewStatus: StoreKycStatus
  readonly maskedNit: string
  readonly provider: MerchantKycProvider
  readonly hasRutDocument: boolean
  readonly hasChamberDocument: boolean
  readonly ley1581ConsentVersion: string
  readonly ley1581ConsentedAt: string
  readonly updatedAt: string
}

export interface MerchantKycWebhookEvent {
  readonly provider: Exclude<MerchantKycProvider, "lanark_internal">
  readonly externalReferenceId: string
  readonly storeId?: string
  readonly status: StoreKycStatus
  readonly reviewerNotes?: string | null
}

export interface MerchantKycPort {
  validateAndHashNit(nit: string, storeSalt?: string): {
    readonly normalizedBase: string
    readonly verificationDigit: number
    readonly formatted: string
    readonly masked: string
    readonly hash: string
  }
  getProviderStatus(provider: MerchantKycProvider): {
    readonly provider: MerchantKycProvider
    readonly configured: boolean
  }
  verifyWebhookSignature(params: {
    provider: Exclude<MerchantKycProvider, "lanark_internal">
    rawBody: string
    signatureHeader: string | null
  }): boolean
}
