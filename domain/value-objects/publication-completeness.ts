export const PUBLICATION_FIELDS = [
  "image",
  "title",
  "price",
  "stock",
  "description",
  "category",
] as const

export type PublicationField = (typeof PUBLICATION_FIELDS)[number]

export type PublicationCompletenessMode = "audit_only" | "enforce"

export type PublicationFieldStatus = "present" | "missing" | "invalid" | "exempt"

export type PublicationIssueCategory =
  | "none"
  | "missing"
  | "objective_invalid"
  | "policy_violation"

export interface PublicationCompletenessInput {
  title?: unknown
  description?: unknown
  imageUrl?: unknown
  thumbnailUrl?: unknown
  priceCents?: unknown
  priceUsdm?: unknown
  currency?: unknown
  stock?: unknown
  category?: unknown
  active?: boolean | null
  productType?: string | null
  metadata?: Readonly<Record<string, unknown>> | null
}

export interface PublicationFieldEvaluation {
  field: PublicationField
  status: PublicationFieldStatus
  category: PublicationIssueCategory
  code: string | null
}

export interface PublicationPolicyViolation {
  field: PublicationField
  code: string
  rule: string
}

export interface PublicationCompletenessPolicy {
  id: string
  requiredFields?: ReadonlyArray<PublicationField>
  requirePositivePrice?: boolean
  minDescriptionLength?: number
  allowedCategories?: ReadonlyArray<string>
  isPlaceholderImage?: (imageSource: string, input: PublicationCompletenessInput) => boolean
  isFieldExempt?: (field: PublicationField, input: PublicationCompletenessInput) => boolean
}

export interface PublicationCompletenessOptions {
  mode?: PublicationCompletenessMode
  policy?: PublicationCompletenessPolicy
}

export interface PublicationCompletenessSummary {
  totalFields: 6
  presentCount: number
  missingCount: number
  invalidCount: number
  policyViolationCount: number
  exemptCount: number
}

export interface PublicationCompletenessResult {
  schemaVersion: 1
  mode: PublicationCompletenessMode
  policyId: string
  targetPublished: boolean
  complete: boolean
  wouldBlockIfEnforced: boolean
  enforcedBlock: boolean
  fields: Record<PublicationField, PublicationFieldEvaluation>
  missingFields: PublicationField[]
  invalidFields: PublicationField[]
  policyViolations: PublicationPolicyViolation[]
  summary: PublicationCompletenessSummary
}

export const DEFAULT_AUDIT_COMPLETENESS_POLICY: PublicationCompletenessPolicy = {
  id: "audit_neutral_v1",
}

const FINITE_DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function missingOrExempt(
  field: PublicationField,
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
): PublicationFieldEvaluation {
  if (policy.isFieldExempt?.(field, input) === true) {
    return {
      field,
      status: "exempt",
      category: "none",
      code: "policy_exempt",
    }
  }
  return {
    field,
    status: "missing",
    category: "missing",
    code: "field_missing",
  }
}

function isBlankOrAbsent(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim().length === 0)
  )
}

function isValidImageSource(value: string): boolean {
  if (value.startsWith("/") && !value.startsWith("//")) {
    return true
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

function evaluateImage(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
  policyViolations: PublicationPolicyViolation[],
): PublicationFieldEvaluation {
  const candidates: ReadonlyArray<unknown> = [input.imageUrl, input.thumbnailUrl]
  let resolvedSource: string | null = null

  for (const candidate of candidates) {
    if (isBlankOrAbsent(candidate)) {
      continue
    }
    if (typeof candidate !== "string") {
      return {
        field: "image",
        status: "invalid",
        category: "objective_invalid",
        code: "image_not_string",
      }
    }
    resolvedSource = candidate.trim()
    break
  }

  if (resolvedSource === null) {
    return missingOrExempt("image", input, policy)
  }

  if (!isValidImageSource(resolvedSource)) {
    return {
      field: "image",
      status: "invalid",
      category: "objective_invalid",
      code: "image_invalid_url",
    }
  }

  if (policy.isPlaceholderImage?.(resolvedSource, input) === true) {
    policyViolations.push({
      field: "image",
      code: "image_placeholder_disallowed",
      rule: "isPlaceholderImage",
    })
    return {
      field: "image",
      status: "present",
      category: "policy_violation",
      code: "image_placeholder_disallowed",
    }
  }

  return {
    field: "image",
    status: "present",
    category: "none",
    code: null,
  }
}

function evaluateTitle(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
): PublicationFieldEvaluation {
  if (input.title === null || input.title === undefined) {
    return missingOrExempt("title", input, policy)
  }
  if (typeof input.title !== "string") {
    return {
      field: "title",
      status: "invalid",
      category: "objective_invalid",
      code: "title_not_string",
    }
  }
  if (input.title.trim().length === 0) {
    return missingOrExempt("title", input, policy)
  }
  return {
    field: "title",
    status: "present",
    category: "none",
    code: null,
  }
}

type NumericParseResult =
  | { kind: "absent" }
  | { kind: "valid"; value: number }
  | { kind: "invalid"; code: string }

function parsePriceCents(value: unknown): NumericParseResult {
  if (isBlankOrAbsent(value)) {
    return { kind: "absent" }
  }
  if (typeof value !== "number") {
    return { kind: "invalid", code: "price_cents_not_number" }
  }
  if (!Number.isFinite(value)) {
    return { kind: "invalid", code: "price_cents_not_finite" }
  }
  if (value < 0) {
    return { kind: "invalid", code: "price_cents_negative" }
  }
  return { kind: "valid", value }
}

function parsePriceUsdm(value: unknown): NumericParseResult {
  if (isBlankOrAbsent(value)) {
    return { kind: "absent" }
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { kind: "invalid", code: "price_usdm_not_finite" }
    }
    if (value < 0) {
      return { kind: "invalid", code: "price_usdm_negative" }
    }
    return { kind: "valid", value }
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!FINITE_DECIMAL_PATTERN.test(trimmed)) {
      return { kind: "invalid", code: "price_usdm_unparseable" }
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      return { kind: "invalid", code: "price_usdm_not_finite" }
    }
    if (parsed < 0) {
      return { kind: "invalid", code: "price_usdm_negative" }
    }
    return { kind: "valid", value: parsed }
  }
  return { kind: "invalid", code: "price_usdm_invalid_type" }
}

function isCurrencyInvalid(currency: unknown): boolean {
  if (currency === null || currency === undefined || currency === "") {
    return false
  }
  if (typeof currency !== "string") {
    return true
  }
  return currency.trim().length === 0
}

function evaluatePrice(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
  policyViolations: PublicationPolicyViolation[],
): PublicationFieldEvaluation {
  if (isCurrencyInvalid(input.currency)) {
    return {
      field: "price",
      status: "invalid",
      category: "objective_invalid",
      code: "price_invalid_currency",
    }
  }

  const cents = parsePriceCents(input.priceCents)
  if (cents.kind === "invalid") {
    return {
      field: "price",
      status: "invalid",
      category: "objective_invalid",
      code: cents.code,
    }
  }

  const usdm = parsePriceUsdm(input.priceUsdm)
  if (usdm.kind === "invalid") {
    return {
      field: "price",
      status: "invalid",
      category: "objective_invalid",
      code: usdm.code,
    }
  }

  if (cents.kind === "absent" && usdm.kind === "absent") {
    return missingOrExempt("price", input, policy)
  }

  const hasPositiveValue =
    (cents.kind === "valid" && cents.value > 0) ||
    (usdm.kind === "valid" && usdm.value > 0)

  if (policy.requirePositivePrice === true && !hasPositiveValue) {
    policyViolations.push({
      field: "price",
      code: "price_not_positive",
      rule: "requirePositivePrice",
    })
    return {
      field: "price",
      status: "present",
      category: "policy_violation",
      code: "price_not_positive",
    }
  }

  return {
    field: "price",
    status: "present",
    category: "none",
    code: null,
  }
}

function evaluateStock(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
): PublicationFieldEvaluation {
  if (input.stock === null || input.stock === undefined) {
    return missingOrExempt("stock", input, policy)
  }
  if (typeof input.stock !== "number") {
    return {
      field: "stock",
      status: "invalid",
      category: "objective_invalid",
      code: "stock_not_number",
    }
  }
  if (!Number.isFinite(input.stock)) {
    return {
      field: "stock",
      status: "invalid",
      category: "objective_invalid",
      code: "stock_not_finite",
    }
  }
  if (!Number.isInteger(input.stock)) {
    return {
      field: "stock",
      status: "invalid",
      category: "objective_invalid",
      code: "stock_not_integer",
    }
  }
  if (input.stock < 0) {
    return {
      field: "stock",
      status: "invalid",
      category: "objective_invalid",
      code: "stock_negative",
    }
  }
  return {
    field: "stock",
    status: "present",
    category: "none",
    code: null,
  }
}

function evaluateDescription(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
  policyViolations: PublicationPolicyViolation[],
): PublicationFieldEvaluation {
  if (input.description === null || input.description === undefined) {
    return missingOrExempt("description", input, policy)
  }
  if (typeof input.description !== "string") {
    return {
      field: "description",
      status: "invalid",
      category: "objective_invalid",
      code: "description_not_string",
    }
  }
  const trimmed = input.description.trim()
  if (trimmed.length === 0) {
    return missingOrExempt("description", input, policy)
  }

  if (
    typeof policy.minDescriptionLength === "number" &&
    Number.isFinite(policy.minDescriptionLength) &&
    policy.minDescriptionLength > 0 &&
    trimmed.length < policy.minDescriptionLength
  ) {
    policyViolations.push({
      field: "description",
      code: "description_too_short",
      rule: "minDescriptionLength",
    })
    return {
      field: "description",
      status: "present",
      category: "policy_violation",
      code: "description_too_short",
    }
  }

  return {
    field: "description",
    status: "present",
    category: "none",
    code: null,
  }
}

function evaluateCategory(
  input: PublicationCompletenessInput,
  policy: PublicationCompletenessPolicy,
  policyViolations: PublicationPolicyViolation[],
): PublicationFieldEvaluation {
  if (input.category === null || input.category === undefined) {
    return missingOrExempt("category", input, policy)
  }
  if (typeof input.category !== "string") {
    return {
      field: "category",
      status: "invalid",
      category: "objective_invalid",
      code: "category_not_string",
    }
  }
  const trimmed = input.category.trim()
  if (trimmed.length === 0) {
    return missingOrExempt("category", input, policy)
  }

  if (policy.allowedCategories !== undefined) {
    const normalized = trimmed.toLowerCase()
    const allowed = new Set(
      policy.allowedCategories.map((entry) => entry.trim().toLowerCase()),
    )
    if (!allowed.has(normalized)) {
      policyViolations.push({
        field: "category",
        code: "category_not_allowed",
        rule: "allowedCategories",
      })
      return {
        field: "category",
        status: "present",
        category: "policy_violation",
        code: "category_not_allowed",
      }
    }
  }

  return {
    field: "category",
    status: "present",
    category: "none",
    code: null,
  }
}

export function evaluatePublicationCompleteness(
  input: PublicationCompletenessInput,
  options?: PublicationCompletenessOptions,
): PublicationCompletenessResult {
  const mode: PublicationCompletenessMode = options?.mode ?? "audit_only"
  const policy: PublicationCompletenessPolicy =
    options?.policy ?? DEFAULT_AUDIT_COMPLETENESS_POLICY
  const policyViolations: PublicationPolicyViolation[] = []

  const fields: Record<PublicationField, PublicationFieldEvaluation> = {
    image: evaluateImage(input, policy, policyViolations),
    title: evaluateTitle(input, policy),
    price: evaluatePrice(input, policy, policyViolations),
    stock: evaluateStock(input, policy),
    description: evaluateDescription(input, policy, policyViolations),
    category: evaluateCategory(input, policy, policyViolations),
  }

  const requiredFieldSet = new Set<PublicationField>(policy.requiredFields ?? [])
  for (const field of requiredFieldSet) {
    if (fields[field].status === "missing") {
      policyViolations.push({
        field,
        code: "required_field_missing",
        rule: "requiredFields",
      })
      fields[field] = {
        field,
        status: "missing",
        category: "policy_violation",
        code: "required_field_missing",
      }
    }
  }

  const missingFields: PublicationField[] = []
  const invalidFields: PublicationField[] = []
  let presentCount = 0
  let exemptCount = 0

  for (const field of PUBLICATION_FIELDS) {
    const status = fields[field].status
    if (status === "present") {
      presentCount += 1
    } else if (status === "missing") {
      missingFields.push(field)
    } else if (status === "invalid") {
      invalidFields.push(field)
    } else if (status === "exempt") {
      exemptCount += 1
    }
  }

  const complete =
    missingFields.length === 0 &&
    invalidFields.length === 0 &&
    policyViolations.length === 0
  const wouldBlockIfEnforced =
    invalidFields.length > 0 || policyViolations.length > 0
  const enforcedBlock = mode === "enforce" && wouldBlockIfEnforced

  return {
    schemaVersion: 1,
    mode,
    policyId: policy.id,
    targetPublished: Boolean(input.active),
    complete,
    wouldBlockIfEnforced,
    enforcedBlock,
    fields,
    missingFields,
    invalidFields,
    policyViolations,
    summary: {
      totalFields: 6,
      presentCount,
      missingCount: missingFields.length,
      invalidCount: invalidFields.length,
      policyViolationCount: policyViolations.length,
      exemptCount,
    },
  }
}
