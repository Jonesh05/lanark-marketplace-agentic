import type {
  PublicationAuditEvent,
  PublicationAuditSink,
} from "@/domain/ports/publication-audit.port"

export const PUBLICATION_AUDIT_LOG_PREFIX = "[publication-completeness-audit]"

export type PublicationAuditLogger = (
  prefix: string,
  payload: PublicationAuditEvent,
) => void

export interface InMemoryPublicationAuditSink extends PublicationAuditSink {
  readonly events: ReadonlyArray<PublicationAuditEvent>
  clear(): void
}

function defaultStructuredLogger(
  prefix: string,
  payload: PublicationAuditEvent,
): void {
  console.info(prefix, JSON.stringify(payload))
}

export function createStructuredLogPublicationAuditSink(
  logger: PublicationAuditLogger = defaultStructuredLogger,
): PublicationAuditSink {
  return {
    record(event: PublicationAuditEvent): void {
      try {
        logger(PUBLICATION_AUDIT_LOG_PREFIX, event)
      } catch {
        try {
          console.warn(PUBLICATION_AUDIT_LOG_PREFIX, "sink_record_failed")
        } catch {
          return
        }
      }
    },
  }
}

export function createInMemoryPublicationAuditSink(): InMemoryPublicationAuditSink {
  const recorded: PublicationAuditEvent[] = []

  return {
    get events(): ReadonlyArray<PublicationAuditEvent> {
      return recorded
    },
    record(event: PublicationAuditEvent): void {
      recorded.push(event)
    },
    clear(): void {
      recorded.length = 0
    },
  }
}

export const defaultPublicationAuditSink: PublicationAuditSink =
  createStructuredLogPublicationAuditSink()
