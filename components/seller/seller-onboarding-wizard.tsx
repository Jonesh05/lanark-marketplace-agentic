"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertCircle, Check, ChevronDown, X } from "lucide-react"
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
  SELLER_RUBRO_OPTIONS,
  SellerCanonicalOnboardingPayloadSchema,
  SellerSimpleKycSchema,
  SellerStoreStepSchema,
  doesSplitHolderMatchKyc,
  evaluateOnboardingReadiness,
  findSplitPayoutEntity,
  isValidOnboardingRutPath,
  normalizeColombianPhone,
  resolveSellerRubro,
  validateSimpleMerchantDocument,
  type SellerInternalTaxCode,
  type StoreOnboardingStage,
} from "@/domain/value-objects/seller-onboarding"
import type { ActivationStageStatus } from "@/domain/value-objects/merchant-activation-agent"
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

type WizardStep = 1 | 2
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

const STEP_META: Record<
  WizardStep,
  { title: string; shortLabel: string; description: string }
> = {
  1: {
    title: "Tu negocio",
    shortLabel: "Tu negocio",
    description:
      "Cuéntanos cómo se llama tu comercio, a qué se dedica y dónde atiendes.",
  },
  2: {
    title: "Identidad y pagos",
    shortLabel: "Identidad y pagos",
    description:
      "Confirma quién eres con tu RUT en PDF y elige dónde recibes el dinero de tus ventas.",
  },
}

const PREP_TIME_PILL_OPTIONS: readonly SegmentedPillOption<"30" | "45" | "180">[] =
  [
    { value: "30", label: "30 min" },
    { value: "45", label: "45 min" },
    { value: "180", label: "Mismo día" },
  ] as const

const DIALOG_CONTENT_CLASS = cn(
  "flex flex-col gap-0 overflow-hidden bg-background p-0 shadow-none",
  "fixed inset-0 left-0 top-0 h-[100dvh] max-h-[100dvh] w-full max-w-none translate-x-0 translate-y-0 rounded-[0px] border-0",
  "sm:inset-auto sm:left-[50%] sm:top-[50%] sm:h-[min(86dvh,760px)] sm:max-h-[min(86dvh,760px)] sm:w-[min(540px,calc(100%-2rem))] sm:max-w-[540px] sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl sm:border sm:border-white/[0.10] sm:bg-background sm:shadow-2xl",
  "data-[state=open]:zoom-in-100 data-[state=closed]:zoom-out-100",
  "motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none",
)

const IDEMPOTENCY_STORAGE_KEY = "lanark-onboarding-idempotency"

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

function buildStorePayload(store: StoreFormValues): {
  storeName: string
  internalTaxCode: SellerInternalTaxCode
  countryCode: "CO"
  departmentCode: string
  municipalityCode: string
  city: string
  neighborhood: string
  storeAddress: string
  prepTimeMinutes: PrepMinutes
  logoUrl: string
  bannerUrl: string
  description: string
} {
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

/**
 * Accept both the current nested payload paths (`kyc.data.*`) and legacy flat
 * paths so a failed submit always routes back to the right visible step.
 */
function canonicalErrorKey(key: string): string {
  if (key === "kyc.data") return "kyc"
  if (key.startsWith("kyc.data.")) return `kyc.${key.slice("kyc.data.".length)}`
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
): WizardStep | null {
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

function activationStageStatusLabel(status: ActivationStageStatus): string {
  switch (status) {
    case "verified":
      return "Validado"
    case "agent_queued":
      return "Agente activo"
    case "action_required":
      return "Acción requerida"
    case "pending":
      return "Pendiente"
  }
}

function activationStageStatusClass(status: ActivationStageStatus): string {
  switch (status) {
    case "verified":
      return "text-foreground"
    case "agent_queued":
      return "text-accent"
    case "action_required":
      return "text-destructive"
    case "pending":
      return "text-muted-foreground"
  }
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
        className="rounded-sm font-serif text-2xl leading-tight text-foreground focus-visible:outline-none"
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
  const [locationOpen, setLocationOpen] = React.useState(false)
  const [storeOptionalOpen, setStoreOptionalOpen] = React.useState(false)
  const [errors, setErrors] = React.useState<Record<string, string>>({})
  const [submitError, setSubmitError] = React.useState<string | null>(
    initialError,
  )
  const [submitting, setSubmitting] = React.useState(false)
  const [validatingAll, startValidateTransition] = React.useTransition()
  const [success, setSuccess] = React.useState<OnboardingSuccess | null>(null)
  const [announcement, setAnnouncement] = React.useState("")
  const [bitzeePulseKey, setBitzeePulseKey] = React.useState(0)
  const [slideDirection, setSlideDirection] =
    React.useState<SlideDirection>("forward")

  const kycCleared = isKycCleared(currentKycStatus)
  const needsKycCorrection = isActionRequiredStatus(currentKycStatus)
  const hasExistingProducts = existingProducts.some((product) => product.active)

  const [step, setStep] = React.useState<WizardStep>(() => {
    if (needsKycCorrection) {
      const prefilledStore = buildInitialStore(initialStore, initialMunicipality)
      if (
        SellerStoreStepSchema.safeParse(buildStorePayload(prefilledStore)).success
      ) {
        return 2
      }
    }
    return 1
  })
  const [open, setOpen] = React.useState(autoOpen)

  const headingRef = React.useRef<HTMLHeadingElement | null>(null)
  const bodyRef = React.useRef<HTMLDivElement | null>(null)
  const touchStartRef = React.useRef<{
    x: number
    y: number
    ignored: boolean
  } | null>(null)

  const bumpPulse = React.useCallback((milestone: string) => {
    if (milestone.length > 0) {
      setBitzeePulseKey((current) => current + 1)
    }
  }, [])

  React.useEffect(() => {
    if (autoOpen) setOpen(true)
  }, [autoOpen])

  React.useEffect(() => {
    if (!open) return
    readOrCreateIdempotencyKey()
  }, [open])

  React.useEffect(() => {
    if (!open) return
    setAnnouncement(
      success ? "Registro completado" : STEP_META[step].title,
    )
    const frame = window.requestAnimationFrame(() => {
      bodyRef.current?.scrollTo({ top: 0 })
      headingRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open, step, success])

  const readiness = React.useMemo(
    () =>
      evaluateOnboardingReadiness({
        store: buildStorePayload(store),
        kyc: buildSimpleKycPayload(kyc),
        actionRequiredFields,
      }),
    [store, kyc, actionRequiredFields],
  )

  const step1Done = readiness.step1Ready
  const step2Done = kycCleared || readiness.step2Ready

  const stepProgress = React.useMemo(() => {
    if (success) return 100

    if (step === 1) {
      if (step1Done) return 100
      const filled =
        (store.storeName.trim().length >= 3 ? 1 : 0) +
        (store.internalTaxCode ? 1 : 0) +
        (store.departmentCode &&
        store.municipalityCode &&
        store.city.trim().length >= 2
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

    if (step2Done) return 100
    const docOk = validateSimpleMerchantDocument(
      kyc.documentType,
      kyc.documentNumber,
    ).ok
    const nameTokens = kyc.legalFullName
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0)
    const nameOk =
      kyc.legalFullName.trim().length >= 4 && nameTokens.length >= 2
    const rutOk = isValidOnboardingRutPath(kyc.rutStoragePath)
    const phoneOk = normalizeColombianPhone(kyc.contactPhone).ok
    const selectedEntity = findSplitPayoutEntity(kyc.splitEntityCode)
    const isWallet =
      selectedEntity?.isDigitalWallet ??
      kyc.splitAccountType === "billetera_digital"
    const accountDigits = kyc.splitAccountNumber.replace(/[\s-]/g, "")
    const accountReady = isWallet
      ? /^3\d{9}$/.test(accountDigits)
      : /^\d{6,20}$/.test(accountDigits)
    const payoutOk =
      accountReady &&
      doesSplitHolderMatchKyc(kyc.legalFullName, kyc.splitAccountHolderName)
    const completed =
      (docOk ? 1 : 0) +
      (nameOk ? 1 : 0) +
      (rutOk ? 1 : 0) +
      (phoneOk ? 1 : 0) +
      (payoutOk ? 1 : 0) +
      (kyc.acceptMandateContract ? 1 : 0) +
      (kyc.acceptLey1581 ? 1 : 0)
    return Math.min(95, Math.round((completed / 7) * 100))
  }, [step, success, step1Done, step2Done, store, kyc])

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

  function handleNext(): void {
    const stepErrors = validateStore(store)
    if (Object.keys(stepErrors).length > 0) {
      setErrors((current) => ({ ...current, ...stepErrors }))
      setSubmitError("Revisa los campos marcados para continuar.")
      focusFirstInvalidField()
      return
    }

    setSubmitError(null)
    navigateToStep(2)
  }

  function handleTouchStart(event: React.TouchEvent<HTMLDivElement>): void {
    if (submitting || success || event.touches.length !== 1) {
      touchStartRef.current = null
      return
    }
    const target = event.target as HTMLElement | null
    const interactive = target?.closest(
      "input, textarea, select, button, a, label, summary, [data-no-swipe='true']",
    )
    const touch = event.touches[0]
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      ignored: Boolean(interactive),
    }
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>): void {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start || start.ignored || submitting || success) return
    const touch = event.changedTouches[0]
    if (!touch) return

    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) <= 56 || Math.abs(dx) <= Math.abs(dy) * 1.6) {
      return
    }

    if (dx > 0 && step === 2) {
      navigateToStep(1)
      return
    }
    if (dx < 0 && step === 1) {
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

  async function handleFinish(): Promise<void> {
    setSubmitError(null)

    if (!kycCleared) {
      const kycErrors = validateKyc(kyc)
      if (Object.keys(kycErrors).length > 0) {
        setErrors((current) => ({ ...current, ...kycErrors }))
        setSubmitError("Revisa los campos marcados para finalizar.")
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
        : ({ mode: "defer" } as const),
    }

    const parsed = SellerCanonicalOnboardingPayloadSchema.safeParse(payload)
    if (!parsed.success) {
      const nextErrors = zodIssuesToErrors(parsed.error.issues)
      setErrors(nextErrors)
      setSubmitError("Revisa los campos marcados para finalizar.")
      routeToErrorStep(nextErrors)
      return
    }

    setSubmitting(true)
    try {
      const result = await completeSellerOnboardingAction(parsed.data)
      if (result.ok) {
        clearIdempotencyKey()
        setSuccess(result)
        setErrors({})
        setSubmitError(null)
        return
      }

      const normalizedErrors = normalizeErrorRecord(result.fieldErrors ?? {})
      setErrors(normalizedErrors)
      setSubmitError(result.error)
      routeToErrorStep(normalizedErrors, result.step)
    } catch (error: unknown) {
      console.error("[seller-onboarding-wizard] registration failed", {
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
    if (step === 1) {
      handleNext()
      return
    }
    void handleFinish()
  }

  function handleValidateAll(): void {
    startValidateTransition(() => {
      setAnnouncement("Validando estado de activación")
      router.refresh()
    })
  }

  const errorFor = (key: string): string | null => errors[key] ?? null
  const hasStarted = Boolean(
    store.storeName.trim() ||
      store.storeAddress.trim() ||
      kyc.documentNumber.trim() ||
      kyc.rutStoragePath.trim() ||
      existingProducts.length > 0,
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

        <div className="mt-6 flex flex-col gap-5">
          <TextField
            id="onboarding-store-name"
            label="Nombre del comercio"
            value={store.storeName}
            error={errorFor("store.storeName")}
            onChange={(event) => updateStore({ storeName: event.target.value })}
            maxLength={60}
            placeholder="Ej: Café San Alberto"
          />

          <SelectField
            id="onboarding-rubro"
            label="Actividad de tu negocio"
            value={store.internalTaxCode}
            error={errorFor("store.internalTaxCode")}
            onChange={(event) =>
              updateStore({
                internalTaxCode: event.target.value as SellerInternalTaxCode,
              })
            }
          >
            {SELLER_RUBRO_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </SelectField>

          <div className="flex flex-col gap-1.5">
            <span id={municipalityLabelId} className={LABEL_CLASS}>
              Departamento y municipio
            </span>
            <LocationPickerShell
              open={locationOpen}
              onOpenChange={setLocationOpen}
              title="Ubicación del comercio"
              description="Elige el municipio donde atiende tu comercio."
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
                    municipalityError && "border-destructive/60",
                  )}
                >
                  <span
                    id={municipalityValueId}
                    className={cn(
                      "min-w-0 truncate",
                      !municipalityLabel && "text-muted-foreground/60",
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
                  : "Busca y selecciona el municipio donde atiende tu negocio."}
              </p>
            )}
          </div>

          <TextField
            id="onboarding-address"
            label="Dirección física"
            value={store.storeAddress}
            error={errorFor("store.storeAddress")}
            onChange={(event) =>
              updateStore({ storeAddress: event.target.value })
            }
            autoComplete="street-address"
            maxLength={180}
            placeholder="Calle 10 # 5-20, local 2"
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
          />
        </div>

        <details
          className="mt-6 border-t border-white/[0.08] pt-4"
          open={storeOptionalOpen || optionalHasErrors}
          onToggle={(event) => {
            const isOpen = event.currentTarget.open
            setStoreOptionalOpen((current) =>
              current === isOpen ? current : isOpen,
            )
          }}
        >
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
            <span>Descripción, logo y portada</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>Opcional</span>
              <ChevronDown
                className={cn(
                  "h-4 w-4 transition-transform duration-200",
                  (storeOptionalOpen || optionalHasErrors) && "rotate-180",
                )}
                aria-hidden="true"
              />
            </span>
          </summary>
          <div className="flex flex-col gap-5 pt-4">
            <TextareaField
              id="onboarding-description"
              label="Descripción breve"
              value={store.description}
              error={errorFor("store.description")}
              onChange={(event) =>
                updateStore({ description: event.target.value })
              }
              maxLength={400}
              placeholder="Qué vendes, horarios o zona de entrega."
            />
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
          </div>
        </details>

        <BitzeeHint
          step={1}
          hasCatalog={hasExistingProducts}
          progress={stepProgress}
          pulseKey={bitzeePulseKey}
          actionRequired={false}
        />
      </>
    )
  }

  function renderIdentityStep(): React.JSX.Element {
    return (
      <>
        <StepHeading
          title={STEP_META[2].title}
          description={STEP_META[2].description}
          headingRef={headingRef}
        />

        <div className="mt-6 flex flex-col gap-6">
          <KycStatusNote
            status={currentKycStatus}
            actionRequiredFields={actionRequiredFields}
          />
          {!kycCleared ? (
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
          ) : null}
        </div>

        <BitzeeHint
          step={2}
          hasCatalog={hasExistingProducts}
          progress={stepProgress}
          pulseKey={bitzeePulseKey}
          actionRequired={step === 2 && needsKycCorrection}
        />
      </>
    )
  }

  function renderSuccess(result: OnboardingSuccess): React.JSX.Element {
    const resultStatus = toBitzeeResultStatus(result.kycStatus)
    const isLive =
      result.onboardingStage === "live" || resultStatus === "verified"

    const title = isLive
      ? "Tu comercio ya está listo"
      : "Recibimos tu registro"

    const description =
      resultStatus === "verified"
        ? "Tu identidad quedó verificada y tu tienda ya está disponible en LANARK."
        : isLive
          ? "Tu tienda ya está activa. Puedes agregar tus productos desde tu panel cuando quieras."
          : "Estamos revisando tu RUT y tu cuenta para pagos. Te avisaremos muy pronto."

    const paymentsLabel =
      result.fiatSplitStatus === "active" ? "Activos" : "En activación"

    const catalogLabel =
      result.productCount > 0
        ? `${result.productCount} ${result.productCount === 1 ? "publicado" : "publicados"}`
        : "Agrégalo desde tu panel"

    const pendingShopkeeperTasks = result.agentActionPlan.filter(
      (task) => task.owner !== "agent" && task.priority !== "low",
    )
    const pipeline = result.activationPipeline
    const verifiedStageCount = pipeline.stages.filter(
      (stage) => stage.status === "verified",
    ).length

    return (
      <div className="flex flex-col items-center py-4 text-center">
        <BitzeeResult status={resultStatus} isLive={isLive} />

        <h3
          ref={headingRef}
          tabIndex={-1}
          className="mt-6 rounded-sm font-serif text-3xl leading-tight text-foreground focus-visible:outline-none"
        >
          {title}
        </h3>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
          {description}
        </p>

        <dl className="mt-8 w-full divide-y divide-white/[0.08] border-y border-white/[0.08] text-left text-sm">
          <div className="flex items-center justify-between gap-4 py-3.5">
            <dt className="text-muted-foreground">Comercio</dt>
            <dd className="text-right font-medium text-foreground">
              {result.storeName}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3.5">
            <dt className="text-muted-foreground">Pagos en Colombia</dt>
            <dd className="text-right font-medium text-foreground">
              {paymentsLabel}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3.5">
            <dt className="text-muted-foreground">Catálogo</dt>
            <dd className="text-right font-medium text-foreground">
              {catalogLabel}
            </dd>
          </div>
          {result.celoRailStatus === "active" ? (
            <div className="flex items-center justify-between gap-4 py-3.5">
              <dt className="text-muted-foreground">Pagos en Celo</dt>
              <dd className="text-right font-medium text-foreground">
                Activos
              </dd>
            </div>
          ) : null}
        </dl>

        <section
          aria-label="Validación de activación"
          className="mt-6 w-full text-left"
        >
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <p className="text-xs font-medium tracking-wider text-muted-foreground">
              Pipeline de activación
            </p>
            <span className="tabular-nums text-xs text-muted-foreground">
              {verifiedStageCount}/{pipeline.stages.length} validados
            </span>
          </div>
          <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08]">
            {pipeline.stages.map((stage) => (
              <li
                key={stage.id}
                className="flex items-start justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {stage.label}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    {stage.detail}
                  </p>
                </div>
                <span
                  className={cn(
                    "shrink-0 tabular-nums text-xs font-medium",
                    activationStageStatusClass(stage.status),
                  )}
                >
                  {activationStageStatusLabel(stage.status)}
                </span>
              </li>
            ))}
          </ul>
        </section>

        {pipeline.agentActions.length > 0 ? (
          <section
            aria-label="Orquestación del agente"
            className="mt-5 w-full text-left"
          >
            <p className="mb-2.5 text-xs font-medium tracking-wider text-muted-foreground">
              Orquestación del agente
            </p>
            <ul className="divide-y divide-white/[0.08] rounded-xl border border-white/[0.08]">
              {pipeline.agentActions.map((action) => (
                <li
                  key={action.id}
                  className="flex items-start justify-between gap-4 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      {action.title}
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      {action.detail}
                    </p>
                  </div>
                  <span className="shrink-0 tabular-nums text-xs font-medium text-muted-foreground">
                    {action.owner === "agent" ? "Agente LANARK" : "Comercio"}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {result.warning ? (
          <p
            role="status"
            className="mt-5 w-full text-left text-xs leading-relaxed text-muted-foreground"
          >
            {result.warning}
          </p>
        ) : null}

        {pendingShopkeeperTasks.length > 0 ? (
          <div className="mt-5 w-full text-left">
            <p className="text-xs font-medium text-foreground">
              Pendiente por tu parte
            </p>
            <ul className="mt-2 flex flex-col gap-1.5 text-xs leading-relaxed text-muted-foreground">
              {pendingShopkeeperTasks.map((task, index) => (
                <li key={`${task.code}-${task.field ?? index}`}>
                  {task.summary}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-8 flex w-full flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:justify-center">
          {!pipeline.allValidated ? (
            <Button
              type="button"
              onClick={handleValidateAll}
              disabled={validatingAll}
              className="min-h-11 w-full rounded-xl bg-foreground px-5 text-sm font-medium text-background transition-transform hover:bg-foreground/90 active:scale-[0.98] sm:w-auto"
            >
              {validatingAll ? "Validando…" : "Valida todo"}
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={() => router.push("/dashboard?onboarded=1")}
            className="min-h-11 w-full rounded-xl bg-accent px-6 text-sm font-medium text-accent-foreground transition-transform hover:bg-accent/90 active:scale-[0.98] sm:w-auto"
          >
            Ir a mi panel
          </Button>
          {isLive ? (
            <Button
              asChild
              variant="ghost"
              className="min-h-11 w-full rounded-xl border border-white/[0.10] bg-white/[0.025] px-5 text-sm font-medium text-foreground hover:bg-white/[0.06] sm:w-auto"
            >
              <Link href={`/store/${result.storeSlug}`}>Ver mi tienda</Link>
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  const normalizedStage = onboardingStage?.trim().toLowerCase() ?? null
  const slideClass =
    slideDirection === "forward"
      ? "onboarding-slide-forward"
      : "onboarding-slide-backward"

  const stepItems: ReadonlyArray<{
    id: WizardStep
    label: string
    done: boolean
  }> = [
    { id: 1, label: STEP_META[1].shortLabel, done: step1Done },
    { id: 2, label: STEP_META[2].shortLabel, done: step2Done },
  ]

  return (
    <>
      <section
        aria-label="Registro de comercio"
        className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0">
          <h2 className="font-serif text-2xl leading-tight text-foreground">
            {needsKycCorrection
              ? `Actualiza los datos de ${store.storeName.trim() || "tu comercio"}`
              : store.storeName.trim()
                ? `Activa ${store.storeName.trim()}`
                : "Registra tu comercio"}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {needsKycCorrection
              ? "Corrige el dato marcado para terminar de activar tus pagos."
              : normalizedStage === "staging" && kycCleared
                ? "Ya recibimos tu información y está en revisión. Puedes consultar el estado de tu registro."
                : "Configura tu negocio, sube tu RUT y elige la cuenta donde recibirás tus ventas en Colombia."}
          </p>
        </div>
        <Button
          type="button"
          onClick={() => setOpen(true)}
          className="min-h-11 w-full shrink-0 rounded-xl bg-accent px-5 text-sm font-medium text-accent-foreground transition-transform hover:bg-accent/90 active:scale-[0.98] sm:w-auto"
        >
          {success
            ? "Ver resultado"
            : needsKycCorrection
              ? "Corregir datos"
              : hasStarted
                ? "Continuar registro"
                : "Comenzar registro"}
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
          <header className="shrink-0 border-b border-white/[0.08] bg-background/90 backdrop-blur-md">
            {!success ? (
              <div className="h-[2px] w-full bg-white/[0.06]">
                <div
                  className="h-full bg-accent transition-all duration-300"
                  style={{ width: step === 1 ? "50%" : "100%" }}
                />
              </div>
            ) : null}

            <div className="px-5 pb-3.5 pt-[max(0.875rem,env(safe-area-inset-top))] sm:px-6 sm:pt-4">
              <div className="flex min-h-11 items-center justify-between gap-4">
                <div className="min-w-0">
                  <DialogTitle className="font-serif text-xl font-normal leading-tight text-foreground">
                    Registro de comercio
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    Completa los datos de tu negocio, tu identidad y la cuenta
                    para recibir tus pagos.
                  </DialogDescription>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  disabled={submitting}
                  aria-label="Cerrar registro"
                  className="-mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 disabled:pointer-events-none disabled:opacity-40"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              {!success ? (
                <nav
                  aria-label="Pasos del registro"
                  className="mt-2 flex items-center gap-5"
                >
                  {stepItems.map((item) => {
                    const isCurrent = step === item.id
                    const canJump =
                      !submitting &&
                      (item.id < step || (item.id === 2 && step1Done))
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!canJump || isCurrent}
                        onClick={() => {
                          if (canJump && !isCurrent) {
                            navigateToStep(item.id)
                          }
                        }}
                        className={cn(
                          "inline-flex min-h-9 items-center gap-2 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40",
                          isCurrent
                            ? "text-foreground"
                            : canJump
                              ? "text-muted-foreground hover:text-foreground"
                              : "cursor-default text-muted-foreground/60",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-4 w-4 items-center justify-center rounded-full text-[11px] font-medium transition-colors",
                            item.done && !isCurrent
                              ? "bg-accent text-accent-foreground"
                              : isCurrent
                                ? "bg-foreground text-background"
                                : "bg-white/[0.08] text-muted-foreground",
                          )}
                        >
                          {item.done && !isCurrent ? (
                            <Check className="h-2.5 w-2.5 stroke-[3]" aria-hidden="true" />
                          ) : (
                            item.id
                          )}
                        </span>
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </nav>
              ) : null}
            </div>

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
                "min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-5 py-6 sm:px-6",
                success
                  ? "pb-[max(1.5rem,env(safe-area-inset-bottom))]"
                  : "pb-8",
              )}
            >
              {submitError && !success ? (
                <div
                  role="alert"
                  className="mb-5 flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-white/[0.025] px-3.5 py-3 text-sm leading-relaxed text-destructive"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{submitError}</span>
                </div>
              ) : null}

              {success ? (
                <div key="complete" className="onboarding-slide-forward">
                  {renderSuccess(success)}
                </div>
              ) : (
                <div key={step} className={slideClass}>
                  {step === 1 ? renderStoreStep() : renderIdentityStep()}
                </div>
              )}
            </div>

            {!success ? (
              <footer className="shrink-0 border-t border-white/[0.08] bg-background/90 px-5 pb-[max(0.875rem,env(safe-area-inset-bottom))] pt-3.5 backdrop-blur-md sm:px-6">
                <div className="flex items-center justify-between gap-3">
                  {step === 2 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => navigateToStep(1)}
                      disabled={submitting}
                      className="min-h-11 shrink-0 rounded-xl px-4 text-sm font-medium text-muted-foreground hover:bg-white/[0.05] hover:text-foreground"
                    >
                      Atrás
                    </Button>
                  ) : null}

                  <Button
                    type="submit"
                    disabled={submitting}
                    className="min-h-11 w-full rounded-xl bg-accent px-6 text-sm font-medium text-accent-foreground transition-transform hover:bg-accent/90 active:scale-[0.98] sm:ml-auto sm:w-auto sm:min-w-40"
                  >
                    {step === 1
                      ? "Continuar"
                      : submitting
                        ? "Guardando…"
                        : "Finalizar registro"}
                  </Button>
                </div>
              </footer>
            ) : null}
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
