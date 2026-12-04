import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import CartView from "@/components/cart/cart-view"
import copy from "@/lib/copy/en"

export const dynamic = "force-dynamic"

type Line = {
  id: string
  title: string
  image_url: string | null
  quantity: number
  unit_price_cents: number
  currency: string
}

type Group = {
  shopkeeper_id: string
  store_name: string
  store_slug: string | null
  prep_time_minutes?: number
  lines: Line[]
}

interface ProductSummary {
  id?: string
  title: string
  image_url: string | null
  thumbnail_url: string | null
}

interface CartItemRow {
  id: string
  product_id: string
  quantity: number
  unit_price_cents: number
  currency: string
  shopkeeper_id: string | null
  products?: ProductSummary | ProductSummary[] | null
}

interface StoreRow {
  id: string
  owner_id: string
  name?: string | null
  slug?: string | null
  country?: string | null
  country_code?: string | null
  city?: string | null
  logo_url?: string | null
  kyc_status?: string | null
  active?: boolean | null
}

interface ProfileRow {
  id?: string
  delivery_address?: string | null
  city?: string | null
  neighborhood?: string | null
  phone?: string | null
  phone_number?: string | null
  whatsapp?: string | null
}

interface DeliveryVaultRow {
  id?: string
  user_id?: string
  delivery_address?: string | null
  address?: string | null
  phone?: string | null
  created_at?: string | null
}

export default async function CartPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  // Reusable default delivery address (persisted on checkout). Pre-fills the
  // shipping field so the buyer never re-types it; falls back to profile city/neighborhood or express default.
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle<ProfileRow>()

  const { data: vaultEntry } = await supabase
    .from("delivery_vault")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<DeliveryVaultRow>()

  const rawSavedAddress =
    profile?.delivery_address?.trim() ||
    vaultEntry?.delivery_address?.trim() ||
    vaultEntry?.address?.trim() ||
    ""

  const defaultAddress =
    rawSavedAddress.length > 0
      ? rawSavedAddress
      : profile?.city || profile?.neighborhood
        ? `${profile.neighborhood ? profile.neighborhood + ", " : ""}${profile.city ?? "Colombia"}`
        : ""

  const savedPhone =
    profile?.phone?.trim() ||
    profile?.phone_number?.trim() ||
    profile?.whatsapp?.trim() ||
    vaultEntry?.phone?.trim() ||
    user.phone?.trim() ||
    ""

  // The buyer's persistent cart is the single open cart (one per user).
  const { data: openCart } = await supabase
    .from("carts")
    .select("id")
    .eq("user_id", user.id)
    .eq("status", "open")
    .maybeSingle<{ id: string }>()

  let groups: Group[] = []

  if (openCart?.id) {
    const { data: items, error: itemsError } = await supabase
      .from("cart_items")
      .select(
        "id, product_id, quantity, unit_price_cents, currency, shopkeeper_id, products(title, image_url, thumbnail_url)",
      )
      .eq("cart_id", openCart.id)
      .order("created_at", { ascending: false })
      .returns<CartItemRow[]>()

    let rows: CartItemRow[] = items ?? []

    if (itemsError) {
      // Surface read failures instead of silently rendering an empty cart
      // and fall back to querying cart_items + products separately.
      console.error("[cart] cart_items read failed:", itemsError.message)
      const { data: fallbackItems } = await supabase
        .from("cart_items")
        .select(
          "id, product_id, quantity, unit_price_cents, currency, shopkeeper_id",
        )
        .eq("cart_id", openCart.id)
        .order("created_at", { ascending: false })
        .returns<CartItemRow[]>()
      rows = fallbackItems ?? []
    }

    const missingProductIds = Array.from(
      new Set(
        rows
          .filter((r) => !r.products)
          .map((r) => r.product_id)
          .filter(Boolean),
      ),
    )

    const productFallbackMap = new Map<string, ProductSummary>()
    if (missingProductIds.length > 0) {
      const { data: prods } = await supabase
        .from("products")
        .select("id, title, image_url, thumbnail_url")
        .in("id", missingProductIds)
        .returns<ProductSummary[]>()
      for (const p of prods ?? []) {
        if (p.id) {
          productFallbackMap.set(p.id, p)
        }
      }
    }

    // Resolve each seller's store brand so the cart is grouped by store, the
    // same way the buyer browses the marketplace (single-vendor settlement).
    const shopIds = Array.from(
      new Set(
        rows
          .map((r) => r.shopkeeper_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    )

    const storeMap = new Map<
      string,
      { store_name: string; slug: string | null; prep_time_minutes: number }
    >()
    if (shopIds.length > 0) {
      const { data: stores } = await supabase
        .from("stores")
        .select(
          "id, owner_id, name, slug, country, country_code, city, logo_url, kyc_status, active",
        )
        .in("owner_id", shopIds)
        .eq("active", true)
        .returns<StoreRow[]>()
      for (const s of stores ?? []) {
        storeMap.set(s.owner_id, {
          store_name: s.name ?? "Comercio Verificado",
          slug: s.slug ?? null,
          prep_time_minutes: 30,
        })
      }
    }

    const byShop = new Map<string, Group>()
    for (const r of rows) {
      const key = r.shopkeeper_id ?? "unknown"
      if (!byShop.has(key)) {
        const st = storeMap.get(key)
        byShop.set(key, {
          shopkeeper_id: key,
          store_name: st?.store_name ?? "Comercio Verificado",
          store_slug: st?.slug ?? null,
          prep_time_minutes: st?.prep_time_minutes ?? 30,
          lines: [],
        })
      }
      const joinedProd = Array.isArray(r.products) ? r.products[0] : r.products
      const p = joinedProd ?? productFallbackMap.get(r.product_id)
      byShop.get(key)!.lines.push({
        id: r.id,
        title: p?.title ?? "Producto",
        image_url: p?.image_url ?? p?.thumbnail_url ?? null,
        quantity: r.quantity,
        unit_price_cents: r.unit_price_cents,
        currency: r.currency,
      })
    }

    groups = Array.from(byShop.values())
  }

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <section className="mx-auto max-w-5xl px-4 py-10">
        <header className="mb-8 flex flex-col gap-1">
          <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            {copy.cart.navLabel}
          </span>
          <h1 className="font-serif text-3xl tracking-tight">
            {copy.cart.title}
          </h1>
          <p className="max-w-xl text-sm text-muted-foreground">
            {copy.cart.subtitle}
          </p>
        </header>

        <CartView
          groups={groups}
          defaultAddress={defaultAddress}
          savedPhone={savedPhone}
        />
      </section>
    </div>
  )
}
