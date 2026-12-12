"use client"

import * as React from "react"
import { Check, ChevronDown, Loader2, Upload } from "lucide-react"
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
    rutFileName: initialRutPath ? "rut.pdf" : "",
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

const TOP_PAYOUT_ENTITIES: readonly {
  readonly code: SplitPayoutEntityCode
  readonly label: string
}[] = [
  { code: "1507", label: "Nequi" },
  { code: "1551", label: "Daviplata" },
  { code: "1051", label: "Davivienda" },
  { code: "1007", label: "Bancolombia" },
] as const

const TOP_PAYOUT_ENTITY_CODES: ReadonlySet<string> = new Set(
  TOP_PAYOUT_ENTITIES.map((entry) => entry.code),
)

const FIRST_OTHER_PAYOUT_ENTITY_CODE: SplitPayoutEntityCode =
  SPLIT_PAYOUT_ENTITIES.find(
    (entity) => !TOP_PAYOUT_ENTITY_CODES.has(entity.code),
  )?.code ?? "1001"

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
          "No pudimos confirmar el archivo del RUT. Intenta subirlo otra vez.",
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
  const rutErrorId = `${rutId}-error`
  const rutAttentionId = `${rutId}-attention`
  const rutHintId = `${rutId}-hint`
  const rutDescribedBy = rutError
    ? rutErrorId
    : rutFlagged
      ? rutAttentionId
      : rutHintId
  const trimmedDocumentMasked = existingDocumentMasked?.trim() || null
  const showDocumentMaskedHint =
    Boolean(trimmedDocumentMasked) && value.documentNumber.trim().length === 0

  const dvAccessory = dianState.expectedDv ? (
    dianState.mismatch ? (
      <span className="text-xs text-destructive">
        DV esperado: {dianState.expectedDv}
      </span>
    ) : dianState.canAppendNitDv ? (
      <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
        <span>DV: {dianState.expectedDv}</span>
        <button
          type="button"
          onClick={() =>
            onChange({
              documentNumber: `${dianState.baseDigits}-${dianState.expectedDv}`,
            })
          }
          className="font-medium text-foreground underline decoration-white/30 underline-offset-4 transition-colors hover:decoration-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
        >
          Agregar -{dianState.expectedDv}
        </button>
      </span>
    ) : (
      <span className="text-xs text-muted-foreground">
        DV: {dianState.expectedDv}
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
            ? "Persona jurídica requiere NIT con dígito de verificación."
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
            ? `Registrado anteriormente: ${trimmedDocumentMasked} — vuelve a escribirlo para confirmar.`
            : "Verifica tu número de documento y dígito de verificación."
        }
        labelAccessory={dvAccessory}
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
            ? `Registrado anteriormente: ${trimmedDocumentMasked} — vuelve a escribirlo para confirmar.`
            : value.documentType === "NIT"
              ? "Calculamos el dígito de verificación DIAN mientras escribes."
              : value.documentType === "CC"
                ? "Sin puntos ni espacios."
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
        <label htmlFor={rutId} className={LABEL_CLASS}>
          RUT vigente (PDF)
        </label>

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
          aria-describedby={rutDescribedBy}
        />

        {hasUploadedRut ? (
          <div
            className={cn(
              "flex min-h-12 items-center justify-between gap-3 rounded-xl border bg-white/[0.025] px-3.5 py-2.5 transition-colors",
              rutFlagged ? "border-white/30" : "border-white/[0.08]",
            )}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground"
              >
                <Check className="h-2.5 w-2.5 stroke-[3]" />
              </span>
              <span className="shrink-0 text-sm font-medium text-foreground">
                RUT cargado
              </span>
              {value.rutFileName ? (
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {value.rutFileName}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              disabled={rutUploading}
              aria-invalid={Boolean(rutError)}
              aria-describedby={rutDescribedBy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-11 shrink-0 items-center px-1 text-xs font-medium text-muted-foreground underline decoration-white/25 underline-offset-4 transition-colors hover:text-foreground hover:decoration-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40 disabled:opacity-50"
            >
              {rutUploading ? "Subiendo…" : "Cambiar"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={rutUploading}
            aria-invalid={Boolean(rutError)}
            aria-describedby={rutDescribedBy}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border border-dashed bg-white/[0.02] px-4 py-3.5 text-left transition-colors focus-visible:outline-none focus-visible:border-white/35",
              rutError
                ? "border-destructive/60"
                : rutFlagged
                  ? "border-white/30 hover:border-white/45"
                  : "border-white/[0.14] hover:border-white/30",
              rutUploading && "cursor-wait opacity-75",
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              {rutUploading ? (
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              ) : (
                <Upload
                  className="h-4 w-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {rutUploading ? "Subiendo tu RUT…" : "Subir RUT en PDF"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Archivo PDF de la DIAN · máximo 5 MB
                </p>
              </div>
            </div>
            <span className="shrink-0 text-xs font-medium text-muted-foreground">
              Elegir
            </span>
          </button>
        )}

        {rutError ? (
          <p id={rutErrorId} className={ERROR_CLASS}>
            {rutError}
          </p>
        ) : rutFlagged ? (
          <p id={rutAttentionId} className={ATTENTION_CLASS}>
            Sube una copia legible y vigente de tu RUT en PDF para continuar.
          </p>
        ) : (
          <p id={rutHintId} className={HINT_CLASS}>
            Tu documento se guarda de forma privada y cifrada.
          </p>
        )}
      </div>
    </div>
  )
}

type LegalDocumentKind = "mandate" | "privacy"

const MANDATE_CONTRACT_PARAGRAPHS: readonly string[] = [
  "Intermediación y pagos: Al aceptar este mandato, autorizas a LANARK a recibir el dinero de tus ventas a través de medios electrónicos autorizados en Colombia y transferirlo directamente a la cuenta bancaria o billetera digital registrada a tu nombre.",
  "Tarifa clara y sin recargos ocultos: Sobre cada venta confirmada se descuenta únicamente el 1% de plataforma LANARK más la tarifa vigente de la pasarela de pagos. Tus compradores nunca pagan recargos ocultos sobre el precio que publicas.",
  "Responsabilidad del comercio: Mantienes el control total sobre tus productos, precios, disponibilidad, facturación o documento equivalente, entregas y garantías frente a tus clientes conforme a la normativa colombiana.",
  "Validez electrónica: Esta aceptación queda registrada electrónicamente con fecha, hora y dirección IP de origen, con plena validez jurídica bajo la Ley 527 de 1999.",
] as const

const PRIVACY_POLICY_PARAGRAPHS: readonly string[] = [
  "Finalidad exclusiva: Los datos de identidad, contacto, RUT y cuenta bancaria que registras se usan únicamente para validar tu comercio, prevenir suplantación, cumplir obligaciones legales y enviarte tus pagos.",
  "Resguardo privado y cifrado: Tus documentos y datos financieros se guardan de forma privada, cifrada y con acceso restringido. Nunca se muestran en tu tienda pública ni se comparten con terceros ajenos a la operación de pagos.",
  "Tus derechos (Ley 1581 de 2012): Puedes consultar, actualizar, rectificar o solicitar la supresión de tus datos personales, o revocar esta autorización cuando no exista un deber legal o contractual vigente, desde tu cuenta o los canales de soporte de LANARK.",
] as const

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
  const lastPayoutReadyRef = React.useRef(false)

  const celoHasError = Boolean(errorFor("payoutAddress"))
  const celoFlagged = isFieldFlagged(actionRequiredFields, ["payoutAddress"])
  const [celoOpen, setCeloOpen] = React.useState(
    () =>
      value.payoutAddress.trim().length > 0 || celoHasError || celoFlagged,
  )
  const [readingDoc, setReadingDoc] = React.useState<LegalDocumentKind | null>(
    null,
  )

  React.useEffect(() => {
    if (celoHasError || celoFlagged) {
      setCeloOpen(true)
    }
  }, [celoHasError, celoFlagged])

  const selectedEntity = findSplitPayoutEntity(value.splitEntityCode)
  const isDigitalWallet = selectedEntity?.isDigitalWallet ?? true
  const isCustomEntity = !TOP_PAYOUT_ENTITY_CODES.has(value.splitEntityCode)

  const holderMatchesIdentity = doesSplitHolderMatchKyc(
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
    const ready = holderMatchesIdentity && accountLooksReady
    if (ready && !lastPayoutReadyRef.current) {
      lastPayoutReadyRef.current = true
      onMilestonePulse?.("payout-holder-ok")
    } else if (!ready) {
      lastPayoutReadyRef.current = false
    }
  }, [
    holderMatchesIdentity,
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

  const payoutEntityFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.entityCode",
  ])
  const payoutNumberFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.accountNumber",
  ])
  const payoutHolderFlagged = isFieldFlagged(actionRequiredFields, [
    "splitPayout",
    "splitPayout.accountHolderName",
  ])
  const phoneFlagged = isFieldFlagged(actionRequiredFields, ["contactPhone"])
  const mandateFlagged = isFieldFlagged(actionRequiredFields, [
    "acceptMandateContract",
  ])

  const payoutEntityError = errorFor("splitPayout.entityCode", "splitPayout")
  const payoutEntityErrorId = `${entitySelectId}-group-error`
  const payoutEntityAttentionId = `${entitySelectId}-group-attention`
  const payoutEntityDescribedBy = !isCustomEntity
    ? payoutEntityError
      ? payoutEntityErrorId
      : payoutEntityFlagged
        ? payoutEntityAttentionId
        : undefined
    : undefined
  const trimmedAccountMasked = existingSplitAccountMasked?.trim() || null
  const showAccountMaskedHint =
    Boolean(trimmedAccountMasked) &&
    value.splitAccountNumber.trim().length === 0

  const holderAccessory = hasBothNames ? (
    holderMatchesIdentity ? (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        Titular verificado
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
        className="text-xs font-medium text-foreground underline decoration-white/30 underline-offset-4 transition-colors hover:decoration-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
      >
        Usar mi nombre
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
        hint="Lo usamos para coordinar pedidos y avisos de tus pagos."
      />

      <div className="flex flex-col gap-4 border-t border-white/[0.08] pt-6">
        <div>
          <h4 className="text-sm font-medium text-foreground">
            Cuenta para recibir tus pagos
          </h4>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            Elige dónde recibes el dinero de tus ventas en Colombia.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <div
            role="radiogroup"
            aria-label="Entidad financiera o billetera digital en Colombia"
            aria-invalid={!isCustomEntity && Boolean(payoutEntityError)}
            aria-describedby={payoutEntityDescribedBy}
            className="flex flex-wrap gap-2"
          >
            {TOP_PAYOUT_ENTITIES.map((entity) => {
              const selected = value.splitEntityCode === entity.code
              return (
                <button
                  key={entity.code}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleSelectEntity(entity.code)}
                  className={cn(
                    "inline-flex min-h-11 items-center justify-center rounded-xl border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:border-white/35",
                    selected
                      ? "border-white/30 bg-white/[0.12] text-foreground"
                      : payoutEntityFlagged
                        ? "border-white/30 bg-white/[0.025] text-foreground hover:border-white/45"
                        : "border-white/[0.08] bg-white/[0.025] text-muted-foreground hover:border-white/25 hover:text-foreground",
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
                  handleSelectEntity(FIRST_OTHER_PAYOUT_ENTITY_CODE)
                }
              }}
              className={cn(
                "inline-flex min-h-11 items-center justify-center rounded-xl border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:border-white/35",
                isCustomEntity
                  ? "border-white/30 bg-white/[0.12] text-foreground"
                  : payoutEntityFlagged
                    ? "border-white/30 bg-white/[0.025] text-foreground hover:border-white/45"
                    : "border-white/[0.08] bg-white/[0.025] text-muted-foreground hover:border-white/25 hover:text-foreground",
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
              error={payoutEntityError}
              attention={payoutEntityFlagged}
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
          ) : payoutEntityError ? (
            <p id={payoutEntityErrorId} className={ERROR_CLASS}>
              {payoutEntityError}
            </p>
          ) : payoutEntityFlagged ? (
            <p id={payoutEntityAttentionId} className={ATTENTION_CLASS}>
              Confirma el banco o billetera donde recibirás tus pagos.
            </p>
          ) : null}
        </div>

        {isDigitalWallet ? (
          <div className="flex items-center justify-between border-b border-white/[0.08] py-2 text-xs text-muted-foreground">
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
          attention={payoutNumberFlagged}
          attentionNote={
            trimmedAccountMasked
              ? `Registrada anteriormente: ${trimmedAccountMasked} — vuelve a escribirla para confirmar.`
              : "Verifica los dígitos de tu cuenta o billetera."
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
            showAccountMaskedHint
              ? `Registrada anteriormente: ${trimmedAccountMasked} — vuelve a escribirla para confirmar.`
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
            (hasBothNames && !holderMatchesIdentity
              ? "El titular debe coincidir exactamente con el nombre legal o razón social."
              : null)
          }
          attention={payoutHolderFlagged}
          attentionNote="El titular debe coincidir con el nombre registrado en tu RUT."
          labelAccessory={holderAccessory}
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
              ? "Debe coincidir con el nombre registrado en tu documento."
              : undefined
          }
        />
      </div>

      <div className="border-t border-white/[0.08] pt-4">
        <button
          type="button"
          onClick={() => setCeloOpen((current) => !current)}
          aria-expanded={celoOpen}
          className="flex min-h-11 w-full items-center justify-between gap-3 py-1 text-left text-sm transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
        >
          <span className="font-medium text-foreground">
            Pagos digitales en Celo
          </span>
          <span className="inline-flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            <span>Opcional</span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "h-4 w-4 transition-transform duration-200",
                celoOpen && "rotate-180",
              )}
            />
          </span>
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
              hint="Opcional. Dirección de 42 caracteres (0x…) para recibir pagos directos en Celo."
              className="font-mono text-base"
            />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 border-t border-white/[0.08] pt-5">
        <ToggleConsent
          id={mandateId}
          checked={value.acceptMandateContract}
          onChange={(checked) => {
            onChange({ acceptMandateContract: checked })
            if (checked) {
              onMilestonePulse?.("mandate-accepted")
            }
          }}
          error={errorFor("acceptMandateContract")}
          attention={mandateFlagged}
          title="Acepto el Contrato de Mandato Comercial de LANARK"
          description="Autorizo el recaudo y envío de mis ventas a mi cuenta registrada. Comisión del 1% de plataforma más tarifa de pasarela, sin recargos ocultos al comprador."
          actionLabel="Leer contrato"
          onAction={() =>
            setReadingDoc((current) =>
              current === "mandate" ? null : "mandate",
            )
          }
        />

        <ToggleConsent
          id={consentId}
          checked={value.acceptLey1581}
          onChange={(checked) => onChange({ acceptLey1581: checked })}
          error={errorFor("acceptLey1581")}
          title="Autorizo el tratamiento de datos (Ley 1581 de 2012)"
          description="Tus datos se usan solo para validar tu negocio y enviarte tus pagos, resguardados de forma privada y cifrada."
          actionLabel="Leer política"
          onAction={() =>
            setReadingDoc((current) =>
              current === "privacy" ? null : "privacy",
            )
          }
        />

        {readingDoc ? (
          <section
            aria-label={
              readingDoc === "mandate"
                ? "Contrato de Mandato Comercial LANARK"
                : "Política de Tratamiento de Datos (Ley 1581 de 2012)"
            }
            className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4"
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <h4 className="text-sm font-medium text-foreground">
                {readingDoc === "mandate"
                  ? "Contrato de Mandato Comercial LANARK"
                  : "Política de Tratamiento de Datos (Ley 1581 de 2012)"}
              </h4>
              <button
                type="button"
                onClick={() => setReadingDoc(null)}
                className="inline-flex min-h-11 shrink-0 items-center px-1 text-xs font-medium text-muted-foreground underline decoration-white/25 underline-offset-4 transition-colors hover:text-foreground hover:decoration-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
              >
                Cerrar
              </button>
            </div>
            <div className="mt-3 flex max-h-56 flex-col gap-3 overflow-y-auto overscroll-contain pr-1 text-xs leading-relaxed text-muted-foreground">
              {(readingDoc === "mandate"
                ? MANDATE_CONTRACT_PARAGRAPHS
                : PRIVACY_POLICY_PARAGRAPHS
              ).map((paragraph, index) => (
                <p key={`${readingDoc}-${index}`}>{paragraph}</p>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  )
}

/** The complete, inline identity and payout form used by step 2. */
export function KycForm(props: KycFieldGroupProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-7">
      <section aria-label="Identidad y RUT">
        <KycIdentityFields {...props} />
      </section>
      <section aria-label="Contacto y cuenta para recibir pagos">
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
  splitpayout: "cuenta para recibir pagos",
  "splitpayout.entitycode": "banco o billetera",
  "splitpayout.accounttype": "tipo de cuenta",
  "splitpayout.accountnumber": "número de cuenta o billetera",
  "splitpayout.accountholdername": "titular de la cuenta",
  payoutaddress: "dirección Celo",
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
      <div className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
        <span
          aria-hidden="true"
          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground"
        >
          <Check className="h-2.5 w-2.5 stroke-[3]" />
        </span>
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium text-foreground">
            Identidad verificada
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Tus datos ya quedaron validados. Puedes finalizar sin volver a
            escribirlos.
          </p>
        </div>
      </div>
    )
  }

  if (normalized === "pending_review") {
    return (
      <div className="flex flex-col gap-0.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
        <p className="text-sm font-medium text-foreground">
          Validación en curso
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Ya recibimos tu RUT y tu cuenta para pagos. Puedes finalizar sin
          enviarlos de nuevo.
        </p>
      </div>
    )
  }

  if (normalized === "under_review") {
    return (
      <div className="flex flex-col gap-0.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
        <p className="text-sm font-medium text-foreground">
          Datos en revisión
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Ya recibimos tu información. Te avisaremos en cuanto termine la
          revisión.
        </p>
      </div>
    )
  }

  if (normalized === "action_required") {
    const fieldSummary = formatActionFieldList(actionRequiredFields)
    return (
      <div className="flex flex-col gap-0.5 rounded-xl border border-white/25 bg-white/[0.025] p-3.5">
        <p className="text-sm font-medium text-foreground">
          Necesitamos corregir un dato
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {fieldSummary
            ? `Revisa ${fieldSummary} abajo. Vuelve a ingresar los números señalados para confirmar; tu negocio sigue intacto.`
            : "Revisa los campos señalados abajo y vuelve a ingresar los números marcados para confirmar; tu negocio sigue intacto."}
        </p>
      </div>
    )
  }

  if (normalized === "rejected") {
    return (
      <div className="flex flex-col gap-0.5 rounded-xl border border-destructive/40 bg-white/[0.025] p-3.5">
        <p className="text-sm font-medium text-destructive">
          Necesitamos revisar tus datos
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Verifica tu documento, tu RUT y el titular de tu cuenta antes de
          enviar otra vez.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-0.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
      <p className="text-sm font-medium text-foreground">
        Identidad y pagos en Colombia
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Completa tu documento, sube tu RUT en PDF y elige tu cuenta Nequi,
        Daviplata o banco para recibir tus ventas.
      </p>
    </div>
  )
}
