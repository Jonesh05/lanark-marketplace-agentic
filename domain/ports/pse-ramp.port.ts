export const PSE_DIRECT_PROVIDERS = [
  "epayco_davivienda",
  "koywe",
  "blindpay",
] as const

export type PseDirectProviderId = (typeof PSE_DIRECT_PROVIDERS)[number]

export const PSE_SUPPORTED_PROVIDERS = [
  "epayco_davivienda",
  "koywe",
  "blindpay",
  "eldorado_minipay",
] as const

export type PseRampProviderId = (typeof PSE_SUPPORTED_PROVIDERS)[number]

/**
 * Strictly forbidden Colombian PSP/gateway providers per platform policy:
 * NEVER integrate Wompi or direct Bancolombia/Nequi PSP gateways.
 * Note: Buyers paying through ACH Colombia PSE via ePayco / Davivienda MAY
 * select any official ACH PSE bank (including Bancolombia 1007 and Nequi 1507).
 */
export const FORBIDDEN_BANCOLOMBIA_TERMS = [
  "wompi",
  "bancolombia",
  "nequi",
  "bancolombia_qr",
  "grupo_bancolombia",
] as const

const FORBIDDEN_BANK_GATEWAY_TERMS = ["wompi"] as const

export class ForbiddenBankProviderError extends Error {
  readonly code = "bancolombia_provider_forbidden" as const

  constructor(detail?: string) {
    super(
      detail ??
        "Pasarela no permitida: LANARK procesa PSE vía ePayco / Davivienda (ACH Colombia) y no utiliza Wompi ni pasarelas directas de Bancolombia.",
    )
    this.name = "ForbiddenBankProviderError"
  }
}

export interface ColombianPseBank {
  code: string
  name: string
}

/**
 * Official Colombian ACH/PSE participating institutions (CENIT / ACH Colombia codes).
 * All payments settle through LANARK's configured PSE gateway (ePayco / Davivienda).
 */
export const COLOMBIAN_PSE_BANKS: readonly ColombianPseBank[] = [
  { code: "1007", name: "Bancolombia" },
  { code: "1507", name: "Nequi" },
  { code: "1551", name: "Daviplata" },
  { code: "1051", name: "Banco Davivienda" },
  { code: "1001", name: "Banco de Bogotá" },
  { code: "1809", name: "Nu Colombia" },
  { code: "1013", name: "BBVA Colombia" },
  { code: "1023", name: "Banco de Occidente" },
  { code: "1002", name: "Banco Popular" },
  { code: "1052", name: "Banco AV Villas" },
  { code: "1019", name: "Scotiabank Colpatria" },
  { code: "1032", name: "Banco Caja Social" },
  { code: "1006", name: "Itaú Colombia" },
  { code: "1062", name: "Banco Falabella" },
  { code: "1070", name: "Lulo Bank" },
  { code: "1801", name: "Movii" },
  { code: "1811", name: "RappiPay" },
  { code: "1899", name: "Dale!" },
  { code: "1061", name: "Bancoomeva" },
  { code: "1059", name: "Bancamía" },
  { code: "1012", name: "Banco GNB Sudameris" },
  { code: "1040", name: "Banco Agrario" },
]

function normalizePolicyValue(value?: string | null): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
}

export function assertNonBancolombiaProvider(input: {
  provider?: string | null
  bankCode?: string | null
  bankName?: string | null
}): void {
  const normalizedProvider = normalizePolicyValue(input.provider)
  for (const forbidden of FORBIDDEN_BANCOLOMBIA_TERMS) {
    if (normalizedProvider.includes(forbidden)) {
      throw new ForbiddenBankProviderError()
    }
  }

  const normalizedBank = normalizePolicyValue(
    `${input.bankCode ?? ""} ${input.bankName ?? ""}`,
  )
  for (const forbidden of FORBIDDEN_BANK_GATEWAY_TERMS) {
    if (normalizedBank.includes(forbidden)) {
      throw new ForbiddenBankProviderError()
    }
  }
}

export interface PseProviderAvailability {
  id: PseRampProviderId
  label: string
  description: string
  configured: boolean
  missingEnvVars: string[]
  requiresApiCredentials: boolean
}

export interface PseRampInitiationInput {
  orderId: string
  orderRef?: string | null
  userId: string
  provider: PseRampProviderId
  bankCode: string
  bankName: string
  copAmount: number
  netOrderCop?: number | null
  usdmAmount: number
  splitReceiverMerchantId?: string | null
  payerEmail: string
  payerDocumentType: "CC" | "CE" | "PPT" | "PASAPORTE"
  payerDocumentNumber: string
  walletAddress?: string | null
  clientIp?: string | null
  webhookUrl?: string | null
  returnUrl: string
}

export type PseRampInitiationResult =
  | {
      ok: true
      mode: "provider_checkout" | "minipay_add_cash_redirect" | "sandbox_checkout"
      provider: PseRampProviderId
      checkoutUrl: string
      externalRef: string
      copAmount: number
      usdmAmount: number
    }
  | {
      ok: false
      error: "bancolombia_provider_forbidden" | "provider_credentials_required" | "provider_api_error"
      provider: string
      message: string
      missingEnvVars?: string[]
      fallbackAddCashUrl: string
    }

export interface PseRampPort {
  listProviders(): PseProviderAvailability[]
  listBanks(): readonly ColombianPseBank[]
  initiatePseOnRamp(input: PseRampInitiationInput): Promise<PseRampInitiationResult>
}
