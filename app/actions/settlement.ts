"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { getAddress, type Hex, type Address } from "viem"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  isWorkerConfigured,
  escrowFactoryAddress,
  createEscrowForOrder,
  releaseEscrow,
  verifyDepositOnChain,
  ESCROW_FACTORY_ABI,
} from "@/lib/settlement/escrow"
import { publicClient, USDMWeiToHuman, settlementChainId, explorerTxUrl } from "@/lib/celo"
import { notifyUser } from "@/lib/notify"
import { ensureOrderFundedEventAndPin } from "@/app/actions/vault"

// ============================================================================
// Input Validation Schemas (Strict Zod)
// ============================================================================

const PrepareSettlementSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
})

const RecordDepositSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "Hash de transacción inválido"),
})

const StageDepositTxSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "Hash de transacción inválido"),
})

const ReleaseOrderSchema = z.object({
  orderId: z.string().uuid("ID de orden inválido"),
})

interface OrderRow {
  id: string
  client_id: string
  shopkeeper_id: string
  status: string
  amount_USDM_wei: string | null
  total_USDM_wei: string | null
  escrow_address: string | null
  purchase_ref: string | null
  delivery_vault_id?: string | null
}

function safeWei(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return BigInt(0)
  if (typeof value === "bigint") return value
  const raw = String(value).split(".")[0]
  if (!/^-?\d+$/.test(raw)) return BigInt(0)
  try {
    return BigInt(raw)
  } catch {
    return BigInt(0)
  }
}

function orderAmountWei(o: OrderRow): bigint {
  return safeWei(o.total_USDM_wei ?? o.amount_USDM_wei)
}

/**
 * Prepare settlement for an authorized order.
 *
 * Enforces genuine on-chain truth: requires the settlement worker and escrow factory
 * to be configured so a real EIP-1167 clone can be deployed. Eliminates BUG-1 root cause
 * by rejecting unconfigured states with explicit typed failure instead of silently
 * setting status to awaiting_settlement with null tx_hash.
 */
export async function prepareSettlement(orderId: string) {
  const parsed = PrepareSettlementSchema.safeParse({ orderId })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Parámetros inválidos." }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, client_id, shopkeeper_id, status, amount_USDM_wei, total_USDM_wei, escrow_address, purchase_ref",
    )
    .eq("id", parsed.data.orderId)
    .single<OrderRow>()
  if (error || !order) return { ok: false as const, error: "No encontramos la orden." }
  if (order.client_id !== user.id) return { ok: false as const, error: "Esta orden no es tuya." }
  if (!["pending", "preinscribed", "awaiting_settlement"].includes(order.status)) {
    return { ok: false as const, error: "Esta orden ya no se puede pagar.", status: order.status }
  }

  const amountWei = orderAmountWei(order)
  if (amountWei <= BigInt(0)) return { ok: false as const, error: "El total de la orden no es válido." }

  // Require worker configuration. No fake/optimistic states without on-chain escrow!
  if (!isWorkerConfigured()) {
    return {
      ok: false as const,
      error: "escrow_service_unavailable",
      message: "El servicio de garantía on-chain no está configurado.",
    }
  }

  const { data: buyerProfile } = await supabase
    .from("profiles").select("primary_address").eq("id", order.client_id).single()
  const { data: sellerProfile } = await supabase
    .from("profiles").select("primary_address").eq("id", order.shopkeeper_id).single()

  const buyer = buyerProfile?.primary_address as Address | undefined
  const seller = sellerProfile?.primary_address as Address | undefined
  if (!buyer) return { ok: false as const, error: "No tienes una wallet vinculada a tu cuenta." }
  if (!seller) return { ok: false as const, error: "El vendedor aún no tiene wallet para recibir el pago." }
  if (buyer.toLowerCase() === seller.toLowerCase()) {
    return { ok: false as const, error: "Comprador y vendedor no pueden ser la misma wallet." }
  }

  try {
    const { escrow, txHash } = await createEscrowForOrder({
      orderId: order.id,
      buyer: getAddress(buyer),
      seller: getAddress(seller),
      amountWei,
    })

    const factory = escrowFactoryAddress()!
    const token = (await publicClient().readContract({
      address: factory,
      abi: ESCROW_FACTORY_ABI,
      functionName: "defaultToken",
    })) as Address

    const admin = createAdminClient()
    await admin
      .from("orders")
      .update({ escrow_address: escrow, status: "awaiting_settlement" })
      .eq("id", order.id)
    await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: user.id,
      event_type: "escrow_created",
      payload: { escrow, status: "awaiting_settlement" },
      tx_hash: txHash,
    })

    revalidatePath("/dashboard")
    return {
      ok: true as const,
      mode: "onchain" as "onchain" | "offchain",
      escrow: getAddress(escrow),
      token: getAddress(token),
      amountWei: amountWei.toString(),
      amountLabel: USDMWeiToHuman(amountWei),
      chainId: settlementChainId(),
      createTxUrl: txHash ? explorerTxUrl(txHash) : null,
    }
  } catch (err) {
    console.error("[prepareSettlement] escrow error:", err)
    return { ok: false as const, error: "No pudimos preparar la garantía on-chain. Intenta de nuevo." }
  }
}

/**
 * Record the buyer's on-chain deposit. Verifies the escrow transaction receipt
 * and State.Funded = 1 on-chain BEFORE advancing the order to `escrowed`.
 * Eliminates fake optimistic transitions (BUG-1).
 */
export async function recordDeposit(orderId: string, txHash: string) {
  const parsed = RecordDepositSchema.safeParse({ orderId, txHash })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Parámetros inválidos." }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order } = await supabase
    .from("orders")
    .select(
      "id, client_id, escrow_address, status, purchase_ref, total_USDM_wei, amount_USDM_wei, delivery_vault_id",
    )
    .eq("id", parsed.data.orderId)
    .single<OrderRow>()
  if (!order || order.client_id !== user.id) {
    return { ok: false as const, error: "No encontramos la orden." }
  }
  if (!order.escrow_address) {
    return { ok: false as const, error: "Esta orden no tiene garantía on-chain." }
  }

  // Idempotency: if already escrowed or settled, ensure event + PIN and return existing state
  if (order.status === "escrowed" || order.status === "settled") {
    await ensureOrderFundedEventAndPin({
      orderId: order.id,
      clientId: order.client_id,
      txHash: parsed.data.txHash,
      deliveryVaultId: order.delivery_vault_id,
    })
    return {
      ok: true as const,
      idempotent: true,
      status: order.status as "escrowed" | "settled",
      txUrl: explorerTxUrl(parsed.data.txHash),
    }
  }

  // Verify on-chain receipt and State.Funded (1)
  const expectedWei = orderAmountWei(order)
  const check = await verifyDepositOnChain(
    order.escrow_address as Address,
    parsed.data.txHash as Hex,
    expectedWei,
  )

  if (!check.verified) {
    return {
      ok: false as const,
      error:
        check.error === "insufficient_deposit_amount"
          ? "El monto depositado es menor al total requerido de la orden."
          : "Aún no vemos el depósito confirmado en la red. Intenta en unos segundos.",
    }
  }

  const { error: uerr } = await supabase
    .from("orders")
    .update({
      status: "escrowed",
      deposit_tx_hash: parsed.data.txHash,
      tx_hash: parsed.data.txHash,
    })
    .eq("id", order.id)
    .eq("client_id", user.id)
  if (uerr) return { ok: false as const, error: "No pudimos registrar tu pago." }

  await supabase.from("order_events").insert({
    order_id: order.id,
    actor_id: user.id,
    event_type: "deposited",
    payload: { status: "escrowed", blockNumber: check.blockNumber?.toString() },
    tx_hash: parsed.data.txHash,
  })

  // Record idempotent order.funded:<txHash> in domain_events_log & generate encrypted 4-digit PIN in delivery_vault
  await ensureOrderFundedEventAndPin({
    orderId: order.id,
    clientId: order.client_id,
    txHash: parsed.data.txHash,
    deliveryVaultId: order.delivery_vault_id,
  })

  // Notify buyer of successful funding
  try {
    const { data: prof } = await supabase
      .from("profiles").select("phone").eq("id", user.id).single()
    const ref = order.purchase_ref ?? order.id.slice(0, 8)
    await notifyUser({
      userId: user.id,
      phone: prof?.phone ?? null,
      kind: "order_paid",
      orderId: order.id,
      body: `LANARK: tu compra ${ref} fue pagada y está protegida en garantía. Sigue su estado: ${explorerTxUrl(parsed.data.txHash)}`,
    })
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "notify_skipped"
    console.warn("[recordDeposit] notification note:", reason)
  }

  revalidatePath("/dashboard")
  revalidatePath("/cart")
  revalidatePath("/app")
  return { ok: true as const, status: "escrowed" as const, txUrl: explorerTxUrl(parsed.data.txHash) }
}

/**
 * Save the deposit tx hash as soon as the wallet broadcasts it, before receipt
 * confirmation. Lets the buyer open CeloScan while the tx is still pending.
 * Note: Does NOT transition order to escrowed! Status remains awaiting_settlement.
 */
export async function stageDepositTx(orderId: string, txHash: string) {
  const parsed = StageDepositTxSchema.safeParse({ orderId, txHash })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Parámetros inválidos." }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order } = await supabase
    .from("orders")
    .select("id, client_id")
    .eq("id", parsed.data.orderId)
    .single()
  if (!order || order.client_id !== user.id) {
    return { ok: false as const, error: "No encontramos la orden." }
  }

  const { error: uerr } = await supabase
    .from("orders")
    .update({ tx_hash: parsed.data.txHash, deposit_tx_hash: parsed.data.txHash })
    .eq("id", parsed.data.orderId)
    .eq("client_id", user.id)
  if (uerr) return { ok: false as const, error: "No pudimos registrar el hash." }

  await supabase.from("order_events").insert({
    order_id: parsed.data.orderId,
    actor_id: user.id,
    event_type: "deposit_submitted",
    payload: { txHash: parsed.data.txHash },
    tx_hash: parsed.data.txHash,
  })

  revalidatePath("/dashboard")
  revalidatePath("/cart")
  revalidatePath("/app")
  return { ok: true as const, txUrl: explorerTxUrl(parsed.data.txHash) }
}

/**
 * Release a funded escrow to the seller (settlement worker arbiter).
 * Verified on-chain: advances to `settled` strictly upon confirmed on-chain receipt (State.Released = 2).
 */
export async function releaseOrder(orderId: string) {
  const parsed = ReleaseOrderSchema.safeParse({ orderId })
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Parámetros inválidos." }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: order } = await supabase
    .from("orders")
    .select("id, client_id, shopkeeper_id, status, escrow_address, purchase_ref")
    .eq("id", parsed.data.orderId)
    .single<OrderRow>()
  if (!order) return { ok: false as const, error: "No encontramos la orden." }
  if (order.client_id !== user.id && order.shopkeeper_id !== user.id) {
    return { ok: false as const, error: "Esta orden no es tuya." }
  }
  if (order.status !== "escrowed") {
    return { ok: false as const, error: "Esta orden no está lista para liberar el pago.", status: order.status }
  }
  if (!isWorkerConfigured() || !order.escrow_address) {
    return { ok: false as const, error: "La liberación on-chain no está disponible." }
  }

  try {
    const { txHash } = await releaseEscrow(order.id)
    const admin = createAdminClient()
    await admin
      .from("orders")
      .update({
        status: "settled",
        release_tx_hash: txHash,
        settled_at: new Date().toISOString(),
      })
      .eq("id", order.id)
    await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: user.id,
      event_type: "settled",
      payload: { status: "settled" },
      tx_hash: txHash,
    })

    try {
      const { data: prof } = await admin
        .from("profiles").select("phone").eq("id", order.client_id).single()
      const ref = order.purchase_ref ?? order.id.slice(0, 8)
      await notifyUser({
        userId: order.client_id,
        phone: prof?.phone ?? null,
        kind: "order_settled",
        orderId: order.id,
        body: `LANARK: tu compra ${ref} se completó y el pago fue liberado al vendedor. Comprobante: ${explorerTxUrl(txHash)}`,
      })
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "notify_skipped"
      console.warn("[releaseOrder] notification note:", reason)
    }

    revalidatePath("/dashboard")
    return { ok: true as const, status: "settled" as const, txUrl: explorerTxUrl(txHash) }
  } catch (err) {
    console.error("[releaseOrder] error:", err)
    return { ok: false as const, error: "No pudimos liberar el pago. Intenta de nuevo." }
  }
}
