import { NextResponse } from "next/server"
import { z } from "zod"
import { createAdminClient } from "@/lib/supabase/admin"
import type { StoreKycStatus } from "@/domain/ports/merchant-kyc.port"
import {
  getMerchantKycAdapter,
  type KycExternalProvider,
} from "@/infrastructure/adapters/merchant-kyc"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = { "Cache-Control": "no-store" }

const ExternalProviderSchema = z.enum(["truora", "verifik", "metamap"])

const WebhookPayloadSchema = z.object({
  provider: ExternalProviderSchema.optional(),
  externalReferenceId: z
    .string()
    .trim()
    .min(1, "externalReferenceId es obligatorio.")
    .max(160),
  storeId: z.string().uuid().optional(),
  status: z.enum(["pending", "under_review", "verified", "rejected"]),
  reviewerNotes: z.string().trim().max(500).nullable().optional(),
})

function extractSignatureHeader(
  req: Request,
  provider: KycExternalProvider,
): string | null {
  const providerSpecific =
    provider === "truora"
      ? req.headers.get("x-truora-signature")
      : provider === "verifik"
        ? req.headers.get("x-verifik-signature")
        : req.headers.get("x-metamap-signature")

  return (
    providerSpecific ??
    req.headers.get("x-kyc-signature") ??
    req.headers.get("x-signature") ??
    null
  )
}

function resolveProviderCandidate(req: Request, rawBody: string): KycExternalProvider | null {
  const url = new URL(req.url)
  const fromQuery = url.searchParams.get("provider")?.trim().toLowerCase()
  const fromHeader = (
    req.headers.get("x-kyc-provider") ??
    req.headers.get("x-lanark-kyc-provider")
  )
    ?.trim()
    .toLowerCase()

  const candidate = fromHeader || fromQuery
  if (candidate) {
    const parsed = ExternalProviderSchema.safeParse(candidate)
    return parsed.success ? parsed.data : null
  }

  try {
    const json = JSON.parse(rawBody) as { provider?: unknown }
    const parsed = ExternalProviderSchema.safeParse(json?.provider)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export async function POST(req: Request) {
  let rawBody = ""
  try {
    rawBody = await req.text()
  } catch {
    return NextResponse.json(
      { ok: false, error: "Cuerpo de webhook ilegible." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const provider = resolveProviderCandidate(req, rawBody)
  if (!provider) {
    return NextResponse.json(
      { ok: false, error: "Proveedor de webhook KYC inválido o ausente." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const signatureHeader = extractSignatureHeader(req, provider)
  const adapter = getMerchantKycAdapter()
  const validSignature = adapter.verifyWebhookSignature({
    provider,
    rawBody,
    signatureHeader,
  })

  if (!validSignature) {
    return NextResponse.json(
      { ok: false, error: "Firma HMAC de webhook inválida o ausente." },
      { status: 401, headers: NO_STORE_HEADERS },
    )
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    return NextResponse.json(
      { ok: false, error: "Payload JSON de webhook inválido." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const parsedPayload = WebhookPayloadSchema.safeParse(parsedJson)
  if (!parsedPayload.success) {
    return NextResponse.json(
      {
        ok: false,
        error:
          parsedPayload.error.issues[0]?.message ?? "Evento de webhook KYC inválido.",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  if (parsedPayload.data.provider && parsedPayload.data.provider !== provider) {
    return NextResponse.json(
      { ok: false, error: "El proveedor del cuerpo no coincide con el encabezado/ruta." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  try {
    const { externalReferenceId, storeId, status, reviewerNotes } = parsedPayload.data
    const admin = createAdminClient()

    interface ExistingKycRecord {
      store_id: string
      review_status: StoreKycStatus
      external_reference_id: string | null
      reviewer_notes: string | null
      reviewed_at: string | null
    }

    let existing: ExistingKycRecord | null = null

    const { data: byRef } = await admin
      .from("store_kyc_records")
      .select("store_id, review_status, external_reference_id, reviewer_notes, reviewed_at")
      .eq("external_reference_id", externalReferenceId)
      .maybeSingle()

    if (byRef) {
      existing = byRef as ExistingKycRecord
    } else if (storeId) {
      const { data: byStore } = await admin
        .from("store_kyc_records")
        .select("store_id, review_status, external_reference_id, reviewer_notes, reviewed_at")
        .eq("store_id", storeId)
        .maybeSingle()
      if (byStore) {
        existing = byStore as ExistingKycRecord
      }
    }

    if (!existing) {
      return NextResponse.json(
        { ok: false, error: "Expediente KYC no encontrado para la referencia recibida." },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    // Idempotency: repeated delivery of identical terminal/current state is a safe no-op
    if (
      existing.review_status === status &&
      existing.external_reference_id === externalReferenceId
    ) {
      return NextResponse.json(
        {
          ok: true,
          idempotent: true,
          storeId: existing.store_id,
          status: existing.review_status,
        },
        { status: 200, headers: NO_STORE_HEADERS },
      )
    }

    // Protect against out-of-order webhook regression from verified -> pending/under_review
    if (
      existing.review_status === "verified" &&
      (status === "pending" || status === "under_review")
    ) {
      return NextResponse.json(
        {
          ok: true,
          idempotent: true,
          storeId: existing.store_id,
          status: existing.review_status,
        },
        { status: 200, headers: NO_STORE_HEADERS },
      )
    }

    const nowIso = new Date().toISOString()
    const isTerminalDecision = status === "verified" || status === "rejected"

    const { error: recordErr } = await admin
      .from("store_kyc_records")
      .update({
        kyc_provider: provider,
        external_reference_id: externalReferenceId,
        review_status: status,
        reviewer_notes: reviewerNotes ?? existing.reviewer_notes,
        reviewed_at: isTerminalDecision ? nowIso : existing.reviewed_at,
        updated_at: nowIso,
      })
      .eq("store_id", existing.store_id)

    if (recordErr) {
      console.error("[merchant/kyc/webhook] record update failed:", recordErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos actualizar el expediente KYC." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    // Sync stores.kyc_status; public_catalog unlocks ONLY when kyc_status === 'verified'
    const { error: storeErr } = await admin
      .from("stores")
      .update({
        kyc_status: status,
        tax_id: null,
        updated_at: nowIso,
      })
      .eq("id", existing.store_id)

    if (storeErr) {
      console.error("[merchant/kyc/webhook] store update failed:", storeErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos actualizar el estado de publicación del comercio." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        idempotent: false,
        storeId: existing.store_id,
        status,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc/webhook] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado procesando webhook KYC." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
