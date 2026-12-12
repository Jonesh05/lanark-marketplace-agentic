/**
 * Pure Domain Value Objects & Validation Schemas: Shopkeeper Onboarding (Steps 1–4)
 * and Simple Platform KYC Validation (Colombia — Ley 1581 de 2012 & DIAN Modulo-11).
 *
 * Architectural invariant:
 * - Zero Next.js, zero Supabase, zero network/storage I/O.
 * - Single source of truth shared across onboarding wizard UI, Bitzee companion,
 *   and server-side onboarding / KYC endpoints.
 */

import { z } from "zod"
import { ColombianNit } from "./colombian-nit"
import { resolveCanonicalMarketplaceCategory } from "./marketplace-taxonomy"

// ============================================================================
// 1. ONBOARDING STEPS & BITZEE COMPANION PROGRESSION
// ============================================================================

export type BitzeeOnboardingStage = "seed" | "shield" | "prism" | "beacon"

export interface OnboardingStepDefinition {
  readonly id: 1 | 2 | 3 | 4
  readonly title: string
  readonly shortLabel: string
  readonly bitzeeStage: BitzeeOnboardingStage
  readonly subtitle: string
}

export const ONBOARDING_STEPS: readonly [
  OnboardingStepDefinition & { readonly id: 1; readonly bitzeeStage: "seed" },
  OnboardingStepDefinition & { readonly id: 2; readonly bitzeeStage: "shield" },
  OnboardingStepDefinition & { readonly id: 3; readonly bitzeeStage: "prism" },
  OnboardingStepDefinition & { readonly id: 4; readonly bitzeeStage: "beacon" },
] = [
  {
    id: 1,
    title: "Tu comercio",
    shortLabel: "Comercio",
    bitzeeStage: "seed",
    subtitle:
      "Cuéntanos cómo se llama tu negocio, qué vendes y dónde atiendes en Colombia.",
  },
  {
    id: 2,
    title: "Identidad y pagos",
    shortLabel: "Identidad",
    bitzeeStage: "shield",
    subtitle:
      "Confirma quién eres y elige la cuenta o billetera donde recibirás tus ventas.",
  },
  {
    id: 3,
    title: "Tus productos",
    shortLabel: "Productos",
    bitzeeStage: "prism",
    subtitle:
      "Publica tus primeros productos ahora o arma tu catálogo después desde tu panel.",
  },
  {
    id: 4,
    title: "¡Todo listo!",
    shortLabel: "Listo",
    bitzeeStage: "beacon",
    subtitle:
      "Revisa el estado de tu comercio y da el siguiente paso para empezar a vender.",
  },
] as const

export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number]["id"]

// ============================================================================
// 2. SELLER RUBROS, INTERNAL TAX CODES, PREP TIMES & STORE SLUG
// ============================================================================

export const SELLER_INTERNAL_TAX_CODES = [
  "5611",
  "4711",
  "4719",
  "4761",
  "5630",
  "9602",
  "4741",
  "4771",
] as const

export type SellerInternalTaxCode = (typeof SELLER_INTERNAL_TAX_CODES)[number]

export interface SellerRubroOption {
  readonly code: SellerInternalTaxCode
  readonly label: string
  readonly businessCategory: string
  readonly legacyCategory: "restaurante" | "bodega" | "otro" | "tecnologia" | "moda"
  readonly canonicalCategoryKey: string
}

function canonicalKeyOrFallback(raw: string, fallback: string): string {
  return resolveCanonicalMarketplaceCategory(raw)?.key ?? fallback
}

export const SELLER_RUBRO_OPTIONS: readonly SellerRubroOption[] = [
  {
    code: "5611",
    label: "Restaurante, Cafetería o Comidas Preparadas",
    businessCategory: "Restaurante",
    legacyCategory: "restaurante",
    canonicalCategoryKey: canonicalKeyOrFallback("restaurante", "comida"),
  },
  {
    code: "4711",
    label: "Tienda de Barrio, Minimercado o Supermercado",
    businessCategory: "Minimercado / Supermercado",
    legacyCategory: "bodega",
    canonicalCategoryKey: canonicalKeyOrFallback("bodega", "despensa"),
  },
  {
    code: "4719",
    label: "Variedades, Miscelánea y Comercio al por Menor",
    businessCategory: "Variedades & Miscelánea",
    legacyCategory: "otro",
    canonicalCategoryKey: canonicalKeyOrFallback(
      "Variedades, Miscelánea y Comercio al por Menor",
      "variedades",
    ),
  },
  {
    code: "4761",
    label: "Papelería, Librería o Miscelánea",
    businessCategory: "Papelería",
    legacyCategory: "otro",
    canonicalCategoryKey: canonicalKeyOrFallback("papeleria", "libros-y-papeleria"),
  },
  {
    code: "5630",
    label: "Gastrobar, Cervecería o Licores",
    businessCategory: "Gastrobar",
    legacyCategory: "restaurante",
    canonicalCategoryKey: canonicalKeyOrFallback("licores", "bebidas"),
  },
  {
    code: "9602",
    label: "Peluquería, Barbería o Cuidado Personal",
    businessCategory: "Barbería & Cuidado Personal",
    legacyCategory: "otro",
    canonicalCategoryKey: canonicalKeyOrFallback("peluqueria", "belleza"),
  },
  {
    code: "4741",
    label: "Tecnología, Audio y Computación",
    businessCategory: "Tecnología",
    legacyCategory: "tecnologia",
    canonicalCategoryKey: canonicalKeyOrFallback("tecnologia", "tecnologia"),
  },
  {
    code: "4771",
    label: "Moda, Ropa y Calzado",
    businessCategory: "Moda & Calzado",
    legacyCategory: "moda",
    canonicalCategoryKey: canonicalKeyOrFallback("moda", "moda"),
  },
] as const

const RUBRO_CODE_ALIASES: Readonly<Record<string, SellerInternalTaxCode>> = {
  "8219": "4761",
}

const DEFAULT_RUBRO_OPTION: SellerRubroOption = SELLER_RUBRO_OPTIONS[1]

export const SELLER_PREP_TIME_OPTIONS = [
  { minutes: 30, label: "Express 20-35 min" },
  { minutes: 45, label: "Estándar 45-60 min" },
  { minutes: 180, label: "Mismo día" },
] as const

export type SellerPrepTimeMinutes = (typeof SELLER_PREP_TIME_OPTIONS)[number]["minutes"]

export const SELLER_RUBRO_CATEGORIES: Readonly<
  Record<SellerInternalTaxCode, readonly string[]>
> = {
  "5611": [
    "Platos fuertes",
    "Desayunos y panadería",
    "Bebidas y cafés",
    "Entradas y acompañamientos",
    "Postres",
    "Combos del día",
  ],
  "4711": [
    "Aceites y grasas",
    "Despensa y granos",
    "Bebidas",
    "Lácteos y huevos",
    "Aseo y hogar",
    "Snacks y panadería",
    "Frutas y verduras",
  ],
  "4719": [
    "Hogar y cocina",
    "Accesorios y regalos",
    "Aseo y cuidado personal",
    "Juguetería",
    "Ferretería liviana",
    "Temporada y varios",
  ],
  "4761": [
    "Útiles escolares",
    "Oficina y archivo",
    "Libros y cuadernos",
    "Arte y manualidades",
    "Impresión y accesorios",
    "Regalos y empaques",
  ],
  "5630": [
    "Cervezas",
    "Licores y destilados",
    "Vinos y espumosos",
    "Mezcladores y bebidas",
    "Pasabocas y picadas",
    "Combos",
  ],
  "9602": [
    "Cuidado capilar",
    "Barba y afeitado",
    "Cuidado facial y piel",
    "Uñas y maquillaje",
    "Fragancias",
    "Herramientas y accesorios",
  ],
  "4741": [
    "Celulares y accesorios",
    "Audio y audífonos",
    "Computación y periféricos",
    "Cables y cargadores",
    "Gaming",
    "Redes y hogar inteligente",
  ],
  "4771": [
    "Camisetas y blusas",
    "Pantalones y jeans",
    "Calzado",
    "Chaquetas y buzos",
    "Ropa deportiva",
    "Bolsos y accesorios",
  ],
} as const

export function getStoreCategoriesForRubro(code?: string | null): readonly string[] {
  const resolved = resolveSellerRubro(code)
  return SELLER_RUBRO_CATEGORIES[resolved.code]
}

function foldSimple(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
}

export function resolveSellerRubro(raw?: string | null): SellerRubroOption {
  if (typeof raw !== "string") {
    return DEFAULT_RUBRO_OPTION
  }

  const cleaned = raw.trim()
  if (cleaned.length === 0) {
    return DEFAULT_RUBRO_OPTION
  }

  const canonicalCode = RUBRO_CODE_ALIASES[cleaned] ?? cleaned
  const byCode = SELLER_RUBRO_OPTIONS.find((opt) => opt.code === canonicalCode)
  if (byCode) {
    return byCode
  }

  const folded = foldSimple(cleaned)
  const byLabel = SELLER_RUBRO_OPTIONS.find(
    (opt) =>
      foldSimple(opt.label) === folded ||
      foldSimple(opt.businessCategory) === folded,
  )
  if (byLabel) {
    return byLabel
  }

  const canonicalKey = resolveCanonicalMarketplaceCategory(cleaned)?.key
  if (canonicalKey) {
    const byCanonical = SELLER_RUBRO_OPTIONS.find(
      (opt) => opt.canonicalCategoryKey === canonicalKey,
    )
    if (byCanonical) {
      return byCanonical
    }
  }

  return DEFAULT_RUBRO_OPTION
}

export function buildSellerStoreSlug(
  storeName: string,
  userId: string,
  suffix?: string,
): string {
  const baseSlug = foldSimple(storeName)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)

  const userToken =
    userId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 6) || "store"

  const cleanSuffix =
    typeof suffix === "string"
      ? foldSimple(suffix)
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 12)
      : ""

  const head = baseSlug || "comercio"
  return cleanSuffix ? `${head}-${userToken}-${cleanSuffix}` : `${head}-${userToken}`
}

// ============================================================================
// 3. SIMPLE PLATFORM KYC DOCUMENT, DIAN DV, SPLIT WALLET & PHONE VALIDATION
// ============================================================================

export const SIMPLE_KYC_PERSON_TYPES = ["natural", "juridica"] as const

export type SimpleKycPersonType = (typeof SIMPLE_KYC_PERSON_TYPES)[number]

export const SIMPLE_KYC_DOCUMENT_TYPES = ["CC", "CE", "PPT", "NIT"] as const

export type SimpleKycDocumentType = (typeof SIMPLE_KYC_DOCUMENT_TYPES)[number]

const DIAN_MOD11_WEIGHTS: readonly number[] = [
  3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71,
] as const

/**
 * Official DIAN Modulo-11 verification digit (Dígito de Verificación — DV)
 * right-to-left over 6–15 digit NIT or CC bases.
 */
export function computeDianVerificationDigit(digits: string): string | null {
  if (typeof digits !== "string") {
    return null
  }
  const trimmed = digits.trim()
  if (!/^[\d.\s]+$/.test(trimmed)) {
    return null
  }
  const cleaned = trimmed.replace(/[.\s]/g, "")
  if (cleaned.length < 6 || cleaned.length > 15 || /^0+$/.test(cleaned)) {
    return null
  }

  let sum = 0
  for (let i = 0; i < cleaned.length; i++) {
    const digit = cleaned.charCodeAt(cleaned.length - 1 - i) - 48
    sum += digit * DIAN_MOD11_WEIGHTS[i]
  }

  const rem = sum % 11
  if (rem === 0) {
    return "0"
  }
  if (rem === 1) {
    return "1"
  }
  return String(11 - rem)
}

export type SimpleMerchantDocumentValidationResult =
  | {
      readonly ok: true
      readonly normalized: string
      readonly masked: string
      readonly dianDv?: string
      readonly nitDigits?: string
      readonly nitCheckDigit?: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

export function validateSimpleMerchantDocument(
  documentType: SimpleKycDocumentType,
  rawDocument: string,
): SimpleMerchantDocumentValidationResult {
  if (typeof rawDocument !== "string" || rawDocument.trim().length === 0) {
    return {
      ok: false,
      error: "Ingresa el número de documento para validar tu identidad.",
    }
  }

  const trimmed = rawDocument.trim()

  if (documentType === "NIT") {
    try {
      const parsed = ColombianNit.parse(trimmed)
      const checkDigit = String(parsed.verificationDigit)
      return {
        ok: true,
        normalized: parsed.formatted,
        masked: `NIT ••••••-${checkDigit}`,
        dianDv: checkDigit,
        nitDigits: parsed.baseDigits,
        nitCheckDigit: checkDigit,
      }
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "El NIT ingresado no es válido.",
      }
    }
  }

  if (documentType === "CC") {
    if (!/^[\d.\s-]+$/.test(trimmed)) {
      return {
        ok: false,
        error:
          "La Cédula de Ciudadanía (CC) solo puede contener dígitos numéricos (y un guion opcional para el dígito de verificación).",
      }
    }

    const hyphenParts = trimmed.split("-")
    if (hyphenParts.length > 2) {
      return {
        ok: false,
        error:
          "Formato de Cédula de Ciudadanía (CC) inválido. Usa un solo guion si incluyes el dígito de verificación.",
      }
    }

    const digits = hyphenParts[0].replace(/[.\s]/g, "")
    if (!/^\d+$/.test(digits) || digits.length < 6 || digits.length > 10) {
      return {
        ok: false,
        error: "La Cédula de Ciudadanía (CC) debe tener entre 6 y 10 dígitos.",
      }
    }
    if (/^0+$/.test(digits)) {
      return {
        ok: false,
        error: "El número de Cédula de Ciudadanía (CC) no es válido.",
      }
    }

    const expectedDv = computeDianVerificationDigit(digits)
    if (!expectedDv) {
      return {
        ok: false,
        error: "El número de Cédula de Ciudadanía (CC) no es válido.",
      }
    }

    if (hyphenParts.length === 2) {
      const providedDv = hyphenParts[1].replace(/\s/g, "")
      if (!/^\d$/.test(providedDv)) {
        return {
          ok: false,
          error:
            "El dígito de verificación de tu cédula debe ser un único número (0-9) después del guion.",
        }
      }
      if (providedDv !== expectedDv) {
        return {
          ok: false,
          error:
            "El dígito de verificación de tu cédula no coincide con el cálculo oficial de la DIAN.",
        }
      }
    }

    return {
      ok: true,
      normalized: digits,
      masked: `CC ••••${digits.slice(-4)}`,
      dianDv: expectedDv,
    }
  }

  if (documentType === "CE") {
    if (!/^[A-Za-z0-9.\s-]+$/.test(trimmed)) {
      return {
        ok: false,
        error: "La Cédula de Extranjería (CE) solo permite letras y números.",
      }
    }
    const cleaned = trimmed.replace(/[.\s-]/g, "").toUpperCase()
    if (!/^[A-Z0-9]{5,12}$/.test(cleaned) || /^0+$/.test(cleaned)) {
      return {
        ok: false,
        error:
          "La Cédula de Extranjería (CE) debe tener entre 5 y 12 caracteres alfanuméricos.",
      }
    }
    return {
      ok: true,
      normalized: cleaned,
      masked: `CE ••••${cleaned.slice(-4)}`,
    }
  }

  if (!/^[A-Za-z0-9.\s-]+$/.test(trimmed)) {
    return {
      ok: false,
      error: "El Permiso por Protección Temporal (PPT) solo permite letras y números.",
    }
  }
  const cleaned = trimmed.replace(/[.\s-]/g, "").toUpperCase()
  if (!/^[A-Z0-9]{6,15}$/.test(cleaned) || /^0+$/.test(cleaned)) {
    return {
      ok: false,
      error:
        "El Permiso por Protección Temporal (PPT) debe tener entre 6 y 15 caracteres alfanuméricos.",
    }
  }
  return {
    ok: true,
    normalized: cleaned,
    masked: `PPT ••••${cleaned.slice(-4)}`,
  }
}

export interface SplitPayoutEntity {
  readonly code: string
  readonly name: string
  readonly isDigitalWallet: boolean
}

export const SPLIT_PAYOUT_ENTITIES = [
  { code: "1507", name: "Nequi", isDigitalWallet: true },
  { code: "1551", name: "Daviplata", isDigitalWallet: true },
  { code: "1051", name: "Banco Davivienda", isDigitalWallet: false },
  { code: "1007", name: "Bancolombia", isDigitalWallet: false },
  { code: "1001", name: "Banco de Bogotá", isDigitalWallet: false },
  { code: "1013", name: "BBVA Colombia", isDigitalWallet: false },
  { code: "1023", name: "Banco de Occidente", isDigitalWallet: false },
  { code: "1002", name: "Banco Popular", isDigitalWallet: false },
  { code: "1052", name: "Banco AV Villas", isDigitalWallet: false },
  { code: "1019", name: "Scotiabank Colpatria", isDigitalWallet: false },
  { code: "1032", name: "Banco Caja Social", isDigitalWallet: false },
  { code: "1809", name: "Nu Colombia", isDigitalWallet: false },
  { code: "1070", name: "Lulo Bank", isDigitalWallet: false },
  { code: "1006", name: "Itaú Colombia", isDigitalWallet: false },
  { code: "1040", name: "Banco Agrario", isDigitalWallet: false },
  { code: "1801", name: "Movii", isDigitalWallet: true },
  { code: "1811", name: "RappiPay", isDigitalWallet: true },
  { code: "1899", name: "Dale!", isDigitalWallet: true },
] as const satisfies readonly SplitPayoutEntity[]

export type SplitPayoutEntityCode = (typeof SPLIT_PAYOUT_ENTITIES)[number]["code"]

export const SPLIT_PAYOUT_ENTITY_CODES: readonly SplitPayoutEntityCode[] =
  SPLIT_PAYOUT_ENTITIES.map((entity) => entity.code)

const SPLIT_PAYOUT_ENTITY_BY_CODE: ReadonlyMap<string, SplitPayoutEntity> = new Map(
  SPLIT_PAYOUT_ENTITIES.map((entity) => [entity.code, entity]),
)

export function findSplitPayoutEntity(
  code?: string | null,
): SplitPayoutEntity | null {
  if (typeof code !== "string") {
    return null
  }
  return SPLIT_PAYOUT_ENTITY_BY_CODE.get(code.trim()) ?? null
}

export const SPLIT_ACCOUNT_TYPES = [
  "billetera_digital",
  "ahorros",
  "corriente",
] as const

export type SplitAccountType = (typeof SPLIT_ACCOUNT_TYPES)[number]

export const LANARK_MANDATE_CONTRACT_VERSION = "mandato-comercial-co-v1" as const

export function normalizeHolderName(raw: string): string {
  if (typeof raw !== "string") {
    return ""
  }
  return raw
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function doesSplitHolderMatchKyc(
  kycLegalName: string,
  splitHolderName: string,
): boolean {
  const normalizedKyc = normalizeHolderName(kycLegalName)
  const normalizedHolder = normalizeHolderName(splitHolderName)
  return normalizedKyc.length >= 2 && normalizedKyc === normalizedHolder
}

export const RUT_PRIVATE_PATH_RE = /^[a-z0-9_-]{4,64}\/rut-[a-f0-9-]{8,64}\.pdf$/i

export function isValidOnboardingRutPath(path: string): boolean {
  if (typeof path !== "string") {
    return false
  }
  const trimmed = path.trim()
  if (trimmed.length === 0 || trimmed.includes("..") || trimmed.startsWith("/")) {
    return false
  }
  return RUT_PRIVATE_PATH_RE.test(trimmed)
}

export type ColombianPhoneNormalizationResult =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly error: string }

export function normalizeColombianPhone(
  raw: string,
): ColombianPhoneNormalizationResult {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {
      ok: false,
      error: "Ingresa un número celular colombiano válido (ej. +57 300 123 4567).",
    }
  }

  const trimmed = raw.trim()
  if (!/^[\d+\s()-]+$/.test(trimmed)) {
    return {
      ok: false,
      error: "El número celular contiene caracteres no permitidos.",
    }
  }

  const compact = trimmed.replace(/[\s()-]/g, "")
  if (compact.indexOf("+") > 0 || (compact.match(/\+/g)?.length ?? 0) > 1) {
    return {
      ok: false,
      error: "Formato de teléfono inválido. Usa el prefijo +57 al inicio.",
    }
  }

  const digits = compact.startsWith("+") ? compact.slice(1) : compact

  if (/^3\d{9}$/.test(digits)) {
    return { ok: true, normalized: `+57${digits}` }
  }

  if (/^573\d{9}$/.test(digits)) {
    return { ok: true, normalized: `+${digits}` }
  }

  return {
    ok: false,
    error: "Ingresa un número celular colombiano válido de 10 dígitos (ej. +57 300 123 4567).",
  }
}

// ============================================================================
// 4. ZOD VALIDATION SCHEMAS (STEPS 1–3 + FULL PAYLOAD)
// ============================================================================

const BRAND_PRESET_URI_RE = /^lanark-brand:\/\/[a-z0-9_-]+$/i
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

function isValidWebUrl(raw: string, allowHttp: boolean): boolean {
  try {
    const parsed = new URL(raw)
    if (allowHttp) {
      return parsed.protocol === "https:" || parsed.protocol === "http:"
    }
    return parsed.protocol === "https:"
  } catch (err) {
    return err instanceof Error ? false : false
  }
}

export const SellerStoreStepSchema = z
  .object({
    storeName: z
      .string()
      .trim()
      .min(3, "El nombre del comercio debe tener al menos 3 caracteres.")
      .max(60, "El nombre del comercio puede tener máximo 60 caracteres."),
    internalTaxCode: z.enum(SELLER_INTERNAL_TAX_CODES, {
      error: "Selecciona una actividad económica válida para tu comercio.",
    }),
    countryCode: z
      .enum(["CO"], {
        error: "Actualmente LANARK opera exclusivamente en Colombia (CO).",
      })
      .default("CO"),
    departmentCode: z
      .string()
      .trim()
      .regex(/^\d{2}$/, "Selecciona un departamento válido (código DIVIPOLA de 2 dígitos)."),
    municipalityCode: z
      .string()
      .trim()
      .regex(/^\d{5}$/, "Selecciona un municipio válido (código DIVIPOLA de 5 dígitos)."),
    city: z
      .string()
      .trim()
      .min(2, "Indica el municipio o ciudad de tu comercio.")
      .max(80, "El nombre de la ciudad es demasiado largo."),
    neighborhood: z
      .string()
      .trim()
      .max(80, "El nombre del barrio no debe superar 80 caracteres.")
      .optional()
      .default(""),
    storeAddress: z
      .string()
      .trim()
      .min(5, "Ingresa la dirección física de tu comercio (mínimo 5 caracteres).")
      .max(180, "La dirección del comercio no debe superar 180 caracteres."),
    prepTimeMinutes: z.union([z.literal(30), z.literal(45), z.literal(180)], {
      error: "Selecciona un tiempo estimado de preparación válido (30, 45 o 180 min).",
    }),
    logoUrl: z
      .string()
      .trim()
      .max(500, "La URL del logo es demasiado larga.")
      .refine(
        (val) =>
          val === "" ||
          isValidWebUrl(val, false) ||
          BRAND_PRESET_URI_RE.test(val),
        {
          message:
            "El logo debe ser una URL segura (https://...) o un emblema de marca LANARK.",
        },
      )
      .optional()
      .default(""),
    bannerUrl: z
      .string()
      .trim()
      .max(500, "La URL de la portada es demasiado larga.")
      .refine((val) => val === "" || isValidWebUrl(val, false), {
        message: "La portada debe ser una URL segura (https://...).",
      })
      .optional()
      .default(""),
    description: z
      .string()
      .trim()
      .max(400, "La descripción del comercio no debe superar 400 caracteres.")
      .optional()
      .default(""),
  })
  .refine((data) => data.municipalityCode.startsWith(data.departmentCode), {
    path: ["municipalityCode"],
    message: "El municipio seleccionado no pertenece al departamento elegido.",
  })

export type SellerStoreStepInput = z.input<typeof SellerStoreStepSchema>
export type SellerStoreStepData = z.output<typeof SellerStoreStepSchema>

export const MIN_PRODUCT_PRICE_COP = 50
export const MAX_PRODUCT_PRICE_COP = 20_000_000
export const COP_PRICE_STEP = 50
export const PSE_MIN_CART_COP = 5_000

export function roundUpCopToStep(
  amount: number,
  step: number = COP_PRICE_STEP,
): number {
  if (!Number.isFinite(amount) || amount < MIN_PRODUCT_PRICE_COP) {
    return 0
  }
  if (!Number.isFinite(step) || step <= 0) {
    return Math.ceil(amount)
  }
  return Math.ceil(amount / step) * step
}

export function normalizeProductIdentityKey(
  title: string,
  variant?: string | null,
): string {
  const normalizedTitle = foldSimple(title).replace(/\s+/g, " ")
  const normalizedVariant =
    typeof variant === "string" ? foldSimple(variant).replace(/\s+/g, " ") : ""
  return `${normalizedTitle}::${normalizedVariant}`
}

export const SellerSplitPayoutSchema = z
  .object({
    entityCode: z
      .string()
      .trim()
      .refine((val) => SPLIT_PAYOUT_ENTITY_BY_CODE.has(val), {
        message: "Selecciona una entidad financiera o billetera digital válida en Colombia.",
      }),
    accountType: z.enum(SPLIT_ACCOUNT_TYPES, {
      error: "Selecciona un tipo de cuenta válido (billetera digital, ahorros o corriente).",
    }),
    accountNumber: z
      .string()
      .trim()
      .regex(
        /^[\d\s-]+$/,
        "El número de cuenta o billetera solo debe contener dígitos.",
      )
      .transform((val) => val.replace(/[\s-]/g, "")),
    accountHolderName: z
      .string()
      .trim()
      .min(4, "Ingresa el nombre completo del titular de la cuenta (mínimo 4 caracteres).")
      .max(120, "El nombre del titular no debe superar 120 caracteres."),
  })
  .superRefine((data, ctx) => {
    const entity = findSplitPayoutEntity(data.entityCode)
    if (entity?.isDigitalWallet && data.accountType === "corriente") {
      ctx.addIssue({
        code: "custom",
        path: ["accountType"],
        message:
          "Para billeteras digitales (Nequi, Daviplata, Movii, RappiPay o Dale!) selecciona 'billetera digital'.",
      })
    } else if (entity && !entity.isDigitalWallet && data.accountType === "billetera_digital") {
      ctx.addIssue({
        code: "custom",
        path: ["accountType"],
        message:
          "Para cuentas bancarias tradicionales selecciona cuenta de ahorros o corriente.",
      })
    }

    const isMobileWallet =
      Boolean(entity?.isDigitalWallet) || data.accountType === "billetera_digital"

    if (isMobileWallet) {
      if (!/^3\d{9}$/.test(data.accountNumber)) {
        ctx.addIssue({
          code: "custom",
          path: ["accountNumber"],
          message:
            "Para Nequi, Daviplata o billetera digital ingresa un celular colombiano de 10 dígitos (ej. 3001234567).",
        })
      }
      return
    }

    if (!/^\d{6,20}$/.test(data.accountNumber) || /^0+$/.test(data.accountNumber)) {
      ctx.addIssue({
        code: "custom",
        path: ["accountNumber"],
        message: "El número de cuenta bancaria debe tener entre 6 y 20 dígitos válidos.",
      })
    }
  })

export type SellerSplitPayoutInput = z.input<typeof SellerSplitPayoutSchema>
export type SellerSplitPayoutData = z.output<typeof SellerSplitPayoutSchema>

const OptionalCeloPayoutAddressSchema = z
  .string()
  .trim()
  .refine((val) => val === "" || EVM_ADDRESS_RE.test(val), {
    message:
      "Ingresa una dirección de billetera Celo válida (formato 0x de 42 caracteres).",
  })
  .optional()
  .default("")

export const SellerSimpleKycSchema = z
  .object({
    personType: z
      .enum(SIMPLE_KYC_PERSON_TYPES, {
        error: "Selecciona si operas como persona natural o persona jurídica.",
      })
      .default("natural"),
    documentType: z.enum(SIMPLE_KYC_DOCUMENT_TYPES, {
      error: "Selecciona un tipo de documento válido (CC, CE, PPT o NIT).",
    }),
    documentNumber: z
      .string()
      .trim()
      .min(5, "Ingresa un número de documento válido.")
      .max(30, "El número de documento es demasiado largo."),
    legalFullName: z
      .string()
      .trim()
      .min(4, "Ingresa tu nombre completo o razón social (mínimo 4 caracteres).")
      .max(120, "El nombre legal no debe superar 120 caracteres.")
      .refine(
        (val) => val.split(/\s+/).filter((token) => token.length > 0).length >= 2,
        {
          message: "Ingresa al menos dos palabras (nombre y apellido, o razón social completa).",
        },
      ),
    contactPhone: z
      .string()
      .trim()
      .superRefine((val, ctx) => {
        const result = normalizeColombianPhone(val)
        if (!result.ok) {
          ctx.addIssue({
            code: "custom",
            message: result.error,
          })
        }
      }),
    rutStoragePath: z
      .string()
      .trim()
      .refine((val) => isValidOnboardingRutPath(val), {
        message: "Sube tu RUT en formato PDF para validar tu comercio.",
      }),
    splitPayout: SellerSplitPayoutSchema,
    acceptMandateContract: z.literal(true, {
      error:
        "Debes aceptar el Contrato de Mandato Comercial para habilitar cobros y dispersiones.",
    }),
    payoutAddress: OptionalCeloPayoutAddressSchema,
    acceptLey1581: z.literal(true, {
      error:
        "Debes autorizar el tratamiento de datos bajo la Ley 1581 de 2012 para continuar.",
    }),
  })
  .superRefine((data, ctx) => {
    if (data.personType === "juridica" && data.documentType !== "NIT") {
      ctx.addIssue({
        code: "custom",
        path: ["documentType"],
        message:
          "Para persona jurídica debes registrar el NIT con su dígito de verificación DIAN.",
      })
    }

    const docValidation = validateSimpleMerchantDocument(
      data.documentType,
      data.documentNumber,
    )
    if (!docValidation.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["documentNumber"],
        message: docValidation.error,
      })
    }

    if (!doesSplitHolderMatchKyc(data.legalFullName, data.splitPayout.accountHolderName)) {
      ctx.addIssue({
        code: "custom",
        path: ["splitPayout", "accountHolderName"],
        message:
          "El titular de la cuenta debe coincidir exactamente con el nombre legal o razón social registrada.",
      })
    }
  })

export type SellerSimpleKycInput = z.input<typeof SellerSimpleKycSchema>
export type SellerSimpleKycData = z.output<typeof SellerSimpleKycSchema>

/**
 * Backward-compatible KYC schema used solely by `SellerLegacyOnboardingPayloadSchema`
 * so legacy callers without RUT PDF, Split Wallet, or Mandate fields still parse
 * cleanly while canonical `SellerSimpleKycSchema` stays 100% strict.
 */
export const SellerLegacyKycSchema = z
  .object({
    personType: z
      .enum(SIMPLE_KYC_PERSON_TYPES, {
        error: "Selecciona si operas como persona natural o persona jurídica.",
      })
      .default("natural"),
    documentType: z.enum(SIMPLE_KYC_DOCUMENT_TYPES, {
      error: "Selecciona un tipo de documento válido (CC, CE, PPT o NIT).",
    }),
    documentNumber: z
      .string()
      .trim()
      .min(5, "Ingresa un número de documento válido.")
      .max(30, "El número de documento es demasiado largo."),
    legalFullName: z
      .string()
      .trim()
      .min(4, "Ingresa tu nombre completo o razón social (mínimo 4 caracteres).")
      .max(120, "El nombre legal no debe superar 120 caracteres.")
      .refine(
        (val) => val.split(/\s+/).filter((token) => token.length > 0).length >= 2,
        {
          message: "Ingresa al menos dos palabras (nombre y apellido, o razón social completa).",
        },
      ),
    contactPhone: z
      .string()
      .trim()
      .superRefine((val, ctx) => {
        const result = normalizeColombianPhone(val)
        if (!result.ok) {
          ctx.addIssue({
            code: "custom",
            message: result.error,
          })
        }
      }),
    rutStoragePath: z
      .string()
      .trim()
      .refine((val) => val === "" || isValidOnboardingRutPath(val), {
        message: "El archivo RUT debe ser un PDF válido cargado desde tu sesión.",
      })
      .optional()
      .default(""),
    splitPayout: SellerSplitPayoutSchema.optional(),
    acceptMandateContract: z.boolean().optional().default(false),
    payoutAddress: OptionalCeloPayoutAddressSchema,
    acceptLey1581: z.literal(true, {
      error:
        "Debes autorizar el tratamiento de datos bajo la Ley 1581 de 2012 para continuar.",
    }),
  })
  .superRefine((data, ctx) => {
    if (data.personType === "juridica" && data.documentType !== "NIT") {
      ctx.addIssue({
        code: "custom",
        path: ["documentType"],
        message:
          "Para persona jurídica debes registrar el NIT con su dígito de verificación DIAN.",
      })
    }

    const docValidation = validateSimpleMerchantDocument(
      data.documentType,
      data.documentNumber,
    )
    if (!docValidation.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["documentNumber"],
        message: docValidation.error,
      })
    }

    if (
      data.splitPayout &&
      !doesSplitHolderMatchKyc(data.legalFullName, data.splitPayout.accountHolderName)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["splitPayout", "accountHolderName"],
        message:
          "El titular de la cuenta debe coincidir exactamente con el nombre legal o razón social registrada.",
      })
    }
  })

export type SellerLegacyKycInput = z.input<typeof SellerLegacyKycSchema>
export type SellerLegacyKycData = z.output<typeof SellerLegacyKycSchema>
export type SellerSubmittedKycData =
  | SellerSimpleKycData
  | (SellerLegacyKycData & { readonly legacyCompatibility: true })

export const SellerInitialProductSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "El nombre del producto debe tener al menos 2 caracteres.")
    .max(120, "El nombre del producto puede tener máximo 120 caracteres."),
  priceCop: z
    .number({ error: "Ingresa un precio válido en COP." })
    .finite("El precio en COP debe ser un número finito.")
    .min(
      MIN_PRODUCT_PRICE_COP,
      "El precio mínimo por producto es de $50 COP (en múltiplos de $50 COP).",
    )
    .max(
      MAX_PRODUCT_PRICE_COP,
      "El precio máximo permitido por producto es de $20.000.000 COP.",
    )
    .transform((val) => roundUpCopToStep(val)),
  stock: z
    .number({ error: "Ingresa la cantidad disponible en inventario." })
    .int("El inventario debe ser un número entero.")
    .min(0, "El inventario no puede ser negativo.")
    .max(100_000, "El inventario máximo permitido es 100.000 unidades."),
  description: z
    .string()
    .trim()
    .max(800, "La descripción del producto no debe superar 800 caracteres.")
    .optional()
    .default(""),
  imageUrl: z
    .string()
    .trim()
    .max(1000, "La URL de la imagen es demasiado larga.")
    .refine((val) => val === "" || isValidWebUrl(val, true), {
      message: "La imagen del producto debe ser una URL válida (http:// o https://).",
    })
    .optional()
    .default(""),
  sku: z
    .string()
    .trim()
    .max(40, "El SKU no debe superar 40 caracteres.")
    .optional()
    .default(""),
  variant: z
    .string()
    .trim()
    .max(60, "La variante no debe superar 60 caracteres.")
    .optional()
    .default(""),
  category: z
    .string()
    .trim()
    .max(60, "La categoría no debe superar 60 caracteres.")
    .optional()
    .default(""),
})

export type SellerInitialProductInput = z.input<typeof SellerInitialProductSchema>
export type SellerInitialProductData = z.output<typeof SellerInitialProductSchema>

export const SellerInitialProductsArraySchema = z
  .array(SellerInitialProductSchema)
  .min(1, "Agrega al menos 1 producto inicial para activar tu comercio.")
  .max(
    3,
    "En el registro inicial puedes cargar hasta 3 productos; luego podrás subir todo tu catálogo.",
  )
  .superRefine((products, ctx) => {
    const seen = new Set<string>()
    for (let index = 0; index < products.length; index++) {
      const product = products[index]
      const identityKey = normalizeProductIdentityKey(product.title, product.variant)
      if (seen.has(identityKey)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "title"],
          message:
            "Ya agregaste un producto con este mismo nombre y variante en tu tienda.",
        })
      } else {
        seen.add(identityKey)
      }
    }
  })

const SellerOnboardingIdempotencyKeySchema = z
  .string()
  .trim()
  .min(8, "La clave de idempotencia debe tener al menos 8 caracteres.")
  .max(128, "La clave de idempotencia no debe superar 128 caracteres.")

/**
 * Canonical KYC decision for the single public onboarding action.
 *
 * `submit` carries a complete simple-KYC payload. `keep-current` deliberately
 * carries no KYC data: the server must prove the store is already verified or
 * under review and must not write a second/alternate KYC process.
 */
export const SellerOnboardingKycDecisionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("submit"),
    data: SellerSimpleKycSchema,
  }),
  z.object({
    mode: z.literal("keep-current"),
  }),
])

/**
 * Canonical catalog decision for the single public onboarding action.
 *
 * - `create` is the only branch that inserts initial products.
 * - `keep-existing` keeps the merchant's current active catalog and never inserts products.
 * - `defer` defers initial catalog creation to the Dashboard; it never requires
 *   existing products and never inserts products.
 */
export const SellerOnboardingListingDecisionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("create"),
    products: SellerInitialProductsArraySchema,
    idempotencyKey: SellerOnboardingIdempotencyKeySchema,
  }),
  z.object({
    mode: z.literal("keep-existing"),
  }),
  z.object({
    mode: z.literal("defer"),
  }),
])

/** Canonical payload accepted by the public seller onboarding action. */
export const SellerCanonicalOnboardingPayloadSchema = z.object({
  /**
   * Optional explicit target store. When present the server must prove it
   * belongs to the authenticated shopkeeper before any write.
   */
  storeId: z.string().trim().min(1, "La tienda seleccionada no es válida.").optional(),
  store: SellerStoreStepSchema,
  kyc: SellerOnboardingKycDecisionSchema,
  listing: SellerOnboardingListingDecisionSchema,
})

/**
 * Backward-compatible legacy payload (`store`, `kyc`, `products`, optional
 * `idempotencyKey`). It is transformed to the canonical decision shape with
 * `legacyCompatibility: true` so old callers keep parsing while canonical
 * `SellerSimpleKycSchema` enforces strict RUT, Split Payout, and Mandate checks.
 */
export const SellerLegacyOnboardingPayloadSchema = z
  .object({
    store: SellerStoreStepSchema,
    kyc: SellerLegacyKycSchema,
    products: SellerInitialProductsArraySchema,
    idempotencyKey: SellerOnboardingIdempotencyKeySchema.optional(),
  })
  .transform((legacy) => ({
    storeId: undefined as string | undefined,
    store: legacy.store,
    kyc: {
      mode: "submit" as const,
      data: {
        ...legacy.kyc,
        legacyCompatibility: true as const,
      },
    },
    listing: {
      mode: "create" as const,
      products: legacy.products,
      idempotencyKey: legacy.idempotencyKey ?? "legacy-onboarding-v1",
    },
  }))

export const SellerOnboardingPayloadSchema = z.union([
  SellerCanonicalOnboardingPayloadSchema,
  SellerLegacyOnboardingPayloadSchema,
])

export type SellerOnboardingKycDecision = z.output<
  typeof SellerOnboardingKycDecisionSchema
>
export type SellerOnboardingListingDecision = z.output<
  typeof SellerOnboardingListingDecisionSchema
>
export type SellerCanonicalOnboardingPayloadData = z.output<
  typeof SellerCanonicalOnboardingPayloadSchema
>
export type SellerLegacyOnboardingPayloadData = z.output<
  typeof SellerLegacyOnboardingPayloadSchema
>
export type SellerOnboardingPayloadInput = z.input<typeof SellerOnboardingPayloadSchema>
export type SellerOnboardingPayloadData = z.output<typeof SellerOnboardingPayloadSchema>

// ============================================================================
// 5. UNIFIED READINESS EVALUATOR (WIZARD + BITZEE COMPANION)
// ============================================================================

export interface SellerOnboardingDraft {
  readonly store?: Partial<{
    readonly storeName: string | null
    readonly internalTaxCode: string | null
    readonly countryCode: string | null
    readonly departmentCode: string | null
    readonly municipalityCode: string | null
    readonly city: string | null
    readonly neighborhood: string | null
    readonly storeAddress: string | null
    readonly prepTimeMinutes: number | null
    readonly logoUrl: string | null
    readonly bannerUrl: string | null
    readonly description: string | null
  }> | null
  readonly kyc?: Partial<{
    readonly personType: string | null
    readonly documentType: string | null
    readonly documentNumber: string | null
    readonly legalFullName: string | null
    readonly contactPhone: string | null
    readonly rutStoragePath: string | null
    readonly splitPayout: Partial<{
      readonly entityCode: string | null
      readonly accountType: string | null
      readonly accountNumber: string | null
      readonly accountHolderName: string | null
    }> | null
    readonly acceptMandateContract: boolean | null
    readonly payoutAddress: string | null
    readonly acceptLey1581: boolean | null
  }> | null
  readonly products?: ReadonlyArray<
    Partial<{
      readonly title: string | null
      readonly priceCop: number | null
      readonly stock: number | null
      readonly description: string | null
      readonly imageUrl: string | null
      readonly sku: string | null
      readonly variant: string | null
      readonly category: string | null
    }>
  > | null
  readonly actionRequiredFields?: readonly string[] | null
}

export interface OnboardingReadinessReport {
  readonly step1Ready: boolean
  readonly step2Ready: boolean
  readonly step3Ready: boolean
  readonly completedSteps: number
  readonly percent: number
  readonly nextHint: string
}

function normalizeDraftStore(
  store: SellerOnboardingDraft["store"],
): Record<string, unknown> {
  if (!store) {
    return {}
  }
  return {
    storeName: store.storeName ?? "",
    internalTaxCode: store.internalTaxCode ?? undefined,
    countryCode:
      typeof store.countryCode === "string" && store.countryCode.trim().length > 0
        ? store.countryCode
        : "CO",
    departmentCode: store.departmentCode ?? "",
    municipalityCode: store.municipalityCode ?? "",
    city: store.city ?? "",
    neighborhood: store.neighborhood ?? "",
    storeAddress: store.storeAddress ?? "",
    prepTimeMinutes: store.prepTimeMinutes ?? undefined,
    logoUrl: store.logoUrl ?? "",
    bannerUrl: store.bannerUrl ?? "",
    description: store.description ?? "",
  }
}

function normalizeDraftKyc(
  kyc: SellerOnboardingDraft["kyc"],
): Record<string, unknown> {
  if (!kyc) {
    return {}
  }
  return {
    personType: kyc.personType ?? "natural",
    documentType: kyc.documentType ?? undefined,
    documentNumber: kyc.documentNumber ?? "",
    legalFullName: kyc.legalFullName ?? "",
    contactPhone: kyc.contactPhone ?? "",
    rutStoragePath: kyc.rutStoragePath ?? "",
    splitPayout: kyc.splitPayout
      ? {
          entityCode: kyc.splitPayout.entityCode ?? "",
          accountType: kyc.splitPayout.accountType ?? undefined,
          accountNumber: kyc.splitPayout.accountNumber ?? "",
          accountHolderName: kyc.splitPayout.accountHolderName ?? "",
        }
      : undefined,
    acceptMandateContract: kyc.acceptMandateContract ?? false,
    payoutAddress: kyc.payoutAddress ?? "",
    acceptLey1581: kyc.acceptLey1581 ?? false,
  }
}

function normalizeDraftProducts(
  products: SellerOnboardingDraft["products"],
): Array<Record<string, unknown>> {
  if (!Array.isArray(products)) {
    return []
  }
  return products.map((product) => ({
    title: product.title ?? "",
    priceCop: product.priceCop ?? undefined,
    stock: product.stock ?? undefined,
    description: product.description ?? "",
    imageUrl: product.imageUrl ?? "",
    sku: product.sku ?? "",
    variant: product.variant ?? "",
    category: product.category ?? "",
  }))
}

export function evaluateOnboardingReadiness(
  draft: SellerOnboardingDraft,
): OnboardingReadinessReport {
  const storeCheck = SellerStoreStepSchema.safeParse(normalizeDraftStore(draft.store))
  const kycCheck = SellerSimpleKycSchema.safeParse(normalizeDraftKyc(draft.kyc))
  const productsCheck = SellerInitialProductsArraySchema.safeParse(
    normalizeDraftProducts(draft.products),
  )

  const step1Ready = storeCheck.success
  const step2Ready = kycCheck.success
  const step3Ready = productsCheck.success

  const completedSteps =
    (step1Ready ? 1 : 0) + (step2Ready ? 1 : 0) + (step3Ready ? 1 : 0)
  const percent = Math.round((completedSteps / 3) * 100)

  let nextHint: string
  if (!step1Ready) {
    nextHint =
      storeCheck.error.issues[0]?.message ??
      "Completa el nombre, rubro y ubicación de tu comercio en Colombia."
  } else if (!step2Ready) {
    nextHint =
      kycCheck.error.issues[0]?.message ??
      "Completa tu verificación KYC, RUT en PDF, cuenta de cobro y contrato de mandato."
  } else if (!step3Ready) {
    nextHint =
      productsCheck.error.issues[0]?.message ??
      "Agrega entre 1 y 3 productos iniciales con precio en COP e inventario."
  } else {
    nextHint =
      "¡Todo listo! Ya puedes enviar tu registro para activar tu comercio en LANARK."
  }

  return {
    step1Ready,
    step2Ready,
    step3Ready,
    completedSteps,
    percent,
    nextHint,
  }
}

// ============================================================================
// 6. PROGRESSIVE LIFECYCLE, RAIL READINESS & AGENTIC RECONCILIATION PLANNER
// ============================================================================

export const STORE_ONBOARDING_STAGES = ["staging", "live"] as const

export type StoreOnboardingStage = (typeof STORE_ONBOARDING_STAGES)[number]

export const STORE_KYC_REVIEW_STATUSES = [
  "pending",
  "pending_review",
  "under_review",
  "verified",
  "action_required",
  "rejected",
] as const

export type StoreKycReviewStatus = (typeof STORE_KYC_REVIEW_STATUSES)[number]

export const SETTLEMENT_RAIL_STATUSES = [
  "inactive",
  "pending_activation",
  "active",
  "action_required",
] as const

export type SettlementRailStatus = (typeof SETTLEMENT_RAIL_STATUSES)[number]

export interface StoreRailReadiness {
  readonly celo: SettlementRailStatus
  readonly fiatSplit: SettlementRailStatus
  readonly grandfathered: boolean
}

export type StoreVisibilityTone = "verified" | "review" | "pending" | "rejected"

export interface StoreVisibilityStatus {
  readonly isPubliclyVisible: boolean
  readonly badgeLabel: string
  readonly tone: StoreVisibilityTone
  readonly description: string
  readonly stage: StoreOnboardingStage
  readonly needsFieldCorrection: boolean
}

export interface StoreVisibilityOptions {
  readonly precheckApproved?: boolean
}

export function resolveStoreVisibilityStatus(
  kycStatus?: string | null,
  options?: StoreVisibilityOptions,
): StoreVisibilityStatus {
  const normalized =
    typeof kycStatus === "string" ? kycStatus.trim().toLowerCase() : ""

  if (normalized === "verified") {
    return {
      isPubliclyVisible: true,
      badgeLabel: "Comercio Verificado",
      tone: "verified",
      description:
        "Tu comercio completó la validación de LANARK y ya es visible en el catálogo público.",
      stage: "live",
      needsFieldCorrection: false,
    }
  }

  if (normalized === "pending_review") {
    if (options?.precheckApproved === true) {
      return {
        isPubliclyVisible: true,
        badgeLabel: "En revisión · Activo",
        tone: "review",
        description:
          "Tu tienda ya es visible en el catálogo mientras verificamos tus documentos para activar cobros y dispersiones.",
        stage: "live",
        needsFieldCorrection: false,
      }
    }
    return {
      isPubliclyVisible: false,
      badgeLabel: "En revisión",
      tone: "review",
      description:
        "Recibimos tu solicitud KYC. Tu tienda aparecerá en el catálogo público en cuanto finalice la prevalidación.",
      stage: "staging",
      needsFieldCorrection: false,
    }
  }

  if (normalized === "under_review") {
    return {
      isPubliclyVisible: false,
      badgeLabel: "En revisión",
      tone: "review",
      description:
        "Recibimos tu solicitud KYC. Tu tienda aparecerá en el catálogo público en cuanto finalice la revisión.",
      stage: "staging",
      needsFieldCorrection: false,
    }
  }

  if (normalized === "action_required") {
    return {
      isPubliclyVisible: false,
      badgeLabel: "Acción requerida",
      tone: "rejected",
      description:
        "Necesitamos que ajustes algunos datos de verificación en el paso 2 para activar tu comercio sin perder tu tienda ni tu catálogo.",
      stage: "staging",
      needsFieldCorrection: true,
    }
  }

  if (normalized === "rejected") {
    return {
      isPubliclyVisible: false,
      badgeLabel: "Requiere corrección",
      tone: "rejected",
      description:
        "Tu validación KYC requiere ajustes antes de habilitar la visibilidad pública de tu comercio.",
      stage: "staging",
      needsFieldCorrection: true,
    }
  }

  return {
    isPubliclyVisible: false,
    badgeLabel: "Pendiente de verificación",
    tone: "pending",
    description:
      "Completa tu validación KYC para activar la visibilidad pública de tu comercio en LANARK.",
    stage: "staging",
    needsFieldCorrection: false,
  }
}

export type AgentOnboardingTaskOwner = "agent" | "shopkeeper"
export type AgentOnboardingTaskPriority = "high" | "medium" | "low"

export interface AgentOnboardingTask {
  readonly code: string
  readonly priority: AgentOnboardingTaskPriority
  readonly owner: AgentOnboardingTaskOwner
  readonly field?: string
  readonly summary: string
}

export interface StoreAgentActionPlanInput {
  readonly kycStatus?: string | null
  readonly onboardingStage?: string | null
  readonly celoRailStatus?: string | null
  readonly fiatSplitStatus?: string | null
  readonly hasEpaycoMerchantId?: boolean
  readonly hasCeloWallet?: boolean
  readonly hasRutDocument?: boolean
  readonly actionRequiredFields?: readonly string[] | null
}

const ACTION_FIELD_SUMMARIES: Readonly<Record<string, string>> = {
  rutStoragePath:
    "Vuelve a subir tu RUT vigente en formato PDF legible para continuar con la verificación.",
  documentNumber:
    "Verifica tu número de documento y dígito de verificación DIAN en el paso 2.",
  documentType:
    "Confirma que el tipo de documento corresponda a tu tipo de persona (NIT para persona jurídica).",
  legalFullName:
    "Ajusta tu nombre legal o razón social para que coincida exactamente con tu RUT.",
  contactPhone:
    "Actualiza tu número celular colombiano de contacto (+57).",
  splitPayout:
    "Revisa los datos de tu cuenta bancaria o billetera digital para dispersiones.",
  "splitPayout.accountHolderName":
    "Corrige el titular de la cuenta para que coincida exactamente con el nombre registrado en el RUT.",
  "splitPayout.accountNumber":
    "Verifica el número de cuenta o celular de tu billetera digital receptora.",
  "splitPayout.entityCode":
    "Confirma la entidad financiera o billetera digital donde recibirás tus pagos.",
  payoutAddress:
    "Verifica el formato 0x (42 caracteres) de tu billetera Celo opcional.",
  acceptMandateContract:
    "Acepta el Contrato de Mandato Comercial para habilitar la dispersión de pagos.",
}

const PRIORITY_WEIGHT: Readonly<Record<AgentOnboardingTaskPriority, number>> = {
  high: 0,
  medium: 1,
  low: 2,
}

export function buildStoreAgentActionPlan(
  input: StoreAgentActionPlanInput,
): readonly AgentOnboardingTask[] {
  const kyc =
    typeof input.kycStatus === "string"
      ? input.kycStatus.trim().toLowerCase()
      : "pending"
  const stage =
    typeof input.onboardingStage === "string"
      ? input.onboardingStage.trim().toLowerCase()
      : kyc === "verified"
        ? "live"
        : "staging"
  const celo =
    typeof input.celoRailStatus === "string"
      ? input.celoRailStatus.trim().toLowerCase()
      : "inactive"
  const fiat =
    typeof input.fiatSplitStatus === "string"
      ? input.fiatSplitStatus.trim().toLowerCase()
      : "inactive"

  const tasks: AgentOnboardingTask[] = []

  if (kyc === "action_required" || kyc === "rejected") {
    const uniqueFields = Array.from(
      new Set(
        (input.actionRequiredFields ?? [])
          .map((field) => field.trim())
          .filter((field) => field.length > 0),
      ),
    )

    if (uniqueFields.length > 0) {
      for (const field of uniqueFields) {
        tasks.push({
          code: "fix_kyc_field",
          priority: "high",
          owner: "shopkeeper",
          field,
          summary:
            ACTION_FIELD_SUMMARIES[field] ??
            `Revisa y corrige el campo "${field}" en el paso 2 para reactivar tu verificación.`,
        })
      }
    } else {
      tasks.push({
        code: "resubmit_kyc",
        priority: "high",
        owner: "shopkeeper",
        field: "kyc",
        summary:
          "Revisa y corrige tus datos de verificación en el paso 2 sin perder tu tienda ni tu catálogo.",
      })
    }
  }

  if (
    !input.hasRutDocument &&
    kyc !== "verified" &&
    !tasks.some((task) => task.field === "rutStoragePath")
  ) {
    tasks.push({
      code: "upload_rut_pdf",
      priority: "high",
      owner: "shopkeeper",
      field: "rutStoragePath",
      summary:
        "Sube tu RUT en formato PDF para habilitar la dispersión de pagos en COP.",
    })
  }

  if (
    (kyc === "pending_review" || kyc === "verified") &&
    Boolean(input.hasRutDocument) &&
    !input.hasEpaycoMerchantId &&
    fiat !== "active"
  ) {
    tasks.push({
      code: "provision_epayco_split_receiver",
      priority: "high",
      owner: "agent",
      field: "epayco_merchant_id",
      summary:
        "Registrar y conciliar el comercio receptor en ePayco Split Payments usando el RUT verificado.",
    })
  } else if (fiat === "pending_activation" && Boolean(input.hasEpaycoMerchantId)) {
    tasks.push({
      code: "verify_epayco_split_activation",
      priority: "medium",
      owner: "agent",
      field: "fiat_split_status",
      summary:
        "Confirmar la activación del receptor en ePayco Split Payments y habilitar cobros PSE.",
    })
  } else if (
    fiat === "action_required" &&
    !tasks.some((task) => task.field?.startsWith("splitPayout"))
  ) {
    tasks.push({
      code: "fix_split_payout_account",
      priority: "high",
      owner: "shopkeeper",
      field: "splitPayout",
      summary:
        "Verifica el número y titular de tu cuenta bancaria o billetera digital para recibir dispersiones.",
    })
  }

  if (
    Boolean(input.hasCeloWallet) &&
    celo !== "active" &&
    (stage === "live" || kyc === "verified" || kyc === "pending_review")
  ) {
    tasks.push({
      code: "activate_celo_rail",
      priority: "medium",
      owner: "agent",
      field: "celo_rail_status",
      summary:
        "Activar el riel de cobro directo en Celo (USDm) para la billetera registrada del comercio.",
    })
  } else if (!input.hasCeloWallet && celo === "inactive") {
    tasks.push({
      code: "optional_connect_celo_wallet",
      priority: "low",
      owner: "shopkeeper",
      field: "payoutAddress",
      summary:
        "Opcional: conecta una billetera Celo 0x para cobrar también en USDm directamente.",
    })
  }

  if (kyc === "pending_review" && stage !== "live") {
    tasks.push({
      code: "review_live_lite_promotion",
      priority: "medium",
      owner: "agent",
      field: "onboarding_stage",
      summary:
        "Completar prevalidación automática del comercio para promover la tienda a catálogo activo.",
    })
  }

  if (kyc === "pending" && tasks.every((task) => task.priority === "low")) {
    tasks.unshift({
      code: "complete_kyc_submission",
      priority: "high",
      owner: "shopkeeper",
      field: "kyc",
      summary:
        "Completa tu verificación KYC, RUT en PDF, cuenta de cobro y contrato de mandato para activar tu comercio.",
    })
  }

  return tasks
    .map((task, index) => ({ task, index }))
    .sort(
      (a, b) =>
        PRIORITY_WEIGHT[a.task.priority] - PRIORITY_WEIGHT[b.task.priority] ||
        a.index - b.index,
    )
    .map((entry) => entry.task)
}
