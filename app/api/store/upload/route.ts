import { randomUUID } from "node:crypto"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STORE_ASSETS_BUCKET = "store-assets"
const MAX_BRAND_UPLOAD_BYTES = 2 * 1024 * 1024 // 2 MB
const MAX_PRODUCT_UPLOAD_BYTES = 5 * 1024 * 1024 // 5 MB

const UploadKindSchema = z.enum(["logo", "banner", "product"])

type VerifiedImageFormat = {
  mime: "image/png" | "image/jpeg" | "image/webp"
  ext: "png" | "jpg" | "webp"
}

/**
 * Inspects file magic bytes instead of trusting client Content-Type or filename
 * extensions, blocking disguised SVGs/HTML/scripts from public storage.
 */
function detectImageFormat(bytes: Uint8Array): VerifiedImageFormat | null {
  if (bytes.length < 12) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { mime: "image/png", ext: "png" }
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" }
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" }
  }

  return null
}

async function ensureStoreAssetsBucket(admin: ReturnType<typeof createAdminClient>) {
  const { data: existing } = await admin.storage.getBucket(STORE_ASSETS_BUCKET)
  if (existing) return
  await admin.storage.createBucket(STORE_ASSETS_BUCKET, {
    public: true,
    fileSizeLimit: MAX_PRODUCT_UPLOAD_BYTES,
    allowedMimeTypes: ["image/png", "image/jpeg", "image/webp"],
  })
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser()

    if (authErr || !user) {
      return NextResponse.json(
        { ok: false, error: "Inicia sesión para subir imágenes de tu tienda." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      )
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()

    if (profile?.role !== "shopkeeper") {
      return NextResponse.json(
        { ok: false, error: "Solo cuentas de comercio pueden subir imágenes de tienda y catálogo." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      )
    }

    const formData = await req.formData()
    const kindParsed = UploadKindSchema.safeParse(formData.get("kind"))
    if (!kindParsed.success) {
      return NextResponse.json(
        { ok: false, error: "Tipo de archivo inválido (usa logo, banner o product)." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const file = formData.get("file")
    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json(
        { ok: false, error: "Selecciona una imagen válida." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const maxBytes = kindParsed.data === "product" ? MAX_PRODUCT_UPLOAD_BYTES : MAX_BRAND_UPLOAD_BYTES
    if (file.size > maxBytes) {
      return NextResponse.json(
        {
          ok: false,
          error:
            kindParsed.data === "product"
              ? "La imagen supera el límite de 5 MB."
              : "La imagen supera el límite de 2 MB.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    const detected = detectImageFormat(bytes)
    if (!detected) {
      return NextResponse.json(
        { ok: false, error: "Formato no permitido. Usa únicamente PNG, JPG o WebP reales." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const admin = createAdminClient()
    await ensureStoreAssetsBucket(admin)

    const objectPath = `${user.id}/${kindParsed.data}-${randomUUID()}.${detected.ext}`
    const { error: uploadErr } = await admin.storage
      .from(STORE_ASSETS_BUCKET)
      .upload(objectPath, bytes, {
        contentType: detected.mime,
        upsert: true,
        cacheControl: "31536000",
      })

    if (uploadErr) {
      console.error("[store/upload] storage upload failed:", uploadErr.message)
      return NextResponse.json(
        { ok: false, error: "No pudimos guardar la imagen. Intenta de nuevo." },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      )
    }

    const { data: pub } = admin.storage
      .from(STORE_ASSETS_BUCKET)
      .getPublicUrl(objectPath)

    return NextResponse.json(
      { ok: true, url: pub.publicUrl, kind: kindParsed.data },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  } catch (err) {
    console.error("[store/upload] unexpected error:", err)
    return NextResponse.json(
      { ok: false, error: "No pudimos procesar la imagen." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
