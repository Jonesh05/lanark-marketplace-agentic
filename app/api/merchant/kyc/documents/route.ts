import { randomUUID } from "node:crypto"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  KYC_SIGNED_URL_TTL_SECONDS,
  MAX_KYC_DOC_BYTES,
  MERCHANT_KYC_BUCKET,
  detectKycDocumentMime,
  isValidKycStoragePath,
  verifyReviewerToken,
} from "@/infrastructure/adapters/merchant-kyc"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE_HEADERS = { "Cache-Control": "no-store" }

const DocKindSchema = z.enum(["rut", "chamber"])

const GetDocumentQuerySchema = z.object({
  storeId: z.string().uuid("storeId debe ser un UUID válido."),
  docKind: DocKindSchema,
})

function extractReviewerToken(req: Request): string | null {
  const direct = req.headers.get("x-lanark-kyc-reviewer-token")?.trim()
  if (direct) return direct
  const authHeader = req.headers.get("authorization")?.trim()
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim()
  }
  return null
}

async function ensurePrivateKycBucket(
  admin: ReturnType<typeof createAdminClient>,
): Promise<void> {
  const { data: existing } = await admin.storage.getBucket(MERCHANT_KYC_BUCKET)
  if (existing) return
  await admin.storage.createBucket(MERCHANT_KYC_BUCKET, {
    public: false,
    fileSizeLimit: MAX_KYC_DOC_BYTES,
    allowedMimeTypes: ["application/pdf", "image/png", "image/jpeg", "image/webp"],
  })
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser()

    if (authErr || !user) {
      return NextResponse.json(
        { ok: false, error: "Inicia sesión para cargar documentos KYC." },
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
        { ok: false, error: "Solo cuentas de comercio pueden subir soportes KYC." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    const formData = await req.formData()
    const docKindParsed = DocKindSchema.safeParse(formData.get("docKind"))
    if (!docKindParsed.success) {
      return NextResponse.json(
        { ok: false, error: "Tipo de documento inválido (usa 'rut' o 'chamber')." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const isDraftRequest = formData.get("draft") === "true"

    const rawStoreId = formData.get("storeId")
    let requestedStoreId: string | null = null
    if (typeof rawStoreId === "string" && rawStoreId.trim()) {
      const storeIdParsed = z.string().uuid().safeParse(rawStoreId.trim())
      if (!storeIdParsed.success) {
        return NextResponse.json(
          { ok: false, error: "storeId debe ser un UUID válido." },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }
      requestedStoreId = storeIdParsed.data
    }

    const file = formData.get("file")
    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json(
        { ok: false, error: "Adjunta un archivo válido (RUT o Cámara de Comercio)." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    if (file.size > MAX_KYC_DOC_BYTES) {
      return NextResponse.json(
        { ok: false, error: "El documento supera el límite máximo de 5 MB." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength <= 0 || bytes.byteLength > MAX_KYC_DOC_BYTES) {
      return NextResponse.json(
        { ok: false, error: "El documento está vacío o supera el límite máximo de 5 MB." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const detected = detectKycDocumentMime(bytes)
    if (!detected) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Formato de archivo no permitido. Carga únicamente documentos PDF, PNG, JPG o WebP reales.",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    if (docKindParsed.data === "rut" && detected.mime !== "application/pdf") {
      return NextResponse.json(
        {
          ok: false,
          error: "El RUT debe cargarse únicamente en formato PDF real.",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const admin = createAdminClient()

    const storeQuery = admin
      .from("stores")
      .select("id, owner_id")
      .eq("owner_id", user.id)
    const { data: store } = requestedStoreId
      ? await storeQuery.eq("id", requestedStoreId).maybeSingle()
      : await storeQuery.order("created_at", { ascending: true }).limit(1).maybeSingle()

    if (requestedStoreId && !store) {
      return NextResponse.json(
        { ok: false, error: "Tienda no encontrada o sin permisos de propietario." },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    const { data: existingKyc } = store
      ? await admin
          .from("store_kyc_records")
          .select("store_id, review_status")
          .eq("store_id", store.id)
          .eq("owner_id", user.id)
          .maybeSingle()
      : { data: null }

    if (!isDraftRequest && existingKyc) {
      const reviewStatus =
        typeof existingKyc.review_status === "string"
          ? existingKyc.review_status.trim().toLowerCase()
          : ""
      if (
        reviewStatus === "verified" ||
        reviewStatus === "under_review" ||
        reviewStatus === "pending_review"
      ) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "No puedes reemplazar documentos KYC mientras tu expediente está verificado o en revisión.",
          },
          { status: 409, headers: NO_STORE_HEADERS },
        )
      }
    }

    const isPreOnboardingRut =
      docKindParsed.data === "rut" && (isDraftRequest || !store || !existingKyc)

    if (!isPreOnboardingRut) {
      if (!store) {
        return NextResponse.json(
          { ok: false, error: "Tienda no encontrada o sin permisos de propietario." },
          { status: 404, headers: NO_STORE_HEADERS },
        )
      }

      if (!existingKyc) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Primero registra el NIT de tu comercio y acepta la autorización Ley 1581 antes de cargar documentos.",
          },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }
    }

    await ensurePrivateKycBucket(admin)

    const objectPath = `${user.id}/${docKindParsed.data}-${randomUUID()}.${detected.ext}`
    if (!isValidKycStoragePath(objectPath, user.id)) {
      return NextResponse.json(
        { ok: false, error: "Ruta de almacenamiento inválida." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const { error: uploadErr } = await admin.storage
      .from(MERCHANT_KYC_BUCKET)
      .upload(objectPath, bytes, {
        contentType: detected.mime,
        upsert: false,
        cacheControl: "no-store",
      })

    if (uploadErr) {
      console.error("[merchant/kyc/documents POST] upload failed:", uploadErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos almacenar el documento KYC. Intenta de nuevo." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    if (!isDraftRequest && store && existingKyc) {
      const updatePayload =
        docKindParsed.data === "rut"
          ? { rut_storage_path: objectPath, updated_at: new Date().toISOString() }
          : { chamber_storage_path: objectPath, updated_at: new Date().toISOString() }

      const { error: updateErr } = await admin
        .from("store_kyc_records")
        .update(updatePayload)
        .eq("store_id", store.id)
        .eq("owner_id", user.id)

      if (updateErr) {
        console.error("[merchant/kyc/documents POST] DB update failed:", updateErr.message)
        return NextResponse.json(
          { ok: false, error: "No pudimos vincular el documento al expediente KYC." },
          { status: 500, headers: NO_STORE_HEADERS },
        )
      }
    }

    return NextResponse.json(
      {
        ok: true,
        storeId: store?.id ?? null,
        docKind: docKindParsed.data,
        storagePath: objectPath,
        mime: detected.mime,
        hasDocument: true,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc/documents POST] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado cargando documento KYC." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}

export async function GET(req: Request): Promise<NextResponse> {
  try {
    const url = new URL(req.url)

    // Reject full URLs or path overrides in GET parameters
    for (const value of url.searchParams.values()) {
      if (value.includes("://") || value.includes("..")) {
        return NextResponse.json(
          { ok: false, error: "Parámetros de consulta no permitidos." },
          { status: 400, headers: NO_STORE_HEADERS },
        )
      }
    }

    const queryParsed = GetDocumentQuerySchema.safeParse({
      storeId: url.searchParams.get("storeId"),
      docKind: url.searchParams.get("docKind"),
    })

    if (!queryParsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error:
            queryParsed.error.issues[0]?.message ??
            "Parámetros storeId y docKind inválidos.",
        },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    const { storeId, docKind } = queryParsed.data
    const admin = createAdminClient()

    const isTokenReviewer = verifyReviewerToken(extractReviewerToken(req))
    let callerId: string | null = null
    let isRoleReviewer = false

    if (!isTokenReviewer) {
      const supabase = await createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()

      if (!user) {
        return NextResponse.json(
          { ok: false, error: "Inicia sesión para consultar soportes KYC." },
          { status: 401, headers: NO_STORE_HEADERS },
        )
      }

      callerId = user.id
      const { data: profile } = await admin
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle()

      const role = typeof profile?.role === "string" ? profile.role.toLowerCase() : ""
      isRoleReviewer = role === "admin" || role === "kyc_reviewer"
    }

    const { data: kycRecord, error: kycErr } = await admin
      .from("store_kyc_records")
      .select("store_id, owner_id, rut_storage_path, chamber_storage_path")
      .eq("store_id", storeId)
      .maybeSingle()

    if (kycErr || !kycRecord) {
      return NextResponse.json(
        { ok: false, error: "Expediente KYC no encontrado." },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    const isOwner = callerId !== null && kycRecord.owner_id === callerId
    if (!isTokenReviewer && !isRoleReviewer && !isOwner) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para acceder a documentos KYC de este comercio." },
        { status: 403, headers: NO_STORE_HEADERS },
      )
    }

    const storagePath =
      docKind === "rut"
        ? (kycRecord.rut_storage_path as string | null)
        : (kycRecord.chamber_storage_path as string | null)

    if (!storagePath) {
      return NextResponse.json(
        { ok: false, error: "El documento solicitado aún no ha sido cargado." },
        { status: 404, headers: NO_STORE_HEADERS },
      )
    }

    if (!isValidKycStoragePath(storagePath, kycRecord.owner_id as string)) {
      return NextResponse.json(
        { ok: false, error: "Ruta de documento KYC inválida." },
        { status: 400, headers: NO_STORE_HEADERS },
      )
    }

    // Issue strict 60-second signed URL after backend permission verification
    const { data: signed, error: signErr } = await admin.storage
      .from(MERCHANT_KYC_BUCKET)
      .createSignedUrl(storagePath, KYC_SIGNED_URL_TTL_SECONDS)

    if (signErr || !signed?.signedUrl) {
      console.error("[merchant/kyc/documents GET] signed URL error:", signErr?.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos generar la URL temporal del documento." },
        { status: 500, headers: NO_STORE_HEADERS },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        storeId,
        docKind,
        signedUrl: signed.signedUrl,
        expiresInSeconds: KYC_SIGNED_URL_TTL_SECONDS,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    )
  } catch (err) {
    console.error(
      "[merchant/kyc/documents GET] unexpected error:",
      err instanceof Error ? err.message : String(err),
    )
    return NextResponse.json(
      { ok: false, error: "Error inesperado generando enlace temporal KYC." },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
