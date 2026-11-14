import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { ShopkeeperDashboard } from "@/components/dashboard/shopkeeper"
import { ClientDashboard } from "@/components/dashboard/client"
import { DashboardAutoPay } from "@/components/dashboard/auto-pay"
import { computeSellerMetrics } from "@/lib/metrics/seller"
import type { Product, Offer, Order, OrderItem, Profile, Store } from "@/lib/types"

export const dynamic = "force-dynamic"

type RawOrderRow = Omit<
  Order,
  "amount_USDM_wei" | "total_USDM_wei" | "purchase_ref"
> & {
  amount_USDM_wei?: string | null
  amount_cusd_wei?: string | null
  total_USDM_wei?: string | null
  total_cusd_wei?: string | null
  purchase_ref?: string | null
  products?: {
    title: string
    image_url?: string | null
    currency?: string
    price_cents?: number
  } | null
}

type RawOrderItemRow = Omit<
  OrderItem,
  "unit_price_USDM_wei" | "line_total_USDM_wei"
> & {
  unit_price_USDM_wei?: string | null
  unit_price_cusd_wei?: string | null
  line_total_USDM_wei?: string | null
  line_total_cusd_wei?: string | null
}

type RawOfferRow = Omit<Offer, "amount_USDM_wei"> & {
  amount_USDM_wei?: string | null
  amount_cusd_wei?: string | null
  products?: {
    title: string
    shopkeeper_id?: string | null
    image_url?: string | null
    currency?: string
    price_cents?: number
  } | null
}

function normalizeOrder<T extends RawOrderRow>(o: T): T & Order {
  return {
    ...o,
    amount_USDM_wei: o.amount_USDM_wei ?? o.amount_cusd_wei ?? "0",
    total_USDM_wei:
      o.total_USDM_wei ??
      o.total_cusd_wei ??
      o.amount_USDM_wei ??
      o.amount_cusd_wei ??
      "0",
    purchase_ref:
      o.purchase_ref || ("LNK-" + String(o.id).slice(0, 8).toUpperCase()),
  }
}

function normalizeOrderItem(it: RawOrderItemRow): OrderItem {
  return {
    ...it,
    unit_price_USDM_wei: it.unit_price_USDM_wei ?? it.unit_price_cusd_wei ?? "0",
    line_total_USDM_wei: it.line_total_USDM_wei ?? it.line_total_cusd_wei ?? "0",
  }
}

function normalizeOffer<T extends RawOfferRow>(o: T): T & Offer {
  return {
    ...o,
    amount_USDM_wei: o.amount_USDM_wei ?? o.amount_cusd_wei ?? "0",
  }
}

// Dashboard is a Server Component. The role is set at sign-in and is the
// source of truth here - no graduation prompts, no client-side branching.
export default async function DashboardPage() {
  const supabase = await createClient()
  let user: { id: string } | null = null
  try {
    const { data } = await supabase.auth.getUser()
    user = data.user
  } catch (err) {
    console.warn(
      "[dashboard] auth.getUser failed:",
      err instanceof Error ? err.message : "unknown error",
    )
  }
  if (!user) redirect("/auth/login?next=/dashboard")

  let profile: Profile | null = null
  try {
    const { data: profileRow } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle()
    profile = (profileRow as Profile | null) ?? null
  } catch (err) {
    console.warn(
      "[dashboard] profile hydration fallback:",
      err instanceof Error ? err.message : "unknown error",
    )
  }

  // Defensive default: if a row is missing for any reason, treat as client.
  const role: "client" | "shopkeeper" =
    profile?.role === "shopkeeper" ? "shopkeeper" : "client"

  if (role === "shopkeeper") {
    let productList: Product[] = []
    let offerList: Offer[] = []
    let orderList: Order[] = []
    let itemList: OrderItem[] = []
    let storeRow: Store | null = null

    try {
      const [
        productsRes,
        offersRes,
        ordersRes,
        orderItemsRes,
        storeRes,
      ] = await Promise.all([
        // Private dashboard scope: my_store_products is a security_invoker view
        // that filters to auth.uid() in the database, so the shopkeeper can
        // never pull the global catalog here (enforced in SQL, not by a filter).
        supabase
          .from("my_store_products")
          .select("*")
          .order("created_at", { ascending: false }),
        supabase
          .from("offers")
          .select("*, products!inner(title, shopkeeper_id)")
          .eq("products.shopkeeper_id", user.id)
          .order("created_at", { ascending: false })
          .limit(50),
        // Wider window than the old limit-20 so metrics (revenue, conversion,
        // recurring customers) reflect real history, not just the latest page.
        supabase
          .from("orders")
          .select("*")
          .eq("shopkeeper_id", user.id)
          .order("created_at", { ascending: false })
          .limit(200),
        supabase
          .from("order_items")
          .select("*")
          .eq("shopkeeper_id", user.id)
          .order("created_at", { ascending: false })
          .limit(500),
        // The shopkeeper's own storefront (renameable brand identity).
        supabase
          .from("stores")
          .select("*")
          .eq("owner_id", user.id)
          .maybeSingle(),
      ])

      let rawProducts = productsRes.data as Product[] | null
      if (productsRes.error || !rawProducts) {
        const fallbackProducts = await supabase
          .from("products")
          .select("*")
          .eq("shopkeeper_id", user.id)
          .order("created_at", { ascending: false })
        rawProducts = (fallbackProducts.data as Product[] | null) ?? []
      }

      productList = rawProducts ?? []
      offerList = ((offersRes.data ?? []) as RawOfferRow[]).map(normalizeOffer)
      orderList = ((ordersRes.data ?? []) as RawOrderRow[]).map(normalizeOrder)
      itemList = ((orderItemsRes.data ?? []) as RawOrderItemRow[]).map(
        normalizeOrderItem,
      )
      storeRow = (storeRes.data ?? null) as Store | null
    } catch (err) {
      console.warn(
        "[dashboard] shopkeeper hydration fallback:",
        err instanceof Error ? err.message : "unknown error",
      )
    }

    const metrics = computeSellerMetrics(orderList, itemList, productList)

    return (
      <div className="min-h-svh">
        <SiteHeader />
        <ShopkeeperDashboard
          profile={profile}
          store={storeRow}
          products={productList}
          offers={offerList}
          orders={orderList}
          orderItems={itemList}
          metrics={metrics}
        />
      </div>
    )
  }

  // client
  let clientOffers: Offer[] = []
  let clientOrders: Order[] = []

  try {
    const [offersRes, ordersRes] = await Promise.all([
      supabase
        .from("offers")
        .select("*, products(title, image_url, currency, price_cents)")
        .eq("client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase
        .from("orders")
        .select("*, products(title, image_url)")
        .eq("client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(20),
    ])

    let rawOffers = offersRes.data as RawOfferRow[] | null
    if (offersRes.error || !rawOffers) {
      const fallbackOffers = await supabase
        .from("offers")
        .select("*")
        .eq("client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50)
      rawOffers = (fallbackOffers.data as RawOfferRow[] | null) ?? []
    }

    let rawOrders = ordersRes.data as RawOrderRow[] | null
    if (ordersRes.error || !rawOrders) {
      const fallbackOrders = await supabase
        .from("orders")
        .select("*")
        .eq("client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(20)
      rawOrders = (fallbackOrders.data as RawOrderRow[] | null) ?? []
    }

    clientOffers = (rawOffers ?? []).map(normalizeOffer)
    clientOrders = (rawOrders ?? []).map(normalizeOrder)
  } catch (err) {
    console.warn(
      "[dashboard] client hydration fallback:",
      err instanceof Error ? err.message : "unknown error",
    )
  }

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <DashboardAutoPay />
      <ClientDashboard
        profile={profile}
        offers={clientOffers}
        orders={clientOrders}
      />
    </div>
  )
}
