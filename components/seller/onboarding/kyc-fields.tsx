"use client"

import * as React from "react"
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileText,
  Loader2,
  ShieldCheck,
  Upload,
  Wallet,
} from "lucide-react"
import {
  SIMPLE_KYC_DOCUMENT_TYPES,
  SPLIT_PAYOUT_ENTITIES,
  computeDianVerificationDigit,
  doesSplitHolderMatchKyc,
  findSplitPayoutEntity,
  isValidOnboardingRutPath,
  validateSimpleMerchantDocument,
  type SellerSimpleKycInput,
  type SimpleKycDocumentType,
  type SimpleKycPersonType,
  type SplitAccountType,
  type SplitPayoutEntityCode,
} from "@/domain/value-objects/seller-onboarding"
import { cn } from "@/lib/utils"
import {
  ATTENTION_CLASS,
  ERROR_CLASS,
  HINT_CLASS,
  LABEL_CLASS,
  SegmentedPills,
  SelectField,
  TextField,
  ToggleConsent,
  type SegmentedPillOption,
} from "./form-fields"

const MAX_RUT_PDF_BYTES = 5 * 1024 * 1024

export interface KycValues {
  personType: SimpleKycPersonType
  documentType: SimpleKycDocumentType
  documentNumber: string
  legalFullName: string
  contactPhone: string
  rutStoragePath: string
  rutFileName: string
  splitEntityCode: SplitPayoutEntityCode
  splitAccountType: SplitAccountType
  splitAccountNumber: string
  splitAccountHolderName: string
  splitHolderManualOverride: boolean
  payoutAddress: string
  acceptMandateContract: boolean
  acceptLey1581: boolean
}

export interface InitialKycOptions {
  legalFullName?: string
  contactPhone?: string
  payoutAddress?: string
  personType?: string | null
  documentType?: string | null
  splitEntityCode?: string | null
  splitAccountType?: string | null
  rutStoragePath?: string | null
}

export function createInitialKycValues(
  options: InitialKycOptions = {},
): KycValues {
  const personType: SimpleKycPersonType =
    options.personType?.trim().toLowerCase() === "juridica"
      ? "juridica"
      : "natural"
  const normalizedInitialDocType = options.documentType?.trim().toUpperCase()
  const validInitialDocType = SIMPLE_KYC_DOCUMENT_TYPES.find(
    (candidate) => candidate === normalizedInitialDocType,
  )
  const documentType: SimpleKycDocumentType =
    personType === "juridica" ? "NIT" : (validInitialDocType ?? "CC")

  const resolvedEntity = findSplitPayoutEntity(options.splitEntityCode)
  const splitEntityCode: SplitPayoutEntityCode = resolvedEntity
    ? (resolvedEntity.code as SplitPayoutEntityCode)
    : "1507"
  const isWallet = resolvedEntity ? resolvedEntity.isDigitalWallet : true
  const rawAccountType = options.splitAccountType?.trim().toLowerCase()
  const splitAccountType: SplitAccountType = isWallet
    ? "billetera_digital"
    : rawAccountType === "corriente"
      ? "corriente"
      : "ahorros"

  const initialRutPath =
    typeof options.rutStoragePath === "string" &&
    isValidOnboardingRutPath(options.rutStoragePath)
      ? options.rutStoragePath.trim()
      : ""

  const legalFullName = options.legalFullName ?? ""

  return {
    personType,
    documentType,
    documentNumber: "",
    legalFullName,
    contactPhone: options.contactPhone ?? "",
    rutStoragePath: initialRutPath,
    rutFileName: initialRutPath ? "RUT cargado (PDF)" : "",
    splitEntityCode,
    splitAccountType,
    splitAccountNumber: "",
    splitAccountHolderName: legalFullName,
    splitHolderManualOverride: false,
    payoutAddress: options.payoutAddress ?? "",
    acceptMandateContract: false,
    acceptLey1581: false,
  }
}

export function buildSimpleKycPayload(kyc: KycValues): SellerSimpleKycInput {
  return {
    personType: kyc.personType,
    documentType: kyc.documentType,
    documentNumber: kyc.documentNumber,
    legalFullName: kyc.legalFullName,
    contactPhone: kyc.contactPhone,
    rutStoragePath: kyc.rutStoragePath,
    splitPayout: {
      entityCode: kyc.splitEntityCode,
      accountType: kyc.splitAccountType,
      accountNumber: kyc.splitAccountNumber,
      accountHolderName: kyc.splitAccountHolderName,
    },
    acceptMandateContract: kyc.acceptMandateContract as true,
    payoutAddress: kyc.payoutAddress,
    acceptLey1581: kyc.acceptLey1581 as true,
  }
}

const PERSON_TYPE_OPTIONS: readonly SegmentedPillOption<SimpleKycPersonType>[] =
  [
    { value: "natural", label: "Persona natural" },
    { value: "juridica", label: "Persona jurídica" },
  ] as const

const TOP_SPLIT_ENTITIES: readonly {
  readonly code: SplitPayoutEntityCode
  readonly label: string
}[] = [
  { code: "1507", label: "Nequi" },
  { code: "1551", label: "Daviplata" },
  { code: "1051", label: "Davivienda" },
  { code: "1007", label: "Bancolombia" },
] as const

const TOP_SPLIT_ENTITY_CODES: ReadonlySet<string> = new Set(
  TOP_SPLIT_ENTITIES.map((entry) => entry.code),
)

const FIRST_OTHER_SPLIT_ENTITY_CODE: SplitPayoutEntityCode =
  SPLIT_PAYOUT_ENTITIES.find((entity) => !TOP_SPLIT_ENTITY_CODES.has(entity.code))
    ?.code ?? "1001"

const BANK_ACCOUNT_TYPE_OPTIONS: readonly SegmentedPillOption<
  "ahorros" | "corriente"
>[] = [
  { value: "ahorros", label: "Ahorros" },
  { value: "corriente", label: "Corriente" },
] as const

export interface KycFieldGroupProps {
  value: KycValues
  onChange: (patch: Partial<KycValues>) => void
  errors?: Record<string, string>
  /** `kyc.` for the full onboarding payload. */
  errorPrefix?: string
  idPrefix?: string
  storeId?: string
  actionRequiredFields?: readonly string[]
  existingDocumentMasked?: string | null
  existingSplitAccountMasked?: string | null
  onMilestonePulse?: (milestone: string) => void
}

function useKycError(
  errors: Record<string, string> | undefined,
  errorPrefix: string,
): (...keys: readonly string[]) => string | null {
  return React.useCallback(
    (...keys: readonly string[]): string | null => {
      if (!errors) return null
      for (const key of keys) {
        const prefixed = errors[`${errorPrefix}${key}`]
        if (prefixed) return prefixed
        const direct = errors[key]
        if (direct) return direct
      }
      return null
    },
    [errors, errorPrefix],
  )
}

function isFieldFlagged(
  actionRequiredFields: readonly string[] | undefined,
  candidates: readonly string[],
): boolean {
  if (!actionRequiredFields || actionRequiredFields.length === 0) return false
  const normalizedSet = new Set(
    actionRequiredFields.map((entry) => entry.trim().toLowerCase()),
  )
  return candidates.some((candidate) =>
    normalizedSet.has(candidate.trim().toLowerCase()),
  )
}

interface LiveDianDvState {
  readonly expectedDv: string | null
  readonly enteredDv: string | null
  readonly isValid: boolean
  readonly mismatch: boolean
  readonly canAppendNitDv: boolean
  readonly baseDigits: string
}

function evaluateLiveDianDv(
  documentType: SimpleKycDocumentType,
  rawDocument: string,
): LiveDianDvState {
  if (documentType !== "NIT" && documentType !== "CC") {
    return {
      expectedDv: null,
      enteredDv: null,
      isValid: false,
      mismatch: false,
      canAppendNitDv: false,
      baseDigits: "",
    }
  }

  const trimmed = rawDocument.trim()
  if (trimmed.length === 0) {
    return {
      expectedDv: null,
      enteredDv: null,
      isValid: false,
      mismatch: false,
      canAppendNitDv: false,
      baseDigits: "",
    }
  }

  const parts = trimmed.split("-")
  if (parts.length > 2) {
    return {
      expectedDv: null,
      enteredDv: null,
      isValid: false,
      mismatch: false,
      canAppendNitDv: false,
      baseDigits: "",
    }
  }

  const baseDigits = parts[0].replace(/[.\s]/g, "")
  const expectedDv = computeDianVerificationDigit(baseDigits)
  const enteredDv = parts.length === 2 ? parts[1].replace(/\s/g, "") : null

  if (!expectedDv) {
    return {
      expectedDv: null,
      enteredDv,
      isValid: false,
      mismatch: false,
      canAppendNitDv: false,
      baseDigits,
    }
  }

  const validation = validateSimpleMerchantDocument(documentType, trimmed)
  const mismatch =
    enteredDv !== null && enteredDv.length > 0 && enteredDv !== expectedDv
  const canAppendNitDv =
    documentType === "NIT" &&
    enteredDv === null &&
    baseDigits.length >= 6 &&
    baseDigits.length <= 15

  return {
    expectedDv,
    enteredDv,
    isValid: validation.ok,
    mismatch,
    canAppendNitDv,
    baseDigits,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readStringKey(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return null
}

export function KycIdentityFields({
  value,
  onChange,
  errors,
  errorPrefix = "kyc.",
  idPrefix = "kyc",
  storeId,
  actionRequiredFields,
  existingDocumentMasked,
  onMilestonePulse,
}: KycFieldGroupProps): React.JSX.Element {
  const errorFor = useKycError(errors, errorPrefix)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const lastValidDocRef = React.useRef<string>("")
  const [rutUploading, setRutUploading] = React.useState(false)
  const [rutUploadError, setRutUploadError] = React.useState<string | null>(
    null,
  )

  const personId = `${idPrefix}-person-type`
  const typeId = `${idPrefix}-document-type`
  const numberId = `${idPrefix}-document-number`
  const legalId = `${idPrefix}-legal-name`
  const rutId = `${idPrefix}-rut-upload`

  const dianState = React.useMemo(
    () => evaluateLiveDianDv(value.documentType, value.documentNumber),
    [value.documentType, value.documentNumber],
  )

  React.useEffect(() => {
    const trimmed = value.documentNumber.trim()
    if (!trimmed) return
    const check = validateSimpleMerchantDocument(value.documentType, trimmed)
    const token = `${value.documentType}:${check.ok ? check.normalized : ""}`
    if (check.ok && lastValidDocRef.current !== token) {
      lastValidDocRef.current = token
      onMilestonePulse?.(`doc-ok-${token}`)
    }
  }, [value.documentType, value.documentNumber, onMilestonePulse])

  const docTypeOptions: readonly SegmentedPillOption<SimpleKycDocumentType>[] =
    React.useMemo(
      () =>
        SIMPLE_KYC_DOCUMENT_TYPES.map((type) => ({
          value: type,
          label: type,
          disabled: value.personType === "juridica" && type !== "NIT",
        })),
      [value.personType],
    )

  const docFlagged = isFieldFlagged(actionRequiredFields, [
    "documentNumber",
    "documentType",
    "kyc",
  ])
  const legalFlagged = isFieldFlagged(actionRequiredFields, [
    "legalFullName",
    "kyc",
  ])
  const rutFlagged = isFieldFlagged(actionRequiredFields, [
    "rutStoragePath",
    "rut",
  ])

  const documentPlaceholder =
    value.documentType === "NIT"
      ? "Ej: 900123456-8"
      : value.documentType === "CC"
        ? "Ej: 1020304050"
        : value.documentType === "CE"
          ? "Ej: 4567890"
          : "Ej: PPT1234567"

  const documentError =
    errorFor("documentNumber") ??
    (dianState.mismatch && dianState.expectedDv
      ? `El dígito de verificación no coincide con la DIAN (esperado: ${dianState.expectedDv}).`
      : null)

  async function handleRutFileSelected(
    event: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return

    setRutUploadError(null)

    const isPdf =
      file.type === "application/pdf" ||
      file.name.trim().toLowerCase().endsWith(".pdf")
    if (!isPdf) {
      setRutUploadError("Adjunta tu RUT en formato PDF (.pdf).")
      return
    }

    if (file.size <= 0) {
      setRutUploadError("El archivo PDF está vacío. Selecciona un RUT válido.")
      return
    }

    if (file.size > MAX_RUT_PDF_BYTES) {
      setRutUploadError("El archivo supera el límite de 5 MB.")
      return
    }

    setRutUploading(true)
    try {
      const formData = new FormData()
      formData.append("docKind", "rut")
      formData.append("draft", "true")
      if (storeId) {
        formData.append("storeId", storeId)
      }
      formData.append("file", file)

      const response = await fetch("/api/merchant/kyc/documents", {
        method: "POST",
        body: formData,
      })

      let body: unknown = null
      try {
        body = await response.json()
      } catch (parseErr: unknown) {
        console.warn("[kyc-fields] RUT upload response parse failed", {
          reason: parseErr instanceof Error ? parseErr.name : "unknown",
        })
      }

      if (!response.ok || !isRecord(body) || body.ok !== true) {
        const serverError = isRecord(body)
          ? readStringKey(body, ["error", "message"])
          : null
        setRutUploadError(
          serverError ??
            "No pudimos subir tu RUT en este momento. Intenta de nuevo.",
        )
        return
      }

      const returnedPath = readStringKey(body, [
        "storagePath",
        "rutStoragePath",
        "objectPath",
        "path",
      ])
      if (!returnedPath || !isValidOnboardingRutPath(returnedPath)) {
        setRutUploadError(
          "El servidor no devolvió una referencia válida del RUT. Intenta subirlo otra vez.",
        )
        return
      }

      onChange({
        rutStoragePath: returnedPath,
        rutFileName: file.name,
      })
      onMilestonePulse?.(`rut-uploaded-${returnedPath}`)
    } catch (uploadErr: unknown) {
      console.warn("[kyc-fields] RUT upload network error", {
        reason: uploadErr instanceof Error ? uploadErr.name : "unknown",
      })
      setRutUploadError(
        "Error de conexión al subir el RUT. Revisa tu red e intenta de nuevo.",
      )
    } finally {
      setRutUploading(false)
    }
  }

  const rutError = rutUploadError ?? errorFor("rutStoragePath")
  const hasUploadedRut = isValidOnboardingRutPath(value.rutStoragePath)
  const trimmedDocumentMasked = existingDocumentMasked?.trim() || null
  const showDocumentMaskedHint =
    Boolean(trimmedDocumentMasked) && value.documentNumber.trim().length === 0

  const dvBadge = dianState.expectedDv ? (
    dianState.mismatch ? (
      <span className="inline-flex items-center gap-1 rounded-full border border-destructive/60 bg-destructive/10 px-2.5 py-0.5 text-xs font-medium text-destructive">
        DV esperado: {dianState.expectedDv}
      </span>
    ) : dianState.canAppendNitDv ? (
      <button
        type="button"
        onClick={() =>
          onChange({
            documentNumber: `${dianState.baseDigits}-${dianState.expectedDv}`,
          })
        }
        className="inline-flex min-h-10 items-center gap-1 rounded-full border border-accent/60 bg-accent/15 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/25 focus-visible:outline-none focus-visible:border-accent"
      >
        DV DIAN: {dianState.expectedDv} · Aplicar
      </button>
    ) : dianState.isValid ? (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        DV DIAN: {dianState.expectedDv}
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-secondary/50 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
        DV DIAN: {dianState.expectedDv}
      </span>
    )
  ) : null

  return (
    <div className="flex flex-col gap-5">
      <SegmentedPills<SimpleKycPersonType>
        id={personId}
        label="Tipo de persona"
        options={PERSON_TYPE_OPTIONS}
        value={value.personType}
        layout="grid-2"
        error={errorFor("personType")}
        onChange={(nextPersonType) => {
          if (nextPersonType === "juridica") {
            onChange({ personType: "juridica", documentType: "NIT" })
            return
          }
          onChange({ personType: "natural" })
        }}
      />

      <SegmentedPills<SimpleKycDocumentType>
        id={typeId}
        label="Tipo de documento"
        options={docTypeOptions}
        value={value.documentType}
        layout="grid-4"
        error={errorFor("documentType")}
        attention={isFieldFlagged(actionRequiredFields, ["documentType"])}
        hint={
          value.personType === "juridica"
            ? "Persona jurídica opera con NIT y dígito de verificación DIAN."
            : undefined
        }
        onChange={(nextDocType) => onChange({ documentType: nextDocType })}
      />

      <TextField
        id={numberId}
        label={
          value.documentType === "NIT"
            ? "Número de NIT (con DV)"
            : "Número de documento"
        }
        value={value.documentNumber}
        error={documentError}
        attention={docFlagged}
        attentionNote={
          trimmedDocumentMasked
            ? `En expediente: ${trimmedDocumentMasked} — reingresa el número para revalidar.`
            : "Verifica tu número de documento y dígito de verificación DIAN."
        }
        labelAccessory={dvBadge}
        onChange={(event) => onChange({ documentNumber: event.target.value })}
        autoComplete="off"
        spellCheck={false}
        inputMode={
          value.documentType === "NIT" || value.documentType === "CC"
            ? "numeric"
            : "text"
        }
        maxLength={30}
        placeholder={documentPlaceholder}
        hint={
          showDocumentMaskedHint
            ? `En expediente: ${trimmedDocumentMasked} — reingresa el número para revalidar.`
            : value.documentType === "NIT"
              ? "Calculamos el dígito de verificación DIAN en tiempo real mientras escribes."
              : value.documentType === "CC"
                ? "Sin puntos ni espacios. Calculamos tu DV DIAN automáticamente."
                : "Tal como aparece en tu documento vigente."
        }
      />

      <TextField
        id={legalId}
        label={
          value.personType === "juridica"
            ? "Razón social (como aparece en el RUT)"
            : "Nombre legal completo"
        }
        value={value.legalFullName}
        error={errorFor("legalFullName")}
        attention={legalFlagged}
        attentionNote="Asegúrate de que coincida exactamente con tu RUT."
        onChange={(event) => {
          const nextName = event.target.value
          if (value.splitHolderManualOverride) {
            onChange({ legalFullName: nextName })
          } else {
            onChange({
              legalFullName: nextName,
              splitAccountHolderName: nextName,
            })
          }
        }}
        autoComplete="name"
        maxLength={120}
        placeholder={
          value.personType === "juridica"
            ? "Ej: Café San Alberto S.A.S."
            : "Ej: María Camila Rojas"
        }
      />

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={rutId} className={LABEL_CLASS}>
            RUT vigente (PDF)
          </label>
          {hasUploadedRut ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Cargado
            </span>
          ) : null}
        </div>

        <input
          ref={fileInputRef}
          id={rutId}
          type="file"
          accept="application/pdf,.pdf"
          disabled={rutUploading}
          onChange={(event) => {
            void handleRutFileSelected(event)
          }}
          className="sr-only"
          aria-invalid={Boolean(rutError)}
        />

        {hasUploadedRut ? (
          <div
            className={cn(
              "flex min-h-14 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors",
              rutFlagged
                ? "border-amber-400/70 bg-amber-500/5"
                : "border-emerald-500/40 bg-emerald-500/10",
            )}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <FileText
                className="h-5 w-5 shrink-0 text-emerald-300"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {value.rutFileName || "RUT cargado (PDF)"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Guardado en bóveda privada · acceso temporal cifrado
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={rutUploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-border/70 bg-card/70 px-3.5 text-xs font-medium text-foreground transition-colors hover:border-accent/70 disabled:opacity-50"
            >
              {rutUploading ? "Subiendo…" : "Cambiar PDF"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={rutUploading}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "flex min-h-20 w-full items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3.5 text-left transition-colors focus-visible:outline-none focus-visible:border-accent/80",
              rutError
                ? "border-destructive/75 bg-destructive/5"
                : rutFlagged
                  ? "border-amber-400/70 bg-amber-500/5"
                  : "border-border/70 bg-card/45 hover:border-accent/60 hover:bg-card/70",
              rutUploading && "cursor-wait opacity-75",
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary/70 text-accent">
                {rutUploading ? (
                  <Loader2
                    className="h-5 w-5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Upload className="h-5 w-5" aria-hidden="true" />
                )}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {rutUploading
                    ? "Subiendo tu RUT en PDF…"
                    : "Subir RUT en PDF"}
                </p>
                <p className="text-xs text-muted-foreground">
                  PDF de la DIAN · máximo 5 MB
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-full border border-border/70 bg-background/60 px-3 py-1 text-xs font-medium text-foreground">
              Elegir
            </span>
          </button>
        )}

        {rutError ? (
          <p className={ERROR_CLASS}>{rutError}</p>
        ) : rutFlagged ? (
          <p className={ATTENTION_CLASS}>
            Sube una copia legible y vigente de tu RUT en PDF para continuar.
          </p>
        ) : (
          <p className={HINT_CLASS}>
            Se almacena en un bucket privado cifrado para habilitar dispersiones
            en Colombia.
          </p>
        )}
      </div>
    </div>
  )
}

export function KycContactFields({
  value,
  onChange,
  errors,
  errorPrefix = "kyc.",
  idPrefix = "kyc",
  actionRequiredFields,
  existingSplitAccountMasked,
  onMilestonePulse,
}: KycFieldGroupProps): React.JSX.Element {
  const errorFor = useKycError(errors, errorPrefix)
  const lastSplitMatchRef = React.useRef(false)

  const celoHasError = Boolean(errorFor("payoutAddress"))
  const celoFlagged = isFieldFlagged(actionRequiredFields, ["payoutAddress"])
  const [celoOpen, setCeloOpen] = React.useState(
    () =>
      value.payoutAddress.trim().length > 0 || celoHasError || celoFlagged,
  )

  React.useEffect(() => {
    if (celoHasError || celoFlagged) {
      setCeloOpen(true)
    }
  }, [celoHasError, celoFlagged])

  const selectedEntity = findSplitPayoutEntity(value.splitEntityCode)
  const isDigitalWallet = selectedEntity?.isDigitalWallet ?? true
  const isCustomEntity = !TOP_SPLIT_ENTITY_CODES.has(value.splitEntityCode)

  const holderMatchesKyc = doesSplitHolderMatchKyc(
    value.legalFullName,
    value.splitAccountHolderName,
  )
  const hasBothNames =
    value.legalFullName.trim().length >= 2 &&
    value.splitAccountHolderName.trim().length >= 2

  React.useEffect(() => {
    const accountDigits = value.splitAccountNumber.replace(/[\s-]/g, "")
    const accountLooksReady = isDigitalWallet
      ? /^3\d{9}$/.test(accountDigits)
      : /^\d{6,20}$/.test(accountDigits)
    const ready = holderMatchesKyc && accountLooksReady
    if (ready && !lastSplitMatchRef.current) {
      lastSplitMatchRef.current = true
      onMilestonePulse?.("split-holder-ok")
    } else if (!ready) {
      lastSplitMatchRef.current = false
    }
  }, [
    holderMatchesKyc,
    value.splitAccountNumber,
    isDigitalWallet,
    onMilestonePulse,
  ])

  const phoneId = `${idPrefix}-phone`
  const entitySelectId = `${idPrefix}-split-entity`
  const accountTypeId = `${idPrefix}-split-account-type`
  const accountNumberId = `${idPrefix}-split-account-number`
  const holderId = `${idPrefix}-split-holder`
  const walletId = `${idPrefix}-wallet`
  const mandateId = `${idPrefix}-mandate`
  const consentId = `${idPrefix}-consent`

  function handleSelectEntity(code: SplitPayoutEntityCode): void {
    const entity = findSplitPayoutEntity(code)
    const nextAccountType: SplitAccountType = entity?.isDigitalWallet
      ? "billetera_digital"
      : value.splitAccountType === "corriente"
        ? "corriente"
        : "ahorros"
    onChange({
      splitEntityCode: code,
      splitAccountType: nextAccountType,
    })
  }

  const splitEntityFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.entityCode",
  ])
  const splitNumberFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.accountNumber",
  ])
  const splitHolderFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.accountHolderName",
  ])
  const phoneFlagged = isFieldFlagged(actionRequiredFields, ["contactPhone"])
  const mandateFlagged = isFieldFlagged(actionRequiredFields, [
    "acceptMandateContract",
  ])

  const splitEntityError = errorFor("splitPayout.entityCode", "splitPayout")
  const trimmedSplitAccountMasked = existingSplitAccountMasked?.trim() || null
  const showSplitAccountMaskedHint =
    Boolean(trimmedSplitAccountMasked) &&
    value.splitAccountNumber.trim().length === 0

  const holderBadge = hasBothNames ? (
    holderMatchesKyc ? (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        Coincide con el titular KYC
      </span>
    ) : (
      <button
        type="button"
        onClick={() =>
          onChange({
            splitAccountHolderName: value.legalFullName,
            splitHolderManualOverride: false,
          })
        }
        className="inline-flex min-h-10 items-center gap-1 rounded-full border border-amber-400/60 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/20 focus-visible:outline-none focus-visible:border-amber-300"
      >
        Igualar al titular KYC
      </button>
    )
  ) : null

  return (
    <div className="flex flex-col gap-6">
      <TextField
        id={phoneId}
        label="Celular de contacto (WhatsApp)"
        type="tel"
        inputMode="tel"
        value={value.contactPhone}
        error={errorFor("contactPhone")}
        attention={phoneFlagged}
        attentionNote="Confirma un número celular colombiano válido (+57)."
        onChange={(event) => onChange({ contactPhone: event.target.value })}
        autoComplete="tel"
        maxLength={24}
        placeholder="+57 300 123 4567"
        hint="Lo usamos para coordinar pedidos, entregas y alertas de pago."
      />

      <div className="flex flex-col gap-4 border-t border-border/50 pt-5">
        <div>
          <h4 className="text-sm font-medium text-foreground">
            Cuenta de dispersión (COP)
          </h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            Elige dónde recibes el dinero de tus ventas por PSE y tarjetas en
            Colombia.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <div
            role="radiogroup"
            aria-label="Entidad financiera o billetera digital en Colombia"
            className="flex flex-wrap gap-2"
          >
            {TOP_SPLIT_ENTITIES.map((entity) => {
              const selected = value.splitEntityCode === entity.code
              return (
                <button
                  key={entity.code}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleSelectEntity(entity.code)}
                  className={cn(
                    "inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:border-accent/80",
                    selected
                      ? "border-accent/70 bg-accent/15 text-foreground"
                      : splitEntityFlagged
                        ? "border-amber-400/60 bg-amber-500/5 text-foreground hover:border-amber-300"
                        : "border-border/60 bg-card/45 text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                >
                  {entity.label}
                </button>
              )
            })}
            <button
              type="button"
              role="radio"
              aria-checked={isCustomEntity}
              onClick={() => {
                if (!isCustomEntity) {
                  handleSelectEntity(FIRST_OTHER_SPLIT_ENTITY_CODE)
                }
              }}
              className={cn(
                "inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:border-accent/80",
                isCustomEntity
                  ? "border-accent/70 bg-accent/15 text-foreground"
                  : splitEntityFlagged
                    ? "border-amber-400/60 bg-amber-500/5 text-foreground hover:border-amber-300"
                    : "border-border/60 bg-card/45 text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              Otro banco
            </button>
          </div>

          {isCustomEntity ? (
            <SelectField
              id={entitySelectId}
              label="Banco o billetera en Colombia"
              value={value.splitEntityCode}
              error={splitEntityError}
              attention={splitEntityFlagged}
              onChange={(event) =>
                handleSelectEntity(event.target.value as SplitPayoutEntityCode)
              }
            >
              {SPLIT_PAYOUT_ENTITIES.map((entity) => (
                <option key={entity.code} value={entity.code}>
                  {entity.name}
                  {entity.isDigitalWallet ? " (Billetera digital)" : ""}
                </option>
              ))}
            </SelectField>
          ) : splitEntityError ? (
            <p className={ERROR_CLASS}>{splitEntityError}</p>
          ) : splitEntityFlagged ? (
            <p className={ATTENTION_CLASS}>
              Confirma el banco o billetera digital donde recibirás tus
              dispersiones.
            </p>
          ) : null}
        </div>

        {isDigitalWallet ? (
          <div className="flex items-center justify-between rounded-xl border border-border/50 bg-secondary/35 px-3.5 py-2.5 text-xs text-muted-foreground">
            <span>Tipo de cuenta</span>
            <span className="font-medium text-foreground">
              Billetera digital ({selectedEntity?.name ?? "Nequi"})
            </span>
          </div>
        ) : (
          <SegmentedPills<"ahorros" | "corriente">
            id={accountTypeId}
            label="Tipo de cuenta bancaria"
            options={BANK_ACCOUNT_TYPE_OPTIONS}
            value={
              value.splitAccountType === "corriente" ? "corriente" : "ahorros"
            }
            layout="grid-2"
            error={errorFor("splitPayout.accountType")}
            onChange={(nextType) => onChange({ splitAccountType: nextType })}
          />
        )}

        <TextField
          id={accountNumberId}
          label={
            isDigitalWallet
              ? `Celular registrado en ${selectedEntity?.name ?? "tu billetera"}`
              : "Número de cuenta bancaria"
          }
          value={value.splitAccountNumber}
          error={errorFor("splitPayout.accountNumber")}
          attention={splitNumberFlagged}
          attentionNote={
            trimmedSplitAccountMasked
              ? `En expediente: ${trimmedSplitAccountMasked} — reingresa el número para revalidar tu cuenta.`
              : "Verifica los dígitos de tu cuenta o billetera receptora."
          }
          onChange={(event) =>
            onChange({
              splitAccountNumber: event.target.value.replace(/[^\d\s-]/g, ""),
            })
          }
          inputMode="numeric"
          autoComplete="off"
          maxLength={24}
          placeholder={isDigitalWallet ? "300 123 4567" : "Ej: 12345678901"}
          hint={
            showSplitAccountMaskedHint
              ? `En expediente: ${trimmedSplitAccountMasked} — reingresa el número para revalidar.`
              : isDigitalWallet
                ? "Celular colombiano de 10 dígitos vinculado a tu billetera."
                : "Entre 6 y 20 dígitos, sin letras."
          }
        />

        <TextField
          id={holderId}
          label="Titular de la cuenta"
          value={value.splitAccountHolderName}
          error={
            errorFor("splitPayout.accountHolderName") ??
            (hasBothNames && !holderMatchesKyc
              ? "El titular debe coincidir exactamente con el nombre legal o razón social."
              : null)
          }
          attention={splitHolderFlagged}
          attentionNote="El titular debe coincidir con el nombre registrado en tu RUT."
          labelAccessory={holderBadge}
          onChange={(event) =>
            onChange({
              splitAccountHolderName: event.target.value,
              splitHolderManualOverride: true,
            })
          }
          maxLength={120}
          placeholder="Se completa automáticamente con tu nombre legal"
          hint={
            !hasBothNames
              ? "Por seguridad anti-fraude, el titular debe coincidir con tu documento KYC."
              : undefined
          }
        />
      </div>

      <div className="border-t border-border/50 pt-4">
        <button
          type="button"
          onClick={() => setCeloOpen((current) => !current)}
          aria-expanded={celoOpen}
          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-border/50 bg-card/35 px-3.5 py-2.5 text-left text-sm transition-colors hover:border-border focus-visible:outline-none focus-visible:border-accent/80"
        >
          <span className="flex min-w-0 flex-1 items-start gap-2.5">
            <Wallet
              className="mt-0.5 h-4 w-4 shrink-0 text-accent"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium leading-snug text-foreground">
                  Agregar billetera Celo USDm
                </span>
                <span className="inline-flex shrink-0 items-center rounded-full border border-border/60 bg-secondary/60 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  Opcional
                </span>
              </span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                Cobros instantáneos sin mínimo
              </span>
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
              celoOpen && "rotate-180",
            )}
          />
        </button>

        {celoOpen ? (
          <div className="mt-3">
            <TextField
              id={walletId}
              label="Dirección Celo (0x)"
              value={value.payoutAddress}
              error={errorFor("payoutAddress")}
              attention={celoFlagged}
              onChange={(event) =>
                onChange({ payoutAddress: event.target.value })
              }
              autoComplete="off"
              spellCheck={false}
              maxLength={42}
              placeholder="0x…"
              hint="Opcional. Dirección EVM de 42 caracteres para recibir pagos directos en USDm."
              className="font-mono text-sm"
            />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 border-t border-border/50 pt-5">
        <ToggleConsent
          id={mandateId}
          checked={value.acceptMandateContract}
          onChange={(checked) => onChange({ acceptMandateContract: checked })}
          error={errorFor("acceptMandateContract")}
          attention={mandateFlagged}
          title="Acepto el Contrato de Mandato Comercial de LANARK"
          description="Autorizo la dispersión automática de mis ventas a mi cuenta registrada. Aplica 1% fee de plataforma LANARK + costo de procesamiento de pasarela descontado en Split, con cero cobros ocultos al comprador."
        />

        <ToggleConsent
          id={consentId}
          checked={value.acceptLey1581}
          onChange={(checked) => onChange({ acceptLey1581: checked })}
          error={errorFor("acceptLey1581")}
          title="Autorizo el tratamiento de datos (Ley 1581 de 2012)"
          description="Tus documentos viajan cifrados en bóveda privada; en tu comercio público solo queda una referencia enmascarada."
        />
      </div>
    </div>
  )
}

/** The complete, inline KYC + Split Payout form used by step 2. */
export function KycForm(props: KycFieldGroupProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-7">
      <section aria-label="Identidad y RUT">
        <KycIdentityFields {...props} />
      </section>
      <section aria-label="Contacto y cuenta de cobro">
        <KycContactFields {...props} />
      </section>
    </div>
  )
}

const ACTION_REQUIRED_FIELD_LABELS: Readonly<Record<string, string>> = {
  documenttype: "tipo de documento",
  documentnumber: "número de documento",
  legalfullname: "nombre legal o razón social",
  rutstoragepath: "RUT en PDF",
  rut: "RUT en PDF",
  contactphone: "celular de contacto",
  splitpayout: "cuenta de dispersión",
  "splitpayout.entitycode": "banco o billetera",
  "splitpayout.accounttype": "tipo de cuenta",
  "splitpayout.accountnumber": "número de cuenta o billetera",
  "splitpayout.accountholdername": "titular de la cuenta",
  payoutaddress: "billetera Celo USDm",
  acceptmandatecontract: "contrato de mandato",
  kyc: "datos de identidad",
}

function formatActionFieldList(
  actionRequiredFields: readonly string[] | undefined,
): string | null {
  if (!actionRequiredFields || actionRequiredFields.length === 0) return null
  const labels: string[] = []
  const seen = new Set<string>()
  for (const raw of actionRequiredFields) {
    const key = raw.trim().toLowerCase()
    if (!key) continue
    const label = ACTION_REQUIRED_FIELD_LABELS[key]
    if (label && !seen.has(label)) {
      seen.add(label)
      labels.push(label)
    }
  }
  if (labels.length === 0) return null
  if (labels.length === 1) return labels[0]
  if (labels.length === 2) return `${labels[0]} y ${labels[1]}`
  return `${labels.slice(0, -1).join(", ")} y ${labels[labels.length - 1]}`
}

export function KycStatusNote({
  status,
  actionRequiredFields,
}: {
  status: string | null | undefined
  actionRequiredFields?: readonly string[]
}): React.JSX.Element | null {
  if (!status) return null
  const normalized = status.trim().toLowerCase()

  if (normalized === "verified") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
        <ShieldCheck
          className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-emerald-300">
            Identidad verificada
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Tu validación ya quedó registrada. Puedes continuar sin volver a
            digitar tus datos.
          </p>
        </div>
      </div>
    )
  }

  if (normalized === "pending_review") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-accent/35 bg-accent/10 p-3.5">
        <CheckCircle2
          className="mt-0.5 h-5 w-5 shrink-0 text-accent"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-foreground">
            Solicitud recibida · activación en curso
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Ya recibimos tu RUT y cuenta de dispersión. Puedes continuar sin
            enviarlos de nuevo mientras activamos tus cobros Split.
          </p>
        </div>
      </div>
    )
  }

  if (normalized === "under_review") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-amber-300"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-amber-200">
            Validación en revisión
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Ya recibimos tus datos. Puedes continuar sin enviarlos de nuevo; te
            avisaremos en cuanto termine la revisión.
          </p>
        </div>
      </div>
    )
  }

  if (normalized === "action_required") {
    const fieldSummary = formatActionFieldList(actionRequiredFields)
    return (
      <div className="flex items-start gap-3 rounded-xl border border-amber-400/50 bg-amber-500/10 p-3.5">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-amber-300"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-amber-200">
            Necesitamos un ajuste para activar tus cobros
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {fieldSummary
              ? `Revisa ${fieldSummary} abajo. Por seguridad, vuelve a ingresar los números sensibles marcados para revalidar; tu comercio y tu catálogo siguen intactos.`
              : "Revisa los campos señalados abajo. Por seguridad, vuelve a ingresar los números sensibles para revalidar; tu comercio y tu catálogo siguen intactos."}
          </p>
        </div>
      </div>
    )
  }

  if (normalized === "rejected") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-destructive/50 bg-destructive/10 p-3.5">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-destructive"
          aria-hidden="true"
        />
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-destructive">
            La validación requiere corrección
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Revisa tu documento, RUT y titular de cuenta antes de enviar otra
            vez.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-border/50 bg-secondary/30 p-3.5">
      <p className="text-sm font-medium text-foreground">
        Validación rápida en Colombia
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Completa tu documento, sube tu RUT en PDF y define tu cuenta Nequi,
        Daviplata o banco para cobrar sin fricción.
      </p>
    </div>
  )
}
