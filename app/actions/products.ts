"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { parseCopPrice } from "@/lib/catalog-import/price"
import { productUnitPriceWei } from "@/lib/pricing"
import { USDM_DECIMALS } from "@/lib/celo"
import { formatUnits } from "viem"

// zod's own messages are English; the merchant gets one plain sentence per field.
const FIELD_ERRORS: Record<string, string> = {
  id: "No encontramos ese producto.",
  title: "El nombre debe tener entre 2 y 120 caracteres.",
  description: "La descripción puede tener máximo 800 caracteres.",
  image_url: "El enlace de la imagen no es válido. Debe empezar por https://",
  price: "Escribe el precio.",
  stock: "El stock debe ser un número entero, de 0 en adelante.",
  currency: "La moneda debe ser COP o USD.",
}

function inputError(error: z.ZodError): string {
  return FIELD_ERRORS[String(error.issues[0]?.path[0])] ?? "Revisa los datos del producto."
}

type ListingPrice = { ok: true; cents: number } | { ok: false; message: string }

/**
 * Price text typed by the merchant -> integer cents. COP goes through the
 * shared es-CO parser ("12.500" is twelve thousand five hundred pesos);
 * other currencies keep the plain decimal format (12.50).
 */
function parseListingPrice(raw: string, currency: string): ListingPrice {
  if (currency === "COP") {
    // The edit form prints whole pesos as "12500.00"; read that as no centavos.
    const result = parseCopPrice(raw.replace(/^(\d+)\.00$/, "$1"))
    return result.ok
      ? { ok: true, cents: result.priceCents }
      : { ok: false, message: result.message }
  }
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw)
  if (!match) {
    return { ok: false, message: "Escribe el precio solo con números, por ejemplo 12.50." }
  }
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  if (cents <= 0) return { ok: false, message: "El precio no puede ser cero." }
  return { ok: true, cents }
}

const ProductInput = z.object({
  title: z.string().min(2).max(120),
  description: z.string().max(800).optional(),
  image_url: z.string().url().optional().or(z.literal("")),
  // typed by the merchant in the listing currency; parseListingPrice turns it into cents
  price: z.string().trim().min(1).max(40),
  stock: z.coerce.number().int().min(0),
  currency: z.enum(["COP", "USD"]).default("COP"),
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
  })
  if (!parsed.success) {
    return { ok: false as const, error: inputError(parsed.error) }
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
  const cents = price.cents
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
  const { error } = await supabase.from("products").insert({
    shopkeeper_id: user.id,
    store_id: store.id,
    title: parsed.data.title.trim(),
    description: parsed.data.description?.trim() || null,
    image_url: parsed.data.image_url || null,
    price_cents: cents,
    price_USDM: formatUnits(productUnitPriceWei(cents, parsed.data.currency, null), USDM_DECIMALS),
    currency: parsed.data.currency,
    stock: parsed.data.stock,
    active: true,
  })

  if (error) {
    console.error("[products] create failed", { code: error.code })
    return { ok: false as const, error: "No pudimos guardar el producto. Inténtalo otra vez." }
  }

  revalidatePath("/")
  revalidatePath("/dashboard")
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
  active: z.coerce.boolean().optional(),
})

export async function updateProduct(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const parsed = UpdateInput.safeParse({
    id: formData.get("id"),
    title: formData.get("title") || undefined,
    description: formData.get("description") ?? undefined,
    image_url: formData.get("image_url") ?? undefined,
    price: formData.get("price") || undefined,
    stock: formData.get("stock") ?? undefined,
    currency: formData.get("currency") || undefined,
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
  // The edit form sends the stored price back as price_cents / 100 with two
  // decimals ("12500.00"); that exact text means the price was not touched.
  if (
    parsed.data.price !== undefined &&
    parsed.data.price !== (existing.price_cents / 100).toFixed(2)
  ) {
    const price = parseListingPrice(parsed.data.price, parsed.data.currency ?? existing.currency)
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
    const nextCents = typeof updates.price_cents === "number" ? updates.price_cents : existing.price_cents
    const nextCurrency = parsed.data.currency ?? existing.currency
    if (!Number.isSafeInteger(nextCents) || nextCents <= 0 || !["COP", "USD"].includes(nextCurrency)) {
      return { ok: false as const, error: "El precio debe ser positivo y la moneda debe ser COP o USD." }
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

  const { data: updated, error } = await supabase
    .from("products")
    .update(updates)
    .eq("id", parsed.data.id)
    .select("*")
    .single()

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

  revalidatePath("/")
  revalidatePath("/dashboard")
  return { ok: true as const, updated }
}

export async function toggleProductActive(productId: string, active: boolean) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false as const, error: "Not authenticated" }

  // Fetch existing for audit and ownership verification
  const { data: existing } = await supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .single()

  if (!existing) return { ok: false as const, error: "Product not found" }
  if (existing.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "You can only edit your own products" }
  }

  const { error } = await supabase
    .from("products")
    .update({ active })
    .eq("id", productId)
    .eq("shopkeeper_id", user.id)

  if (error) return { ok: false as const, error: "Could not update product" }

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

  revalidatePath("/")
  revalidatePath("/dashboard")
  return { ok: true as const }
}

export async function deleteProduct(productId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false as const, error: "Not authenticated" }

  // Fetch existing for audit before delete and verify ownership
  const { data: existing } = await supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .single()

  if (!existing) return { ok: false as const, error: "Product not found" }
  if (existing.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "You can only delete your own products" }
  }

  const { error } = await supabase
    .from("products")
    .delete()
    .eq("id", productId)
    .eq("shopkeeper_id", user.id)
  if (error) return { ok: false as const, error: "Could not delete product" }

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
  return { ok: true as const }
}
