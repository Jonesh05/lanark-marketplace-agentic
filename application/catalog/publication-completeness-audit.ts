import {
  PUBLICATION_FIELDS,
  evaluatePublicationCompleteness,
  type PublicationCompletenessInput,
  type PublicationCompletenessPolicy,
  type PublicationCompletenessResult,
  type PublicationField,
  type PublicationFieldStatus,
} from "@/domain/value-objects/publication-completeness"
import {
  PUBLICATION_WORKFLOWS,
  type PublicationAuditAction,
  type PublicationAuditEvent,
  type PublicationAuditSink,
  type PublicationWorkflow,
} from "@/domain/ports/publication-audit.port"
import {
  PUBLICATION_AUDIT_LOG_PREFIX,
  defaultPublicationAuditSink,
} from "@/infrastructure/adapters/observability/publication-audit.adapter"

export interface AuditProductPublicationInput {
  workflow: PublicationWorkflow
  action: PublicationAuditAction
  shopkeeperId: string
  storeId?: string | null
  productId?: string | null
  sku?: string | null
  previousPublished?: boolean | null
  product: PublicationCompletenessInput
}

export interface AuditProductPublicationOptions {
  policy?: PublicationCompletenessPolicy
  sink?: PublicationAuditSink
  now?: () => Date
}

export interface AuditProductPublicationOutput {
  evaluation: PublicationCompletenessResult
  event: PublicationAuditEvent
}

export interface MerchantCompletenessSummary {
  shopkeeperId: string
  storeIds: string[]
  totalEvaluated: number
  completeCount: number
  incompleteCount: number
  publishedIncompleteCount: number
  missingFieldCounts: Record<PublicationField, number>
  invalidFieldCounts: Record<PublicationField, number>
  workflowCounts: Record<PublicationWorkflow, number>
}

let activeDefaultSink: PublicationAuditSink = defaultPublicationAuditSink

export function setDefaultPublicationAuditSinkForTesting(
  sink: PublicationAuditSink | null,
): void {
  activeDefaultSink = sink ?? defaultPublicationAuditSink
}

function buildFieldStatuses(
  evaluation: PublicationCompletenessResult,
): Record<PublicationField, PublicationFieldStatus> {
  return {
    image: evaluation.fields.image.status,
    title: evaluation.fields.title.status,
    price: evaluation.fields.price.status,
    stock: evaluation.fields.stock.status,
    description: evaluation.fields.description.status,
    category: evaluation.fields.category.status,
  }
}

function createZeroFieldCounts(): Record<PublicationField, number> {
  const counts: Record<PublicationField, number> = {
    image: 0,
    title: 0,
    price: 0,
    stock: 0,
    description: 0,
    category: 0,
  }
  return counts
}

function createZeroWorkflowCounts(): Record<PublicationWorkflow, number> {
  const counts: Record<PublicationWorkflow, number> = {
    manual_create: 0,
    manual_update: 0,
    manual_publish_toggle: 0,
    agent_create: 0,
    agent_update: 0,
    catalog_import: 0,
    seller_onboarding: 0,
  }
  return counts
}

export function auditProductPublicationCompleteness(
  input: AuditProductPublicationInput,
  options?: AuditProductPublicationOptions,
): AuditProductPublicationOutput {
  const evaluation = evaluatePublicationCompleteness(input.product, {
    mode: "audit_only",
    policy: options?.policy,
  })

  const recordedAt = (options?.now ? options.now() : new Date()).toISOString()

  const event: PublicationAuditEvent = {
    schemaVersion: 1,
    mode: "audit_only",
    workflow: input.workflow,
    action: input.action,
    shopkeeperId: input.shopkeeperId,
    storeId: input.storeId ?? null,
    productId: input.productId ?? null,
    skuPresent: typeof input.sku === "string" && input.sku.trim().length > 0,
    targetPublished: evaluation.targetPublished,
    previousPublished: input.previousPublished ?? null,
    complete: evaluation.complete,
    wouldBlockIfEnforced: evaluation.wouldBlockIfEnforced,
    missingFields: [...evaluation.missingFields],
    invalidFields: [...evaluation.invalidFields],
    policyViolationCodes: evaluation.policyViolations.map(
      (violation) => violation.code,
    ),
    fieldStatuses: buildFieldStatuses(evaluation),
    policyId: evaluation.policyId,
    recordedAt,
  }

  const sink = options?.sink ?? activeDefaultSink
  try {
    sink.record(event)
  } catch {
    try {
      console.warn(PUBLICATION_AUDIT_LOG_PREFIX, "audit_emit_failed")
    } catch {
      return { evaluation, event }
    }
  }

  return { evaluation, event }
}

interface MutableMerchantAccumulator {
  shopkeeperId: string
  storeIdSet: Set<string>
  totalEvaluated: number
  completeCount: number
  incompleteCount: number
  publishedIncompleteCount: number
  missingFieldCounts: Record<PublicationField, number>
  invalidFieldCounts: Record<PublicationField, number>
  workflowCounts: Record<PublicationWorkflow, number>
}

export function aggregateMerchantCompleteness(
  events: ReadonlyArray<PublicationAuditEvent>,
): ReadonlyArray<MerchantCompletenessSummary> {
  const byShopkeeper = new Map<string, MutableMerchantAccumulator>()
  const validFields = new Set<PublicationField>(PUBLICATION_FIELDS)
  const validWorkflows = new Set<PublicationWorkflow>(PUBLICATION_WORKFLOWS)

  for (const event of events) {
    let acc = byShopkeeper.get(event.shopkeeperId)
    if (!acc) {
      acc = {
        shopkeeperId: event.shopkeeperId,
        storeIdSet: new Set<string>(),
        totalEvaluated: 0,
        completeCount: 0,
        incompleteCount: 0,
        publishedIncompleteCount: 0,
        missingFieldCounts: createZeroFieldCounts(),
        invalidFieldCounts: createZeroFieldCounts(),
        workflowCounts: createZeroWorkflowCounts(),
      }
      byShopkeeper.set(event.shopkeeperId, acc)
    }

    if (event.storeId !== null && event.storeId.trim().length > 0) {
      acc.storeIdSet.add(event.storeId)
    }

    acc.totalEvaluated += 1
    if (event.complete) {
      acc.completeCount += 1
    } else {
      acc.incompleteCount += 1
      if (event.targetPublished) {
        acc.publishedIncompleteCount += 1
      }
    }

    for (const field of event.missingFields) {
      if (validFields.has(field)) {
        acc.missingFieldCounts[field] += 1
      }
    }

    for (const field of event.invalidFields) {
      if (validFields.has(field)) {
        acc.invalidFieldCounts[field] += 1
      }
    }

    if (validWorkflows.has(event.workflow)) {
      acc.workflowCounts[event.workflow] += 1
    }
  }

  const summaries: MerchantCompletenessSummary[] = []
  for (const acc of byShopkeeper.values()) {
    summaries.push({
      shopkeeperId: acc.shopkeeperId,
      storeIds: Array.from(acc.storeIdSet),
      totalEvaluated: acc.totalEvaluated,
      completeCount: acc.completeCount,
      incompleteCount: acc.incompleteCount,
      publishedIncompleteCount: acc.publishedIncompleteCount,
      missingFieldCounts: acc.missingFieldCounts,
      invalidFieldCounts: acc.invalidFieldCounts,
      workflowCounts: acc.workflowCounts,
    })
  }

  return summaries
}
