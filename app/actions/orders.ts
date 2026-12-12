"use server"

import crypto from "node:crypto"
import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import type { Address, Hex } from "viem"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { settlement } from "@/lib/settlement"
import { verifyDepositOnChain } from "@/lib/settlement/escrow"
import { CELO_CHAIN_ID, USDMWeiToHuman, explorerTxUrl } from "@/lib/celo"
import { formatCopm, safeWei } from "@/lib/currency"
import { notifyUser } from "@/lib/notify"
import { notifyOrderParties, resolveUserNotificationContact } from "@/lib/notify/contacts"
import {
  ensureOrderFundedEventAndPin,
  getClientReceptionCode as getClientReceptionCodeVault,
  dispatchOrderWithNotification as dispatchOrderWithNotificationVault,
  verifyOrderReceptionPin as verifyOrderReceptionPinVault,
} from "@/app/actions/vault"

const ConfirmOrderSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  txHash: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "Hash de transacción inválido")
    .optional(),
})

const FulfillmentActionSchema = z.enum([
  "accept",
  "prepare",
  "dispatch",
  "deliver",
  "reject",
])

export type FulfillmentAction = z.infer<typeof FulfillmentActionSchema>

const AdvanceFulfillmentInputSchema = z.enum([
  "accept",
  "prepare",
  "dispatch",
  "ship",
  "deliver",
  "reject",
])

const AdvanceFulfillmentSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  action: AdvanceFulfillmentInputSchema.transform(
    (val): FulfillmentAction => (val === "ship" ? "dispatch" : val),
  ),
})

interface OrderRecord {
  id: string
  client_id: string
  shopkeeper_id: string
  status: string
  amount_USDM_wei: string | null
  total_USDM_wei: string | null
  fulfillment_status?: string | null
  product_id?: string | null
  qty?: number | null
  escrow_address?: string | null
  deposit_tx_hash?: string | null
  tx_hash?: string | null
  delivery_vault_id?: string | null
  purchase_ref?: string | null
}

interface OrderItemRecord {
  product_id: string
  quantity: number
}

function computePayloadHash(payload: Record<string, unknown>): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

/**
 * Client confirms an accepted order and proceeds to payment.
 *
 * Performs an on-chain USDM balance check (or verifies Celo 42220 deposit receipt when txHash is supplied).
 * When the order reaches funded (`escrowed` / `confirmed` / `funded`), records an idempotent
 * `order.funded:<txHash>` event in `domain_events_log` (`onConflict: "event_key", ignoreDuplicates: true`)
 * and generates + stores the encrypted 4-digit reception PIN in `delivery_vault`.
 */
export async function confirmOrder(orderId: string, txHash?: string) {
  const parsed = ConfirmOrderSchema.safeParse({ orderId, txHash })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "ID de orden inválido" }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  try {
    const { data: order, error: oerr } = await supabase
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, status, amount_USDM_wei, total_USDM_wei, escrow_address, deposit_tx_hash, tx_hash, delivery_vault_id, purchase_ref",
      )
      .eq("id", parsed.data.orderId)
      .single<OrderRecord>()
    if (oerr || !order) return { ok: false as const, error: "Order not found" }

    if (order.client_id !== user.id) {
      return { ok: false as const, error: "Not your order" }
    }

    const orderWeiRaw = String(order.total_USDM_wei ?? order.amount_USDM_wei ?? "0").split(".")[0]
    const orderWei = /^-?\d+$/.test(orderWeiRaw) ? BigInt(orderWeiRaw) : BigInt(0)
    if (orderWei <= BigInt(0)) {
      return { ok: false as const, error: "invalid_total" }
    }

    // If a Celo 42220 deposit txHash is provided for an escrow-backed order, verify on-chain directly
    if (parsed.data.txHash && order.escrow_address) {
      const check = await verifyDepositOnChain(
        order.escrow_address as Address,
        parsed.data.txHash as Hex,
        orderWei,
      )
      if (!check.verified) {
        return {
          ok: false as const,
          error: check.error ?? "Deposit transaction could not be verified on Celo",
        }
      }

      const { error: txUpdateErr } = await supabase
        .from("orders")
        .update({
          status: "escrowed",
          deposit_tx_hash: parsed.data.txHash,
          tx_hash: parsed.data.txHash,
        })
        .eq("id", order.id)
        .eq("client_id", user.id)

      if (txUpdateErr) {
        return { ok: false as const, error: "Could not update order status" }
      }

      await ensureOrderFundedEventAndPin({
        orderId: order.id,
        clientId: user.id,
        txHash: parsed.data.txHash,
        deliveryVaultId: order.delivery_vault_id,
        emitNotification: false,
      })

      try {
        const admin = createAdminClient()
        const ref = order.purchase_ref ?? order.id.slice(0, 8)
        const txUrl = explorerTxUrl(parsed.data.txHash)
        const amountUsdm = USDMWeiToHuman(orderWei)
        const amountCopm = formatCopm(orderWei)
        await notifyOrderParties(admin, {
          orderId: order.id,
          clientId: order.client_id,
          shopkeeperId: order.shopkeeper_id,
          deliveryVaultId: order.delivery_vault_id,
          purchaseRef: ref,
          amountUsdm,
          amountCopm,
          amountWei: orderWei.toString(),
          escrowAddress: order.escrow_address,
          txUrl,
          kind: "order_paid",
          buyerSubject: `Pago confirmado en garantía · ${ref}`,
          buyerBody: `LANARK: confirmamos tu pago de ${amountCopm} (${amountUsdm} USDm) para el pedido ${ref}. Comprobante: ${txUrl}`,
          shopkeeperSubject: `Pago confirmado · prepara el despacho ${ref}`,
          shopkeeperBody: `LANARK Comercio: el comprador pagó ${amountCopm} (${amountUsdm} USDm) por el pedido ${ref}. Revisa los datos de entrega en tu panel.`,
        })
      } catch (notifyErr: unknown) {
        const reason = notifyErr instanceof Error ? notifyErr.name : "notify_skipped"
        console.warn("[confirmOrder] notification note:", reason)
      }

      revalidatePath("/dashboard")
      return { ok: true as const, status: "escrowed" as const, chainId: CELO_CHAIN_ID }
    }

    if (order.status !== "pending") {
      // Idempotent: if already funded/escrowed/confirmed, ensure PIN & domain event are recorded
      if (["escrowed", "confirmed", "funded", "settled"].includes(order.status)) {
        const existingTx =
          parsed.data.txHash ?? order.deposit_tx_hash ?? order.tx_hash ?? order.id
        await ensureOrderFundedEventAndPin({
          orderId: order.id,
          clientId: user.id,
          txHash: existingTx,
          deliveryVaultId: order.delivery_vault_id,
        })
        // Already funded is a success for the caller, not an error.
        return { ok: true as const, status: order.status, alreadyProcessed: true as const }
      }
      return { ok: false as const, error: "Order is no longer pending", status: order.status }
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("primary_address")
      .eq("id", user.id)
      .single()

    const address = profile?.primary_address as `0x${string}` | undefined
    if (!address) {
      return { ok: false as const, error: "No wallet linked to this account" }
    }

    const quote = await settlement.quote(orderWei)
    const requiredWei = quote.amountWei + quote.feesWei
    const funds = await settlement.checkFunds(address, requiredWei)
    if (!funds.sufficient) {
      return {
        ok: false as const,
        error: "insufficient_funds",
        balanceUSDM: USDMWeiToHuman(funds.balanceWei),
        requiredUSDM: USDMWeiToHuman(funds.requiredWei),
      }
    }

    const receipt = await settlement.initiate({
      orderId: order.id,
      buyerAddress: address,
      amountWei: requiredWei,
    })

    const { error: uerr } = await supabase
      .from("orders")
      .update({ status: receipt.status })
      .eq("id", order.id)
      .eq("client_id", user.id)
    if (uerr) {
      return { ok: false as const, error: "Could not update order status" }
    }

    // When settlement reaches a confirmed/funded state, record idempotent domain_events_log and generate PIN
    const effectiveTxHash =
      parsed.data.txHash ?? receipt.txHash ?? order.deposit_tx_hash ?? order.tx_hash ?? receipt.ref
    if (receipt.status === "confirmed" || Boolean(parsed.data.txHash) || Boolean(receipt.txHash)) {
      await ensureOrderFundedEventAndPin({
        orderId: order.id,
        clientId: user.id,
        txHash: effectiveTxHash,
        deliveryVaultId: order.delivery_vault_id,
      })
    }

    revalidatePath("/dashboard")
    return { ok: true as const, status: receipt.status }
  } catch (err) {
    console.error("[confirmOrder] error:", err)
    return { ok: false as const, error: "Could not process the order" }
  }
}

const FULFILLMENT_TRANSITIONS: Record<
  FulfillmentAction,
  { from: string[]; to: string; event?: string }
> = {
  accept: { from: ["pending_review"], to: "accepted", event: "accepted" },
  prepare: { from: ["accepted"], to: "preparing" },
  dispatch: { from: ["pending_review", "preparing", "accepted"], to: "dispatched", event: "shipped" },
  deliver: { from: ["dispatched", "shipped"], to: "delivered", event: "delivered" },
  reject: {
    from: ["pending_review", "accepted", "preparing"],
    to: "rejected",
    event: "rejected",
  },
}

export async function advanceFulfillment(
  orderId: string,
  action: FulfillmentAction | "ship",
) {
  const parsed = AdvanceFulfillmentSchema.safeParse({ orderId, action })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Acción inválida." }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const rule = FULFILLMENT_TRANSITIONS[parsed.data.action]
  if (!rule) return { ok: false as const, error: "Acción inválida." }

  try {
    const { data: order, error } = await supabase
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, fulfillment_status, status, product_id, qty, amount_USDM_wei, total_USDM_wei, purchase_ref, escrow_address",
      )
      .eq("id", parsed.data.orderId)
      .single<OrderRecord>()
    if (error || !order)
      return { ok: false as const, error: "No encontramos la orden." }
    if (order.shopkeeper_id !== user.id)
      return { ok: false as const, error: "Esta orden no es tuya." }

    const current = order.fulfillment_status ?? "pending_review"
    if (!rule.from.includes(current))
      return {
        ok: false as const,
        error: `No puedes "${parsed.data.action}" una orden en estado ${current}.`,
        fulfillment_status: current,
      }

    const patch: Record<string, string> = { fulfillment_status: rule.to }
    // Rejecting the order also closes its payment lifecycle.
    if (parsed.data.action === "reject") patch.status = "cancelled"

    const { error: uerr } = await supabase
      .from("orders")
      .update(patch)
      .eq("id", parsed.data.orderId)
      .eq("shopkeeper_id", user.id)
    if (uerr) {
      console.error("[advanceFulfillment] update error:", uerr)
      return { ok: false as const, error: "No pudimos actualizar la orden." }
    }

    // Restore the stock checkout reserved for a rejected order.
    if (parsed.data.action === "reject") {
      const { data: items } = await supabase
        .from("order_items")
        .select("product_id, quantity")
        .eq("order_id", parsed.data.orderId)
      const lines =
        items && items.length > 0
          ? (items as OrderItemRecord[])
          : order.product_id
            ? [{ product_id: order.product_id, quantity: order.qty ?? 1 }]
            : []
      for (const it of lines) {
        const { data: prod } = await supabase
          .from("products")
          .select("stock")
          .eq("id", it.product_id)
          .eq("shopkeeper_id", user.id)
          .single()
        if (prod) {
          await supabase
            .from("products")
            .update({ stock: (prod.stock ?? 0) + it.quantity })
            .eq("id", it.product_id)
            .eq("shopkeeper_id", user.id)
        }
      }
    }

    if (rule.event) {
      await supabase.from("order_events").insert({
        order_id: parsed.data.orderId,
        actor_id: user.id,
        event_type: rule.event,
        payload: { fulfillment_status: rule.to, by: "shopkeeper" },
      })
    }

    // Automated zero-PII notification & idempotent domain_events_log when order is shipped/dispatched or delivered
    if (
      parsed.data.action === "dispatch" ||
      parsed.data.action === "deliver"
    ) {
      const isDelivered = parsed.data.action === "deliver"
      const topic = isDelivered ? "order.delivered" : "order.shipped"
      const nowIso = new Date().toISOString()

      try {
        const admin = createAdminClient()
        await admin.from("domain_events_log").upsert(
          {
            event_key: `${topic}:${order.id}`,
            topic,
            aggregate_id: order.id,
            payload_hash: computePayloadHash({
              orderId: order.id,
              shopkeeperId: user.id,
              fulfillmentStatus: rule.to,
              timestamp: nowIso,
            }),
            status: "processed",
            processed_at: nowIso,
          },
          { onConflict: "event_key", ignoreDuplicates: true },
        )
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.name : "domain_event_log_skipped"
        console.warn("[advanceFulfillment] domain_events_log note:", reason)
      }

      const wei = safeWei(order.total_USDM_wei ?? order.amount_USDM_wei)
      const refLabel = order.purchase_ref ?? order.id.slice(0, 8)
      const admin = createAdminClient()
      const buyerContact = await resolveUserNotificationContact(admin, {
        userId: order.client_id,
        orderId: order.id,
        deliveryVaultId: order.delivery_vault_id,
      })

      await notifyUser({
        userId: order.client_id,
        email: buyerContact.email,
        phone: buyerContact.phone,
        recipientRole: "buyer",
        kind: isDelivered ? "order.delivered" : "order.dispatched",
        subject: isDelivered
          ? `Pedido entregado · ${refLabel}`
          : `Tu pedido ${refLabel} fue despachado`,
        body: isDelivered
          ? `Tu pedido ${refLabel} ha sido entregado. Gracias por comprar en LANARK.`
          : `Tu pedido ${refLabel} fue despachado. Ten listo tu PIN de 4 dígitos para entregarlo al domiciliario.`,
        orderId: order.id,
        purchaseRef: refLabel,
        amountUsdm: USDMWeiToHuman(wei),
        amountCopm: formatCopm(wei),
        amountWei: wei.toString(),
        escrowAddress: order.escrow_address ?? undefined,
      })
    }

    revalidatePath("/dashboard")
    return { ok: true as const, fulfillment_status: rule.to }
  } catch (err) {
    console.error("[advanceFulfillment] error:", err)
    return { ok: false as const, error: "No pudimos procesar la orden." }
  }
}

export async function getClientReceptionCode(rawInput?: unknown) {
  return getClientReceptionCodeVault(rawInput)
}

export async function dispatchOrderWithNotification(rawInput: unknown) {
  return dispatchOrderWithNotificationVault(rawInput)
}

export async function verifyOrderReceptionPin(rawInput: unknown) {
  return verifyOrderReceptionPinVault(rawInput)
}

