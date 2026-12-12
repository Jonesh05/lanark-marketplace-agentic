import type {
  PublicationField,
  PublicationFieldStatus,
} from "../value-objects/publication-completeness"

export const PUBLICATION_WORKFLOWS = [
  "manual_create",
  "manual_update",
  "manual_publish_toggle",
  "agent_create",
  "agent_update",
  "catalog_import",
  "seller_onboarding",
] as const

export type PublicationWorkflow = (typeof PUBLICATION_WORKFLOWS)[number]

export type PublicationAuditAction =
  | "create"
  | "update"
  | "import"
  | "publish_transition"

/**
 * Zero-PII structured audit event for publication completeness.
 * Must NEVER contain raw titles, descriptions, image URLs, SKU strings, or merchant PII.
 */
export interface PublicationAuditEvent {
  schemaVersion: 1
  mode: "audit_only"
  workflow: PublicationWorkflow
  action: PublicationAuditAction
  shopkeeperId: string
  storeId: string | null
  productId: string | null
  skuPresent: boolean
  targetPublished: boolean
  previousPublished: boolean | null
  complete: boolean
  wouldBlockIfEnforced: boolean
  missingFields: PublicationField[]
  invalidFields: PublicationField[]
  policyViolationCodes: string[]
  fieldStatuses: Record<PublicationField, PublicationFieldStatus>
  policyId: string
  recordedAt: string
}

export interface PublicationAuditSink {
  record(event: PublicationAuditEvent): void
}
