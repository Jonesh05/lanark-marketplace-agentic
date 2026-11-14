import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

interface OrderItemStateRow {
  title_snapshot: string | null
  quantity: number | null
}

interface OrderStateRow {
  id: string
  purchase_ref: string | null
  qty: number | null
  amount_USDM_wei: string | null
  total_USDM_wei: string | null
  status: string
  fulfillment_status: string | null
  tx_hash: string | null
  deposit_tx_hash: string | null
  release_tx_hash: string | null
  escrow_address: string | null
  created_at: string
  products: { title: string } | Array<{ title: string }> | null
  order_items: OrderItemStateRow[] | null
}

function normalizeOrderRow(raw: Record<string, unknown>): OrderStateRow {
  const amountWei =
    (raw.amount_USDM_wei as string | null | undefined) ??
    (raw.amount_cusd_wei as string | null | undefined) ??
    (raw.total_USDM_wei as string | null | undefined) ??
    (raw.total_cusd_wei as string | null | undefined) ??
    null
  const totalWei =
    (raw.total_USDM_wei as string | null | undefined) ??
    (raw.total_cusd_wei as string | null | undefined) ??
    amountWei

  return {
    id: String(raw.id ?? ""),
    purchase_ref: (raw.purchase_ref as string | null | undefined) ?? null,
    qty: typeof raw.qty === "number" ? raw.qty : null,
    amount_USDM_wei: amountWei,
    total_USDM_wei: totalWei,
    status: String(raw.status ?? "pending"),
    fulfillment_status: (raw.fulfillment_status as string | null | undefined) ?? null,
    tx_hash: (raw.tx_hash as string | null | undefined) ?? null,
    deposit_tx_hash: (raw.deposit_tx_hash as string | null | undefined) ?? null,
    release_tx_hash: (raw.release_tx_hash as string | null | undefined) ?? null,
    escrow_address: (raw.escrow_address as string | null | undefined) ?? null,
    created_at: String(raw.created_at ?? ""),
    products:
      (raw.products as { title: string } | Array<{ title: string }> | null | undefined) ??
      null,
    order_items: Array.isArray(raw.order_items)
      ? (raw.order_items as OrderItemStateRow[])
      : null,
  }
}

/**
 * Role-aware live state for the main surface. The chat refreshes this
 * after every tool call. The DB is the canonical source.
 * Includes purchase_ref, deposit_tx_hash, release_tx_hash, escrow_address,
 * fulfillment_status, and order_items(title_snapshot, quantity) to prevent BUG-1 drift.
 */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    const { data: guestProducts } = await supabase
      .from("products")
      .select("id,title,price_cents,currency,stock,active,category,rating,created_at")
      .eq("active", true)
      .gt("stock", 0)
      .order("rating", { ascending: false, nullsFirst: false })
      .limit(6)

    return NextResponse.json({
      role: "client",
      isGuest: true,
      primaryAddress: null,
      offers: [],
      orders: [],
      products: guestProducts ?? [],
      reputation: { score: 0, events: 0 },
    })
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, display_name, primary_address")
    .eq("id", user.id)
    .maybeSingle()
  const role = (profile?.role ?? "client") as "client" | "shopkeeper"

  const isShop = role === "shopkeeper"

  const offersQuery = isShop
    ? supabase
        .from("offers")
        .select("*, products!inner(id,title,shopkeeper_id)")
        .eq("products.shopkeeper_id", user.id)
        .order("created_at", { ascending: false })
        .limit(8)
    : supabase
        .from("offers")
        .select("*, products(id,title)")
        .eq("client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(8)

  const ordersQuery = supabase
    .from("orders")
    .select(
      "id,purchase_ref,qty,amount_USDM_wei,total_USDM_wei,status,fulfillment_status,tx_hash,deposit_tx_hash,release_tx_hash,escrow_address,created_at,products(title),order_items(title_snapshot,quantity)",
    )
    .eq(isShop ? "shopkeeper_id" : "client_id", user.id)
    .order("created_at", { ascending: false })
    .limit(8)

  const repQuery = supabase
    .from("reputation_score")
    .select("score,events")
    .eq("subject_id", user.id)
    .maybeSingle()

  const productsQuery = isShop
    ? supabase
        .from("products")
        .select("id,title,price_cents,currency,stock,active,created_at")
        .eq("shopkeeper_id", user.id)
        .order("created_at", { ascending: false })
        .limit(8)
    : supabase
        .from("products")
        .select("id,title,price_cents,currency,stock,active,category,rating,created_at")
        .eq("active", true)
        .gt("stock", 0)
        .order("rating", { ascending: false, nullsFirst: false })
        .limit(6)

  const [offers, orders, rep, products] = await Promise.all([
    offersQuery,
    ordersQuery,
    repQuery,
    productsQuery,
  ])

  let rawOrders: Array<Record<string, unknown>> = Array.isArray(orders.data)
    ? (orders.data as Array<Record<string, unknown>>)
    : []

  if (orders.error) {
    const fallbackOrders = await supabase
      .from("orders")
      .select("*, products(title), order_items(title_snapshot, quantity)")
      .eq(isShop ? "shopkeeper_id" : "client_id", user.id)
      .order("created_at", { ascending: false })
      .limit(8)
    if (!fallbackOrders.error && Array.isArray(fallbackOrders.data)) {
      rawOrders = fallbackOrders.data as Array<Record<string, unknown>>
    } else {
      const bareOrders = await supabase
        .from("orders")
        .select("*, products(title)")
        .eq(isShop ? "shopkeeper_id" : "client_id", user.id)
        .order("created_at", { ascending: false })
        .limit(8)
      if (Array.isArray(bareOrders.data)) {
        rawOrders = bareOrders.data as Array<Record<string, unknown>>
      }
    }
  }

  const normalizedOffers = ((offers.data ?? []) as Array<Record<string, unknown>>).map(
    (o) => ({
      ...o,
      amount_USDM_wei: o.amount_USDM_wei ?? o.amount_cusd_wei ?? "0",
    }),
  )

  return NextResponse.json({
    role,
    isGuest: false,
    primaryAddress: profile?.primary_address ?? null,
    offers: normalizedOffers,
    orders: rawOrders.map(normalizeOrderRow),
    products: products.data ?? [],
    reputation: rep.data ?? { score: 0, events: 0 },
  })
}
