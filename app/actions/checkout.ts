"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"

const CheckoutCartSchema = z.object({
  shippingAddress: z.string().trim().min(1, "Necesitamos una dirección de entrega."),
})

const AuthorizeOrderSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
})

export interface CheckoutRpcResultItem {
  order_id: string
  shopkeeper_id: string
  total_USDM_wei: string
  purchase_ref: string
}

function normalizeCheckoutOrders(raw: unknown): CheckoutRpcResultItem[] {
  if (!Array.isArray(raw)) return []
  const orders: CheckoutRpcResultItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const orderId = typeof rec.order_id === "string" ? rec.order_id : ""
    if (!orderId) continue
    const shopkeeperId =
      typeof rec.shopkeeper_id === "string" ? rec.shopkeeper_id : ""
    const totalWei =
      typeof rec.total_USDM_wei === "string"
        ? rec.total_USDM_wei
        : typeof rec.total_cusd_wei === "string"
          ? rec.total_cusd_wei
          : "0"
    const purchaseRef =
      typeof rec.purchase_ref === "string" ? rec.purchase_ref : ""
    orders.push({
      order_id: orderId,
      shopkeeper_id: shopkeeperId,
      total_USDM_wei: totalWei,
      purchase_ref: purchaseRef,
    })
  }
  return orders
}

/**
 * Direct-purchase checkout. Converts the buyer's open cart into one order per
 * shopkeeper (single-shopkeeper purchase rule), reserving stock atomically in
 * the database (checkout_cart). The order is created in 'preinscribed' state:
 * seller + shipping address + buyer are bound, but no payment has happened.
 * The buyer then authorizes payment (authorizeOrder) and confirms (confirmOrder).
 */
export async function checkoutCart(shippingAddress: string) {
  const parsed = CheckoutCartSchema.safeParse({ shippingAddress })
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Dirección requerida.",
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const address = parsed.data.shippingAddress

  const { data, error } = await supabase.rpc("checkout_cart", {
    p_shipping_address: address,
  })

  if (error) {
    const m = error.message.toLowerCase()
    if (m.includes("empty_cart"))
      return { ok: false as const, error: "Tu carrito está vacío." }
    if (m.includes("insufficient_stock"))
      return {
        ok: false as const,
        error: "Uno de los productos se quedó sin stock. Revisa tu carrito.",
      }
    if (m.includes("not_authenticated")) redirect("/auth/login")
    return {
      ok: false as const,
      error: "No pudimos crear tu orden. Intenta de nuevo.",
    }
  }

  // Persist the delivery address as the buyer's reusable default so the next
  // checkout pre-fills it and the agent can reuse "my usual address".
  await supabase
    .from("profiles")
    .update({ delivery_address: address })
    .eq("id", user.id)

  revalidatePath("/dashboard")
  revalidatePath("/cart")
  return {
    ok: true as const,
    orders: normalizeCheckoutOrders(data),
  }
}

/**
 * "Authorize payment" step: moves a preinscribed order to 'pending' so the
 * buyer can sign and the settlement balance gate (confirmOrder) can run.
 */
export async function authorizeOrder(orderId: string) {
  const parsed = AuthorizeOrderSchema.safeParse({ orderId })
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "ID de orden inválido.",
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order, error } = await supabase
    .from("orders")
    .select("id, client_id, status")
    .eq("id", parsed.data.orderId)
    .single()
  if (error || !order)
    return { ok: false as const, error: "No encontramos la orden." }
  if (order.client_id !== user.id)
    return { ok: false as const, error: "Esta orden no es tuya." }
  if (order.status !== "preinscribed")
    return {
      ok: false as const,
      error: "Esta orden ya no está pendiente de autorización.",
      status: order.status,
    }

  const { error: uerr } = await supabase
    .from("orders")
    .update({ status: "pending" })
    .eq("id", parsed.data.orderId)
    .eq("client_id", user.id)
  if (uerr)
    return { ok: false as const, error: "No pudimos autorizar el pago." }

  await supabase.from("order_events").insert({
    order_id: parsed.data.orderId,
    actor_id: user.id,
    event_type: "created",
    payload: { status: "authorized" },
  })

  revalidatePath("/dashboard")
  return { ok: true as const, status: "pending" as const }
}
