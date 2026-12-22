import { randomUUID } from "node:crypto"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { fetchAndOptimizeRemoteImage } from "@/infrastructure/media/safe-remote-image"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const PRODUCT_MEDIA_BUCKET = "product-media"
const MAX_BATCH_SIZE = 10

const IngestRequestSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        sourceUrl: z.string().trim().url().max(1000),
      }),
    )
    .min(1)
    .max(MAX_BATCH_SIZE),
})

interface IngestItemOutcome {
  productId: string
  status: "optimized" | "low_resolution" | "failed"
  imageUrl?: string
  thumbnailUrl?: string
  error?: string
}

async function ensureProductMediaBucket(admin: ReturnType<typeof createAdminClient>): Promise<string> {
  const { data: existing } = await admin.storage.getBucket(PRODUCT_MEDIA_BUCKET)
  if (existing) return PRODUCT_MEDIA_BUCKET
  const { error } = await admin.storage.createBucket(PRODUCT_MEDIA_BUCKET, {
    public: true,
    fileSizeLimit: 5 * 1024 * 1024,
    allowedMimeTypes: ["image/webp", "image/png", "image/jpeg"],
  })
  if (error) {
    // Graceful fallback to existing store-assets bucket if creation is restricted
    return "store-assets"
  }
  return PRODUCT_MEDIA_BUCKET
}

/** Best-effort audit of the job row; columns match sql/2026_12_21_pricing_discounts_and_guards.sql. */
async function markMediaJob(
  admin: ReturnType<typeof createAdminClient>,
  productId: string,
  shopkeeperId: string,
  patch: { status: "completed" | "failed"; low_resolution?: boolean; error_code: string | null },
): Promise<void> {
  const { error } = await admin
    .from("product_media_import_jobs")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("product_id", productId)
    .eq("shopkeeper_id", shopkeeperId)
    .eq("status", "pending")
  if (error) {
    console.error("[catalog-import/ingest-media] job audit failed", { code: error.code })
  }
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
        { ok: false, error: "Debes iniciar sesión para optimizar imágenes." },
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
        { ok: false, error: "Solo cuentas de comercio pueden optimizar imágenes del catálogo." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      )
    }

    const rawBody: unknown = await req.json().catch(() => null)
    const parsed = IngestRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Lista de imágenes inválida (máximo 10 por lote)." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      )
    }

    const requestedIds = [...new Set(parsed.data.items.map((item) => item.productId))]
    const { data: ownedRows, error: ownerErr } = await supabase
      .from("products")
      .select("id")
      .eq("shopkeeper_id", user.id)
      .in("id", requestedIds)

    if (ownerErr) {
      return NextResponse.json(
        { ok: false, error: "No pudimos verificar los productos de tu comercio." },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      )
    }

    const ownedIds = new Set((ownedRows ?? []).map((row) => String(row.id)))
    const admin = createAdminClient()
    const bucket = await ensureProductMediaBucket(admin)

    const results: IngestItemOutcome[] = []
    for (const item of parsed.data.items) {
      if (!ownedIds.has(item.productId)) {
        results.push({ productId: item.productId, status: "failed", error: "forbidden_product" })
        continue
      }

      try {
        const optimized = await fetchAndOptimizeRemoteImage(item.sourceUrl)
        const assetUuid = randomUUID()
        const cardPath = `${user.id}/${assetUuid}-card.webp`
        const thumbPath = `${user.id}/${assetUuid}-thumb.webp`

        const [cardUpload, thumbUpload] = await Promise.all([
          admin.storage.from(bucket).upload(cardPath, optimized.cardWebp, {
            contentType: "image/webp",
            upsert: true,
            cacheControl: "31536000",
          }),
          admin.storage.from(bucket).upload(thumbPath, optimized.thumbWebp, {
            contentType: "image/webp",
            upsert: true,
            cacheControl: "31536000",
          }),
        ])

        if (cardUpload.error || thumbUpload.error) {
          results.push({ productId: item.productId, status: "failed", error: "storage_upload_failed" })
          continue
        }

        const imageUrl = admin.storage.from(bucket).getPublicUrl(cardPath).data.publicUrl
        const thumbnailUrl = admin.storage.from(bucket).getPublicUrl(thumbPath).data.publicUrl

        const { error: updateErr } = await supabase
          .from("products")
          .update({ image_url: imageUrl, thumbnail_url: thumbnailUrl })
          .eq("id", item.productId)
          .eq("shopkeeper_id", user.id)

        if (updateErr) {
          results.push({ productId: item.productId, status: "failed", error: "product_update_failed" })
          continue
        }

        const status = optimized.lowResolution ? "low_resolution" : "optimized"
        await markMediaJob(admin, item.productId, user.id, {
          status: "completed",
          low_resolution: optimized.lowResolution,
          error_code: null,
        })

        results.push({
          productId: item.productId,
          status,
          imageUrl,
          thumbnailUrl,
        })
      } catch (err) {
        const reason = err instanceof Error ? err.message : "ingest_failed"
        await markMediaJob(admin, item.productId, user.id, {
          status: "failed",
          error_code: reason.slice(0, 60),
        })
        results.push({ productId: item.productId, status: "failed", error: reason })
      }
    }

    return NextResponse.json(
      { ok: true, results },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  } catch (err) {
    console.error("[catalog-import/ingest-media] error:", err)
    return NextResponse.json(
      { ok: false, error: "No pudimos procesar el lote de imágenes." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }
}
