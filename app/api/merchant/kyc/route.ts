import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { ColombianNit } from "@/domain/value-objects/colombian-nit"
import type {
  MerchantKycProvider,
  MerchantKycSummary,
  StoreKycStatus,
} from "@/domain/ports/merchant-kyc.port"
import { getLocationAdapter } from "@/infrastructure/adapters/location"
import {
  getMerchantKycAdapter,
  verifyReviewerToken,
} from "@/infrastructure/adapters/merchant-kyc"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = { "Cache-Control": "no-store" }

const PostKycSubmissionSchema = z
  .object({
    storeId: z.string().uuid("storeId debe ser un UUID válido."),
    nit: z
      .string()
      .trim()
      .min(7, "Ingresa un NIT válido con dígito de verificación.")
      .max(25, "El NIT es demasiado largo."),
    countryCode: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => /^[A-Z]{2}$/.test(v), {
        message: "Código de país ISO-2 inválido.",
      }),
    departmentCode: z
      .string()
      .trim()
      .regex(/^\d{2}$/, "Código de departamento DIVIPOLA inválido (2 dígitos)."),
    municipalityCode: z
      .string()
      .trim()
      .regex(/^\d{5}$/, "Código de municipio DIVIPOLA inválido (5 dígitos)."),
    acceptLey1581: z.literal(true, {
      error: "Debes autorizar el tratamiento de datos bajo la Ley 1581 de 2012.",
    }),
    consentVersion: z.string().trim().min(2).max(40).default("CO-LEY1581-V1"),
    provider: z
      .enum(["lanark_internal", "truora", "verifik", "metamap"])
      .optional(),
  })
  .refine((data) => data.municipalityCode.startsWith(data.departmentCode), {
    path: ["municipalityCode"],
    message: "El municipio DIVIPOLA no pertenece al departamento seleccionado.",
  })

const PatchKycDecisionSchema = z.object({
  storeId: z.string().uuid("storeId debe ser un UUID válido."),
  decision: z.enum(["verified", "rejected"]),
  reviewerNotes: z.string().trim().max(500).nullable().optional(),
})

interface StoreKycSafeRow {
  store_id: string
  owner_id: string
  review_status: StoreKycStatus
  tax_id_masked: string
  kyc_provider: MerchantKycProvider
  rut_storage_path: string | null
  chamber_storage_path: string | null
  ley_1581_consent_version: string
  ley_1581_consented_at: string
  reviewer_notes: string | null
  reviewed_at: string | null
  updated_at: string
}

function toSummary(row: StoreKycSafeRow): MerchantKycSummary {
  return {
    storeId: row.store_id,
    reviewStatus: row.review_status,
    maskedNit: row.tax_id_masked,
    provider: row.kyc_provider,
    hasRutDocument: Boolean(row.rut_storage_path),
    hasChamberDocument: Boolean(row.chamber_storage_path),
    ley1581ConsentVersion: row.ley_1581_consent_version,
    ley1581ConsentedAt: row.ley_1581_consented_at,
    updatedAt: row.updated_at,
  }
}

function extractReviewerToken(req: Request): string | null {
  const direct = req.headers.get("x-lanark-kyc-reviewer-token")?.trim()
  if (direct) return direct
  const authHeader = req.headers.get("authorization")?.trim()
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim()
  }
  return null
}

export async function GET() {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser()

    if (authErr || !user) {
      return NextResponse.json(
        { ok: false, error: "Inicia sesión para consultar el estado KYC de tu comercio." },
        { status: 401, headers: NO_STORE_HEADERS },
      )
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()

    if (profile?.role !== "shopkeeper") {
      return NextResponse.json(
        { ok: false, error: "Solo cuentas de comercio pueden consultar KYC mercantil." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    const admin = createAdminClient()
    const [{ data: store }, { data: kycRow, error: kycErr }] = await Promise.all([
      admin
        .from("stores")
        .select("id, name, kyc_status, country_code, department_code, municipality_code")
        .eq("owner_id", user.id)
        .maybeSingle(),
      admin
        .from("store_kyc_records")
        .select(
          "store_id, owner_id, review_status, tax_id_masked, kyc_provider, rut_storage_path, chamber_storage_path, ley_1581_consent_version, ley_1581_consented_at, reviewer_notes, reviewed_at, updated_at",
        )
        .eq("owner_id", user.id)
        .maybeSingle(),
    ])

    if (kycErr) {
      console.error("[merchant/kyc GET] query failed:", kycErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos consultar el estado KYC de tu comercio." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    const adapter = getMerchantKycAdapter()
    const safeRow = kycRow as StoreKycSafeRow | null

    return NextResponse.json(
      {
        ok: true,
        store: store
          ? {
              id: store.id,
              name: store.name,
              kycStatus: store.kyc_status ?? "pending",
              countryCode: store.country_code ?? "CO",
              departmentCode: store.department_code ?? null,
              municipalityCode: store.municipality_code ?? null,
            }
          : null,
        kyc: safeRow ? toSummary(safeRow) : null,
        reviewerNotes: safeRow?.reviewer_notes ?? null,
        reviewedAt: safeRow?.reviewed_at ?? null,
        providers: adapter.listProviderStatuses(),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc GET] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado consultando KYC mercantil." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}

export async function POST(req: Request) {
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      { ok: false, error: "Cuerpo JSON inválido." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const parsed = PostKycSubmissionSchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Datos de solicitud KYC inválidos.",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser()

    if (authErr || !user) {
      return NextResponse.json(
        { ok: false, error: "Inicia sesión para enviar tu verificación comercial." },
        { status: 401, headers: NO_STORE_HEADERS },
      )
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()

    if (profile?.role !== "shopkeeper") {
      return NextResponse.json(
        { ok: false, error: "Solo cuentas de comercio pueden registrar KYC mercantil." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    const {
      storeId,
      nit,
      countryCode,
      departmentCode,
      municipalityCode,
      consentVersion,
      provider: requestedProvider,
    } = parsed.data

    const admin = createAdminClient()

    // 1. Verify store ownership
    const { data: store, error: storeErr } = await admin
      .from("stores")
      .select("id, owner_id")
      .eq("id", storeId)
      .maybeSingle()

    if (storeErr || !store || store.owner_id !== user.id) {
      return NextResponse.json(
        { ok: false, error: "Tienda no encontrada o sin permisos de propietario." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    // 2. Enforce progressive territory governance (country must be ACTIVE)
    const { data: territoryConfig, error: territoryErr } = await admin
      .from("territory_compliance_configs")
      .select("country_code, status")
      .eq("country_code", countryCode)
      .maybeSingle()

    if (territoryErr || !territoryConfig || territoryConfig.status !== "ACTIVE") {
      return NextResponse.json(
        {
          ok: false,
          error: `El territorio ${countryCode} aún no está habilitado por cumplimiento regulatorio. Actualmente LANARK opera exclusivamente en Colombia (CO).`,
        },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    // 3. Validate DANE DIVIPOLA department & municipality
    const locationAdapter = getLocationAdapter()
    const [department, municipality] = await Promise.all([
      locationAdapter.getDepartment(departmentCode),
      locationAdapter.getMunicipality(municipalityCode),
    ])

    if (!department || !municipality || municipality.departmentCode !== department.code) {
      return NextResponse.json(
        {
          ok: false,
          error: "Departamento o municipio DIVIPOLA inválido para Colombia.",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    // 4. Validate Colombian NIT with DIAN Modulo-11 verification digit
    const parsedNit = ColombianNit.safeParse(nit)
    if (!parsedNit.ok) {
      return NextResponse.json(
        { ok: false, error: parsedNit.error },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    // 5. Validate KYC provider availability
    const adapter = getMerchantKycAdapter()
    const provider: MerchantKycProvider = requestedProvider ?? "lanark_internal"
    if (!adapter.getProviderStatus(provider).configured) {
      return NextResponse.json(
        {
          ok: false,
          error: `El proveedor de verificación ${provider} no está configurado en este entorno.`,
        },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    // 6. Encrypt NIT (AES-256-GCM) and compute salted HMAC-SHA256 hash
    const encryptedRecord = adapter.encryptNitRecord(parsedNit.value.formatted)

    // Ensure the NIT hash is not already bound to a different store
    const { data: hashOwner } = await admin
      .from("store_kyc_records")
      .select("store_id")
      .eq("tax_id_hash", encryptedRecord.hash)
      .maybeSingle()

    if (hashOwner && hashOwner.store_id !== store.id) {
      return NextResponse.json(
        { ok: false, error: "Este NIT ya se encuentra registrado en otro comercio." },
        { status: 409, headers: NO_STORE_HEADERS },
      )
    }

    const nowIso = new Date().toISOString()

    // 7. Upsert private store_kyc_records
    const { data: savedRow, error: upsertErr } = await admin
      .from("store_kyc_records")
      .upsert(
        {
          store_id: store.id,
          owner_id: user.id,
          tax_id_encrypted: encryptedRecord.taxIdEncrypted,
          tax_id_iv: encryptedRecord.taxIdIv,
          tax_id_auth_tag: encryptedRecord.taxIdAuthTag,
          tax_id_salt: encryptedRecord.taxIdSalt,
          tax_id_hash: encryptedRecord.hash,
          tax_id_masked: encryptedRecord.masked,
          kyc_provider: provider,
          ley_1581_consent_version: consentVersion,
          ley_1581_consented_at: nowIso,
          review_status: "under_review",
          updated_at: nowIso,
        },
        { onConflict: "store_id" },
      )
      .select(
        "store_id, owner_id, review_status, tax_id_masked, kyc_provider, rut_storage_path, chamber_storage_path, ley_1581_consent_version, ley_1581_consented_at, reviewer_notes, reviewed_at, updated_at",
      )
      .single()

    if (upsertErr || !savedRow) {
      console.error("[merchant/kyc POST] upsert failed:", upsertErr?.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos guardar el registro KYC del comercio." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    // 8. Update store territory & KYC gatekeeper, clearing any legacy plaintext tax_id
    const { error: storeUpdateErr } = await admin
      .from("stores")
      .update({
        kyc_status: "under_review",
        country_code: countryCode,
        department_code: department.code,
        municipality_code: municipality.code,
        city: municipality.name,
        tax_id: null,
        updated_at: nowIso,
      })
      .eq("id", store.id)
      .eq("owner_id", user.id)

    if (storeUpdateErr) {
      console.error("[merchant/kyc POST] store update failed:", storeUpdateErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos actualizar el estado KYC de tu tienda." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        kyc: toSummary(savedRow as StoreKycSafeRow),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc POST] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado procesando la solicitud KYC." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}

export async function PATCH(req: Request) {
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      { ok: false, error: "Cuerpo JSON inválido." },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const parsed = PatchKycDecisionSchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Solicitud de revisión KYC inválida.",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  try {
    const admin = createAdminClient()
    let authorized = verifyReviewerToken(extractReviewerToken(req))

    if (!authorized) {
      const supabase = await createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()

      if (!user) {
        return NextResponse.json(
          { ok: false, error: "Se requiere autorización de revisor KYC." },
          { status: 401, headers: NO_STORE_HEADERS },
        )
      }

      const { data: profile } = await admin
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle()

      const role = typeof profile?.role === "string" ? profile.role.toLowerCase() : ""
      if (role === "admin" || role === "kyc_reviewer") {
        authorized = true
      }
    }

    if (!authorized) {
      return NextResponse.json(
        { ok: false, error: "No tienes permisos para aprobar o rechazar KYC mercantil." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    const { storeId, decision, reviewerNotes } = parsed.data
    const { data: existing } = await admin
      .from("store_kyc_records")
      .select("store_id")
      .eq("store_id", storeId)
      .maybeSingle()

    if (!existing) {
      return NextResponse.json(
        { ok: false, error: "No existe un registro KYC para la tienda indicada." },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    const nowIso = new Date().toISOString()
    const normalizedNotes = reviewerNotes ?? null

    const { error: recordErr } = await admin
      .from("store_kyc_records")
      .update({
        review_status: decision,
        reviewer_notes: normalizedNotes,
        reviewed_at: nowIso,
        updated_at: nowIso,
      })
      .eq("store_id", storeId)

    if (recordErr) {
      console.error("[merchant/kyc PATCH] record update failed:", recordErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos actualizar el estado de revisión KYC." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    const { error: storeErr } = await admin
      .from("stores")
      .update({
        kyc_status: decision,
        tax_id: null,
        updated_at: nowIso,
      })
      .eq("id", storeId)

    if (storeErr) {
      console.error("[merchant/kyc PATCH] store update failed:", storeErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos sincronizar el estado KYC de la tienda." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        storeId,
        reviewStatus: decision,
        reviewedAt: nowIso,
        reviewerNotes: normalizedNotes,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc PATCH] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado aplicando decisión KYC." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
