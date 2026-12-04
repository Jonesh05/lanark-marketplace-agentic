export type VerificationMethod =
  | "turnstile"
  | "hmac_human_challenge"
  | "cedula_kyc"
  | "self_protocol"

export type ColombianDocumentType = "CC" | "CE" | "PPT" | "PASAPORTE"

export type HumanVerificationLevel =
  | "none"
  | "human_checked"
  | "basic_kyc"
  | "verified_self"

export interface HumanChallengeToken {
  nonce: string
  prompt: string
  a: number
  b: number
  issuedAt: number
  expiresAt: number
  signature: string
}

export interface PowChallengeToken {
  nonce: string
  salt: string
  difficulty: number
  issuedAt: number
  expiresAt: number
  signature: string
}

export interface PowChallengeSolution extends PowChallengeToken {
  solution: number
}

export interface ColombianKycSubmission {
  documentType: ColombianDocumentType
  documentNumber: string
  fullName: string
  phone: string
  acceptDataPolicy: true
}

export interface HumanVerificationStatus {
  level: HumanVerificationLevel
  humanChecked: boolean
  kycCompleted: boolean
  documentType?: ColombianDocumentType | null
  maskedDocument?: string | null
  fullName?: string | null
  turnstileConfigured: boolean
  turnstileSiteKey?: string | null
  selfProtocolConfigured: boolean
  verifiedAt?: string | null
  powChallenge?: PowChallengeToken
}

export interface HumanVerificationPort {
  getCapabilities(): {
    turnstileConfigured: boolean
    turnstileSiteKey: string | null
    selfProtocolConfigured: boolean
  }
  issueChallenge(): HumanChallengeToken
  verifyChallengeResponse(input: {
    nonce: string
    a: number
    b: number
    answer: string
    issuedAt: number
    expiresAt: number
    signature: string
  }): boolean
  issuePowChallenge(difficulty?: number): PowChallengeToken
  verifyPowChallenge(input: PowChallengeSolution): boolean
}
