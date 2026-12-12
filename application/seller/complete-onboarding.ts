import { createHash, createHmac, randomBytes } from "node:crypto"
import { formatUnits } from "viem"
import type { z } from "zod"
import type { LocationPort } from "@/domain/ports/location.port"
import {
  LANARK_MANDATE_CONTRACT_VERSION,
  SellerOnboardingPayloadSchema,
  SellerSimpleKycSchema,
  buildSellerStoreSlug,
  buildStoreAgentActionPlan,
  doesSplitHolderMatchKyc,
  findSplitPayoutEntity,
  isValidOnboardingRutPath,
  normalizeColombianPhone,
  normalizeProductIdentityKey,
  resolveSellerRubro,
  resolveStoreVisibilityStatus,
  roundUpCopToStep,
  validateSimpleMerchantDocument,
  type AgentOnboardingTask,
  type SellerInitialProductData,
  type SellerOnboardingPayloadData,
  type SellerSimpleKycData,
  type SellerSplitPayoutData,
  type SellerSubmittedKycData,
  type SettlementRailStatus,
  type SimpleKycDocumentType,
  type SplitPayoutEntity,
  type StoreKycReviewStatus,
  type StoreOnboardingStage,
} from "@/domain/value-objects/seller-onboarding"
import { resolveCanonicalMarketplaceCategory } from "@/domain/value-objects/marketplace-taxonomy"
import {
  buildMerchantActivationPipeline,
  type MerchantActivationPipeline,
} from "@/domain/value-objects/merchant-activation-agent"
import {
  computeCreatePayloadFingerprint,
  normalizeProductSku,
  normalizeProductVariant,
} from "@/domain/value-objects/product-write-identity"
import {
  executeProtectedProductCreate,
  type ProductWriteGuardClient,
  type ProductWriteGuardTable,
} from "@/application/catalog/product-write-guard"
import {
  auditProductPublicationCompleteness,
  type AuditProductPublicationOptions,
} from "@/application/catalog/publication-completeness-audit"
import { encryptNitRecord } from "@/infrastructure/adapters/merchant-kyc"
import { USDM_DECIMALS } from "@/lib/celo"
import { productUnitPriceWei } from "@/lib/pricing"
import { encryptVaultData, generateUserSalt } from "@/lib/vault/crypto"

// ============================================================================
// PUBLIC CONTRACTS
// ============================================================================

export type SellerKycStatusResult = StoreKycReviewStatus
export type SellerKycTierResult = "simple_platform" | "none"

export type SellerOnboardingErrorCode =
  | "catalog_required"
  | "catalog_already_exists"
  | "kyc_state_conflict"
  | "duplicate_product_sku"
  | "duplicate_product_name"
  | "catalog_unavailable"
  | "store_lookup_failed"
  | "store_not_found"
  | "duplicate_document"
  | "invalid_input"

export type CompleteSellerOnboardingActionResult =
  | {
      ok: true
      storeId: string
      storeSlug: string
      storeName: string
      kycStatus: SellerKycStatusResult
      kycTier: SellerKycTierResult
      publiclyVisible: boolean
      onboardingStage: StoreOnboardingStage
      celoRailStatus: SettlementRailStatus
      fiatSplitStatus: SettlementRailStatus
      agentActionPlan: readonly AgentOnboardingTask[]
      activationPipeline: MerchantActivationPipeline
      productCount: number
      createdProductIds: string[]
      warning?: string
    }
  | {
      ok: false
      error: string
      step?: 1 | 2 | 3
      code?: SellerOnboardingErrorCode
      fieldErrors?: Record<string, string>
    }

// ============================================================================
// STRUCTURAL SUPABASE PORTS (COMPATIBLE WITH REAL CLIENTS & RECORDING DOUBLES)
// ============================================================================

export interface OnboardingDbError {
  code?: string | null
  message?: string | null
  details?: string | null
  hint?: string | null
}

export interface OnboardingDbResponse {
  data?: unknown
  error: OnboardingDbError | null
}

export interface OnboardingTableClient extends ProductWriteGuardTable {
  update(values: Record<string, unknown>): unknown
  upsert(
    values: Record<string, unknown>,
    options?: { onConflict?: string },
  ): unknown
}

export interface OnboardingAdminSupabaseClient {
  from(table: string): OnboardingTableClient
}

export interface OnboardingSupabaseClient extends ProductWriteGuardClient {
  auth: {
    getUser(): Promise<{
      data: { user: { id: string } | null }
      error?: OnboardingDbError | null
    }>
  }
  from(table: string): OnboardingTableClient
}

export interface CompleteSellerOnboardingDeps {
  userSupabase: OnboardingSupabaseClient
  adminSupabase?: OnboardingAdminSupabaseClient | null
  verifyRutObjectExists?: (storagePath: string) => Promise<boolean>
  locationPort: LocationPort
  auditOptions?: AuditProductPublicationOptions
  now?: () => Date
  requestIp?: string | null
}

// ============================================================================
// CONSTANTS & ERROR CLASSIFICATION
// ============================================================================

const SIMPLE_KYC_CONSENT_VERSION = "2026-v1"
const DEV_FALLBACK_KYC_SALT = "lanark-dev-kyc-salt"
const MAX_SLUG_COLLISION_RETRIES = 3

const STORE_ADDITIVE_COLUMNS = [
  "contact_phone",
  "store_address",
  "country_code",
] as const

const STORE_LOOKUP_EXTENDED_COLUMNS = [
  "onboarding_stage",
  "celo_rail_status",
  "fiat_split_status",
  "epayco_merchant_id",
] as const

const STORE_PROGRESSIVE_COLUMNS = [
  "onboarding_stage",
  "celo_rail_status",
  "fiat_split_status",
] as const

const KYC_ADDITIVE_COLUMNS = [
  "document_type",
  "document_masked",
  "kyc_tier",
  "legal_name_masked",
  "contact_phone_hash",
  "rut_storage_path",
] as const

const KYC_PROGRESSIVE_COLUMNS = [
  "person_type",
  "dian_dv",
  "split_entity_code",
  "split_entity_name",
  "split_account_type",
  "split_account_masked",
  "split_account_encrypted",
  "split_account_iv",
  "split_account_auth_tag",
  "split_account_hash",
  "split_holder_verified",
  "mandate_version",
  "mandate_accepted_at",
  "mandate_accepted_ip_hash",
  "action_required_fields",
] as const

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

const RAW_ZOD_INTERNAL_PREFIXES = [
  "invalid input",
  "invalid option",
  "invalid type",
  "invalid string",
  "expected ",
  "too small",
  "too big",
  "required",
  "unrecognized key",
]

const SPANISH_FIELD_FALLBACKS: Readonly<Record<string, string>> = {
  store: "Completa los datos básicos de tu comercio.",
  storeName: "Ingresa un nombre válido para tu comercio (entre 3 y 60 caracteres).",
  internalTaxCode: "Selecciona una actividad económica válida para tu comercio.",
  countryCode: "Actualmente LANARK opera exclusivamente en Colombia (CO).",
  departmentCode: "Selecciona un departamento válido de Colombia.",
  municipalityCode: "Selecciona un municipio válido de Colombia.",
  city: "Indica la ciudad o municipio de tu comercio.",
  neighborhood: "El nombre del barrio no debe superar 80 caracteres.",
  storeAddress: "Ingresa la dirección física de tu comercio (mínimo 5 caracteres).",
  prepTimeMinutes: "Selecciona un tiempo estimado de preparación válido (30, 45 o 180 min).",
  logoUrl: "El logo debe ser una URL segura (https://...) o un emblema de marca LANARK.",
  bannerUrl: "La portada debe ser una URL segura (https://...).",
  description: "La descripción no debe superar el máximo de caracteres permitido.",
  kyc: "Completa los datos de tu validación KYC.",
  personType: "Selecciona si operas como persona natural o persona jurídica.",
  documentType: "Selecciona un tipo de documento válido (CC, CE, PPT o NIT).",
  documentNumber: "Ingresa un número de documento válido.",
  legalFullName: "Ingresa tu nombre completo o razón social (al menos dos palabras).",
  contactPhone: "Ingresa un número celular colombiano válido (ej. +57 300 123 4567).",
  rutStoragePath: "Sube tu RUT en formato PDF para validar tu comercio.",
  splitPayout:
    "Completa los datos de tu cuenta bancaria o billetera digital para recibir pagos.",
  entityCode: "Selecciona una entidad financiera o billetera digital válida en Colombia.",
  accountType:
    "Selecciona un tipo de cuenta válido (billetera digital, ahorros o corriente).",
  accountNumber: "Ingresa un número de cuenta bancaria o billetera digital válido.",
  accountHolderName:
    "El titular de la cuenta debe coincidir exactamente con el nombre legal o razón social registrada.",
  acceptMandateContract:
    "Debes aceptar el Contrato de Mandato Comercial para habilitar cobros y dispersiones.",
  payoutAddress: "Ingresa una dirección de billetera Celo válida (formato 0x de 42 caracteres).",
  acceptLey1581:
    "Debes autorizar el tratamiento de datos bajo la Ley 1581 de 2012 para continuar.",
  products: "Agrega entre 1 y 3 productos iniciales para activar tu comercio.",
  title: "El nombre del producto debe tener entre 2 y 120 caracteres.",
  priceCop:
    "Ingresa un precio válido en COP (entre $50 y $20.000.000 COP, en múltiplos de $50 COP).",
  stock: "Ingresa una cantidad entera de inventario mayor o igual a 0.",
  imageUrl: "La imagen del producto debe ser una URL válida (http:// o https://).",
  sku: "El SKU no debe superar 40 caracteres.",
  variant: "La variante del producto no debe superar 60 caracteres.",
  category: "La categoría del producto no debe superar 60 caracteres.",
  idempotencyKey: "La clave de envío no es válida.",
}

// ============================================================================
// RUNTIME QUERY BUILDER HELPERS (STRICT TYPESCRIPT, ZERO `any`)
// ============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readString(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key]
  return typeof val === "string" ? val : null
}

function toDbError(raw: unknown): OnboardingDbError | null {
  if (!isRecord(raw)) return null
  return {
    code: readString(raw, "code"),
    message: readString(raw, "message"),
    details: readString(raw, "details"),
    hint: readString(raw, "hint"),
  }
}

function toDbResponse(raw: unknown): OnboardingDbResponse {
  if (!isRecord(raw)) {
    return {
      data: null,
      error: { code: null, message: "Invalid database response." },
    }
  }
  return {
    data: raw.data,
    error: toDbError(raw.error),
  }
}

function callBuilderMethod(
  builder: unknown,
  method: string,
  args: ReadonlyArray<unknown>,
): unknown {
  if (!isRecord(builder)) {
    throw new Error(`Expected query builder object before calling .${method}()`)
  }
  const fn: unknown = Reflect.get(builder, method)
  if (typeof fn !== "function") {
    throw new Error(`Query builder is missing required method .${method}()`)
  }
  return Reflect.apply(fn, builder, [...args])
}

async function resolveQuery(builder: unknown): Promise<OnboardingDbResponse> {
  const raw: unknown = await Promise.resolve(builder)
  return toDbResponse(raw)
}

function firstRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    for (const item of data) {
      if (isRecord(item)) return item
    }
    return null
  }
  return isRecord(data) ? data : null
}

function errorText(error: OnboardingDbError | null | undefined): string {
  if (!error) return ""
  return `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase()
}

function isMissingColumnErrorForAny(
  error: OnboardingDbError | null | undefined,
  columns: ReadonlyArray<string>,
): boolean {
  if (!error) return false
  if (error.code !== "42703" && error.code !== "PGRST204") return false
  const text = errorText(error)
  return columns.some((col) => new RegExp(`\\b${col}\\b`).test(text))
}

function isCheckConstraintViolation(
  error: OnboardingDbError | null | undefined,
): boolean {
  if (!error) return false
  if (error.code === "23514") return true
  return errorText(error).includes("violates check constraint")
}

function isTaxCodeCheckViolationError(
  error: OnboardingDbError | null | undefined,
): boolean {
  if (!error || error.code !== "23514") return false
  const text = errorText(error)
  if (text.includes("ciiu_code") || text.includes("internal_tax_code")) {
    return true
  }
  // If a specific non-tax constraint is named, do not misclassify it as a tax-code violation.
  if (/\bstores_[a-z0-9_]+_(check|chk)\b/.test(text)) {
    return false
  }
  return true
}

function isPermissionDeniedError(
  error: OnboardingDbError | null | undefined,
): boolean {
  if (!error) return false
  if (error.code === "42501") return true
  const text = errorText(error)
  return (
    text.includes("kyc_status_server_managed") ||
    text.includes("row-level security")
  )
}

// ============================================================================
// ZOD ERROR SANITIZATION (CALM SPANISH, ZERO RAW INTERNALS)
// ============================================================================

function looksLikeRawZodInternal(message: string): boolean {
  const trimmed = message.trim()
  if (trimmed.length === 0) return true
  const lower = trimmed.toLowerCase()
  return RAW_ZOD_INTERNAL_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

function fallbackSpanishForPath(
  path: ReadonlyArray<PropertyKey>,
  step?: 1 | 2 | 3,
): string {
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const segment = String(path[i])
    const mapped = SPANISH_FIELD_FALLBACKS[segment]
    if (mapped) {
      return mapped
    }
  }
  if (step === 1) return "Revisa los datos básicos de tu comercio."
  if (step === 2) return "Revisa los datos de tu validación KYC."
  if (step === 3) return "Revisa los datos de tus productos iniciales."
  return "Revisa los datos ingresados e inténtalo nuevamente."
}

function sanitizeZodIssueMessage(
  issue: z.core.$ZodIssue,
  step?: 1 | 2 | 3,
): string {
  const message = typeof issue.message === "string" ? issue.message.trim() : ""
  if (message.length > 0 && !looksLikeRawZodInternal(message)) {
    return message
  }
  return fallbackSpanishForPath(issue.path, step)
}

function stepForOnboardingPath(path: ReadonlyArray<PropertyKey>): 1 | 2 | 3 {
  const head = path[0]
  if (head === "kyc") return 2
  if (head === "products" || head === "listing") return 3
  return 1
}

function selectRelevantOnboardingIssues(
  issues: ReadonlyArray<z.core.$ZodIssue>,
): ReadonlyArray<z.core.$ZodIssue> {
  if (issues.length !== 1) {
    return issues
  }

  const [issue] = issues
  if (!isRecord(issue)) {
    return issues
  }

  const nested = Reflect.get(issue, "errors")
  if (!Array.isArray(nested)) {
    return issues
  }

  const branches = nested.filter(
    (candidate): candidate is z.core.$ZodIssue[] =>
      Array.isArray(candidate) && candidate.length > 0,
  )
  if (branches.length === 0) {
    return issues
  }

  // Zod can report a top-level invalid_union when the canonical and legacy
  // branches share the same first invalid field. Pick the most specific
  // branch (fewest issues) so legacy callers keep their exact field errors.
  let best = branches[0]
  for (let index = 1; index < branches.length; index += 1) {
    if (branches[index].length < best.length) {
      best = branches[index]
    }
  }

  return selectRelevantOnboardingIssues(best)
}

function mapOnboardingZodError(error: z.ZodError): {
  error: string
  step: 1 | 2 | 3
  fieldErrors: Record<string, string>
} {
  const fieldErrors: Record<string, string> = {}
  let earliestStep: 1 | 2 | 3 = 3
  let hasRecognizedStep = false
  let primaryError: string | null = null

  for (const issue of selectRelevantOnboardingIssues(error.issues)) {
    const step = stepForOnboardingPath(issue.path)
    const msg = sanitizeZodIssueMessage(issue, step)
    const key =
      issue.path.length > 0 ? issue.path.map((part) => String(part)).join(".") : "form"

    if (!(key in fieldErrors)) {
      fieldErrors[key] = msg
    }

    if (!hasRecognizedStep || step < earliestStep) {
      earliestStep = step
      hasRecognizedStep = true
      primaryError = msg
    }
  }

  const finalStep: 1 | 2 | 3 = hasRecognizedStep ? earliestStep : 1
  return {
    error: primaryError ?? fallbackSpanishForPath([], finalStep),
    step: finalStep,
    fieldErrors,
  }
}

function mapSimpleKycZodError(error: z.ZodError): {
  error: string
  fieldErrors: Record<string, string>
} {
  const fieldErrors: Record<string, string> = {}
  let primaryError: string | null = null

  for (const issue of error.issues) {
    const msg = sanitizeZodIssueMessage(issue, 2)
    const key =
      issue.path.length > 0 ? issue.path.map((part) => String(part)).join(".") : "form"
    if (!(key in fieldErrors)) {
      fieldErrors[key] = msg
    }
    if (primaryError === null) {
      primaryError = msg
    }
  }

  return {
    error: primaryError ?? fallbackSpanishForPath([], 2),
    fieldErrors,
  }
}

// ============================================================================
// CRYPTO & ZERO-PII HELPERS FOR SIMPLE PLATFORM KYC
// ============================================================================

export function maskLegalFullName(legalFullName: string): string {
  const tokens = legalFullName
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  if (tokens.length === 0) {
    return "***"
  }

  return tokens
    .map((token) => {
      const firstChar = Array.from(token)[0] ?? "*"
      return `${firstChar.toLocaleUpperCase("es-CO")}***`
    })
    .join(" ")
}

function resolveSimpleKycHashSecret(): string {
  const configured =
    process.env.KYC_HASH_SECRET?.trim() ||
    process.env.VAULT_SERVER_SECRET?.trim() ||
    process.env.LANARK_VAULT_ENCRYPTION_KEY?.trim() ||
    process.env.DELIVERY_VAULT_SALT?.trim() ||
    process.env.AUTH_NONCE_SECRET?.trim()

  if (configured) {
    return configured
  }

  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    throw new Error(
      "[seller-onboarding] KYC_HASH_SECRET, VAULT_SERVER_SECRET, or LANARK_VAULT_ENCRYPTION_KEY is required in production",
    )
  }

  return DEV_FALLBACK_KYC_SALT
}

function resolveOptionalVaultMasterKey(): Buffer | undefined {
  if (process.env.LANARK_VAULT_ENCRYPTION_KEY?.trim()) {
    return undefined
  }
  const deliveryVaultKey = process.env.DELIVERY_VAULT_KEY?.trim()
  if (!deliveryVaultKey) {
    return undefined
  }
  if (
    deliveryVaultKey.length === 64 &&
    /^[0-9a-fA-F]{64}$/.test(deliveryVaultKey)
  ) {
    return Buffer.from(deliveryVaultKey, "hex")
  }
  if (Buffer.byteLength(deliveryVaultKey, "utf8") === 32) {
    return Buffer.from(deliveryVaultKey, "utf8")
  }
  return createHash("sha256").update(deliveryVaultKey, "utf8").digest()
}

function computeSaltedKycHmac(secret: string, domainScope: string, value: string): string {
  return createHmac("sha256", secret)
    .update(`${domainScope}:${value}`, "utf8")
    .digest("hex")
}

interface PreparedSimpleKycCrypto {
  readonly docHash: string
  readonly phoneHash: string
  readonly legalNameMasked: string
  readonly taxIdEncrypted: string
  readonly taxIdIv: string
  readonly taxIdAuthTag: string
  readonly taxIdSalt: string
}

function prepareSimpleKycCrypto(params: {
  documentType: SimpleKycDocumentType
  normalizedDocument: string
  legalFullName: string
  normalizedPhone: string
}): PreparedSimpleKycCrypto {
  const hashSecret = resolveSimpleKycHashSecret()
  const phoneHash = computeSaltedKycHmac(hashSecret, "phone", params.normalizedPhone)
  const legalNameMasked = maskLegalFullName(params.legalFullName)
  const customMasterKey = resolveOptionalVaultMasterKey()

  // For NIT, prefer the canonical merchant-kyc adapter when using the standard
  // vault key so `tax_id_hash` matches institutional KYC uniqueness across stores.
  if (params.documentType === "NIT" && customMasterKey === undefined) {
    const nitRecord = encryptNitRecord(params.normalizedDocument)
    return {
      docHash: nitRecord.hash,
      phoneHash,
      legalNameMasked,
      taxIdEncrypted: nitRecord.taxIdEncrypted,
      taxIdIv: nitRecord.taxIdIv,
      taxIdAuthTag: nitRecord.taxIdAuthTag,
      taxIdSalt: nitRecord.taxIdSalt,
    }
  }

  const docHash = computeSaltedKycHmac(
    hashSecret,
    `doc:${params.documentType}`,
    params.normalizedDocument,
  )
  const salt = generateUserSalt()
  const encrypted = encryptVaultData(
    {
      documentType: params.documentType,
      documentNumber: params.normalizedDocument,
      legalFullName: params.legalFullName,
      salt,
    },
    customMasterKey,
  )

  return {
    docHash,
    phoneHash,
    legalNameMasked,
    taxIdEncrypted: encrypted.ciphertext,
    taxIdIv: encrypted.iv,
    taxIdAuthTag: encrypted.authTag,
    taxIdSalt: salt,
  }
}

interface PreparedSplitPayoutCrypto {
  readonly masked: string
  readonly hash: string
  readonly encrypted: string
  readonly iv: string
  readonly authTag: string
}

function maskSplitAccountNumber(accountNumber: string): string {
  const digits = accountNumber.replace(/\D/g, "")
  if (digits.length < 4) {
    return "••••"
  }
  return `••••${digits.slice(-4)}`
}

function prepareSplitPayoutCrypto(
  splitPayout: SellerSplitPayoutData,
): PreparedSplitPayoutCrypto {
  const hashSecret = resolveSimpleKycHashSecret()
  const customMasterKey = resolveOptionalVaultMasterKey()
  const salt = generateUserSalt()
  const hash = computeSaltedKycHmac(
    hashSecret,
    `split:${splitPayout.entityCode}:${splitPayout.accountType}`,
    splitPayout.accountNumber,
  )
  const encrypted = encryptVaultData(
    {
      entityCode: splitPayout.entityCode,
      accountType: splitPayout.accountType,
      accountNumber: splitPayout.accountNumber,
      accountHolderName: splitPayout.accountHolderName,
      salt,
    },
    customMasterKey,
  )

  return {
    masked: maskSplitAccountNumber(splitPayout.accountNumber),
    hash,
    encrypted: encrypted.ciphertext,
    iv: encrypted.iv,
    authTag: encrypted.authTag,
  }
}

function computeMandateIpHash(requestIp: string | null | undefined): string | null {
  if (typeof requestIp !== "string") {
    return null
  }
  const trimmed = requestIp.trim()
  if (trimmed.length === 0) {
    return null
  }
  const hashSecret = resolveSimpleKycHashSecret()
  return computeSaltedKycHmac(hashSecret, "mandate-ip", trimmed)
}

function isLegacyCompatibilityKyc(
  kyc: SellerSubmittedKycData,
): kyc is Extract<SellerSubmittedKycData, { readonly legacyCompatibility: true }> {
  return "legacyCompatibility" in kyc && kyc.legacyCompatibility === true
}

function isCanonicalSimpleKyc(
  kyc: SellerSubmittedKycData,
): kyc is SellerSimpleKycData {
  return !isLegacyCompatibilityKyc(kyc)
}

function hasValidCeloWalletAddress(address: string | null | undefined): boolean {
  return typeof address === "string" && EVM_ADDRESS_RE.test(address.trim())
}

// ============================================================================
// SHARED DB OPERATIONS
// ============================================================================

async function authenticateShopkeeper(
  userSupabase: OnboardingSupabaseClient,
): Promise<
  | { ok: true; userId: string }
  | { ok: false; error: string }
> {
  const authResult = await userSupabase.auth.getUser()
  const user = authResult.data?.user ?? null
  if (authResult.error || !user?.id) {
    return {
      ok: false,
      error: "Inicia sesión para completar el registro y la verificación de tu comercio.",
    }
  }

  const profileTable = userSupabase.from("profiles")
  const filtered = callBuilderMethod(
    callBuilderMethod(profileTable, "select", ["role"]),
    "eq",
    ["id", user.id],
  )

  let profileResponse: OnboardingDbResponse
  if (isRecord(filtered) && typeof Reflect.get(filtered, "maybeSingle") === "function") {
    profileResponse = await resolveQuery(callBuilderMethod(filtered, "maybeSingle", []))
  } else if (isRecord(filtered) && typeof Reflect.get(filtered, "single") === "function") {
    profileResponse = await resolveQuery(callBuilderMethod(filtered, "single", []))
  } else {
    profileResponse = await resolveQuery(filtered)
  }

  if (profileResponse.error) {
    return {
      ok: false,
      error: "No pudimos verificar tu perfil de usuario. Inténtalo de nuevo.",
    }
  }

  const profileRow = firstRow(profileResponse.data)
  const role = profileRow ? readString(profileRow, "role") : null
  if (role !== "shopkeeper") {
    return {
      ok: false,
      error: "Solo cuentas registradas como vendedor pueden registrar o verificar un comercio.",
    }
  }

  return { ok: true, userId: user.id }
}

async function updateProfilePrimaryAddress(
  userSupabase: OnboardingSupabaseClient,
  userId: string,
  payoutAddress: string,
): Promise<OnboardingDbResponse> {
  const updated = callBuilderMethod(
    callBuilderMethod(userSupabase.from("profiles"), "update", [
      { primary_address: payoutAddress },
    ]),
    "eq",
    ["id", userId],
  )
  return resolveQuery(updated)
}

interface ExistingStoreRow {
  readonly id: string
  readonly slug: string | null
  readonly kycStatus: string | null
  readonly onboardingStage: StoreOnboardingStage | null
  readonly celoRailStatus: SettlementRailStatus | null
  readonly fiatSplitStatus: SettlementRailStatus | null
  readonly epaycoMerchantId: string | null
}

function normalizeStoredOnboardingStage(raw: string | null): StoreOnboardingStage | null {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (normalized === "staging" || normalized === "live") {
    return normalized
  }
  return null
}

function normalizeStoredRailStatus(raw: string | null): SettlementRailStatus | null {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (
    normalized === "inactive" ||
    normalized === "pending_activation" ||
    normalized === "active" ||
    normalized === "action_required"
  ) {
    return normalized
  }
  return null
}

function parseExistingStoreRow(row: Record<string, unknown> | null): ExistingStoreRow | null {
  if (!row) {
    return null
  }
  const id = readString(row, "id")
  if (!id) {
    return null
  }
  return {
    id,
    slug: readString(row, "slug"),
    kycStatus: readString(row, "kyc_status"),
    onboardingStage: normalizeStoredOnboardingStage(readString(row, "onboarding_stage")),
    celoRailStatus: normalizeStoredRailStatus(readString(row, "celo_rail_status")),
    fiatSplitStatus: normalizeStoredRailStatus(readString(row, "fiat_split_status")),
    epaycoMerchantId: readString(row, "epayco_merchant_id"),
  }
}

const STORE_LOOKUP_SELECT_BASE = "id, slug, kyc_status"
const STORE_LOOKUP_SELECT_FULL =
  "id, slug, kyc_status, onboarding_stage, celo_rail_status, fiat_split_status, epayco_merchant_id"

async function findExistingOwnerStore(
  userSupabase: OnboardingSupabaseClient,
  userId: string,
): Promise<
  | { ok: true; store: ExistingStoreRow | null }
  | { ok: false; error: OnboardingDbError }
> {
  const runQuery = async (columns: string): Promise<OnboardingDbResponse> => {
    const query = callBuilderMethod(
      callBuilderMethod(
        callBuilderMethod(
          callBuilderMethod(userSupabase.from("stores"), "select", [columns]),
          "eq",
          ["owner_id", userId],
        ),
        "order",
        ["created_at", { ascending: true }],
      ),
      "limit",
      [1],
    )
    return resolveQuery(query)
  }

  let response = await runQuery(STORE_LOOKUP_SELECT_FULL)
  if (
    response.error &&
    isMissingColumnErrorForAny(response.error, STORE_LOOKUP_EXTENDED_COLUMNS)
  ) {
    response = await runQuery(STORE_LOOKUP_SELECT_BASE)
  }

  if (response.error) {
    return { ok: false, error: response.error }
  }

  return {
    ok: true,
    store: parseExistingStoreRow(firstRow(response.data)),
  }
}

const CATALOG_PREFLIGHT_MINIMAL_COLUMNS = "id,store_id,shopkeeper_id,active,title"
const CATALOG_PREFLIGHT_BASE_COLUMNS = `${CATALOG_PREFLIGHT_MINIMAL_COLUMNS},variant`
const CATALOG_PREFLIGHT_KEY_COLUMNS = `${CATALOG_PREFLIGHT_BASE_COLUMNS},idempotency_key`
const CATALOG_PREFLIGHT_MINIMAL_KEY_COLUMNS = `${CATALOG_PREFLIGHT_MINIMAL_COLUMNS},idempotency_key`

async function findStoreForOnboarding(params: {
  client: OnboardingSupabaseClient
  userId: string
  requestedStoreId: string | null
}): Promise<
  | { ok: true; store: ExistingStoreRow | null }
  | { ok: false; error: OnboardingDbError }
> {
  const { client, userId, requestedStoreId } = params
  if (requestedStoreId === null) {
    return findExistingOwnerStore(client, userId)
  }

  const runQuery = async (columns: string): Promise<OnboardingDbResponse> => {
    const filteredById = callBuilderMethod(
      callBuilderMethod(
        callBuilderMethod(client.from("stores"), "select", [columns]),
        "eq",
        ["id", requestedStoreId],
      ),
      "eq",
      ["owner_id", userId],
    )
    return resolveQuery(callBuilderMethod(filteredById, "limit", [1]))
  }

  let response = await runQuery(STORE_LOOKUP_SELECT_FULL)
  if (
    response.error &&
    isMissingColumnErrorForAny(response.error, STORE_LOOKUP_EXTENDED_COLUMNS)
  ) {
    response = await runQuery(STORE_LOOKUP_SELECT_BASE)
  }

  if (response.error) {
    return { ok: false, error: response.error }
  }

  return {
    ok: true,
    store: parseExistingStoreRow(firstRow(response.data)),
  }
}

interface OnboardingCatalogProduct {
  readonly id: string
  readonly storeId: string | null
  readonly shopkeeperId: string | null
  readonly title: string | null
  readonly variant: string | null
  readonly idempotencyKey: string | null
}

interface OnboardingCatalogSnapshot {
  readonly products: OnboardingCatalogProduct[]
  readonly ownerProducts: OnboardingCatalogProduct[]
  readonly idempotencyKeysAvailable: boolean
}

type CatalogSnapshotResult =
  | { ok: true; snapshot: OnboardingCatalogSnapshot }
  | { ok: false; error: OnboardingDbError }

function normalizeCatalogRows(data: unknown): OnboardingCatalogProduct[] {
  if (!Array.isArray(data)) {
    const single = isRecord(data) ? [data] : []
    return normalizeCatalogRows(single)
  }

  const products: OnboardingCatalogProduct[] = []
  for (const item of data) {
    if (!isRecord(item)) continue
    const id = readString(item, "id")
    if (!id) continue

    const active = item.active
    if (active === false || active === null) continue

    products.push({
      id,
      storeId: readString(item, "store_id"),
      shopkeeperId: readString(item, "shopkeeper_id"),
      title: readString(item, "title"),
      variant: readString(item, "variant"),
      idempotencyKey: readString(item, "idempotency_key"),
    })
  }
  return products
}

function mergeCatalogProducts(
  ...groups: ReadonlyArray<ReadonlyArray<OnboardingCatalogProduct>>
): OnboardingCatalogProduct[] {
  const byId = new Map<string, OnboardingCatalogProduct>()
  for (const group of groups) {
    for (const product of group) {
      if (!byId.has(product.id)) {
        byId.set(product.id, product)
      }
    }
  }
  return [...byId.values()]
}

async function queryCatalogRows(params: {
  client: OnboardingSupabaseClient
  columns: string
  filterColumn: "store_id" | "shopkeeper_id"
  filterValue: string
}): Promise<OnboardingDbResponse> {
  const selected = callBuilderMethod(params.client.from("products"), "select", [
    params.columns,
  ])
  const filtered = callBuilderMethod(selected, "eq", [
    params.filterColumn,
    params.filterValue,
  ])
  const activeOnly = callBuilderMethod(filtered, "eq", ["active", true])
  return resolveQuery(activeOnly)
}

/**
 * Reads the active catalog associated with a store before any onboarding
 * write. Legacy products with `store_id IS NULL` are included only when they
 * belong to the same shopkeeper, matching the public storefront fallback.
 */
async function readOnboardingCatalogSnapshot(params: {
  client: OnboardingSupabaseClient
  userId: string
  storeId: string | null
  includeIdempotencyKeys: boolean
}): Promise<CatalogSnapshotResult> {
  const { client, userId, storeId, includeIdempotencyKeys } = params

  const readWithColumns = async (
    columns: string,
    idempotencyKeysAvailable: boolean,
  ): Promise<CatalogSnapshotResult> => {
    const directProducts: OnboardingCatalogProduct[] = []

    if (storeId !== null) {
      const directRes = await queryCatalogRows({
        client,
        columns,
        filterColumn: "store_id",
        filterValue: storeId,
      })
      if (directRes.error) {
        return { ok: false, error: directRes.error }
      }

      directProducts.push(
        ...normalizeCatalogRows(directRes.data).filter((product) => {
          if (product.storeId !== null) {
            return product.storeId === storeId
          }
          return product.shopkeeperId === null || product.shopkeeperId === userId
        }),
      )
    }

    const ownerRes = await queryCatalogRows({
      client,
      columns,
      filterColumn: "shopkeeper_id",
      filterValue: userId,
    })
    if (ownerRes.error) {
      return { ok: false, error: ownerRes.error }
    }

    const ownerProducts = normalizeCatalogRows(ownerRes.data)
    const associatedOwnerProducts = ownerProducts.filter((product) => {
      if (storeId !== null && product.storeId === storeId) {
        return true
      }
      if (product.storeId !== null) {
        return false
      }
      return product.shopkeeperId === null || product.shopkeeperId === userId
    })

    return {
      ok: true,
      snapshot: {
        products: mergeCatalogProducts(directProducts, associatedOwnerProducts),
        ownerProducts,
        idempotencyKeysAvailable,
      },
    }
  }

  if (!includeIdempotencyKeys) {
    const baseRes = await readWithColumns(CATALOG_PREFLIGHT_BASE_COLUMNS, false)
    if (baseRes.ok) {
      return baseRes
    }
    if (isMissingColumnErrorForAny(baseRes.error, ["variant"])) {
      return readWithColumns(CATALOG_PREFLIGHT_MINIMAL_COLUMNS, false)
    }
    return baseRes
  }

  const withKeys = await readWithColumns(CATALOG_PREFLIGHT_KEY_COLUMNS, true)
  if (withKeys.ok) {
    return withKeys
  }

  if (isMissingColumnErrorForAny(withKeys.error, ["variant"])) {
    const withoutVariant = await readWithColumns(CATALOG_PREFLIGHT_MINIMAL_KEY_COLUMNS, true)
    if (withoutVariant.ok) {
      return withoutVariant
    }
    if (isMissingColumnErrorForAny(withoutVariant.error, ["idempotency_key"])) {
      return readWithColumns(CATALOG_PREFLIGHT_MINIMAL_COLUMNS, false)
    }
    return withoutVariant
  }

  // Safe compatibility with pre-D5 schemas: catalog contents can still be
  // counted, but an existing non-empty catalog cannot prove exact replay.
  if (!isMissingColumnErrorForAny(withKeys.error, ["idempotency_key"])) {
    return withKeys
  }

  const fallback = await readWithColumns(CATALOG_PREFLIGHT_BASE_COLUMNS, false)
  if (!fallback.ok && isMissingColumnErrorForAny(fallback.error, ["variant"])) {
    return readWithColumns(CATALOG_PREFLIGHT_MINIMAL_COLUMNS, false)
  }
  return fallback
}

function isExactCreateAttemptCatalog(
  existingProducts: ReadonlyArray<OnboardingCatalogProduct>,
  expectedItemKeys: ReadonlyArray<string>,
): boolean {
  if (existingProducts.length === 0) {
    return true
  }

  const expectedKeys = new Set(expectedItemKeys)
  const seenKeys = new Set<string>()

  for (const product of existingProducts) {
    const key = product.idempotencyKey
    if (!key || !expectedKeys.has(key) || seenKeys.has(key)) {
      return false
    }
    seenKeys.add(key)
  }

  return true
}

function buildSlugRetrySuffix(retryIndex: number): string {
  if (retryIndex === 1) return "2"
  if (retryIndex === 2) return "3"
  return randomBytes(2).toString("hex")
}

function buildStorePersistencePayload(
  base: Record<string, unknown>,
  options: {
    stripAdditiveColumns: boolean
    stripTaxCodes: boolean
  },
): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...base }
  if (options.stripAdditiveColumns) {
    for (const col of STORE_ADDITIVE_COLUMNS) {
      delete payload[col]
    }
  }
  if (options.stripTaxCodes) {
    delete payload.ciiu_code
    delete payload.internal_tax_code
  }
  return payload
}

async function persistStoreWithHardenedFallbacks(params: {
  userSupabase: OnboardingSupabaseClient
  userId: string
  storeName: string
  existingStore: ExistingStoreRow | null
  baseFields: Record<string, unknown>
  nowIso: string
}): Promise<
  | { ok: true; storeId: string; storeSlug: string }
  | { ok: false; error: string }
> {
  const { userSupabase, userId, storeName, existingStore, baseFields, nowIso } = params

  let stripAdditiveColumns = false
  let stripTaxCodes = false

  if (existingStore) {
    const existingSlug =
      existingStore.slug && existingStore.slug.trim().length > 0
        ? existingStore.slug.trim()
        : null
    const preservedOrGeneratedSlug =
      existingSlug ?? buildSellerStoreSlug(storeName, userId)

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const updatePayload = buildStorePersistencePayload(
        {
          ...baseFields,
          ...(existingSlug ? {} : { slug: preservedOrGeneratedSlug }),
          updated_at: nowIso,
        },
        { stripAdditiveColumns, stripTaxCodes },
      )

      const updateQuery = callBuilderMethod(
        callBuilderMethod(
          callBuilderMethod(userSupabase.from("stores"), "update", [updatePayload]),
          "eq",
          ["id", existingStore.id],
        ),
        "eq",
        ["owner_id", userId],
      )
      const response = await resolveQuery(updateQuery)
      if (!response.error) {
        return {
          ok: true,
          storeId: existingStore.id,
          storeSlug: preservedOrGeneratedSlug,
        }
      }

      if (
        !stripAdditiveColumns &&
        isMissingColumnErrorForAny(response.error, STORE_ADDITIVE_COLUMNS)
      ) {
        stripAdditiveColumns = true
        continue
      }

      if (!stripTaxCodes && isTaxCodeCheckViolationError(response.error)) {
        stripTaxCodes = true
        continue
      }

      console.error("[seller-onboarding] store update failed", {
        code: response.error.code ?? null,
      })
      return {
        ok: false,
        error: "No pudimos actualizar los datos de tu comercio. Inténtalo de nuevo.",
      }
    }

    return {
      ok: false,
      error: "No pudimos actualizar los datos de tu comercio. Inténtalo de nuevo.",
    }
  }

  let slug = buildSellerStoreSlug(storeName, userId)
  let slugRetryCount = 0

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const insertPayload = buildStorePersistencePayload(
      {
        owner_id: userId,
        slug,
        ...baseFields,
      },
      { stripAdditiveColumns, stripTaxCodes },
    )

    const inserted = await userSupabase
      .from("stores")
      .insert(insertPayload)
      .select("id, slug")
      .single()

    if (!inserted.error) {
      const row = firstRow(inserted.data)
      const insertedId = row ? readString(row, "id") : null
      const insertedSlug = (row ? readString(row, "slug") : null) ?? slug
      if (!insertedId) {
        return {
          ok: false,
          error: "No pudimos confirmar la creación de tu comercio. Inténtalo de nuevo.",
        }
      }
      return {
        ok: true,
        storeId: insertedId,
        storeSlug: insertedSlug,
      }
    }

    if (
      inserted.error.code === "23505" &&
      slugRetryCount < MAX_SLUG_COLLISION_RETRIES
    ) {
      slugRetryCount += 1
      slug = buildSellerStoreSlug(
        storeName,
        userId,
        buildSlugRetrySuffix(slugRetryCount),
      )
      continue
    }

    if (
      !stripAdditiveColumns &&
      isMissingColumnErrorForAny(inserted.error, STORE_ADDITIVE_COLUMNS)
    ) {
      stripAdditiveColumns = true
      continue
    }

    if (!stripTaxCodes && isTaxCodeCheckViolationError(inserted.error)) {
      stripTaxCodes = true
      continue
    }

    console.error("[seller-onboarding] store insert failed", {
      code: inserted.error.code ?? null,
    })
    return {
      ok: false,
      error:
        inserted.error.code === "23505"
          ? "Ya existe un comercio con un identificador similar. Intenta con un nombre ligeramente distinto."
          : "No pudimos crear tu comercio. Inténtalo de nuevo.",
    }
  }

  return {
    ok: false,
    error: "No pudimos crear tu comercio. Inténtalo de nuevo.",
  }
}

interface PersistSimpleKycParams {
  userSupabase: OnboardingSupabaseClient
  adminSupabase: OnboardingAdminSupabaseClient | null
  userId: string
  storeId: string
  existingStore: ExistingStoreRow | null
  kyc: SellerSubmittedKycData
  normalizedDocument: string
  documentMasked: string
  dianDv: string | null
  normalizedPhone: string
  rutStoragePath: string | null
  splitPayout: SellerSplitPayoutData | null
  splitEntity: SplitPayoutEntity | null
  hasCeloWallet: boolean
  precheckApproved: boolean
  requestIp: string | null
  nowIso: string
  allowPendingFallbackOnRlsBlock: boolean
}

type PersistSimpleKycOutcome =
  | {
      ok: true
      kycStatus: SellerKycStatusResult
      kycTier: SellerKycTierResult
      onboardingStage: StoreOnboardingStage
      publiclyVisible: boolean
      celoRailStatus: SettlementRailStatus
      fiatSplitStatus: SettlementRailStatus
      legacySchemaFallback?: boolean
      warning?: string
    }
  | {
      ok: false
      error: string
      duplicateDocument?: boolean
    }

function resolvePreservedStoreState(
  existingStore: ExistingStoreRow | null,
  status: "verified" | "pending_review" | "under_review",
): {
  readonly onboardingStage: StoreOnboardingStage
  readonly publiclyVisible: boolean
  readonly celoRailStatus: SettlementRailStatus
  readonly fiatSplitStatus: SettlementRailStatus
} {
  const onboardingStage: StoreOnboardingStage =
    status === "verified"
      ? "live"
      : existingStore?.onboardingStage ?? "staging"
  const visibility = resolveStoreVisibilityStatus(status, {
    precheckApproved: onboardingStage === "live",
  })
  const celoRailStatus: SettlementRailStatus =
    existingStore?.celoRailStatus ?? "inactive"
  const fiatSplitStatus: SettlementRailStatus =
    existingStore?.fiatSplitStatus ??
    (existingStore?.epaycoMerchantId ? "active" : "inactive")

  return {
    onboardingStage: visibility.stage,
    publiclyVisible: visibility.isPubliclyVisible,
    celoRailStatus,
    fiatSplitStatus,
  }
}

async function persistSimplePlatformKyc(
  params: PersistSimpleKycParams,
): Promise<PersistSimpleKycOutcome> {
  const {
    userSupabase,
    adminSupabase,
    userId,
    storeId,
    existingStore,
    kyc,
    normalizedDocument,
    documentMasked,
    dianDv,
    normalizedPhone,
    rutStoragePath,
    splitPayout,
    splitEntity,
    hasCeloWallet,
    precheckApproved,
    requestIp,
    nowIso,
    allowPendingFallbackOnRlsBlock,
  } = params

  const normalizedExistingKycStatus = normalizeStoredKycStatus(
    existingStore?.kycStatus ?? null,
  )

  // Verified / pending_review / under_review stores are server-managed states.
  // A later onboarding retry must be idempotent and must never overwrite them
  // with a second KYC write (nor downgrade them). `pending`, `action_required`,
  // and `rejected` ARE allowed to submit/resubmit KYC cleanly.
  if (
    normalizedExistingKycStatus === "verified" ||
    normalizedExistingKycStatus === "pending_review" ||
    normalizedExistingKycStatus === "under_review"
  ) {
    const preserved = resolvePreservedStoreState(
      existingStore,
      normalizedExistingKycStatus,
    )
    return {
      ok: true,
      kycStatus: normalizedExistingKycStatus,
      kycTier: "simple_platform",
      onboardingStage: preserved.onboardingStage,
      publiclyVisible: preserved.publiclyVisible,
      celoRailStatus: preserved.celoRailStatus,
      fiatSplitStatus: preserved.fiatSplitStatus,
    }
  }

  let cryptoData: PreparedSimpleKycCrypto
  let splitCrypto: PreparedSplitPayoutCrypto | null = null
  let mandateIpHash: string | null = null
  try {
    cryptoData = prepareSimpleKycCrypto({
      documentType: kyc.documentType,
      normalizedDocument,
      legalFullName: kyc.legalFullName,
      normalizedPhone,
    })
    if (splitPayout !== null) {
      splitCrypto = prepareSplitPayoutCrypto(splitPayout)
    }
    if (kyc.acceptMandateContract === true) {
      mandateIpHash = computeMandateIpHash(requestIp)
    }
  } catch (err: unknown) {
    console.error("[seller-onboarding] KYC crypto setup failed", {
      reason: err instanceof Error ? err.message : "unknown_error",
    })
    return {
      ok: false,
      error:
        "La configuración de seguridad del servidor no permite cifrar tus datos KYC en este momento. Intenta más tarde.",
    }
  }

  const kycDb: OnboardingAdminSupabaseClient = adminSupabase ?? userSupabase

  // Pre-check document uniqueness when service-role client is available.
  if (adminSupabase) {
    const conflictQuery = callBuilderMethod(
      callBuilderMethod(
        callBuilderMethod(adminSupabase.from("store_kyc_records"), "select", [
          "store_id",
        ]),
        "eq",
        ["tax_id_hash", cryptoData.docHash],
      ),
      "limit",
      [1],
    )
    const conflictRes = await resolveQuery(conflictQuery)
    if (!conflictRes.error) {
      const conflictRow = firstRow(conflictRes.data)
      const conflictStoreId = conflictRow ? readString(conflictRow, "store_id") : null
      if (conflictStoreId && conflictStoreId !== storeId) {
        return {
          ok: false,
          error: "Este documento de identidad ya está registrado en otro comercio.",
          duplicateDocument: true,
        }
      }
    }
  }

  const targetKycStatus: SellerKycStatusResult = adminSupabase
    ? "pending_review"
    : "under_review"
  const targetStage: StoreOnboardingStage =
    adminSupabase && precheckApproved ? "live" : "staging"
  const targetCeloRail: SettlementRailStatus =
    adminSupabase && hasCeloWallet
      ? precheckApproved
        ? "active"
        : "pending_activation"
      : existingStore?.celoRailStatus === "active"
        ? "active"
        : "inactive"
  const targetFiatSplit: SettlementRailStatus = adminSupabase
    ? existingStore?.epaycoMerchantId
      ? "active"
      : precheckApproved
        ? "pending_activation"
        : "inactive"
    : existingStore?.epaycoMerchantId
      ? "active"
      : "inactive"

  let effectiveKycStatus: SellerKycStatusResult = targetKycStatus
  let effectiveStage: StoreOnboardingStage = targetStage
  let legacySchemaFallback = false

  const runKycUpsert = async (
    reviewStatus: SellerKycStatusResult,
  ): Promise<OnboardingDbResponse> => {
    const baseKycRow: Record<string, unknown> = {
      store_id: storeId,
      owner_id: userId,
      tax_id_encrypted: cryptoData.taxIdEncrypted,
      tax_id_iv: cryptoData.taxIdIv,
      tax_id_auth_tag: cryptoData.taxIdAuthTag,
      tax_id_salt: cryptoData.taxIdSalt,
      tax_id_hash: cryptoData.docHash,
      tax_id_masked: documentMasked,
      kyc_provider: "lanark_internal",
      ley_1581_consent_version: SIMPLE_KYC_CONSENT_VERSION,
      ley_1581_consented_at: nowIso,
      review_status: reviewStatus,
      reviewed_at: nowIso,
      updated_at: nowIso,
    }

    const additiveKycRow: Record<string, unknown> = {
      ...baseKycRow,
      document_type: kyc.documentType,
      document_masked: documentMasked,
      kyc_tier: "simple_platform",
      legal_name_masked: cryptoData.legalNameMasked,
      contact_phone_hash: cryptoData.phoneHash,
      ...(rutStoragePath ? { rut_storage_path: rutStoragePath } : {}),
    }

    const fullKycRow: Record<string, unknown> = {
      ...additiveKycRow,
      person_type: kyc.personType,
      dian_dv: dianDv,
      action_required_fields: [],
      ...(splitPayout && splitEntity && splitCrypto
        ? {
            split_entity_code: splitPayout.entityCode,
            split_entity_name: splitEntity.name,
            split_account_type: splitPayout.accountType,
            split_account_masked: splitCrypto.masked,
            split_account_encrypted: splitCrypto.encrypted,
            split_account_iv: splitCrypto.iv,
            split_account_auth_tag: splitCrypto.authTag,
            split_account_hash: splitCrypto.hash,
            split_holder_verified: true,
          }
        : {}),
      ...(kyc.acceptMandateContract === true
        ? {
            mandate_version: LANARK_MANDATE_CONTRACT_VERSION,
            mandate_accepted_at: nowIso,
            mandate_accepted_ip_hash: mandateIpHash,
          }
        : {}),
    }

    let res = await resolveQuery(
      kycDb.from("store_kyc_records").upsert(fullKycRow, { onConflict: "store_id" }),
    )

    if (
      res.error &&
      isMissingColumnErrorForAny(res.error, KYC_PROGRESSIVE_COLUMNS)
    ) {
      res = await resolveQuery(
        kycDb.from("store_kyc_records").upsert(additiveKycRow, { onConflict: "store_id" }),
      )
    }

    if (
      res.error &&
      isMissingColumnErrorForAny(res.error, KYC_ADDITIVE_COLUMNS)
    ) {
      res = await resolveQuery(
        kycDb.from("store_kyc_records").upsert(baseKycRow, { onConflict: "store_id" }),
      )
    }

    return res
  }

  let kycUpsertRes = await runKycUpsert(effectiveKycStatus)

  // Legacy DB schema compatibility: when 2026_12_11_progressive_onboarding_split.sql
  // has not been applied yet, `review_status` CHECK only allows
  // ('pending', 'under_review', 'verified', 'rejected'). Never self-promote to
  // 'verified'; degrade cleanly to 'under_review'.
  if (
    kycUpsertRes.error &&
    effectiveKycStatus === "pending_review" &&
    isCheckConstraintViolation(kycUpsertRes.error)
  ) {
    effectiveKycStatus = "under_review"
    effectiveStage = "staging"
    legacySchemaFallback = true
    kycUpsertRes = await runKycUpsert(effectiveKycStatus)
  }

  if (kycUpsertRes.error) {
    if (kycUpsertRes.error.code === "23505") {
      return {
        ok: false,
        error: "Este documento de identidad ya está registrado en otro comercio.",
        duplicateDocument: true,
      }
    }

    if (
      !adminSupabase &&
      allowPendingFallbackOnRlsBlock &&
      isPermissionDeniedError(kycUpsertRes.error)
    ) {
      return {
        ok: true,
        kycStatus: "pending",
        kycTier: "none",
        onboardingStage: "staging",
        publiclyVisible: false,
        celoRailStatus: "inactive",
        fiatSplitStatus: "inactive",
        warning:
          "Guardamos tu comercio, pero la verificación automática KYC requiere la clave de servicio del servidor (SUPABASE_SERVICE_ROLE_KEY). Tu tienda quedó pendiente de verificación.",
      }
    }

    console.error("[seller-onboarding] store_kyc_records upsert failed", {
      code: kycUpsertRes.error.code ?? null,
      message: kycUpsertRes.error.message ?? null,
      details: kycUpsertRes.error.details ?? null,
    })
    return {
      ok: false,
      error: "No pudimos guardar tu registro de validación KYC de forma segura. Inténtalo de nuevo.",
    }
  }

  // Without service-role adminSupabase, fail closed: keep store in staging/under_review
  // and never self-promote to live visibility.
  if (!adminSupabase) {
    return {
      ok: true,
      kycStatus: "under_review",
      kycTier: "none",
      onboardingStage: "staging",
      publiclyVisible: false,
      celoRailStatus: "inactive",
      fiatSplitStatus: existingStore?.epaycoMerchantId ? "active" : "inactive",
      warning:
        "Recibimos tu validación KYC, pero la activación en vivo de tu tienda quedó en revisión hasta habilitar la clave de servicio del servidor.",
    }
  }

  // Transition server-managed lifecycle & rail columns on `stores` via adminSupabase.
  const runStoreKycUpdate = async (
    values: Record<string, unknown>,
  ): Promise<OnboardingDbResponse> =>
    resolveQuery(
      callBuilderMethod(
        callBuilderMethod(
          callBuilderMethod(adminSupabase.from("stores"), "update", [values]),
          "eq",
          ["id", storeId],
        ),
        "eq",
        ["owner_id", userId],
      ),
    )

  const runStoreKycUpdateWithColumnFallbacks = async (
    statusToWrite: SellerKycStatusResult,
    stageToWrite: StoreOnboardingStage,
  ): Promise<OnboardingDbResponse> => {
    let res = await runStoreKycUpdate({
      kyc_status: statusToWrite,
      kyc_tier: "simple_platform",
      onboarding_stage: stageToWrite,
      celo_rail_status: targetCeloRail,
      fiat_split_status: targetFiatSplit,
      active: true,
      updated_at: nowIso,
    })

    if (
      res.error &&
      isMissingColumnErrorForAny(res.error, STORE_PROGRESSIVE_COLUMNS)
    ) {
      legacySchemaFallback = true
      res = await runStoreKycUpdate({
        kyc_status: statusToWrite,
        kyc_tier: "simple_platform",
        active: true,
        updated_at: nowIso,
      })
    }

    if (
      res.error &&
      isMissingColumnErrorForAny(res.error, ["kyc_tier"])
    ) {
      legacySchemaFallback = true
      res = await runStoreKycUpdate({
        kyc_status: statusToWrite,
        active: true,
        updated_at: nowIso,
      })
    }

    if (
      res.error &&
      isMissingColumnErrorForAny(res.error, ["updated_at"])
    ) {
      res = await runStoreKycUpdate({
        kyc_status: statusToWrite,
        active: true,
      })
    }

    return res
  }

  let storeKycUpdateRes = await runStoreKycUpdateWithColumnFallbacks(
    effectiveKycStatus,
    effectiveStage,
  )

  // Legacy DB schema compatibility: when `stores_kyc_status_chk` only allows
  // ('pending', 'under_review', 'verified', 'rejected'), Postgres rejects
  // 'pending_review' with 23514. Zero-trust: NEVER self-promote to 'verified';
  // fall back to 'under_review' + 'staging' and queue activation_sync.
  if (
    storeKycUpdateRes.error &&
    effectiveKycStatus === "pending_review" &&
    isCheckConstraintViolation(storeKycUpdateRes.error)
  ) {
    effectiveKycStatus = "under_review"
    effectiveStage = "staging"
    legacySchemaFallback = true
    storeKycUpdateRes = await runStoreKycUpdateWithColumnFallbacks(
      effectiveKycStatus,
      effectiveStage,
    )
  }

  if (storeKycUpdateRes.error) {
    console.error("[seller-onboarding] store kyc_status update failed", {
      code: storeKycUpdateRes.error.code ?? null,
      message: storeKycUpdateRes.error.message ?? null,
      details: storeKycUpdateRes.error.details ?? null,
    })
    return {
      ok: false,
      error: "Guardamos tu registro KYC, pero no pudimos activar el estado de tu comercio.",
    }
  }

  const visibility = resolveStoreVisibilityStatus(effectiveKycStatus, {
    precheckApproved: effectiveStage === "live",
  })

  return {
    ok: true,
    kycStatus: effectiveKycStatus,
    kycTier: "simple_platform",
    onboardingStage: effectiveStage,
    publiclyVisible: visibility.isPubliclyVisible,
    celoRailStatus: targetCeloRail,
    fiatSplitStatus: targetFiatSplit,
    ...(legacySchemaFallback
      ? {
          legacySchemaFallback: true,
          ...(effectiveKycStatus === "under_review"
            ? {
                warning:
                  "Guardamos tu registro KYC en revisión. El agente LANARK sincronizará la activación progresiva de tu comercio.",
              }
            : {}),
        }
      : {}),
  }
}

type OnboardingKycSubmit = Extract<
  SellerOnboardingPayloadData["kyc"],
  { mode: "submit" }
>

type OnboardingListingCreate = Extract<
  SellerOnboardingPayloadData["listing"],
  { mode: "create" }
>

interface PreparedInitialProductPlan {
  readonly index: number
  readonly source: SellerInitialProductData
  readonly title: string
  readonly description: string | null
  readonly imageUrl: string | null
  readonly sku: string | null
  readonly variant: string | null
  readonly identityKey: string
  readonly priceCop: number
  readonly priceCents: number
  readonly priceUsdm: string
  readonly category: string
  readonly payloadFingerprint: string
  readonly idempotencyKey: string
}

function buildOnboardingItemIdempotencyKey(
  baseKey: string,
  index: number,
  payloadFingerprint: string,
): string {
  const fingerprintHash = createHash("sha256")
    .update(payloadFingerprint, "utf8")
    .digest("hex")
    .slice(0, 16)
  return `${baseKey.slice(0, 80)}:item-${index}:${fingerprintHash}`
}

function prepareInitialProductPlans(params: {
  listing: OnboardingListingCreate
  rubroLabel: string
  legacyFieldPaths: boolean
}):
  | { ok: true; plans: PreparedInitialProductPlan[] }
  | {
      ok: false
      error: string
      fieldErrors: Record<string, string>
      code?: SellerOnboardingErrorCode
    } {
  const { listing, rubroLabel, legacyFieldPaths } = params
  const productFieldPath = (index: number, field: string): string =>
    legacyFieldPaths
      ? `products.${index}.${field}`
      : `listing.products.${index}.${field}`
  const plans: PreparedInitialProductPlan[] = []
  const skuOwners = new Map<string, number>()
  const nameIdentityOwners = new Map<string, number>()

  for (let index = 0; index < listing.products.length; index += 1) {
    const item = listing.products[index]
    const skuCheck = normalizeProductSku(item.sku)
    if (!skuCheck.ok) {
      return {
        ok: false,
        error: skuCheck.error,
        fieldErrors: {
          [productFieldPath(index, "sku")]: skuCheck.error,
        },
      }
    }

    const variantCheck = normalizeProductVariant(item.variant)
    if (!variantCheck.ok) {
      return {
        ok: false,
        error: variantCheck.error,
        fieldErrors: {
          [productFieldPath(index, "variant")]: variantCheck.error,
        },
      }
    }

    const sku = skuCheck.value
    const variant = variantCheck.value
    if (sku !== null) {
      const skuIdentity = `${sku.toLowerCase()}::${(variant ?? "").toLowerCase()}`
      const previousIndex = skuOwners.get(skuIdentity)
      if (previousIndex !== undefined) {
        const duplicateErr =
          "No repitas el mismo SKU y variante en los productos iniciales. Usa SKU o variantes diferentes."
        return {
          ok: false,
          error: duplicateErr,
          fieldErrors: {
            [productFieldPath(previousIndex, "sku")]: duplicateErr,
            [productFieldPath(index, "sku")]: duplicateErr,
          },
          code: "duplicate_product_sku",
        }
      }
      skuOwners.set(skuIdentity, index)
    }

    const title = item.title.trim()
    const identityKey = normalizeProductIdentityKey(title, variant)
    const previousNameIndex = nameIdentityOwners.get(identityKey)
    if (previousNameIndex !== undefined) {
      const duplicateNameErr =
        "Ya agregaste un producto con este mismo nombre y variante en tu tienda. Cambia el nombre o especifica una variante distinta."
      return {
        ok: false,
        error: duplicateNameErr,
        fieldErrors: {
          [productFieldPath(previousNameIndex, "title")]: duplicateNameErr,
          [productFieldPath(index, "title")]: duplicateNameErr,
        },
        code: "duplicate_product_name",
      }
    }
    nameIdentityOwners.set(identityKey, index)

    const description = item.description.trim() || null
    const imageUrl = item.imageUrl.trim() || null
    const priceCop = roundUpCopToStep(item.priceCop)
    const priceCents = Math.round(priceCop * 100)
    const priceUsdm = formatUnits(
      productUnitPriceWei(priceCents, "COP", null),
      USDM_DECIMALS,
    )
    const rawCategory = item.category.trim()
    const category =
      rawCategory.length > 0
        ? (resolveCanonicalMarketplaceCategory(rawCategory)?.label ?? rawCategory)
        : rubroLabel

    const payloadFingerprint = computeCreatePayloadFingerprint({
      title,
      priceCents,
      currency: "COP",
      stock: item.stock,
      description,
      imageUrl,
      category,
      variant,
    })

    plans.push({
      index,
      source: item,
      title,
      description,
      imageUrl,
      sku,
      variant,
      identityKey,
      priceCop,
      priceCents,
      priceUsdm,
      category,
      payloadFingerprint,
      idempotencyKey: buildOnboardingItemIdempotencyKey(
        listing.idempotencyKey,
        index,
        payloadFingerprint,
      ),
    })
  }

  return { ok: true, plans }
}

function normalizeStoredKycStatus(
  raw: string | null,
): StoreKycReviewStatus | null {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (
    normalized === "verified" ||
    normalized === "pending_review" ||
    normalized === "under_review" ||
    normalized === "pending" ||
    normalized === "action_required" ||
    normalized === "rejected"
  ) {
    return normalized
  }
  return null
}

// ============================================================================
// USE CASE 1: COMPLETE SHOPKEEPER ONBOARDING (STEPS 1–3 + SIMPLE PLATFORM KYC)
// ============================================================================

export async function completeSellerOnboardingUseCase(
  payload: unknown,
  deps: CompleteSellerOnboardingDeps,
): Promise<CompleteSellerOnboardingActionResult> {
  // 1. Auth & Role-Lock BEFORE any DB writes.
  const auth = await authenticateShopkeeper(deps.userSupabase)
  if (!auth.ok) {
    return { ok: false, error: auth.error }
  }
  const { userId } = auth

  // 2. Parse & validate the canonical payload (legacy payloads are transformed
  //    by the domain schema before reaching this use case).
  const legacyFieldPaths =
    isRecord(payload) && !("listing" in payload) && "products" in payload
  const parsed = SellerOnboardingPayloadSchema.safeParse(payload)
  if (!parsed.success) {
    const mapped = mapOnboardingZodError(parsed.error)
    return {
      ok: false,
      error: mapped.error,
      step: mapped.step,
      fieldErrors: mapped.fieldErrors,
    }
  }

  const { store, kyc, listing, storeId: requestedStoreId } = parsed.data

  const kycFieldPath = (field: string): string =>
    legacyFieldPaths ? `kyc.${field}` : `kyc.data.${field}`
  const productFieldPath = (index: number, field: string): string =>
    legacyFieldPaths
      ? `products.${index}.${field}`
      : `listing.products.${index}.${field}`

  // 3. Verify official Colombia DIVIPOLA municipality before any DB writes.
  const municipality = await deps.locationPort.getMunicipality(store.municipalityCode)
  if (!municipality || municipality.departmentCode !== store.departmentCode) {
    const locationErr =
      "El municipio seleccionado no corresponde a un código DIVIPOLA válido para ese departamento."
    return {
      ok: false,
      error: locationErr,
      step: 1,
      fieldErrors: {
        "store.municipalityCode": locationErr,
      },
    }
  }

  // 4. Validate Simple KYC document, Colombian phone, private RUT ownership,
  //    split payout holder match, and mandate acceptance when submitting KYC.
  //    `keep-current` must never require KYC PII.
  let kycSubmit: {
    readonly decision: OnboardingKycSubmit
    readonly normalizedDocument: string
    readonly documentMasked: string
    readonly dianDv: string | null
    readonly normalizedPhone: string
    readonly rutStoragePath: string | null
    readonly splitPayout: SellerSplitPayoutData | null
    readonly splitEntity: SplitPayoutEntity | null
    readonly payoutAddress: string
    readonly hasCeloWallet: boolean
    readonly precheckApproved: boolean
  } | null = null

  if (kyc.mode === "submit") {
    const kycData: SellerSubmittedKycData = kyc.data
    const isCanonical = isCanonicalSimpleKyc(kycData)

    const docCheck = validateSimpleMerchantDocument(
      kycData.documentType,
      kycData.documentNumber,
    )
    if (!docCheck.ok) {
      return {
        ok: false,
        error: docCheck.error,
        step: 2,
        fieldErrors: {
          [kycFieldPath("documentNumber")]: docCheck.error,
        },
      }
    }

    const phoneCheck = normalizeColombianPhone(kycData.contactPhone)
    if (!phoneCheck.ok) {
      return {
        ok: false,
        error: phoneCheck.error,
        step: 2,
        fieldErrors: {
          [kycFieldPath("contactPhone")]: phoneCheck.error,
        },
      }
    }

    const trimmedRutPath = kycData.rutStoragePath.trim()
    let validatedRutPath: string | null = null
    if (isCanonical || trimmedRutPath.length > 0) {
      const expectedOwnerPrefix = `${userId.toLowerCase()}/`
      if (
        !isValidOnboardingRutPath(trimmedRutPath) ||
        !trimmedRutPath.toLowerCase().startsWith(expectedOwnerPrefix)
      ) {
        const rutErr =
          "Sube tu RUT en formato PDF desde tu sesión actual para validar tu comercio."
        return {
          ok: false,
          error: rutErr,
          step: 2,
          fieldErrors: {
            [kycFieldPath("rutStoragePath")]: rutErr,
          },
        }
      }
      validatedRutPath = trimmedRutPath
    }

    let validatedSplitPayout: SellerSplitPayoutData | null = null
    let validatedSplitEntity: SplitPayoutEntity | null = null
    const rawSplitPayout = isCanonical ? kycData.splitPayout : kycData.splitPayout ?? null

    if (rawSplitPayout !== null) {
      const entity = findSplitPayoutEntity(rawSplitPayout.entityCode)
      if (!entity) {
        const entityErr =
          "Selecciona una entidad financiera o billetera digital válida en Colombia."
        return {
          ok: false,
          error: entityErr,
          step: 2,
          fieldErrors: {
            [kycFieldPath("splitPayout.entityCode")]: entityErr,
          },
        }
      }

      if (
        !doesSplitHolderMatchKyc(
          kycData.legalFullName,
          rawSplitPayout.accountHolderName,
        )
      ) {
        const holderErr =
          "El titular de la cuenta debe coincidir exactamente con el nombre legal o razón social registrada."
        return {
          ok: false,
          error: holderErr,
          step: 2,
          fieldErrors: {
            [kycFieldPath("splitPayout.accountHolderName")]: holderErr,
          },
        }
      }

      validatedSplitPayout = rawSplitPayout
      validatedSplitEntity = entity
    }

    if (isCanonical && kycData.acceptMandateContract !== true) {
      const mandateErr =
        "Debes aceptar el Contrato de Mandato Comercial para habilitar cobros y dispersiones."
      return {
        ok: false,
        error: mandateErr,
        step: 2,
        fieldErrors: {
          [kycFieldPath("acceptMandateContract")]: mandateErr,
        },
      }
    }

    if (kycData.acceptLey1581 !== true) {
      const leyErr =
        "Debes autorizar el tratamiento de datos bajo la Ley 1581 de 2012 para continuar."
      return {
        ok: false,
        error: leyErr,
        step: 2,
        fieldErrors: {
          [kycFieldPath("acceptLey1581")]: leyErr,
        },
      }
    }

    if (validatedRutPath !== null && deps.verifyRutObjectExists) {
      let rutExists = false
      try {
        rutExists = await deps.verifyRutObjectExists(validatedRutPath)
      } catch (err: unknown) {
        console.error("[seller-onboarding] RUT storage preflight failed", {
          reason: err instanceof Error ? err.message : "unknown_error",
        })
        rutExists = false
      }
      if (!rutExists) {
        const missingRutErr =
          "No encontramos el PDF del RUT cargado en almacenamiento privado. Súbelo nuevamente para continuar."
        return {
          ok: false,
          error: missingRutErr,
          step: 2,
          code: "invalid_input",
          fieldErrors: {
            [kycFieldPath("rutStoragePath")]: missingRutErr,
          },
        }
      }
    }

    const normalizedPayoutAddress = kycData.payoutAddress.trim()
    const hasCeloWallet = hasValidCeloWalletAddress(normalizedPayoutAddress)
    const precheckApproved =
      validatedRutPath !== null &&
      validatedSplitPayout !== null &&
      validatedSplitEntity !== null &&
      kycData.acceptMandateContract === true &&
      kycData.acceptLey1581 === true

    kycSubmit = {
      decision: kyc,
      normalizedDocument: docCheck.normalized,
      documentMasked: docCheck.masked,
      dianDv: docCheck.dianDv ?? null,
      normalizedPhone: phoneCheck.normalized,
      rutStoragePath: validatedRutPath,
      splitPayout: validatedSplitPayout,
      splitEntity: validatedSplitEntity,
      payoutAddress: normalizedPayoutAddress,
      hasCeloWallet,
      precheckApproved,
    }
  }

  const resolvedRubro = resolveSellerRubro(store.internalTaxCode)

  // 5. Prepare and validate the complete initial listing before any write.
  let listingCreate: {
    readonly decision: OnboardingListingCreate
    readonly plans: PreparedInitialProductPlan[]
  } | null = null

  if (listing.mode === "create") {
    const prepared = prepareInitialProductPlans({
      listing,
      rubroLabel: resolvedRubro.label,
      legacyFieldPaths,
    })
    if (!prepared.ok) {
      return {
        ok: false,
        error: prepared.error,
        step: 3,
        ...(prepared.code ? { code: prepared.code } : {}),
        fieldErrors: prepared.fieldErrors,
      }
    }
    listingCreate = { decision: listing, plans: prepared.plans }
  }

  // 6. Locate the target store before any write. Explicit `storeId` is an
  //    ownership check; without it we preserve the single-store owner lookup.
  const existingStoreRes = await findStoreForOnboarding({
    client: deps.userSupabase,
    userId,
    requestedStoreId: requestedStoreId ?? null,
  })
  if (!existingStoreRes.ok) {
    console.error("[seller-onboarding] existing store lookup failed", {
      code: existingStoreRes.error.code ?? null,
    })
    return {
      ok: false,
      error: "No pudimos consultar el estado de tu comercio. Inténtalo de nuevo.",
      step: 1,
      code: "store_lookup_failed",
    }
  }

  const existingStore = existingStoreRes.store
  if (requestedStoreId !== undefined && existingStore === null) {
    return {
      ok: false,
      error:
        "La tienda indicada no existe o no pertenece a tu cuenta. Selecciona una tienda propia para continuar.",
      step: 1,
      code: "store_not_found",
    }
  }

  // 7. `keep-current` is only valid for an already verified, pending_review, or
  //    under_review store and must not write any KYC record or KYC status.
  //    `pending`, `action_required`, and `rejected` are explicitly blocked.
  let keepCurrentKycStatus: "verified" | "pending_review" | "under_review" | null = null
  if (kyc.mode === "keep-current") {
    const storedStatus = normalizeStoredKycStatus(existingStore?.kycStatus ?? null)
    if (
      existingStore === null ||
      (storedStatus !== "verified" &&
        storedStatus !== "pending_review" &&
        storedStatus !== "under_review")
    ) {
      return {
        ok: false,
        error:
          storedStatus === "action_required"
            ? "Tu validación KYC requiere ajustes en el paso 2 antes de continuar."
            : "Tu tienda todavía no tiene una validación KYC vigente. Envía la validación simple para continuar.",
        step: 2,
        code: "kyc_state_conflict",
        fieldErrors: {
          "kyc.mode": "No puedes conservar el estado KYC actual de esta tienda.",
        },
      }
    }
    keepCurrentKycStatus = storedStatus
  }

  // 8. Validate the listing mode against the real active catalog BEFORE any
  //    write. No store/profile/KYC/product write may happen before this point.
  let keepExistingCatalog: OnboardingCatalogProduct[] | null = null
  let deferredActiveCatalogCount = 0

  if (listing.mode === "keep-existing") {
    if (existingStore === null) {
      return {
        ok: false,
        error:
          "Primero crea tu comercio y publica al menos un producto para poder conservar tu catálogo.",
        step: 3,
        code: "catalog_required",
      }
    }

    const catalogRes = await readOnboardingCatalogSnapshot({
      client: deps.userSupabase,
      userId,
      storeId: existingStore.id,
      includeIdempotencyKeys: false,
    })
    if (!catalogRes.ok) {
      console.error("[seller-onboarding] catalog preflight failed", {
        code: catalogRes.error.code ?? null,
      })
      return {
        ok: false,
        error: "No pudimos verificar el catálogo activo de tu tienda. Inténtalo de nuevo.",
        step: 3,
        code: "catalog_unavailable",
      }
    }

    if (catalogRes.snapshot.products.length === 0) {
      return {
        ok: false,
        error:
          "Tu tienda aún no tiene productos activos. Agrega entre 1 y 3 productos para continuar.",
        step: 3,
        code: "catalog_required",
        fieldErrors: {
          "listing.mode": "Necesitas al menos un producto activo en tu catálogo.",
        },
      }
    }

    keepExistingCatalog = catalogRes.snapshot.products
  } else if (listing.mode === "defer") {
    if (existingStore !== null) {
      const catalogRes = await readOnboardingCatalogSnapshot({
        client: deps.userSupabase,
        userId,
        storeId: existingStore.id,
        includeIdempotencyKeys: false,
      })
      if (!catalogRes.ok) {
        console.error("[seller-onboarding] catalog preflight failed", {
          code: catalogRes.error.code ?? null,
        })
        return {
          ok: false,
          error: "No pudimos verificar el catálogo activo de tu tienda. Inténtalo de nuevo.",
          step: 3,
          code: "catalog_unavailable",
        }
      }
      deferredActiveCatalogCount = catalogRes.snapshot.products.length
    }
  } else if (listingCreate !== null) {
    const catalogRes = await readOnboardingCatalogSnapshot({
      client: deps.userSupabase,
      userId,
      storeId: existingStore?.id ?? null,
      includeIdempotencyKeys: true,
    })
    if (!catalogRes.ok) {
      console.error("[seller-onboarding] catalog preflight failed", {
        code: catalogRes.error.code ?? null,
      })
      return {
        ok: false,
        error: "No pudimos verificar el catálogo activo de tu tienda. Inténtalo de nuevo.",
        step: 3,
        code: "catalog_unavailable",
      }
    }

    const existingCatalog = catalogRes.snapshot.products
    const expectedItemKeys = listingCreate.plans.map((plan) => plan.idempotencyKey)

    if (existingCatalog.length > 0) {
      const exactAttempt =
        catalogRes.snapshot.idempotencyKeysAvailable &&
        isExactCreateAttemptCatalog(existingCatalog, expectedItemKeys)

      if (!exactAttempt) {
        const expectedKeysSet = new Set(expectedItemKeys)
        const hasAttemptIdempotencyConflict = existingCatalog.some(
          (product) =>
            product.idempotencyKey !== null &&
            !expectedKeysSet.has(product.idempotencyKey),
        )

        if (!hasAttemptIdempotencyConflict) {
          const existingIdentityKeys = new Set<string>()
          for (const existingProduct of existingCatalog) {
            if (
              existingProduct.idempotencyKey !== null &&
              expectedKeysSet.has(existingProduct.idempotencyKey)
            ) {
              continue
            }
            if (existingProduct.title) {
              existingIdentityKeys.add(
                normalizeProductIdentityKey(
                  existingProduct.title,
                  existingProduct.variant,
                ),
              )
            }
          }

          for (const plan of listingCreate.plans) {
            if (existingIdentityKeys.has(plan.identityKey)) {
              const duplicateErr = plan.variant
                ? `Ya existe un producto activo llamado "${plan.title}" con la variante "${plan.variant}" en tu tienda. Cambia el nombre o usa una variante distinta.`
                : `Ya existe un producto activo llamado "${plan.title}" en tu tienda. Cambia el nombre o agrega una variante distinta.`
              return {
                ok: false,
                error: duplicateErr,
                step: 3,
                code: "duplicate_product_name",
                fieldErrors: {
                  [productFieldPath(plan.index, "title")]:
                    "Ya existe un producto con este nombre y variante en tu tienda.",
                },
              }
            }
          }
        }

        return {
          ok: false,
          error:
            "Tu tienda ya tiene un catálogo activo de otro intento. Para no duplicar productos, conserva ese catálogo o usa la misma clave de envío.",
          step: 3,
          code: "catalog_already_exists",
        }
      }
    }

    // Item keys are merchant-scoped in the write guard. Detect the same key
    // already attached to another store so a retry can never replay a product
    // from the wrong store or silently skip the insert for this store.
    if (catalogRes.snapshot.idempotencyKeysAvailable) {
      const expectedKeys = new Set(expectedItemKeys)
      const targetProductIds = new Set(existingCatalog.map((product) => product.id))
      const crossStoreKey = catalogRes.snapshot.ownerProducts.some(
        (product) =>
          !targetProductIds.has(product.id) &&
          product.idempotencyKey !== null &&
          expectedKeys.has(product.idempotencyKey),
      )
      if (crossStoreKey) {
        return {
          ok: false,
          error:
            "Esa clave de envío ya se usó para otro catálogo de tu cuenta. Genera una clave nueva para no duplicar productos.",
          step: 3,
          code: "catalog_already_exists",
        }
      }
    }
  }

  // ------------------------------------------------------------------------
  // All preflight checks passed. Writes begin here.
  // ------------------------------------------------------------------------
  const nowIso = (deps.now ? deps.now() : new Date()).toISOString()

  // Only update `profiles.primary_address` when a valid 0x Celo wallet was supplied.
  // Leaving `payoutAddress` blank must never wipe an existing wallet address.
  if (kycSubmit !== null && kycSubmit.hasCeloWallet) {
    const profileUpdateRes = await updateProfilePrimaryAddress(
      deps.userSupabase,
      userId,
      kycSubmit.payoutAddress,
    )
    if (profileUpdateRes.error) {
      console.error("[seller-onboarding] profiles.primary_address update failed", {
        code: profileUpdateRes.error.code ?? null,
      })
      return {
        ok: false,
        error: "No pudimos guardar tu billetera Celo de cobro en tu perfil. Inténtalo de nuevo.",
        step: 2,
        fieldErrors: {
          [kycFieldPath("payoutAddress")]: "No pudimos guardar tu billetera Celo de cobro.",
        },
      }
    }
  }

  const storeBaseFields: Record<string, unknown> = {
    name: store.storeName,
    logo_url: store.logoUrl || null,
    banner_url: store.bannerUrl || null,
    description: store.description || null,
    country: store.countryCode,
    country_code: store.countryCode,
    city: municipality.name,
    neighborhood: store.neighborhood || null,
    business_rubro: resolvedRubro.label,
    business_category: resolvedRubro.businessCategory,
    ciiu_code: resolvedRubro.code,
    internal_tax_code: resolvedRubro.code,
    prep_time_minutes: store.prepTimeMinutes,
    department_code: store.departmentCode,
    municipality_code: store.municipalityCode,
    store_address: store.storeAddress,
    active: true,
  }

  // Never erase an existing contact phone on `keep-current`.
  if (kycSubmit !== null) {
    storeBaseFields.contact_phone = kycSubmit.normalizedPhone
  }

  const persistedStore = await persistStoreWithHardenedFallbacks({
    userSupabase: deps.userSupabase,
    userId,
    storeName: store.storeName,
    existingStore,
    baseFields: storeBaseFields,
    nowIso,
  })

  if (!persistedStore.ok) {
    return {
      ok: false,
      error: persistedStore.error,
      step: 1,
    }
  }

  const { storeId, storeSlug } = persistedStore

  let kycStatus: SellerKycStatusResult
  let kycTier: SellerKycTierResult
  let onboardingStage: StoreOnboardingStage
  let publiclyVisible: boolean
  let celoRailStatus: SettlementRailStatus
  let fiatSplitStatus: SettlementRailStatus
  let legacySchemaFallback = false
  let kycWarning: string | undefined

  if (kycSubmit !== null) {
    const kycOutcome = await persistSimplePlatformKyc({
      userSupabase: deps.userSupabase,
      adminSupabase: deps.adminSupabase ?? null,
      userId,
      storeId,
      existingStore,
      kyc: kycSubmit.decision.data,
      normalizedDocument: kycSubmit.normalizedDocument,
      documentMasked: kycSubmit.documentMasked,
      dianDv: kycSubmit.dianDv,
      normalizedPhone: kycSubmit.normalizedPhone,
      rutStoragePath: kycSubmit.rutStoragePath,
      splitPayout: kycSubmit.splitPayout,
      splitEntity: kycSubmit.splitEntity,
      hasCeloWallet: kycSubmit.hasCeloWallet,
      precheckApproved: kycSubmit.precheckApproved,
      requestIp: deps.requestIp ?? null,
      nowIso,
      allowPendingFallbackOnRlsBlock: true,
    })

    if (!kycOutcome.ok) {
      return {
        ok: false,
        error: kycOutcome.error,
        step: 2,
        ...(kycOutcome.duplicateDocument
          ? {
              code: "duplicate_document" as const,
              fieldErrors: {
                [kycFieldPath("documentNumber")]: kycOutcome.error,
              },
            }
          : {}),
      }
    }

    kycStatus = kycOutcome.kycStatus
    kycTier = kycOutcome.kycTier
    onboardingStage = kycOutcome.onboardingStage
    publiclyVisible = kycOutcome.publiclyVisible
    celoRailStatus = kycOutcome.celoRailStatus
    fiatSplitStatus = kycOutcome.fiatSplitStatus
    legacySchemaFallback = Boolean(kycOutcome.legacySchemaFallback)
    kycWarning = kycOutcome.warning
  } else {
    // `keep-current` was fully validated in preflight: no KYC writes happen.
    const preservedStatus = keepCurrentKycStatus ?? "under_review"
    const preserved = resolvePreservedStoreState(existingStore, preservedStatus)
    kycStatus = preservedStatus
    kycTier = "simple_platform"
    onboardingStage = preserved.onboardingStage
    publiclyVisible = preserved.publiclyVisible
    celoRailStatus = preserved.celoRailStatus
    fiatSplitStatus = preserved.fiatSplitStatus
  }

  const hasCeloWallet =
    kycSubmit !== null
      ? kycSubmit.hasCeloWallet || celoRailStatus === "active"
      : celoRailStatus === "active"
  const hasRutDocument =
    kycSubmit !== null
      ? kycSubmit.rutStoragePath !== null
      : kycStatus === "verified" ||
        kycStatus === "pending_review" ||
        kycStatus === "under_review"

  const baseAgentActionPlan = buildStoreAgentActionPlan({
    kycStatus,
    onboardingStage,
    celoRailStatus,
    fiatSplitStatus,
    hasEpaycoMerchantId: Boolean(existingStore?.epaycoMerchantId),
    hasCeloWallet,
    hasRutDocument,
    actionRequiredFields: [],
  })

  const agentActionPlan: readonly AgentOnboardingTask[] = legacySchemaFallback
    ? [
        ...baseAgentActionPlan,
        {
          code: "activation_sync",
          priority: "medium",
          owner: "agent",
          field: "onboarding_stage",
          summary:
            "Sincronizar el estado de activación progresiva de tu comercio desde compatibilidad legacy (under_review).",
        },
      ]
    : baseAgentActionPlan

  const activationPipeline = buildMerchantActivationPipeline({
    storeExists: true,
    storeName: store.storeName,
    hasTerritory: true,
    kycStatus,
    onboardingStage,
    publiclyVisible,
    hasRutDocument,
    mandateAccepted:
      kycSubmit !== null
        ? kycSubmit.decision.data.acceptMandateContract === true
        : kycStatus === "verified" ||
          kycStatus === "pending_review" ||
          kycStatus === "under_review",
    hasSplitPayoutAccount:
      kycSubmit !== null
        ? kycSubmit.splitPayout !== null
        : Boolean(existingStore?.epaycoMerchantId) ||
          fiatSplitStatus === "active" ||
          fiatSplitStatus === "pending_activation",
    hasEpaycoMerchantId: Boolean(existingStore?.epaycoMerchantId),
    fiatSplitStatus,
    hasCeloWallet,
    celoRailStatus,
    legacySchemaFallback,
    actionRequiredFields: [],
  })

  if (listing.mode === "keep-existing") {
    const activeCatalog = keepExistingCatalog ?? []
    return {
      ok: true,
      storeId,
      storeSlug,
      storeName: store.storeName,
      kycStatus,
      kycTier,
      publiclyVisible,
      onboardingStage,
      celoRailStatus,
      fiatSplitStatus,
      agentActionPlan,
      activationPipeline,
      productCount: activeCatalog.length,
      createdProductIds: activeCatalog.map((product) => product.id),
      ...(kycWarning ? { warning: kycWarning } : {}),
    }
  }

  if (listing.mode === "defer") {
    return {
      ok: true,
      storeId,
      storeSlug,
      storeName: store.storeName,
      kycStatus,
      kycTier,
      publiclyVisible,
      onboardingStage,
      celoRailStatus,
      fiatSplitStatus,
      agentActionPlan,
      activationPipeline,
      productCount: deferredActiveCatalogCount,
      createdProductIds: [],
      ...(kycWarning ? { warning: kycWarning } : {}),
    }
  }

  // Step 3 `create`: exact replay/completing of the same attempt only. The
  // deterministic item keys make retries idempotent and prevent duplicates.
  const createdProductIds: string[] = []
  let productCount = 0

  for (const plan of listingCreate?.plans ?? []) {
    const {
      index,
      source,
      title,
      description,
      imageUrl,
      sku,
      variant,
      priceCop,
      priceCents,
      priceUsdm,
      category,
      payloadFingerprint,
      idempotencyKey,
    } = plan

    const outcome = await executeProtectedProductCreate({
      supabase: deps.userSupabase,
      shopkeeperId: userId,
      idempotencyKey,
      sku,
      variant,
      payloadFingerprint,
      insertPayload: {
        store_id: storeId,
        shopkeeper_id: userId,
        title,
        price_cents: priceCents,
        price_cop: priceCop,
        price_USDM: priceUsdm,
        currency: "COP",
        settle_token: "USDM",
        stock: source.stock,
        image_url: imageUrl,
        description,
        category,
        active: true,
        source: "native",
      },
      selectColumns: "id,title,price_cents,currency,stock,active",
    })

    if (outcome.status === "error") {
      console.error("[seller-onboarding] initial product create failed", {
        code: outcome.code,
        index,
      })
      return {
        ok: false,
        error: `No pudimos publicar el producto "${title}". Inténtalo de nuevo.`,
        step: 3,
        fieldErrors: {
          [productFieldPath(index, "title")]: "No pudimos guardar este producto.",
        },
      }
    }

    if (outcome.status === "duplicate_conflict") {
      const duplicateErr = `Ya existe un producto en tu tienda con el SKU "${sku ?? source.sku}". Usa un SKU diferente o déjalo vacío.`
      return {
        ok: false,
        error: duplicateErr,
        step: 3,
        fieldErrors: {
          [productFieldPath(index, "sku")]: "Este SKU ya existe en tu tienda.",
        },
      }
    }

    if (outcome.status === "idempotent_replay") {
      if (outcome.product?.id && !createdProductIds.includes(outcome.product.id)) {
        createdProductIds.push(outcome.product.id)
      }
      productCount += 1
      continue
    }

    if (outcome.product?.id) {
      createdProductIds.push(outcome.product.id)
    }
    productCount += 1

    auditProductPublicationCompleteness(
      {
        workflow: "seller_onboarding",
        action: "create",
        shopkeeperId: userId,
        storeId,
        productId: outcome.product?.id ?? null,
        sku,
        previousPublished: null,
        product: {
          title,
          description,
          imageUrl,
          priceCents,
          priceUsdm,
          currency: "COP",
          stock: source.stock,
          category,
          active: true,
        },
      },
      deps.auditOptions,
    )
  }

  return {
    ok: true,
    storeId,
    storeSlug,
    storeName: store.storeName,
    kycStatus,
    kycTier,
    publiclyVisible,
    onboardingStage,
    celoRailStatus,
    fiatSplitStatus,
    agentActionPlan,
    activationPipeline,
    productCount,
    createdProductIds,
    ...(kycWarning ? { warning: kycWarning } : {}),
  }
}
