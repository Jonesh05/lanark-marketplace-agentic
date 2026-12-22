"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { parseCopPrice } from "@/lib/catalog-import/price"
import { productUnitPriceWei } from "@/lib/pricing"
import { USDM_DECIMALS } from "@/lib/celo"
import { formatUnits } from "viem"
import {
  computeCreatePayloadFingerprint,
  normalizeIdempotencyKey,
  normalizeProductSku,
  normalizeProductVariant,
} from "@/domain/value-objects/product-write-identity"
import {
  MAX_PRODUCT_PRICE_COP,
  MIN_PRODUCT_PRICE_COP,
  normalizeProductIdentityKey,
  roundUpCopToStep,
} from "@/domain/value-objects/seller-onboarding"
import {
  computePromotionalPrice,
  MAX_PROMO_DURATION_DAYS,
  MAX_SHOPKEEPER_DISCOUNT_PCT,
  MIN_DISPLAY_DISCOUNT_PCT,
} from "@/domain/value-objects/promotional-pricing"
import { executeProtectedProductCreate } from "@/application/catalog/product-write-guard"
import { auditProductPublicationCompleteness } from "@/application/catalog/publication-completeness-audit"

// zod's own messages are English; the merchant gets one plain sentence per field.
const FIELD_ERRORS: Record<string, string> = {
  id: "No encontramos ese producto.",
  title: "El nombre debe tener entre 2 y 120 caracteres.",
  description: "La descripción puede tener máximo 800 caracteres.",
  image_url: "El enlace de la imagen no es válido. Debe empezar por https://",
  price: "Escribe el precio.",
  stock: "El stock debe ser un número entero, de 0 en adelante.",
  currency: "La moneda debe ser COP o USD.",
  sku: "El SKU solo puede tener letras, números, puntos, guiones o guion bajo (máximo 40 caracteres).",
  variant: "La variante puede tener máximo 80 caracteres.",
  category: "La categoría puede tener máximo 80 caracteres.",
  subcategory: "La subcategoría puede tener máximo 80 caracteres.",
  season_tag: "La temporada puede tener máximo 60 caracteres.",
  discount_percentage: `El descuento debe ser 0 o estar entre ${MIN_DISPLAY_DISCOUNT_PCT}% y ${MAX_SHOPKEEPER_DISCOUNT_PCT}%.`,
  promo_ends_at: `La fecha de vencimiento del descuento debe estar en los próximos ${MAX_PROMO_DURATION_DAYS} días.`,
  idempotency_key: "La clave de idempotencia no es válida.",
}

function inputError(error: z.ZodError): string {
  return FIELD_ERRORS[String(error.issues[0]?.path[0])] ?? "Revisa los datos del producto."
}

type ListingPrice = { ok: true; cents: number } | { ok: false; message: string }

/**
 * Price text typed by the merchant -> integer cents. COP goes through the
 * shared es-CO parser ("12.500" is twelve thousand five hundred pesos),
 * enforces the $50 COP minimum (blocking $0 and $0.01), and rounds up to the
 * nearest $50 COP step (`$1.992 -> $2.000`). Other currencies keep plain
 * decimal format (`12.50`).
 */
function parseListingPrice(raw: string, currency: string): ListingPrice {
  if (currency === "COP") {
    // The edit form prints whole pesos as "12500.00"; read that as no centavos.
    const result = parseCopPrice(raw.replace(/^(\d+)\.00$/, "$1"))
    if (!result.ok) {
      return { ok: false, message: result.message }
    }
    const rawCop = result.priceCents / 100
    if (rawCop < MIN_PRODUCT_PRICE_COP) {
      return {
        ok: false,
        message: `El precio mínimo por producto es de $${MIN_PRODUCT_PRICE_COP} COP (en múltiplos de $50 COP).`,
      }
    }
    const roundedCop = roundUpCopToStep(rawCop)
    if (roundedCop > MAX_PRODUCT_PRICE_COP) {
      return {
        ok: false,
        message: "El precio máximo permitido por producto es de $20.000.000 COP.",
      }
    }
    return { ok: true, cents: Math.round(roundedCop * 100) }
  }
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw)
  if (!match) {
    return { ok: false, message: "Escribe el precio solo con números, por ejemplo 12.50." }
  }
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  if (cents <= 0) return { ok: false, message: "El precio no puede ser cero." }
  return { ok: true, cents }
}

interface ActiveProductIdentityRow {
  id?: unknown
  title?: unknown
  variant?: unknown
  sku?: unknown
  idempotency_key?: unknown
}

function isMissingColumnDbError(
  error: { code?: string | null; message?: string | null } | null,
  columns: ReadonlyArray<string>,
): boolean {
  if (!error) return false
  if (error.code !== "42703" && error.code !== "PGRST204") return false
  const text = (error.message ?? "").toLowerCase()
  return columns.some((col) => new RegExp(`\\b${col}\\b`).test(text))
}

async function findDuplicateActiveProductByIdentity(params: {
  supabase: Awaited<ReturnType<typeof createClient>>
  storeId: string
  shopkeeperId: string
  title: string
  variant: string | null
  sku?: string | null
  excludeProductId?: string
  idempotencyKey?: string | null
}): Promise<
  | { ok: true; duplicateProductId: string | null; reason?: "sku" | "title" }
  | { ok: false; error: string }
> {
  const {
    supabase,
    storeId,
    shopkeeperId,
    title,
    variant,
    sku,
    excludeProductId,
    idempotencyKey,
  } = params

  const queryColumns = async (columns: string) =>
    supabase
      .from("products")
      .select(columns)
      .eq("store_id", storeId)
      .eq("shopkeeper_id", shopkeeperId)
      .eq("active", true)

  let response = await queryColumns("id,title,variant,sku,idempotency_key")
  if (
    response.error &&
    isMissingColumnDbError(response.error, ["idempotency_key", "variant", "sku"])
  ) {
    if (isMissingColumnDbError(response.error, ["variant"])) {
      response = await queryColumns("id,title")
    } else {
      response = await queryColumns("id,title,variant")
      if (response.error && isMissingColumnDbError(response.error, ["variant"])) {
        response = await queryColumns("id,title")
      }
    }
  }

  if (response.error) {
    console.error("[products] duplicate identity preflight failed", {
      code: response.error.code,
    })
    return {
      ok: false,
      error: "No pudimos verificar si el producto ya existe en tu tienda. Inténtalo otra vez.",
    }
  }

  const rows = Array.isArray(response.data)
    ? (response.data as ActiveProductIdentityRow[])
    : []
  const targetIdentityKey = normalizeProductIdentityKey(title, variant)
  const normalizedTargetSku = sku ? sku.trim().toLowerCase() : null
  const normalizedTargetVariant = (variant ?? "").trim().toLowerCase()

  for (const row of rows) {
    const rowId = typeof row.id === "string" ? row.id : null
    if (!rowId) continue
    if (excludeProductId && rowId === excludeProductId) continue

    const rowIdempotencyKey =
      typeof row.idempotency_key === "string" ? row.idempotency_key : null
    if (idempotencyKey && rowIdempotencyKey === idempotencyKey) {
      // Allow cold idempotent replay of the exact same request key.
      continue
    }

    const rowVariant = typeof row.variant === "string" ? row.variant : null
    if (normalizedTargetSku !== null && typeof row.sku === "string") {
      if (
        row.sku.trim().toLowerCase() === normalizedTargetSku &&
        (rowVariant ?? "").trim().toLowerCase() === normalizedTargetVariant
      ) {
        return { ok: true, duplicateProductId: rowId, reason: "sku" }
      }
    }

    const rowTitle = typeof row.title === "string" ? row.title : ""
    if (!rowTitle) continue

    if (normalizeProductIdentityKey(rowTitle, rowVariant) === targetIdentityKey) {
      return { ok: true, duplicateProductId: rowId, reason: "title" }
    }
  }

  return { ok: true, duplicateProductId: null }
}

function parsePromoEndsAt(
  raw: string | undefined | null,
): { ok: true; iso: string | null } | { ok: false; message: string } {
  const trimmed = (raw ?? "").trim()
  if (!trimmed) return { ok: true, iso: null }
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T23:59:59.999Z`
    : trimmed
  const ms = Date.parse(isoCandidate)
  if (!Number.isFinite(ms)) {
    return { ok: false, message: "La fecha de vencimiento del descuento no es válida." }
  }
  const now = Date.now()
  if (ms <= now) {
    return { ok: false, message: "La fecha de vencimiento del descuento debe ser futura." }
  }
  const maxMs = now + MAX_PROMO_DURATION_DAYS * 24 * 60 * 60 * 1000
  if (ms > maxMs) {
    return {
      ok: false,
      message: `La vigencia del descuento puede ser de máximo ${MAX_PROMO_DURATION_DAYS} días.`,
    }
  }
  return { ok: true, iso: new Date(ms).toISOString() }
}

function parseDiscountPercentInput(
  raw: string | number | undefined | null,
): { ok: true; pct: number } | { ok: false; message: string } {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { ok: true, pct: 0 }
  }
  const parsed = Number(String(raw).trim().replace("%", "").replace(",", "."))
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return { ok: false, message: "El porcentaje de descuento debe ser un número entero." }
  }
  if (parsed === 0) return { ok: true, pct: 0 }
  if (parsed < MIN_DISPLAY_DISCOUNT_PCT || parsed > MAX_SHOPKEEPER_DISCOUNT_PCT) {
    return {
      ok: false,
      message: `El descuento debe estar entre ${MIN_DISPLAY_DISCOUNT_PCT}% y ${MAX_SHOPKEEPER_DISCOUNT_PCT}% (o 0 para quitarlo).`,
    }
  }
  return { ok: true, pct: parsed }
}

const ProductInput = z.object({
  title: z.string().min(2).max(120),
  description: z.string().max(800).optional(),
  image_url: z.string().url().optional().or(z.literal("")),
  // typed by the merchant in the listing currency; parseListingPrice turns it into cents
  price: z.string().trim().min(1).max(40),
  stock: z.coerce.number().int().min(0),
  currency: z.enum(["COP", "USD"]).default("COP"),
  sku: z.string().optional(),
  variant: z.string().optional(),
  category: z.string().max(80).optional(),
  subcategory: z.string().max(80).optional(),
  season_tag: z.string().max(60).optional(),
  discount_percentage: z.union([z.string(), z.number()]).optional(),
  promo_ends_at: z.string().max(40).optional(),
  idempotency_key: z.string().optional(),
})

export async function createProduct(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const parsed = ProductInput.safeParse({
    title: formData.get("title"),
    description: formData.get("description") ?? "",
    image_url: formData.get("image_url") ?? "",
    price: formData.get("price"),
    stock: formData.get("stock"),
    currency: formData.get("currency") ?? "COP",
    sku: formData.get("sku") ?? undefined,
    variant: formData.get("variant") ?? undefined,
    category: formData.get("category") ?? undefined,
    subcategory: formData.get("subcategory") ?? undefined,
    season_tag: formData.get("season_tag") ?? undefined,
    discount_percentage: formData.get("discount_percentage") ?? undefined,
    promo_ends_at: formData.get("promo_ends_at") ?? undefined,
    idempotency_key: formData.get("idempotency_key") ?? undefined,
  })
  if (!parsed.success) {
    return { ok: false as const, error: inputError(parsed.error) }
  }

  const normalizedSku = normalizeProductSku(parsed.data.sku)
  if (!normalizedSku.ok) {
    return { ok: false as const, error: normalizedSku.error }
  }
  const normalizedVariant = normalizeProductVariant(parsed.data.variant)
  if (!normalizedVariant.ok) {
    return { ok: false as const, error: normalizedVariant.error }
  }
  const normalizedIdempotencyKey = normalizeIdempotencyKey(parsed.data.idempotency_key)
  if (!normalizedIdempotencyKey.ok) {
    return { ok: false as const, error: normalizedIdempotencyKey.error }
  }

  // Ensure shopkeeper role
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single()
  if (profile?.role !== "shopkeeper") {
    // Role-lock: a client cannot silently self-promote to shopkeeper just by
    // posting a product. Selling requires explicit shopkeeper registration so
    // the seller and client surfaces stay strictly separated (BIZ-01).
    return {
      ok: false as const,
      error: "Debes registrarte como vendedor para publicar productos.",
    }
  }

  const price = parseListingPrice(parsed.data.price, parsed.data.currency)
  if (!price.ok) return { ok: false as const, error: price.message }
  const discountCheck = parseDiscountPercentInput(parsed.data.discount_percentage)
  if (!discountCheck.ok) return { ok: false as const, error: discountCheck.message }
  const promoEndsCheck = parsePromoEndsAt(parsed.data.promo_ends_at)
  if (!promoEndsCheck.ok) return { ok: false as const, error: promoEndsCheck.message }

  let computedPromo: ReturnType<typeof computePromotionalPrice>
  try {
    computedPromo = computePromotionalPrice({
      basePriceCents: price.cents,
      discountPercent: discountCheck.pct,
      currency: parsed.data.currency,
    })
  } catch (promoErr) {
    return {
      ok: false as const,
      error: promoErr instanceof Error ? promoErr.message : "No pudimos calcular el descuento.",
    }
  }

  const cents = computedPromo.priceCents
  const compareAtPriceCents = computedPromo.compareAtPriceCents
  const discountPercentage = computedPromo.discountPercentage
  const promoEndsAt = discountPercentage ? promoEndsCheck.iso : null
  const category = parsed.data.category?.trim() || null
  const subcategory = parsed.data.subcategory?.trim() || null
  const seasonTag = parsed.data.season_tag?.trim() || null
  const { data: stores, error: storeError } = await supabase
    .from("stores")
    .select("id, owner_id")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
  if (storeError) {
    return { ok: false as const, error: "No pudimos verificar tu tienda. Inténtalo otra vez. No se guardó el producto." }
  }
  const store = stores?.[0]
  if (!store?.id) {
    return { ok: false as const, error: "Primero crea tu tienda desde tu perfil de vendedor. Después vuelve a guardar el producto." }
  }
  if (store.owner_id !== user.id) {
    return { ok: false as const, error: "Solo puedes publicar productos en tu propia tienda." }
  }

  const title = parsed.data.title.trim()
  const description = parsed.data.description?.trim() || null
  const imageUrl = parsed.data.image_url || null
  const priceUsdm = formatUnits(productUnitPriceWei(cents, parsed.data.currency, null), USDM_DECIMALS)
  const sku = normalizedSku.value
  const variant = normalizedVariant.value
  const idempotencyKey = normalizedIdempotencyKey.value

  // Prevent duplicate active (normalized_title, normalized_variant) and
  // (sku, variant) within the same store while allowing distinct variants and
  // exact idempotent replays.
  const identityCheck = await findDuplicateActiveProductByIdentity({
    supabase,
    storeId: store.id,
    shopkeeperId: user.id,
    title,
    variant,
    sku,
    idempotencyKey,
  })
  if (!identityCheck.ok) {
    return { ok: false as const, error: identityCheck.error }
  }
  if (identityCheck.duplicateProductId !== null) {
    return {
      ok: false as const,
      duplicate: true as const,
      existingProductId: identityCheck.duplicateProductId,
      error:
        identityCheck.reason === "sku"
          ? "Ya existe un producto en tu tienda con ese SKU y variante."
          : variant
            ? `Ya existe un producto activo llamado "${title}" con la variante "${variant}" en tu tienda. Cambia el nombre o usa una variante distinta.`
            : `Ya existe un producto activo llamado "${title}" en tu tienda. Cambia el nombre o agrega una variante distinta.`,
    }
  }

  const payloadFingerprint = computeCreatePayloadFingerprint({
    title,
    priceCents: cents,
    currency: parsed.data.currency,
    stock: parsed.data.stock,
    description,
    imageUrl,
    category,
    variant,
  })

  const baseInsertPayload: Record<string, unknown> = {
    shopkeeper_id: user.id,
    store_id: store.id,
    title,
    description,
    image_url: imageUrl,
    price_cents: cents,
    price_USDM: priceUsdm,
    currency: parsed.data.currency,
    stock: parsed.data.stock,
    category,
    active: true,
    ...(compareAtPriceCents !== null ? { compare_at_price_cents: compareAtPriceCents } : {}),
    ...(discountPercentage !== null ? { discount_percentage: discountPercentage } : {}),
    ...(promoEndsAt !== null ? { promo_ends_at: promoEndsAt } : {}),
    ...(subcategory !== null ? { subcategory } : {}),
    ...(seasonTag !== null ? { season_tag: seasonTag } : {}),
  }

  let outcome = await executeProtectedProductCreate({
    supabase,
    shopkeeperId: user.id,
    idempotencyKey,
    sku,
    variant,
    payloadFingerprint,
    insertPayload: baseInsertPayload,
    selectColumns: idempotencyKey || sku ? "id,title,price_cents,currency,stock,active" : undefined,
  })

  if (
    outcome.status === "error" &&
    (outcome.code === "42703" || outcome.code === "PGRST204") &&
    compareAtPriceCents === null
  ) {
    const fallbackPayload = { ...baseInsertPayload }
    delete fallbackPayload.compare_at_price_cents
    delete fallbackPayload.discount_percentage
    delete fallbackPayload.promo_ends_at
    delete fallbackPayload.subcategory
    delete fallbackPayload.season_tag
    outcome = await executeProtectedProductCreate({
      supabase,
      shopkeeperId: user.id,
      idempotencyKey,
      sku,
      variant,
      payloadFingerprint,
      insertPayload: fallbackPayload,
      selectColumns: idempotencyKey || sku ? "id,title,price_cents,currency,stock,active" : undefined,
    })
  }

  if (outcome.status === "error") {
    console.error("[products] create failed", { code: outcome.code })
    return { ok: false as const, error: "No pudimos guardar el producto. Inténtalo otra vez." }
  }

  if (outcome.status === "duplicate_conflict") {
    return {
      ok: false as const,
      duplicate: true as const,
      existingProductId: outcome.existing.id,
      error: "Ya existe un producto en tu tienda con ese SKU y variante.",
    }
  }

  if (outcome.status === "idempotent_replay") {
    return {
      ok: true as const,
      idempotent: true as const,
      productId: outcome.product?.id ?? null,
    }
  }

  auditProductPublicationCompleteness({
    workflow: "manual_create",
    action: "create",
    shopkeeperId: user.id,
    storeId: store.id,
    productId: outcome.product?.id ?? null,
    sku,
    previousPublished: null,
    product: {
      title,
      description,
      imageUrl,
      priceCents: cents,
      priceUsdm,
      currency: parsed.data.currency,
      stock: parsed.data.stock,
      category,
      active: true,
    },
  })

  revalidatePath("/")
  revalidatePath("/dashboard")
  if (idempotencyKey !== null) {
    return {
      ok: true as const,
      idempotent: false as const,
      productId: outcome.product?.id ?? null,
    }
  }
  return { ok: true as const }
}

const UpdateInput = z.object({
  id: z.string().uuid(),
  title: z.string().min(2).max(120).optional(),
  description: z.string().max(800).optional(),
  image_url: z.string().url().optional().or(z.literal("")),
  price: z.string().trim().max(40).optional(),
  stock: z.coerce.number().int().min(0).optional(),
  currency: z.enum(["USD", "COP"]).optional(),
  category: z.string().max(80).optional(),
  subcategory: z.string().max(80).optional(),
  season_tag: z.string().max(60).optional(),
  discount_percentage: z.union([z.string(), z.number()]).optional(),
  promo_ends_at: z.string().max(40).optional(),
  active: z.coerce.boolean().optional(),
})

export async function updateProduct(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()
  if (profile?.role !== "shopkeeper") {
    return {
      ok: false as const,
      error: "Solo el comercio propietario puede modificar productos o descuentos.",
    }
  }

  const parsed = UpdateInput.safeParse({
    id: formData.get("id"),
    title: formData.get("title") || undefined,
    description: formData.get("description") ?? undefined,
    image_url: formData.get("image_url") ?? undefined,
    price: formData.get("price") || undefined,
    stock: formData.get("stock") ?? undefined,
    currency: formData.get("currency") || undefined,
    category: formData.has("category") ? String(formData.get("category") ?? "") : undefined,
    subcategory: formData.has("subcategory") ? String(formData.get("subcategory") ?? "") : undefined,
    season_tag: formData.has("season_tag") ? String(formData.get("season_tag") ?? "") : undefined,
    discount_percentage: formData.has("discount_percentage")
      ? (formData.get("discount_percentage") ?? "")
      : undefined,
    promo_ends_at: formData.has("promo_ends_at")
      ? String(formData.get("promo_ends_at") ?? "")
      : undefined,
    active: formData.has("active_present")
      ? formData.has("active") && !["false", "0", ""].includes(String(formData.get("active")))
      : formData.get("active") ?? undefined,
  })
  if (!parsed.success) {
    return { ok: false as const, error: inputError(parsed.error) }
  }

  // Fetch existing product to verify ownership and track changes
  const { data: existing, error: fetchErr } = await supabase
    .from("products")
    .select("*")
    .eq("id", parsed.data.id)
    .single()
  if (fetchErr || !existing) {
    return { ok: false as const, error: "No encontramos ese producto." }
  }
  if (existing.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "Solo puedes editar tus propios productos." }
  }

  // Build update object
  const updates: Record<string, unknown> = {}
  const changes: Record<string, { from: unknown; to: unknown }> = {}

  if (parsed.data.title !== undefined && parsed.data.title !== existing.title) {
    updates.title = parsed.data.title.trim()
    changes.title = { from: existing.title, to: updates.title }
  }
  if (parsed.data.description !== undefined) {
    const desc = parsed.data.description.trim() || null
    if (desc !== existing.description) {
      updates.description = desc
      changes.description = { from: existing.description, to: desc }
    }
  }
  if (parsed.data.image_url !== undefined) {
    const img = parsed.data.image_url || null
    if (img !== existing.image_url) {
      updates.image_url = img
      changes.image_url = { from: existing.image_url, to: img }
    }
  }
  if (parsed.data.category !== undefined) {
    const nextCategory = parsed.data.category.trim() || null
    if (nextCategory !== (existing.category ?? null)) {
      updates.category = nextCategory
      changes.category = { from: existing.category ?? null, to: nextCategory }
    }
  }
  if (parsed.data.subcategory !== undefined) {
    const nextSubcategory = parsed.data.subcategory.trim() || null
    if (nextSubcategory !== (existing.subcategory ?? null)) {
      updates.subcategory = nextSubcategory
      changes.subcategory = { from: existing.subcategory ?? null, to: nextSubcategory }
    }
  }
  if (parsed.data.season_tag !== undefined) {
    const nextSeasonTag = parsed.data.season_tag.trim() || null
    if (nextSeasonTag !== (existing.season_tag ?? null)) {
      updates.season_tag = nextSeasonTag
      changes.season_tag = { from: existing.season_tag ?? null, to: nextSeasonTag }
    }
  }

  const nextCurrency = parsed.data.currency ?? existing.currency
  const hasPromoFields =
    parsed.data.discount_percentage !== undefined || parsed.data.promo_ends_at !== undefined

  if (hasPromoFields) {
    const discountCheck = parseDiscountPercentInput(parsed.data.discount_percentage)
    if (!discountCheck.ok) return { ok: false as const, error: discountCheck.message }

    const promoEndsCheck = parsePromoEndsAt(parsed.data.promo_ends_at)
    if (!promoEndsCheck.ok) return { ok: false as const, error: promoEndsCheck.message }

    const existingNormalCents =
      typeof existing.compare_at_price_cents === "number" &&
      existing.compare_at_price_cents > existing.price_cents
        ? existing.compare_at_price_cents
        : existing.price_cents

    let baseNormalCents = existingNormalCents
    if (parsed.data.price !== undefined) {
      const parsedPrice = parseListingPrice(parsed.data.price, nextCurrency)
      if (!parsedPrice.ok) return { ok: false as const, error: parsedPrice.message }
      baseNormalCents = parsedPrice.cents
    }

    let computedPromo: ReturnType<typeof computePromotionalPrice>
    try {
      computedPromo = computePromotionalPrice({
        basePriceCents: baseNormalCents,
        discountPercent: discountCheck.pct,
        currency: nextCurrency,
      })
    } catch (promoErr) {
      return {
        ok: false as const,
        error: promoErr instanceof Error ? promoErr.message : "No pudimos calcular el descuento.",
      }
    }

    const nextPromoEndsAt = computedPromo.discountPercentage ? promoEndsCheck.iso : null
    if (computedPromo.priceCents !== existing.price_cents) {
      updates.price_cents = computedPromo.priceCents
      changes.price_cents = { from: existing.price_cents, to: computedPromo.priceCents }
    }
    if (computedPromo.compareAtPriceCents !== (existing.compare_at_price_cents ?? null)) {
      updates.compare_at_price_cents = computedPromo.compareAtPriceCents
      changes.compare_at_price_cents = {
        from: existing.compare_at_price_cents ?? null,
        to: computedPromo.compareAtPriceCents,
      }
    }
    if (computedPromo.discountPercentage !== (existing.discount_percentage ?? null)) {
      updates.discount_percentage = computedPromo.discountPercentage
      changes.discount_percentage = {
        from: existing.discount_percentage ?? null,
        to: computedPromo.discountPercentage,
      }
    }
    if (nextPromoEndsAt !== (existing.promo_ends_at ?? null)) {
      updates.promo_ends_at = nextPromoEndsAt
      changes.promo_ends_at = {
        from: existing.promo_ends_at ?? null,
        to: nextPromoEndsAt,
      }
    }
  } else if (
    parsed.data.price !== undefined &&
    parsed.data.price !== (existing.price_cents / 100).toFixed(2) &&
    parsed.data.price !== String(Math.round(existing.price_cents / 100))
  ) {
    const price = parseListingPrice(parsed.data.price, nextCurrency)
    if (!price.ok) return { ok: false as const, error: price.message }
    const cents = price.cents
    if (cents !== existing.price_cents) {
      updates.price_cents = cents
      changes.price_cents = { from: existing.price_cents, to: cents }
    }
  }
  if (parsed.data.stock !== undefined && parsed.data.stock !== existing.stock) {
    updates.stock = parsed.data.stock
    changes.stock = { from: existing.stock, to: parsed.data.stock }
  }
  if (parsed.data.currency !== undefined && parsed.data.currency !== existing.currency) {
    updates.currency = parsed.data.currency
    changes.currency = { from: existing.currency, to: parsed.data.currency }
  }
  if ("price_cents" in updates || "currency" in updates) {
    let nextCents = typeof updates.price_cents === "number" ? updates.price_cents : existing.price_cents
    if (!Number.isSafeInteger(nextCents) || nextCents <= 0 || !["COP", "USD"].includes(nextCurrency)) {
      return { ok: false as const, error: "El precio debe ser positivo y la moneda debe ser COP o USD." }
    }
    if (nextCurrency === "COP" && !("compare_at_price_cents" in updates && updates.compare_at_price_cents !== null)) {
      const nextCop = nextCents / 100
      if (nextCop < MIN_PRODUCT_PRICE_COP) {
        return {
          ok: false as const,
          error: `El precio mínimo por producto es de $${MIN_PRODUCT_PRICE_COP} COP (en múltiplos de $50 COP).`,
        }
      }
      const roundedCop = roundUpCopToStep(nextCop)
      if (roundedCop > MAX_PRODUCT_PRICE_COP) {
        return {
          ok: false as const,
          error: "El precio máximo permitido por producto es de $20.000.000 COP.",
        }
      }
      const roundedCents = Math.round(roundedCop * 100)
      if (roundedCents !== nextCents) {
        nextCents = roundedCents
        updates.price_cents = roundedCents
        changes.price_cents = { from: existing.price_cents, to: roundedCents }
      }
    }
    const nextPriceUSDM = formatUnits(productUnitPriceWei(nextCents, nextCurrency, null), USDM_DECIMALS)
    updates.price_USDM = nextPriceUSDM
    changes.price_USDM = { from: existing.price_USDM ?? null, to: nextPriceUSDM }
  }
  if (parsed.data.active !== undefined && parsed.data.active !== existing.active) {
    updates.active = parsed.data.active
    changes.active = { from: existing.active, to: parsed.data.active }
  }

  if (Object.keys(updates).length === 0) {
    return { ok: true as const, message: "No hay cambios para guardar." }
  }

  const nextActive = typeof updates.active === "boolean" ? updates.active : Boolean(existing.active)
  const titleChanged = typeof updates.title === "string"
  const reactivating = updates.active === true && !existing.active
  if (nextActive && (titleChanged || reactivating) && typeof existing.store_id === "string") {
    const nextTitle = typeof updates.title === "string" ? updates.title : String(existing.title ?? "")
    const existingVariant = typeof existing.variant === "string" ? existing.variant : null
    const identityCheck = await findDuplicateActiveProductByIdentity({
      supabase,
      storeId: existing.store_id,
      shopkeeperId: user.id,
      title: nextTitle,
      variant: existingVariant,
      excludeProductId: parsed.data.id,
    })
    if (!identityCheck.ok) {
      return { ok: false as const, error: identityCheck.error }
    }
    if (identityCheck.duplicateProductId !== null) {
      return {
        ok: false as const,
        error: existingVariant
          ? `Ya existe otro producto activo llamado "${nextTitle}" con la variante "${existingVariant}" en tu tienda.`
          : `Ya existe otro producto activo llamado "${nextTitle}" en tu tienda. Cambia el nombre o agrega una variante distinta.`,
      }
    }
  }

  let { data: updated, error } = await supabase
    .from("products")
    .update(updates)
    .eq("id", parsed.data.id)
    .select("*")
    .single()

  if (
    error &&
    isMissingColumnDbError(error, [
      "compare_at_price_cents",
      "promo_ends_at",
      "subcategory",
      "season_tag",
    ])
  ) {
    if (updates.compare_at_price_cents != null) {
      return {
        ok: false as const,
        error: "La base de datos requiere aplicar la migración de descuentos promocionales antes de guardar un descuento.",
      }
    }
    const fallbackUpdates = { ...updates }
    delete fallbackUpdates.compare_at_price_cents
    delete fallbackUpdates.promo_ends_at
    delete fallbackUpdates.subcategory
    delete fallbackUpdates.season_tag
    if (Object.keys(fallbackUpdates).length > 0) {
      const retry = await supabase
        .from("products")
        .update(fallbackUpdates)
        .eq("id", parsed.data.id)
        .select("*")
        .single()
      updated = retry.data
      error = retry.error
    } else {
      updated = existing
      error = null
    }
  }

  if (error) {
    console.error("[products] update failed", { code: error.code })
    return { ok: false as const, error: "No pudimos guardar los cambios. Inténtalo otra vez." }
  }

  // Record in audit log
  await supabase.from("audit_log").insert({
    entity_type: "product",
    entity_id: parsed.data.id,
    action: "update",
    actor_id: user.id,
    actor_type: "user",
    changes,
    old_values: existing,
    new_values: updated,
  })

  const merged = { ...existing, ...(updated ?? {}) }
  auditProductPublicationCompleteness({
    workflow: "manual_update",
    action: "update",
    shopkeeperId: user.id,
    storeId:
      typeof updated?.store_id === "string"
        ? updated.store_id
        : typeof existing.store_id === "string"
          ? existing.store_id
          : null,
    productId: parsed.data.id,
    sku:
      typeof updated?.sku === "string"
        ? updated.sku
        : typeof existing.sku === "string"
          ? existing.sku
          : null,
    previousPublished: Boolean(existing.active),
    product: {
      title: merged.title,
      description: merged.description,
      imageUrl: merged.image_url,
      thumbnailUrl: merged.thumbnail_url,
      priceCents: merged.price_cents,
      priceUsdm: merged.price_USDM,
      currency: merged.currency,
      stock: merged.stock,
      category: merged.category,
      active: Boolean(merged.active),
    },
  })

  revalidatePath("/")
  revalidatePath("/dashboard")
  revalidatePath(`/marketplace/${parsed.data.id}`)
  revalidatePath("/store", "layout")
  return { ok: true as const, updated }
}

export async function toggleProductActive(
  productId: string,
  active: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false as const, error: "Inicia sesión para gestionar tu catálogo." }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()
  if (profile?.role !== "shopkeeper") {
    return { ok: false as const, error: "Solo cuentas de comercio pueden modificar productos." }
  }

  // Fetch existing for audit and ownership verification
  const { data: existing } = await supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .single()

  if (!existing) return { ok: false as const, error: "No encontramos ese producto." }
  if (existing.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "Solo puedes editar tus propios productos." }
  }

  if (active === true && typeof existing.store_id === "string") {
    const existingTitle = typeof existing.title === "string" ? existing.title : ""
    const existingVariant =
      typeof existing.variant === "string" ? existing.variant : null
    if (existingTitle.trim().length > 0) {
      const identityCheck = await findDuplicateActiveProductByIdentity({
        supabase,
        storeId: existing.store_id,
        shopkeeperId: user.id,
        title: existingTitle,
        variant: existingVariant,
        excludeProductId: productId,
      })
      if (!identityCheck.ok) {
        return { ok: false as const, error: identityCheck.error }
      }
      if (identityCheck.duplicateProductId !== null) {
        return {
          ok: false as const,
          error:
            "Ya existe un producto activo con este mismo nombre y variante en tu tienda.",
        }
      }
    }
  }

  const { error } = await supabase
    .from("products")
    .update({ active })
    .eq("id", productId)
    .eq("shopkeeper_id", user.id)

  if (error) return { ok: false as const, error: "No pudimos actualizar el estado del producto." }

  // Audit log
  if (existing) {
    await supabase.from("audit_log").insert({
      entity_type: "product",
      entity_id: productId,
      action: "update",
      actor_id: user.id,
      actor_type: "user",
      changes: { active: { from: existing.active, to: active } },
      old_values: { active: existing.active },
      new_values: { active },
    })
  }

  auditProductPublicationCompleteness({
    workflow: "manual_publish_toggle",
    action: "publish_transition",
    shopkeeperId: user.id,
    storeId: typeof existing.store_id === "string" ? existing.store_id : null,
    productId,
    sku: typeof existing.sku === "string" ? existing.sku : null,
    previousPublished: Boolean(existing.active),
    product: {
      title: existing.title,
      description: existing.description,
      imageUrl: existing.image_url,
      thumbnailUrl: existing.thumbnail_url,
      priceCents: existing.price_cents,
      priceUsdm: existing.price_USDM,
      currency: existing.currency,
      stock: existing.stock,
      category: existing.category,
      active,
    },
  })

  revalidatePath("/")
  revalidatePath("/dashboard")
  revalidatePath(`/marketplace/${productId}`)
  revalidatePath("/store", "layout")
  return { ok: true as const }
}

export async function deleteProduct(productId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false as const, error: "Inicia sesión para gestionar tu catálogo." }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()
  if (profile?.role !== "shopkeeper") {
    return { ok: false as const, error: "Solo cuentas de comercio pueden eliminar productos." }
  }

  // Fetch existing for audit before delete and verify ownership
  const { data: existing } = await supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .single()

  if (!existing) return { ok: false as const, error: "No encontramos ese producto." }
  if (existing.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "Solo puedes eliminar tus propios productos." }
  }

  const { error } = await supabase
    .from("products")
    .delete()
    .eq("id", productId)
    .eq("shopkeeper_id", user.id)
  if (error) return { ok: false as const, error: "No pudimos eliminar el producto." }

  // Audit log
  if (existing) {
    await supabase.from("audit_log").insert({
      entity_type: "product",
      entity_id: productId,
      action: "delete",
      actor_id: user.id,
      actor_type: "user",
      changes: { deleted: true },
      old_values: existing,
    })
  }

  revalidatePath("/")
  revalidatePath("/dashboard")
  revalidatePath("/store", "layout")
  return { ok: true as const }
}
