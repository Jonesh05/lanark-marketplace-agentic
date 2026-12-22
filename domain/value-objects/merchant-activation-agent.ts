/**
 * Pure domain value objects & deterministic state machine for LANARK's
 * SaaS Merchant Activation Pipeline ("Valida todo") and transparent economics.
 *
 * Architectural invariant:
 * - Zero Next.js, zero Supabase, zero fake AI slots, zero hardcoded timers.
 * - Reflects exact real database/onboarding state for both the merchant UI
 *   and the LANARK AI Agent's operational tools.
 */

import type {
  SettlementRailStatus,
  StoreKycReviewStatus,
  StoreOnboardingStage,
} from "./seller-onboarding"

export interface LanarkTransparentEconomics {
  readonly logisticsOperator: "merchant"
  readonly logisticsStatement: string
  readonly platformModel: "software_only"
  readonly platformStatement: string
  readonly gatewayFeeBearer: "buyer_transparent"
  readonly gatewayStatement: string
}

export const LANARK_TRANSPARENT_ECONOMICS: LanarkTransparentEconomics = {
  logisticsOperator: "merchant",
  logisticsStatement:
    "Logística 100% operada por el comercio aliado; LANARK no suma recargos de envío.",
  platformModel: "software_only",
  platformStatement:
    "LANARK provee exclusivamente el software y cobra un fee transparente de plataforma (1%) sobre el valor neto del pedido, sin cobros ocultos.",
  gatewayFeeBearer: "buyer_transparent",
  gatewayStatement:
    "En pagos por pasarela bancaria (ePayco / PSE), el costo de red bancaria se desglosa de forma transparente al comprador antes de pagar; en Celo COPm el costo de red bancaria es $0.",
} as const

export type ActivationStageId =
  | "store_profile"
  | "kyc_vault"
  | "economics_mandate"
  | "payment_rails_epayco"
  | "storefront_live"

export type ActivationStageStatus =
  | "verified"
  | "agent_queued"
  | "action_required"
  | "pending"

export type ActivationSummaryStatus =
  | "ready"
  | "agent_operating"
  | "action_required"

export type MerchantAgentActionId =
  | "epayco_split_provision"
  | "kyc_document_review"
  | "legacy_schema_sync"
  | "celo_wallet_link"

export interface MerchantActivationStage {
  readonly id: ActivationStageId
  readonly label: string
  readonly status: ActivationStageStatus
  readonly detail: string
  readonly agentActionId?: MerchantAgentActionId
}

export interface MerchantAgentAction {
  readonly id: MerchantAgentActionId
  readonly owner: "agent" | "merchant"
  readonly priority: "high" | "medium" | "low"
  readonly status: "queued" | "action_required"
  readonly title: string
  readonly detail: string
}

export interface MerchantActivationPipelineInput {
  readonly storeExists: boolean
  readonly storeName?: string | null
  readonly hasTerritory?: boolean
  readonly kycStatus?: StoreKycReviewStatus | string | null
  readonly onboardingStage?: StoreOnboardingStage | string | null
  readonly publiclyVisible?: boolean
  readonly hasRutDocument?: boolean
  readonly mandateAccepted?: boolean
  readonly hasSplitPayoutAccount?: boolean
  readonly hasEpaycoMerchantId?: boolean
  readonly fiatSplitStatus?: SettlementRailStatus | string | null
  readonly hasCeloWallet?: boolean
  readonly celoRailStatus?: SettlementRailStatus | string | null
  readonly legacySchemaFallback?: boolean
  readonly actionRequiredFields?: readonly string[] | null
}

export interface MerchantActivationPipeline {
  readonly economics: LanarkTransparentEconomics
  readonly stages: readonly MerchantActivationStage[]
  readonly allValidated: boolean
  readonly summaryStatus: ActivationSummaryStatus
  readonly agentActions: readonly MerchantAgentAction[]
}

function normalizeToken(value: string | null | undefined, fallback: string): string {
  if (typeof value !== "string") return fallback
  const trimmed = value.trim().toLowerCase()
  return trimmed.length > 0 ? trimmed : fallback
}

/**
 * Computes the deterministic 5-stage merchant activation pipeline and real
 * AI Agent operational queue from persisted store + KYC state.
 */
export function buildMerchantActivationPipeline(
  input: MerchantActivationPipelineInput,
): MerchantActivationPipeline {
  const kyc = normalizeToken(input.kycStatus, "pending")
  const stage = normalizeToken(
    input.onboardingStage,
    kyc === "verified" ? "live" : "staging",
  )
  const fiatSplit = normalizeToken(
    input.fiatSplitStatus,
    input.hasEpaycoMerchantId ? "active" : "inactive",
  )
  const celoRail = normalizeToken(input.celoRailStatus, "inactive")
  const hasTerritory = input.hasTerritory ?? input.storeExists
  const hasRut = Boolean(input.hasRutDocument)
  const hasSplitAccount = Boolean(input.hasSplitPayoutAccount)
  const hasEpayco = Boolean(input.hasEpaycoMerchantId) || fiatSplit === "active"
  const hasCelo = Boolean(input.hasCeloWallet) || celoRail === "active"
  const legacyFallback = Boolean(input.legacySchemaFallback)
  const actionFields = (input.actionRequiredFields ?? [])
    .map((field) => field.trim())
    .filter((field) => field.length > 0)

  const agentActions: MerchantAgentAction[] = []

  // Stage 1: Store profile & territory
  const storeProfileStage: MerchantActivationStage =
    input.storeExists && hasTerritory
      ? {
          id: "store_profile",
          label: "Perfil del comercio",
          status: "verified",
          detail: input.storeName
            ? `Comercio "${input.storeName}" registrado con ubicación y rubro válidos en Colombia.`
            : "Perfil comercial, rubro y territorio DIVIPOLA verificados.",
        }
      : {
          id: "store_profile",
          label: "Perfil del comercio",
          status: "action_required",
          detail:
            "Completa el nombre, rubro y ubicación DIVIPOLA de tu comercio para continuar.",
        }

  // Stage 2: KYC vault & RUT
  let kycStage: MerchantActivationStage
  if (kyc === "verified") {
    kycStage = {
      id: "kyc_vault",
      label: "Bóveda KYC y RUT",
      status: "verified",
      detail: "Identidad del titular y documentación tributaria verificadas en bóveda cifrada.",
    }
  } else if (kyc === "pending_review" || kyc === "under_review") {
    kycStage = {
      id: "kyc_vault",
      label: "Bóveda KYC y RUT",
      status: "agent_queued",
      agentActionId: "kyc_document_review",
      detail:
        "Registro KYC cifrado bajo Ley 1581. El agente LANARK está validando tu RUT y titularidad.",
    }
    agentActions.push({
      id: "kyc_document_review",
      owner: "agent",
      priority: "high",
      status: "queued",
      title: "Validar RUT y titularidad KYC",
      detail:
        "Conciliar el documento de identidad, dígito DIAN y RUT PDF almacenado en la bóveda privada.",
    })
  } else if (kyc === "action_required" || kyc === "rejected") {
    kycStage = {
      id: "kyc_vault",
      label: "Bóveda KYC y RUT",
      status: "action_required",
      detail:
        actionFields.length > 0
          ? `Se requieren ajustes en: ${actionFields.join(", ")}.`
          : "Revisa y corrige tus datos KYC y RUT en el paso 2 para reanudar la validación.",
    }
  } else {
    kycStage = {
      id: "kyc_vault",
      label: "Bóveda KYC y RUT",
      status: "pending",
      detail:
        "Envía tu documento de identidad, RUT en PDF y autorización Ley 1581 para activar tu bóveda.",
    }
  }

  // Stage 3: Transparent economics & commercial mandate
  let mandateStage: MerchantActivationStage
  if (input.mandateAccepted === true || (input.mandateAccepted === undefined && kyc === "verified")) {
    mandateStage = {
      id: "economics_mandate",
      label: "Mandato y modelo LANARK",
      status: "verified",
      detail:
        "Mandato comercial aceptado: software transparente, logística operada por el comercio y pasarela directa.",
    }
  } else if (input.mandateAccepted === false) {
    mandateStage = {
      id: "economics_mandate",
      label: "Mandato y modelo LANARK",
      status: "action_required",
      detail:
        "Acepta el Contrato de Mandato Comercial para habilitar la dispersión transparente de pagos.",
    }
  } else {
    mandateStage = {
      id: "economics_mandate",
      label: "Mandato y modelo LANARK",
      status: "pending",
      detail:
        "Pendiente de aceptar el Contrato de Mandato Comercial y reglas transparentes de liquidación.",
    }
  }

  // Stage 4: Payment rails (ePayco Split COP + optional Celo USDm)
  let paymentRailsStage: MerchantActivationStage
  if (hasEpayco) {
    paymentRailsStage = {
      id: "payment_rails_epayco",
      label: "Rieles de pago ePayco / PSE",
      status: "verified",
      detail: hasCelo
        ? "Dispersión COP (ePayco Split / PSE) y billetera Celo configuradas para liquidación."
        : "Dispersión COP (ePayco Split / PSE) activa para recibir ventas directas.",
    }
  } else if (fiatSplit === "action_required") {
    paymentRailsStage = {
      id: "payment_rails_epayco",
      label: "Rieles de pago ePayco / PSE",
      status: "action_required",
      detail:
        "Verifica el titular y número de tu cuenta bancaria o billetera digital para activar ePayco Split.",
    }
  } else if (
    fiatSplit === "pending_activation" ||
    ((kyc === "verified" || kyc === "pending_review" || kyc === "under_review") &&
      (hasSplitAccount || hasRut))
  ) {
    paymentRailsStage = {
      id: "payment_rails_epayco",
      label: "Rieles de pago ePayco / PSE",
      status: "agent_queued",
      agentActionId: "epayco_split_provision",
      detail:
        "Cuenta receptora registrada. El agente LANARK está gestionando el alta de comercio en ePayco Split.",
    }
    agentActions.push({
      id: "epayco_split_provision",
      owner: "agent",
      priority: "high",
      status: "queued",
      title: "Aprovisionar comercio receptor en ePayco Split",
      detail:
        "Registrar el subcomercio en ePayco Split Payments con el RUT y cuenta receptora verificada.",
    })
  } else {
    paymentRailsStage = {
      id: "payment_rails_epayco",
      label: "Rieles de pago ePayco / PSE",
      status: "pending",
      detail:
        "Registra tu cuenta bancaria o billetera digital receptora para habilitar cobros por PSE / ePayco.",
    }
  }

  // Optional Celo rail action (non-blocking)
  if (hasCelo && celoRail !== "active") {
    agentActions.push({
      id: "celo_wallet_link",
      owner: "agent",
      priority: "medium",
      status: "queued",
      title: "Sincronizar riel Celo USDm",
      detail:
        "Activar el riel de liquidación directa en Celo (USDm) para la billetera 0x registrada.",
    })
  } else if (!hasCelo) {
    agentActions.push({
      id: "celo_wallet_link",
      owner: "merchant",
      priority: "low",
      status: "action_required",
      title: "Conectar billetera Celo opcional",
      detail:
        "Opcional: vincula una dirección Celo 0x si deseas recibir liquidaciones directas en USDm.",
    })
  }

  // Stage 5: Storefront public visibility
  const isLive =
    input.publiclyVisible === true ||
    stage === "live" ||
    kyc === "verified"

  let storefrontStage: MerchantActivationStage
  if (isLive) {
    storefrontStage = {
      id: "storefront_live",
      label: "Tienda visible en LANARK",
      status: "verified",
      detail:
        kyc === "verified"
          ? "Tu comercio está verificado y visible públicamente en el catálogo de LANARK."
          : "Tu comercio está activo en modo Live Lite mientras finaliza la revisión KYC.",
    }
  } else if (legacyFallback) {
    storefrontStage = {
      id: "storefront_live",
      label: "Tienda visible en LANARK",
      status: "agent_queued",
      agentActionId: "legacy_schema_sync",
      detail:
        "Tu KYC quedó guardado en revisión. El agente sincronizará el estado de activación progresiva.",
    }
    agentActions.push({
      id: "legacy_schema_sync",
      owner: "agent",
      priority: "medium",
      status: "queued",
      title: "Sincronizar activación progresiva de tienda",
      detail:
        "La base de datos aplicó compatibilidad legacy (under_review); sincronizar columnas progresivas para habilitar visibilidad pública.",
    })
  } else if (kyc === "pending_review" || kyc === "under_review") {
    storefrontStage = {
      id: "storefront_live",
      label: "Tienda visible en LANARK",
      status: "agent_queued",
      agentActionId: "kyc_document_review",
      detail:
        "Tu tienda quedó en preparación privada mientras el agente completa la validación KYC.",
    }
  } else if (kyc === "action_required" || kyc === "rejected") {
    storefrontStage = {
      id: "storefront_live",
      label: "Tienda visible en LANARK",
      status: "action_required",
      detail:
        "Corrige los campos observados en tu KYC para publicar tu comercio en el catálogo.",
    }
  } else {
    storefrontStage = {
      id: "storefront_live",
      label: "Tienda visible en LANARK",
      status: "pending",
      detail:
        "Completa el perfil, KYC y mandato comercial para publicar tu tienda en LANARK.",
    }
  }

  const stages: readonly MerchantActivationStage[] = [
    storeProfileStage,
    kycStage,
    mandateStage,
    paymentRailsStage,
    storefrontStage,
  ]

  const allValidated = stages.every((item) => item.status === "verified")
  const hasActionRequired = stages.some((item) => item.status === "action_required")
  const summaryStatus: ActivationSummaryStatus = allValidated
    ? "ready"
    : hasActionRequired
      ? "action_required"
      : "agent_operating"

  return {
    economics: LANARK_TRANSPARENT_ECONOMICS,
    stages,
    allValidated,
    summaryStatus,
    agentActions,
  }
}
