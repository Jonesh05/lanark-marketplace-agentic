"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Plus,
  Trash2,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { LocationPickerShell } from "@/components/location/location-picker-shell"
import { MunicipalityPicker } from "@/components/location/municipality-picker"
import type { MunicipalitySummary } from "@/lib/location/types"
import { cn } from "@/lib/utils"
import {
  completeSellerOnboardingAction,
  type CompleteSellerOnboardingActionResult,
} from "@/app/actions/seller-onboarding"
import {
  MIN_PRODUCT_PRICE_COP,
  SELLER_RUBRO_OPTIONS,
  SellerCanonicalOnboardingPayloadSchema,
  SellerInitialProductsArraySchema,
  SellerSimpleKycSchema,
  SellerStoreStepSchema,
  doesSplitHolderMatchKyc,
  evaluateOnboardingReadiness,
  findSplitPayoutEntity,
  getStoreCategoriesForRubro,
  isValidOnboardingRutPath,
  normalizeColombianPhone,
  resolveSellerRubro,
  roundUpCopToStep,
  validateSimpleMerchantDocument,
  type SellerInternalTaxCode,
  type SettlementRailStatus,
  type StoreOnboardingStage,
} from "@/domain/value-objects/seller-onboarding"
import {
  BitzeeHint,
  BitzeeResult,
  type BitzeeResultStatus,
} from "./onboarding/bitzee-hint"
import {
  ERROR_CLASS,
  FIELD_CLASS,
  HINT_CLASS,
  LABEL_CLASS,
  SegmentedPills,
  SelectField,
  TextareaField,
  TextField,
  type SegmentedPillOption,
} from "./onboarding/form-fields"
import {
  KycForm,
  KycStatusNote,
  buildSimpleKycPayload,
  createInitialKycValues,
  type KycValues,
} from "./onboarding/kyc-fields"

export interface SellerOnboardingWizardProps {
  /** Existing store to update; omitted for a brand-new onboarding. */
  storeId?: string
  initialPayoutAddress?: string
  initialLegalFullName?: string
  initialContactPhone?: string
  initialPersonType?: string | null
  initialDocumentType?: string | null
  initialSplitEntityCode?: string | null
  initialSplitAccountType?: string | null
  initialRutStoragePath?: string | null
  existingDocumentMasked?: string | null
  existingSplitAccountMasked?: string | null
  initialStore?: {
    storeName: string
    internalTaxCode: string | null
    departmentCode: string
    municipalityCode: string
    city: string
    neighborhood: string
    storeAddress: string
    prepTimeMinutes: number
    logoUrl: string
    bannerUrl: string
    description: string
  } | null
  initialMunicipality?: MunicipalitySummary | null
  initialError?: string | null
  /** Set by the page only when `?onboarding=1` and the flow is incomplete. */
  autoOpen?: boolean
  currentKycStatus?: string | null
  onboardingStage?: StoreOnboardingStage | string | null
  actionRequiredFields?: readonly string[]
  existingProducts?: Array<{
    id: string
    title: string
    priceCents: number
    stock: number
    active: boolean
  }>
}

type OnboardingSuccess = Extract<
  CompleteSellerOnboardingActionResult,
  { ok: true }
>

type WizardStep = 1 | 2 | 3 | 4
type PrepMinutes = 30 | 45 | 180
type SlideDirection = "forward" | "backward"

interface StoreFormValues {
  storeName: string
  internalTaxCode: SellerInternalTaxCode
  municipality: MunicipalitySummary | null
  departmentCode: string
  municipalityCode: string
  city: string
  neighborhood: string
  storeAddress: string
  prepTimeMinutes: PrepMinutes
  logoUrl: string
  bannerUrl: string
  description: string
}

interface ProductDraft {
  id: string
  title: string
  variant: string
  priceCop: string
  stock: string
  description: string
  imageUrl: string
  sku: string
  category: string
}

const STEP_META: Record<
  WizardStep,
  { title: string; shortLabel: string; description: string }
> = {
  1: {
    title: "Datos de tu comercio",
    shortLabel: "Comercio",
    description:
      "Nombre, actividad y ubicación para que tus clientes te encuentren cerca.",
  },
  2: {
    title: "Validación y cobros",
    shortLabel: "Identidad",
    description:
      "Valida tu identidad con tu RUT en PDF y define tu cuenta para recibir pagos en Colombia.",
  },
  3: {
    title: "Tus productos",
    shortLabel: "Catálogo",
    description:
      "Confirma tu catálogo o agrega entre 1 y 3 productos para empezar a vender.",
  },
  4: {
    title: "Resumen de tu registro",
    shortLabel: "Listo",
    description: "Revisa el estado de tu tienda y tus rieles de cobro.",
  },
}

const PREP_TIME_PILL_OPTIONS: readonly SegmentedPillOption<"30" | "45" | "180">[] =
  [
    { value: "30", label: "30 min" },
    { value: "45", label: "45 min" },
    { value: "180", label: "Mismo día" },
  ] as const

const DIALOG_CONTENT_CLASS = cn(
  "flex flex-col gap-0 overflow-hidden bg-background/95 p-0 shadow-none backdrop-blur-xl",
  "fixed inset-0 left-0 top-0 h-[100dvh] max-h-[100dvh] w-full max-w-none translate-x-0 translate-y-0 rounded-[0px] border-0",
  "sm:inset-auto sm:left-[50%] sm:top-[50%] sm:h-[min(90dvh,840px)] sm:max-h-[min(90dvh,840px)] sm:w-[min(740px,calc(100%-2rem))] sm:max-w-[740px] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl sm:border sm:border-border/60 sm:shadow-2xl",
  "data-[state=open]:zoom-in-100 data-[state=closed]:zoom-out-100",
  "motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none",
)

const IDEMPOTENCY_STORAGE_KEY = "lanark-onboarding-idempotency"

const COP_FORMATTER = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
})

function createIdempotencyKey(): string {
  const uuid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  return `seller-onboarding-${uuid}`
}

function readOrCreateIdempotencyKey(): string {
  const fallback = createIdempotencyKey()
  if (typeof window === "undefined") return fallback

  try {
    const existing = window.sessionStorage.getItem(IDEMPOTENCY_STORAGE_KEY)
    if (existing && existing.length >= 8 && existing.length <= 128) {
      return existing
    }
    window.sessionStorage.setItem(IDEMPOTENCY_STORAGE_KEY, fallback)
  } catch (storageErr: unknown) {
    console.warn("[seller-onboarding-wizard] sessionStorage unavailable", {
      reason: storageErr instanceof Error ? storageErr.name : "unknown",
    })
  }
  return fallback
}

function clearIdempotencyKey(): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.removeItem(IDEMPOTENCY_STORAGE_KEY)
  } catch (storageErr: unknown) {
    console.warn("[seller-onboarding-wizard] sessionStorage cleanup skipped", {
      reason: storageErr instanceof Error ? storageErr.name : "unknown",
    })
  }
}

function createProductId(): string {
  return `product-${Math.random().toString(36).slice(2, 10)}`
}

function emptyProduct(): ProductDraft {
  return {
    id: createProductId(),
    title: "",
    variant: "",
    priceCop: "",
    stock: "",
    description: "",
    imageUrl: "",
    sku: "",
    category: "",
  }
}

function parseCopDigits(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return Number.NaN
  return Number(trimmed)
}

function formatPriceHint(raw: string): string {
  const value = parseCopDigits(raw)
  if (!Number.isFinite(value)) {
    return "Múltiplos de $50 COP, sin centavos."
  }
  if (value < MIN_PRODUCT_PRICE_COP) {
    return "El precio mínimo es $50 COP."
  }
  const rounded = roundUpCopToStep(value)
  if (rounded !== value) {
    return `Se ajustará a ${COP_FORMATTER.format(rounded)} COP (múltiplos de $50)`
  }
  return `${COP_FORMATTER.format(value)} COP`
}

function formatCopFromCents(cents: number): string {
  return COP_FORMATTER.format(Number.isFinite(cents) ? cents / 100 : 0)
}

function toPrepMinutes(value: number | null | undefined): PrepMinutes {
  return value === 45 || value === 180 ? value : 30
}

function buildInitialStore(
  initialStore: SellerOnboardingWizardProps["initialStore"],
  initialMunicipality: MunicipalitySummary | null,
): StoreFormValues {
  const rubro = resolveSellerRubro(initialStore?.internalTaxCode)
  return {
    storeName: initialStore?.storeName ?? "",
    internalTaxCode: rubro.code,
    municipality: initialMunicipality,
    departmentCode:
      initialMunicipality?.departmentCode ?? initialStore?.departmentCode ?? "",
    municipalityCode:
      initialMunicipality?.code ?? initialStore?.municipalityCode ?? "",
    city: initialMunicipality?.name ?? initialStore?.city ?? "",
    neighborhood: initialStore?.neighborhood ?? "",
    storeAddress: initialStore?.storeAddress ?? "",
    prepTimeMinutes: toPrepMinutes(initialStore?.prepTimeMinutes),
    logoUrl: initialStore?.logoUrl ?? "",
    bannerUrl: initialStore?.bannerUrl ?? "",
    description: initialStore?.description ?? "",
  }
}

function buildStorePayload(store: StoreFormValues) {
  return {
    storeName: store.storeName,
    internalTaxCode: store.internalTaxCode,
    countryCode: "CO" as const,
    departmentCode: store.departmentCode,
    municipalityCode: store.municipalityCode,
    city: store.city,
    neighborhood: store.neighborhood,
    storeAddress: store.storeAddress,
    prepTimeMinutes: store.prepTimeMinutes,
    logoUrl: store.logoUrl,
    bannerUrl: store.bannerUrl,
    description: store.description,
  }
}

function buildProductPayload(product: ProductDraft) {
  return {
    title: product.title,
    variant: product.variant,
    priceCop: parseCopDigits(product.priceCop),
    stock: parseCopDigits(product.stock),
    description: product.description,
    imageUrl: product.imageUrl,
    sku: product.sku,
    category: product.category,
  }
}

/**
 * Accept both the current nested payload paths (`kyc.data.*`,
 * `listing.products.*`) and the legacy flat paths used by older server
 * responses, so a failed submit always returns to the right visible step.
 */
function canonicalErrorKey(key: string): string {
  if (key === "kyc.data") return "kyc"
  if (key.startsWith("kyc.data.")) return `kyc.${key.slice("kyc.data.".length)}`
  if (key === "listing.products") return "products"
  if (key.startsWith("listing.products.")) {
    return `products.${key.slice("listing.products.".length)}`
  }
  if (key === "listing.idempotencyKey") return "idempotencyKey"
  return key
}

function issueKey(path: ReadonlyArray<PropertyKey>): string {
  if (path.length === 0) return "form"
  return canonicalErrorKey(path.map((part) => String(part)).join("."))
}

function zodIssuesToErrors(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of issues) {
    const key = issueKey(issue.path)
    if (!(key in errors)) errors[key] = issue.message
  }
  return errors
}

function normalizeErrorRecord(
  fieldErrors: Record<string, string>,
): Record<string, string> {
  const normalized: Record<string, string> = {}
  for (const [key, message] of Object.entries(fieldErrors)) {
    const canonical = canonicalErrorKey(key)
    if (!(canonical in normalized)) normalized[canonical] = message
  }
  return normalized
}

function stepForFieldErrors(
  fieldErrors: Record<string, string>,
  fallbackStep?: 1 | 2 | 3,
): 1 | 2 | 3 | null {
  const keys = Object.keys(fieldErrors)
  if (keys.some((key) => key === "store" || key.startsWith("store."))) {
    return 1
  }
  if (keys.some((key) => key === "kyc" || key.startsWith("kyc."))) {
    return 2
  }
  if (fallbackStep === 1 || fallbackStep === 2) {
    return fallbackStep
  }
  return null
}

function validateStore(store: StoreFormValues): Record<string, string> {
  const parsed = SellerStoreStepSchema.safeParse(buildStorePayload(store))
  if (parsed.success) return {}
  return zodIssuesToErrors(
    parsed.error.issues.map((issue) => ({
      path: ["store", ...issue.path],
      message: issue.message,
    })),
  )
}

function validateKyc(kyc: KycValues): Record<string, string> {
  const parsed = SellerSimpleKycSchema.safeParse(buildSimpleKycPayload(kyc))
  if (parsed.success) return {}
  return zodIssuesToErrors(
    parsed.error.issues.map((issue) => ({
      path: ["kyc", ...issue.path],
      message: issue.message,
    })),
  )
}

function validateProducts(products: ProductDraft[]): Record<string, string> {
  const parsed = SellerInitialProductsArraySchema.safeParse(
    products.map(buildProductPayload),
  )
  if (parsed.success) return {}
  const errors: Record<string, string> = {}
  for (const issue of parsed.error.issues) {
    const key =
      issue.path.length > 0
        ? `products.${issue.path.map((part) => String(part)).join(".")}`
        : "products"
    if (!(key in errors)) errors[key] = issue.message
  }
  return errors
}

function isKycCleared(status: string | null | undefined): boolean {
  const normalized = status?.trim().toLowerCase()
  return (
    normalized === "verified" ||
    normalized === "pending_review" ||
    normalized === "under_review"
  )
}

function isActionRequiredStatus(status: string | null | undefined): boolean {
  const normalized = status?.trim().toLowerCase()
  return normalized === "action_required" || normalized === "rejected"
}

function toBitzeeResultStatus(rawStatus: string): BitzeeResultStatus {
  const normalized = rawStatus.trim().toLowerCase()
  if (normalized === "verified") return "verified"
  if (normalized === "pending_review") return "pending_review"
  if (normalized === "under_review") return "under_review"
  if (normalized === "action_required") return "action_required"
  return "pending"
}

function formatRailStatusLabel(
  status: SettlementRailStatus | string | null,
  rail: "fiat" | "celo",
): { label: string; toneClass: string } {
  const normalized = status?.trim().toLowerCase() ?? ""
  if (normalized === "active") {
    return { label: "Activo", toneClass: "text-emerald-300" }
  }
  if (normalized === "pending_activation") {
    return { label: "Activación en curso", toneClass: "text-amber-300" }
  }
  if (normalized === "action_required") {
    return { label: "Requiere ajuste", toneClass: "text-amber-300" }
  }
  return rail === "celo"
    ? { label: "Opcional · sin configurar", toneClass: "text-muted-foreground" }
    : { label: "Pendiente", toneClass: "text-muted-foreground" }
}

function StepHeading({
  title,
  description,
  headingRef,
}: {
  title: string
  description: string
  headingRef: React.RefObject<HTMLHeadingElement | null>
}): React.JSX.Element {
  return (
    <div>
      <h3
        ref={headingRef}
        tabIndex={-1}
        className="rounded-sm font-serif text-2xl leading-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        {title}
      </h3>
      <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
    </div>
  )
}

export function SellerOnboardingWizard({
  storeId,
  initialPayoutAddress = "",
  initialLegalFullName = "",
  initialContactPhone = "",
  initialPersonType = null,
  initialDocumentType = null,
  initialSplitEntityCode = null,
  initialSplitAccountType = null,
  initialRutStoragePath = null,
  existingDocumentMasked = null,
  existingSplitAccountMasked = null,
  initialStore = null,
  initialMunicipality = null,
  initialError = null,
  autoOpen = false,
  currentKycStatus = null,
  onboardingStage = null,
  actionRequiredFields = [],
  existingProducts = [],
}: SellerOnboardingWizardProps): React.JSX.Element {
  const router = useRouter()
  const [store, setStore] = React.useState<StoreFormValues>(() =>
    buildInitialStore(initialStore, initialMunicipality),
  )
  const [kyc, setKyc] = React.useState<KycValues>(() =>
    createInitialKycValues({
      legalFullName: initialLegalFullName,
      contactPhone: initialContactPhone,
      payoutAddress: initialPayoutAddress,
      personType: initialPersonType,
      documentType: initialDocumentType,
      splitEntityCode: initialSplitEntityCode,
      splitAccountType: initialSplitAccountType,
      rutStoragePath: initialRutStoragePath,
    }),
  )
  const [products, setProducts] = React.useState<ProductDraft[]>(() => [
    emptyProduct(),
  ])
  const [locationOpen, setLocationOpen] = React.useState(false)
  const [storeOptionalOpen, setStoreOptionalOpen] = React.useState(false)
  const [expandedProducts, setExpandedProducts] = React.useState<
    Record<string, boolean>
  >({})
  const [errors, setErrors] = React.useState<Record<string, string>>({})
  const [submitError, setSubmitError] = React.useState<string | null>(
    initialError,
  )
  const [submitting, setSubmitting] = React.useState(false)
  const [success, setSuccess] = React.useState<OnboardingSuccess | null>(null)
  const [announcement, setAnnouncement] = React.useState("")
  const [pulseCount, setPulseCount] = React.useState(0)
  const [slideDirection, setSlideDirection] =
    React.useState<SlideDirection>("forward")

  const kycCleared = isKycCleared(currentKycStatus)
  const needsKycCorrection = isActionRequiredStatus(currentKycStatus)
  const hasCatalog = existingProducts.length > 0
  const hasExistingProducts = existingProducts.some((product) => product.active)

  const [step, setStep] = React.useState<WizardStep>(() => {
    if (needsKycCorrection) {
      const prefilledStore = buildInitialStore(initialStore, initialMunicipality)
      if (SellerStoreStepSchema.safeParse(buildStorePayload(prefilledStore)).success) {
        return 2
      }
    }
    return 1
  })
  const [open, setOpen] = React.useState(autoOpen)

  const idempotencyKeyRef = React.useRef<string | null>(null)
  const headingRef = React.useRef<HTMLHeadingElement | null>(null)
  const bodyRef = React.useRef<HTMLDivElement | null>(null)
  const touchStartRef = React.useRef<{ x: number; y: number; ignored: boolean } | null>(
    null,
  )

  const bumpPulse = React.useCallback((milestone: string) => {
    if (milestone.length > 0) {
      setPulseCount((current) => current + 1)
    }
  }, [])

  React.useEffect(() => {
    if (autoOpen) setOpen(true)
  }, [autoOpen])

  React.useEffect(() => {
    if (!open) return
    setAnnouncement(STEP_META[step].title)
    const frame = window.requestAnimationFrame(() => {
      bodyRef.current?.scrollTo({ top: 0 })
      headingRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, step])

  const readiness = React.useMemo(
    () =>
      evaluateOnboardingReadiness({
        store: buildStorePayload(store),
        kyc: buildSimpleKycPayload(kyc),
        products: products.map(buildProductPayload),
        actionRequiredFields,
      }),
    [store, kyc, products, actionRequiredFields],
  )

  const step1Done = readiness.step1Ready
  const step2Done = kycCleared || readiness.step2Ready
  const step3Done = hasExistingProducts || readiness.step3Ready
  const stepProgress = React.useMemo(() => {
    if (step === 4 || success) return 100

    if (step === 1) {
      if (step1Done) return 100
      const filled =
        (store.storeName.trim().length >= 3 ? 1 : 0) +
        (store.internalTaxCode ? 1 : 0) +
        (store.departmentCode && store.municipalityCode && store.city.trim().length >= 2
          ? 1
          : 0) +
        (store.storeAddress.trim().length >= 5 ? 1 : 0) +
        (store.prepTimeMinutes === 30 ||
        store.prepTimeMinutes === 45 ||
        store.prepTimeMinutes === 180
          ? 1
          : 0)
      return Math.min(95, Math.round((filled / 5) * 100))
    }

    if (step === 2) {
      if (step2Done) return 100
      const docOk = validateSimpleMerchantDocument(
        kyc.documentType,
        kyc.documentNumber,
      ).ok
      const nameTokens = kyc.legalFullName
        .trim()
        .split(/\s+/)
        .filter((token) => token.length > 0)
      const nameOk = kyc.legalFullName.trim().length >= 4 && nameTokens.length >= 2
      const rutOk = isValidOnboardingRutPath(kyc.rutStoragePath)
      const phoneOk = normalizeColombianPhone(kyc.contactPhone).ok
      const selectedEntity = findSplitPayoutEntity(kyc.splitEntityCode)
      const isWallet =
        selectedEntity?.isDigitalWallet ?? kyc.splitAccountType === "billetera_digital"
      const accountDigits = kyc.splitAccountNumber.replace(/[\s-]/g, "")
      const accountReady = isWallet
        ? /^3\d{9}$/.test(accountDigits)
        : /^\d{6,20}$/.test(accountDigits)
      const splitOk =
        accountReady &&
        doesSplitHolderMatchKyc(kyc.legalFullName, kyc.splitAccountHolderName)
      const completed =
        (docOk ? 1 : 0) +
        (nameOk ? 1 : 0) +
        (rutOk ? 1 : 0) +
        (phoneOk ? 1 : 0) +
        (splitOk ? 1 : 0) +
        (kyc.acceptMandateContract ? 1 : 0) +
        (kyc.acceptLey1581 ? 1 : 0)
      return Math.min(95, Math.round((completed / 7) * 100))
    }

    if (step3Done) return 100
    const first = products[0]
    if (!first) return 0
    const price = parseCopDigits(first.priceCop)
    const stock = parseCopDigits(first.stock)
    const filled =
      (first.title.trim().length >= 2 ? 1 : 0) +
      (Number.isFinite(price) && price >= MIN_PRODUCT_PRICE_COP ? 1 : 0) +
      (Number.isInteger(stock) && stock >= 0 ? 1 : 0)
    return Math.min(95, Math.round((filled / 3) * 100))
  }, [step, success, step1Done, step2Done, step3Done, store, kyc, products])

  const validDraftProductCount = React.useMemo(() => {
    if (hasExistingProducts) {
      return Math.min(3, Math.max(1, existingProducts.filter((p) => p.active).length))
    }
    return products.filter(
      (p) => p.title.trim().length >= 2 && parseCopDigits(p.priceCop) >= MIN_PRODUCT_PRICE_COP,
    ).length
  }, [hasExistingProducts, existingProducts, products])

  function focusFirstInvalidField(): void {
    window.requestAnimationFrame(() => {
      const invalid = bodyRef.current?.querySelector<HTMLElement>(
        "[aria-invalid=true]",
      )
      invalid?.focus()
    })
  }

  const clearErrorsWithPrefix = React.useCallback((prefix: string) => {
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(next)) {
        if (key.startsWith(prefix)) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [])

  function navigateToStep(target: WizardStep): void {
    setSlideDirection(target >= step ? "forward" : "backward")
    setSubmitError(null)
    setStep(target)
  }

  function updateStore(patch: Partial<StoreFormValues>): void {
    setStore((current) => ({ ...current, ...patch }))
    clearErrorsWithPrefix("store.")
    setSubmitError(null)
  }

  function updateKyc(patch: Partial<KycValues>): void {
    setKyc((current) => ({ ...current, ...patch }))
    clearErrorsWithPrefix("kyc.")
    setSubmitError(null)
  }

  function updateProduct(index: number, patch: Partial<ProductDraft>): void {
    setProducts((current) =>
      current.map((product, productIndex) =>
        productIndex === index ? { ...product, ...patch } : product,
      ),
    )
    clearErrorsWithPrefix(`products.${index}.`)
    clearErrorsWithPrefix("products")
    setSubmitError(null)
  }

  function goToStep(target: 1 | 2 | 3): void {
    navigateToStep(target)
  }

  function handleNext(): void {
    const stepErrors =
      step === 1
        ? validateStore(store)
        : step === 2 && !kycCleared
          ? validateKyc(kyc)
          : {}

    if (Object.keys(stepErrors).length > 0) {
      setErrors((current) => ({ ...current, ...stepErrors }))
      setSubmitError("Revisa los campos marcados para continuar.")
      focusFirstInvalidField()
      return
    }

    setSubmitError(null)
    if (step === 1) navigateToStep(2)
    if (step === 2) navigateToStep(3)
  }

  function handleTouchStart(event: React.TouchEvent<HTMLDivElement>): void {
    if (submitting || success || step === 4 || event.touches.length !== 1) {
      touchStartRef.current = null
      return
    }
    const target = event.target as HTMLElement | null
    const tag = target?.tagName?.toLowerCase() ?? ""
    const ignored =
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      Boolean(target?.closest("[data-no-swipe='true']"))
    const touch = event.touches[0]
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      ignored,
    }
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>): void {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start || start.ignored || submitting || success || step === 4) return
    const touch = event.changedTouches[0]
    if (!touch) return

    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) <= 56 || Math.abs(dx) <= Math.abs(dy) * 1.6) {
      return
    }

    if (dx > 0 && step > 1) {
      goToStep((step - 1) as 1 | 2)
      return
    }
    if (dx < 0 && step < 3) {
      handleNext()
    }
  }

  function clearOnboardingParam(): void {
    if (typeof window === "undefined") return
    const url = new URL(window.location.href)
    if (!url.searchParams.has("onboarding")) return
    url.searchParams.delete("onboarding")
    window.history.replaceState(
      null,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    )
  }

  function handleOpenChange(nextOpen: boolean): void {
    if (!nextOpen && submitting) return
    setOpen(nextOpen)
    if (!nextOpen) {
      clearOnboardingParam()
      if (success) router.refresh()
    }
  }

  function getIdempotencyKey(): string {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = readOrCreateIdempotencyKey()
    }
    return idempotencyKeyRef.current
  }

  function routeToErrorStep(
    nextErrors: Record<string, string>,
    fallbackStep?: 1 | 2 | 3,
  ): void {
    const targetStep = stepForFieldErrors(nextErrors, fallbackStep)
    if (targetStep && targetStep !== step) {
      setSlideDirection(targetStep > step ? "forward" : "backward")
      setStep(targetStep)
      window.requestAnimationFrame(() => {
        focusFirstInvalidField()
      })
      return
    }
    focusFirstInvalidField()
  }

  async function handleActivate(): Promise<void> {
    setSubmitError(null)

    if (!hasExistingProducts) {
      const productErrors = validateProducts(products)
      if (Object.keys(productErrors).length > 0) {
        setErrors((current) => ({ ...current, ...productErrors }))
        setSubmitError("Revisa los campos marcados para enviar tu registro.")
        focusFirstInvalidField()
        return
      }
    }

    const payload = {
      ...(storeId ? { storeId } : {}),
      store: buildStorePayload(store),
      kyc: kycCleared
        ? ({ mode: "keep-current" } as const)
        : ({ mode: "submit", data: buildSimpleKycPayload(kyc) } as const),
      listing: hasExistingProducts
        ? ({ mode: "keep-existing" } as const)
        : ({
            mode: "create",
            products: products.map(buildProductPayload),
            idempotencyKey: getIdempotencyKey(),
          } as const),
    }

    const parsed = SellerCanonicalOnboardingPayloadSchema.safeParse(payload)
    if (!parsed.success) {
      const nextErrors = zodIssuesToErrors(parsed.error.issues)
      setErrors(nextErrors)
      setSubmitError("Revisa los campos marcados para enviar tu registro.")
      routeToErrorStep(nextErrors)
      return
    }

    setSubmitting(true)
    try {
      const result = await completeSellerOnboardingAction(parsed.data)
      if (result.ok) {
        clearIdempotencyKey()
        idempotencyKeyRef.current = null
        setSuccess(result)
        setErrors({})
        setSubmitError(null)
        navigateToStep(4)
        return
      }

      const normalizedErrors = normalizeErrorRecord(result.fieldErrors ?? {})
      setErrors(normalizedErrors)
      setSubmitError(result.error)
      routeToErrorStep(normalizedErrors, result.step)
    } catch (error: unknown) {
      console.error("[seller-onboarding-wizard] activation failed", {
        reason: error instanceof Error ? error.name : "unknown",
      })
      setSubmitError(
        "No pudimos conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.",
      )
    } finally {
      setSubmitting(false)
    }
  }

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (submitting || success) return
    if (step === 1 || step === 2) {
      handleNext()
      return
    }
    if (step === 3) void handleActivate()
  }

  const errorFor = (key: string): string | null => errors[key] ?? null
  const hasStarted = Boolean(
    store.storeName.trim() ||
      store.storeAddress.trim() ||
      kyc.documentNumber.trim() ||
      kyc.rutStoragePath.trim() ||
      hasCatalog ||
      products.some((product) => product.title.trim()),
  )

  const storeRubroCategories = React.useMemo(
    () => getStoreCategoriesForRubro(store.internalTaxCode),
    [store.internalTaxCode],
  )

  function renderStoreStep(): React.JSX.Element {
    const municipalityLabel = store.municipality
      ? store.municipality.departmentName !== store.municipality.name
        ? `${store.municipality.name}, ${store.municipality.departmentName}`
        : store.municipality.name
      : ""
    const optionalHasErrors = Boolean(
      errorFor("store.logoUrl") ||
        errorFor("store.bannerUrl") ||
        errorFor("store.description"),
    )
    const municipalityError = errorFor("store.municipalityCode")
    const municipalityLabelId = "onboarding-municipality-label"
    const municipalityValueId = "onboarding-municipality-value"
    const municipalityHintId = "onboarding-municipality-hint"
    const municipalityErrorId = "onboarding-municipality-error"

    return (
      <>
        <StepHeading
          title={STEP_META[1].title}
          description={STEP_META[1].description}
          headingRef={headingRef}
        />
        <BitzeeHint
          step={1}
          progress={stepProgress}
          pulseKey={pulseCount}
          actionRequired={needsKycCorrection}
        />

        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <TextField
            id="onboarding-store-name"
            label="Nombre del comercio"
            value={store.storeName}
            error={errorFor("store.storeName")}
            onChange={(event) => updateStore({ storeName: event.target.value })}
            maxLength={60}
            placeholder="Ej: Café San Alberto"
            wrapperClassName="sm:col-span-2"
          />
          <SelectField
            id="onboarding-rubro"
            label="Rubro del negocio"
            value={store.internalTaxCode}
            error={errorFor("store.internalTaxCode")}
            onChange={(event) =>
              updateStore({
                internalTaxCode: event.target.value as SellerInternalTaxCode,
              })
            }
            wrapperClassName="sm:col-span-2"
          >
            {SELLER_RUBRO_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </SelectField>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span id={municipalityLabelId} className={LABEL_CLASS}>
              Departamento y municipio
            </span>
            <LocationPickerShell
              open={locationOpen}
              onOpenChange={setLocationOpen}
              title="Ubicación del comercio"
              description="Elige el municipio oficial donde atiende tu comercio."
              trigger={
                <button
                  type="button"
                  aria-invalid={Boolean(municipalityError)}
                  aria-labelledby={`${municipalityLabelId} ${municipalityValueId}`}
                  aria-describedby={
                    municipalityError
                      ? municipalityErrorId
                      : municipalityHintId
                  }
                  className={cn(
                    FIELD_CLASS,
                    "flex items-center justify-between gap-2 text-left",
                    municipalityError && "border-destructive/80",
                  )}
                >
                  <span
                    id={municipalityValueId}
                    className={cn(
                      "min-w-0 truncate",
                      !municipalityLabel && "text-muted-foreground/65",
                    )}
                  >
                    {municipalityLabel || "Selecciona departamento y municipio"}
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 text-muted-foreground"
                  />
                </button>
              }
            >
              <MunicipalityPicker
                selectedCode={store.municipalityCode || null}
                searchPlaceholder="Busca el municipio de tu comercio"
                onSelect={(choice) => {
                  updateStore({
                    municipality: choice,
                    departmentCode: choice.departmentCode,
                    municipalityCode: choice.code,
                    city: choice.name,
                  })
                  bumpPulse(`municipality-${choice.code}`)
                  setLocationOpen(false)
                }}
              />
            </LocationPickerShell>
            {municipalityError ? (
              <p id={municipalityErrorId} className={ERROR_CLASS}>
                {municipalityError}
              </p>
            ) : (
              <p id={municipalityHintId} className={HINT_CLASS}>
                {store.city && !store.municipality
                  ? `Antes registraste "${store.city}". Elige el municipio oficial para que te encuentren cerca.`
                  : "Busca y selecciona el municipio donde atiende tu comercio."}
              </p>
            )}
          </div>

          <TextField
            id="onboarding-address"
            label="Dirección del comercio"
            value={store.storeAddress}
            error={errorFor("store.storeAddress")}
            onChange={(event) =>
              updateStore({ storeAddress: event.target.value })
            }
            autoComplete="street-address"
            maxLength={180}
            placeholder="Calle 10 # 5-20, local 2"
            wrapperClassName="sm:col-span-2"
          />
          <TextField
            id="onboarding-neighborhood"
            label="Barrio o sector"
            value={store.neighborhood}
            error={errorFor("store.neighborhood")}
            onChange={(event) =>
              updateStore({ neighborhood: event.target.value })
            }
            maxLength={80}
            placeholder="Ej: Chapinero"
            wrapperClassName="sm:col-span-2"
          />
          <SegmentedPills<"30" | "45" | "180">
            id="onboarding-prep"
            label="Tiempo estimado de preparación"
            options={PREP_TIME_PILL_OPTIONS}
            value={String(store.prepTimeMinutes) as "30" | "45" | "180"}
            layout="grid-3"
            error={errorFor("store.prepTimeMinutes")}
            onChange={(selected) =>
              updateStore({
                prepTimeMinutes: toPrepMinutes(Number(selected)),
              })
            }
            wrapperClassName="sm:col-span-2"
          />
        </div>

        <details
          className="mt-6 border-t border-border/50 pt-4"
          open={storeOptionalOpen || optionalHasErrors}
          onToggle={(event) => {
            const isOpen = event.currentTarget.open
            setStoreOptionalOpen((current) =>
              current === isOpen ? current : isOpen,
            )
          }}
        >
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
            Logo, portada y descripción (opcional)
          </summary>
          <div className="grid gap-5 pt-3 sm:grid-cols-2">
            <TextField
              id="onboarding-logo"
              label="URL del logo"
              value={store.logoUrl}
              error={errorFor("store.logoUrl")}
              onChange={(event) => updateStore({ logoUrl: event.target.value })}
              inputMode="url"
              placeholder="https://…"
            />
            <TextField
              id="onboarding-banner"
              label="URL de portada"
              value={store.bannerUrl}
              error={errorFor("store.bannerUrl")}
              onChange={(event) =>
                updateStore({ bannerUrl: event.target.value })
              }
              inputMode="url"
              placeholder="https://…"
            />
            <TextareaField
              id="onboarding-description"
              label="Descripción breve"
              value={store.description}
              error={errorFor("store.description")}
              onChange={(event) =>
                updateStore({ description: event.target.value })
              }
              maxLength={400}
              placeholder="Qué vendes, horarios o cobertura."
              wrapperClassName="sm:col-span-2"
            />
          </div>
        </details>
      </>
    )
  }

  function renderKycStep(): React.JSX.Element {
    return (
      <>
        <StepHeading
          title={STEP_META[2].title}
          description={STEP_META[2].description}
          headingRef={headingRef}
        />
        <BitzeeHint
          step={2}
          progress={stepProgress}
          pulseKey={pulseCount}
          actionRequired={needsKycCorrection}
        />

        <div className="mt-6 flex flex-col gap-6">
          <KycStatusNote
            status={currentKycStatus}
            actionRequiredFields={actionRequiredFields}
          />
          {!kycCleared && (
            <KycForm
              value={kyc}
              onChange={updateKyc}
              errors={errors}
              errorPrefix="kyc."
              idPrefix="onboarding-kyc"
              storeId={storeId}
              actionRequiredFields={actionRequiredFields}
              existingDocumentMasked={existingDocumentMasked}
              existingSplitAccountMasked={existingSplitAccountMasked}
              onMilestonePulse={bumpPulse}
            />
          )}
        </div>
      </>
    )
  }

  function renderExistingProducts(): React.JSX.Element {
    return (
      <div className="mt-6">
        <p className="text-sm leading-relaxed text-muted-foreground">
          {hasExistingProducts
            ? "Estos productos ya hacen parte de tu catálogo. Puedes continuar sin volver a cargarlos."
            : "Estos productos están guardados, pero ninguno está visible. Agrega al menos un producto nuevo para continuar."}
        </p>
        <ul className="mt-4 divide-y divide-border/50 rounded-xl border border-border/50 bg-card/40 px-4">
          {existingProducts.map((product) => (
            <li
              key={product.id}
              className="flex items-start justify-between gap-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {product.title}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  {product.active ? "Visible en tu tienda" : "Oculto en tu tienda"}{" "}
                  · {product.stock} en inventario
                </p>
              </div>
              <p className="shrink-0 text-sm tabular-nums text-foreground">
                {formatCopFromCents(product.priceCents)}
              </p>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  function renderProductFields(): React.JSX.Element {
    return (
      <div className="mt-6 flex flex-col gap-8">
        {products.map((product, index) => {
          const optionalError = [
            "description",
            "imageUrl",
            "sku",
            "category",
          ].some((field) => errors[`products.${index}.${field}`])
          const productLabel =
            index === 0 ? "Producto inicial" : `Producto ${index + 1}`

          return (
            <section
              key={product.id}
              aria-label={productLabel}
              className={cn(index > 0 && "border-t border-border/50 pt-6")}
            >
              <div className="mb-4 flex items-center justify-between gap-3">
                <h4 className="text-sm font-medium text-foreground">
                  {productLabel}
                </h4>
                {products.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setProducts((current) =>
                        current.filter(
                          (_, productIndex) => productIndex !== index,
                        ),
                      )
                    }
                    aria-label={`Eliminar ${product.title.trim() || "producto"}`}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <TextField
                  id={`product-${product.id}-title`}
                  label="Nombre del producto"
                  value={product.title}
                  error={errorFor(`products.${index}.title`)}
                  onChange={(event) =>
                    updateProduct(index, { title: event.target.value })
                  }
                  maxLength={120}
                  placeholder="Ej: Café molido de origen"
                />
                <TextField
                  id={`product-${product.id}-variant`}
                  label="Variante (opcional)"
                  value={product.variant}
                  error={errorFor(`products.${index}.variant`)}
                  onChange={(event) =>
                    updateProduct(index, { variant: event.target.value })
                  }
                  maxLength={60}
                  placeholder="Ej: 500 g, Talla M, 1 L"
                  hint="Ayuda a diferenciar presentaciones del mismo producto."
                />
                <TextField
                  id={`product-${product.id}-price`}
                  label="Precio (COP)"
                  value={product.priceCop}
                  error={errorFor(`products.${index}.priceCop`)}
                  onChange={(event) =>
                    updateProduct(index, {
                      priceCop: event.target.value.replace(/\D/g, ""),
                    })
                  }
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="12000"
                  hint={formatPriceHint(product.priceCop)}
                />
                <TextField
                  id={`product-${product.id}-stock`}
                  label="Inventario disponible"
                  value={product.stock}
                  error={errorFor(`products.${index}.stock`)}
                  onChange={(event) =>
                    updateProduct(index, {
                      stock: event.target.value.replace(/[^\d]/g, ""),
                    })
                  }
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="10"
                />
              </div>

              {storeRubroCategories.length > 0 && (
                <div className="mt-5 flex flex-col gap-2">
                  <span className={LABEL_CLASS}>
                    Categoría en tu tienda (opcional)
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {storeRubroCategories.map((categoryLabel) => {
                      const selected = product.category === categoryLabel
                      return (
                        <button
                          key={categoryLabel}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            updateProduct(index, {
                              category: selected ? "" : categoryLabel,
                            })
                            if (!selected) {
                              bumpPulse(`cat-${index}-${categoryLabel}`)
                            }
                          }}
                          className={cn(
                            "inline-flex min-h-11 items-center rounded-full border px-3.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:border-accent/80",
                            selected
                              ? "border-accent/70 bg-accent/15 text-foreground"
                              : "border-border/60 bg-card/45 text-muted-foreground hover:border-border hover:text-foreground",
                          )}
                        >
                          {categoryLabel}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <details
                className="mt-4"
                open={Boolean(expandedProducts[product.id]) || optionalError}
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open
                  setExpandedProducts((current) =>
                    current[product.id] === isOpen
                      ? current
                      : { ...current, [product.id]: isOpen },
                  )
                }}
              >
                <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                  Descripción, imagen y SKU (opcional)
                </summary>
                <div className="grid gap-5 pb-1 pt-3 sm:grid-cols-2">
                  <TextareaField
                    id={`product-${product.id}-description`}
                    label="Descripción"
                    value={product.description}
                    error={errorFor(`products.${index}.description`)}
                    onChange={(event) =>
                      updateProduct(index, {
                        description: event.target.value,
                      })
                    }
                    maxLength={800}
                    placeholder="Presentación, peso, marca o detalles útiles."
                    wrapperClassName="sm:col-span-2"
                  />
                  <TextField
                    id={`product-${product.id}-image`}
                    label="URL de imagen"
                    value={product.imageUrl}
                    error={errorFor(`products.${index}.imageUrl`)}
                    onChange={(event) =>
                      updateProduct(index, { imageUrl: event.target.value })
                    }
                    inputMode="url"
                    placeholder="https://…"
                  />
                  <TextField
                    id={`product-${product.id}-sku`}
                    label="SKU"
                    value={product.sku}
                    error={errorFor(`products.${index}.sku`)}
                    onChange={(event) =>
                      updateProduct(index, { sku: event.target.value })
                    }
                    maxLength={40}
                    placeholder="Opcional"
                  />
                  <TextField
                    id={`product-${product.id}-category`}
                    label="Categoría personalizada"
                    value={product.category}
                    error={errorFor(`products.${index}.category`)}
                    onChange={(event) =>
                      updateProduct(index, { category: event.target.value })
                    }
                    maxLength={60}
                    placeholder="O escribe otra categoría para tu tienda"
                    wrapperClassName="sm:col-span-2"
                  />
                </div>
              </details>
            </section>
          )
        })}

        {products.length < 3 ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setProducts((current) =>
                current.length < 3 ? [...current, emptyProduct()] : current,
              )
              bumpPulse(`add-product-${products.length + 1}`)
            }}
            className="min-h-11 self-start rounded-xl border border-border/60 bg-card/45 px-4 text-foreground hover:border-accent/60 hover:bg-card/80"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Agregar otro producto
          </Button>
        ) : (
          <p className={HINT_CLASS}>
            Puedes cargar el resto de tu catálogo desde el panel del comercio.
          </p>
        )}
      </div>
    )
  }

  function renderProductsStep(): React.JSX.Element {
    return (
      <>
        <StepHeading
          title={STEP_META[3].title}
          description={STEP_META[3].description}
          headingRef={headingRef}
        />
        <BitzeeHint
          step={3}
          hasCatalog={hasCatalog}
          progress={stepProgress}
          pulseKey={pulseCount}
          productCount={validDraftProductCount}
        />
        {hasCatalog && renderExistingProducts()}
        {!hasExistingProducts && renderProductFields()}
      </>
    )
  }

  function renderSuccess(result: OnboardingSuccess): React.JSX.Element {
    const resultStatus = toBitzeeResultStatus(result.kycStatus)
    const resultStage = result.onboardingStage
    const isLive = resultStage === "live" || resultStatus === "verified"

    const fiatRail = formatRailStatusLabel(result.fiatSplitStatus, "fiat")
    const celoRail = formatRailStatusLabel(result.celoRailStatus, "celo")
    const actionPlan = result.agentActionPlan

    const title =
      resultStatus === "verified"
        ? "Tu comercio ya está en vivo"
        : isLive
          ? "Tu tienda ya es visible en LANARK"
          : resultStatus === "pending_review" || resultStatus === "under_review"
            ? "Recibimos tu solicitud"
            : resultStatus === "action_required"
              ? "Falta un ajuste para publicar"
              : "Guardamos tu registro"

    const description =
      resultStatus === "verified"
        ? "Tu identidad quedó verificada y tu tienda ya opera en el catálogo público."
        : isLive
          ? "Tu catálogo ya aparece en el marketplace mientras terminamos de activar la dispersión Split en Colombia."
          : resultStatus === "pending_review" || resultStatus === "under_review"
            ? "Tu tienda está en preparación (staging) mientras validamos tu RUT y cuenta receptora."
            : "Tu comercio quedó guardado en preparación. Desde el panel puedes seguir el avance."

    const statusLabel =
      resultStatus === "verified"
        ? "Verificada"
        : resultStatus === "pending_review"
          ? "En revisión · prevalidada"
          : resultStatus === "under_review"
            ? "En revisión"
            : resultStatus === "action_required"
              ? "Acción requerida"
              : "Pendiente"

    return (
      <div>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <BitzeeResult status={resultStatus} isLive={isLive} />
          <div>
            <h3
              ref={headingRef}
              tabIndex={-1}
              className="rounded-sm font-serif text-2xl leading-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {title}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {description}
            </p>
          </div>
        </div>

        <dl className="mt-6 divide-y divide-border/50 rounded-xl border border-border/50 bg-card/45 px-4 text-sm">
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Comercio</dt>
            <dd className="text-right font-medium text-foreground">
              {result.storeName}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Catálogo</dt>
            <dd
              className={cn(
                "text-right font-medium",
                isLive ? "text-emerald-300" : "text-amber-300",
              )}
            >
              {isLive
                ? `En vivo · ${result.productCount} ${result.productCount === 1 ? "producto" : "productos"}`
                : `En preparación (staging) · ${result.productCount} ${result.productCount === 1 ? "producto" : "productos"}`}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Validación KYC</dt>
            <dd className="text-right font-medium text-foreground">
              {statusLabel}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Riel Fiat Split (COP)</dt>
            <dd className={cn("text-right font-medium", fiatRail.toneClass)}>
              {fiatRail.label}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Riel Celo USDm</dt>
            <dd className={cn("text-right font-medium", celoRail.toneClass)}>
              {celoRail.label}
            </dd>
          </div>
        </dl>

        {result.warning && (
          <p
            role="status"
            className="mt-5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-3 text-sm leading-relaxed text-amber-200"
          >
            {result.warning}
          </p>
        )}

        {actionPlan.length > 0 && (
          <section
            aria-label="Próximos pasos"
            className="mt-6 rounded-xl border border-border/50 bg-card/35 p-4"
          >
            <h4 className="text-sm font-medium text-foreground">
              Próximos pasos
            </h4>
            <ul className="mt-3 flex flex-col gap-2.5">
              {actionPlan.map((task, index) => {
                const isAgentTask = task.owner === "agent"
                const isOptionalShopkeeper =
                  !isAgentTask && task.priority === "low"
                return (
                  <li
                    key={`${task.code}-${task.field ?? index}`}
                    className="flex flex-col gap-1.5 rounded-lg border border-border/40 bg-background/45 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                  >
                    <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
                      {task.summary}
                    </p>
                    <span
                      className={cn(
                        "inline-flex w-fit shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                        isAgentTask
                          ? "border-accent/40 bg-accent/10 text-accent"
                          : isOptionalShopkeeper
                            ? "border-border/60 bg-secondary/60 text-muted-foreground"
                            : "border-amber-400/45 bg-amber-500/10 text-amber-200",
                      )}
                    >
                      {isAgentTask
                        ? "Automático · LANARK"
                        : isOptionalShopkeeper
                          ? "Opcional · Tú"
                          : "Tu acción"}
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button
            type="button"
            onClick={() => router.push("/dashboard?onboarded=1")}
            className="min-h-11 w-full rounded-xl bg-accent text-accent-foreground hover:bg-accent/90 sm:w-auto"
          >
            Ir al panel
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          {isLive && (
            <Button
              asChild
              variant="outline"
              className="min-h-11 w-full rounded-xl border-border/60 bg-card/45 sm:w-auto"
            >
              <Link href={`/store/${result.storeSlug}`}>Ver mi tienda</Link>
            </Button>
          )}
        </div>
      </div>
    )
  }

  function renderStep(): React.JSX.Element {
    if (step === 1) return renderStoreStep()
    if (step === 2) return renderKycStep()
    if (step === 3) return renderProductsStep()
    return success ? (
      renderSuccess(success)
    ) : (
      <StepHeading
        title={STEP_META[4].title}
        description={STEP_META[4].description}
        headingRef={headingRef}
      />
    )
  }

  const normalizedStage = onboardingStage?.trim().toLowerCase() ?? null
  const slideClass =
    slideDirection === "forward"
      ? "onboarding-slide-forward"
      : "onboarding-slide-backward"

  const stepItems: ReadonlyArray<{
    id: 1 | 2 | 3
    label: string
    done: boolean
  }> = [
    { id: 1, label: STEP_META[1].shortLabel, done: step1Done },
    { id: 2, label: STEP_META[2].shortLabel, done: step2Done },
    { id: 3, label: STEP_META[3].shortLabel, done: step3Done },
  ]

  return (
    <>
      <section
        aria-label="Registro de comercio"
        className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card/45 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6"
      >
        <div className="min-w-0">
          <h2 className="font-serif text-2xl leading-tight text-foreground">
            {needsKycCorrection
              ? `Ajusta la validación de ${store.storeName.trim() || "tu comercio"}`
              : store.storeName.trim()
                ? `Activa ${store.storeName.trim()}`
                : "Activa tu comercio"}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {needsKycCorrection
              ? "Corrige los campos señalados en el paso 2 para activar tus cobros sin perder tu tienda ni tu catálogo."
              : normalizedStage === "staging" && kycCleared
                ? "Tu registro ya fue recibido y está en revisión. Puedes revisar tu avance o completar tu catálogo."
                : "Configura tu comercio, valida tu RUT y cuenta de cobro en Colombia, y publica tus primeros productos."}
          </p>
        </div>
        <Button
          type="button"
          onClick={() => setOpen(true)}
          className="min-h-11 w-full shrink-0 rounded-xl bg-accent text-accent-foreground hover:bg-accent/90 sm:w-auto"
        >
          {success
            ? "Ver resultado"
            : needsKycCorrection
              ? "Corregir validación"
              : hasStarted
                ? "Continuar registro"
                : "Comenzar registro"}
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </section>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          showCloseButton={false}
          className={DIALOG_CONTENT_CLASS}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault()
          }}
          onPointerDownOutside={(event) => {
            if (submitting) event.preventDefault()
          }}
        >
          <header className="shrink-0 border-b border-border/50 bg-background/85 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur-md sm:px-6 sm:pt-4">
            <div className="flex min-h-12 items-center justify-between gap-4">
              <div className="min-w-0">
                <DialogTitle className="font-serif text-xl font-normal leading-tight text-foreground">
                  Registro de comercio
                </DialogTitle>
                <DialogDescription className="sr-only">
                  Completa los datos del comercio, la validación y tus productos.
                </DialogDescription>
              </div>
              <button
                type="button"
                onClick={() => handleOpenChange(false)}
                disabled={submitting}
                aria-label="Cerrar registro"
                className="-mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {step < 4 && !success ? (
              <div className="mt-2 flex flex-col gap-2.5">
                <div className="h-1 w-full overflow-hidden rounded-full bg-secondary/70">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{
                      width: `${Math.max(12, Math.round((step / 3) * 100))}%`,
                    }}
                  />
                </div>
                <nav
                  aria-label="Pasos del registro"
                  className="flex items-center gap-2"
                >
                  {stepItems.map((item) => {
                    const isCurrent = step === item.id
                    const canJump =
                      !submitting &&
                      (item.id < step ||
                        (item.id === 2 && step1Done) ||
                        (item.id === 3 && step1Done && step2Done))
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!canJump || isCurrent}
                        onClick={() => {
                          if (canJump && !isCurrent) {
                            goToStep(item.id)
                          }
                        }}
                        className={cn(
                          "inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                          isCurrent
                            ? "bg-accent/15 text-foreground"
                            : item.done
                              ? "text-emerald-300 hover:bg-secondary/60"
                              : "text-muted-foreground",
                          !canJump && !isCurrent && "cursor-default opacity-60",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-4 w-4 items-center justify-center rounded-full text-[11px]",
                            isCurrent
                              ? "bg-accent text-accent-foreground"
                              : item.done
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-secondary text-muted-foreground",
                          )}
                        >
                          {item.done && !isCurrent ? (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            item.id
                          )}
                        </span>
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </nav>
              </div>
            ) : null}

            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announcement}
            </p>
          </header>

          <form
            onSubmit={handleFormSubmit}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div
              ref={bodyRef}
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
              className={cn(
                "min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-6 sm:px-6",
                success
                  ? "pb-[max(1.5rem,env(safe-area-inset-bottom))]"
                  : "pb-8",
              )}
            >
              {submitError && !success && (
                <div
                  role="alert"
                  className="mb-5 flex items-start gap-2.5 rounded-xl border border-destructive/50 bg-destructive/10 px-3.5 py-3 text-sm leading-relaxed text-destructive"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{submitError}</span>
                </div>
              )}
              <div key={step} className={slideClass}>
                {renderStep()}
              </div>
            </div>

            {!success && step < 4 && (
              <footer className="shrink-0 border-t border-border/50 bg-background/85 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-md sm:px-6">
                <div className="flex items-center justify-between gap-3">
                  {step > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => goToStep((step - 1) as 1 | 2)}
                      disabled={submitting}
                      className="min-h-11 shrink-0 rounded-xl px-3.5 text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                    >
                      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                      Atrás
                    </Button>
                  ) : null}

                  {step < 3 ? (
                    <Button
                      type="submit"
                      disabled={submitting}
                      className="min-h-11 w-full rounded-xl bg-accent text-accent-foreground hover:bg-accent/90 sm:ml-auto sm:w-auto sm:min-w-40"
                    >
                      Continuar
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      disabled={submitting}
                      className="min-h-11 w-full rounded-xl bg-accent text-accent-foreground hover:bg-accent/90 sm:ml-auto sm:w-auto sm:min-w-44"
                    >
                      {submitting ? "Enviando…" : "Activar mi comercio"}
                    </Button>
                  )}
                </div>
              </footer>
            )}
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
