"use server"

import { z } from "zod"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  encryptVaultData,
  decryptVaultData,
  computeSaltedHash,
  normalizeAddress,
  normalizePhone,
  generateUserSalt,
  maskPhone,
  maskAddress,
  authorizeVaultAccess,
  generateReceptionPin,
  encryptReceptionPin,
  decryptReceptionPin,
  verifyReceptionPinConstantTime,
  MAX_PIN_ATTEMPTS,
} from "@/lib/vault/crypto"
import {
  ensureOrderFundedEventAndPin as ensureOrderFundedEventAndPinCore,
  resolveVaultRowForOrder,
  sha256Hex,
  type DeliverySlotKind,
  type PlaintextDeliveryRecord,
  type VaultRowRecord,
} from "@/lib/vault/funded-pin"
import {
  notifyUser,
  maskEmail,
  normalizeColombianPhone,
  resolveHonestDeliveryStatus,
} from "@/lib/notify"
import { resolveUserNotificationContact } from "@/lib/notify/contacts"
import { CELO_CHAIN_ID, USDMWeiToHuman } from "@/lib/celo"
import { formatCopm } from "@/lib/currency"

// ============================================================================
// Zod Input Schemas
// ============================================================================

const DeliverySlotEnum = z.enum([
  "EXPRESS 30-45 MIN",
  "FRANJA AM 8-12",
  "FRANJA PM 2-6",
  "FRANJA AM",
  "FRANJA PM",
])

function normalizeDeliverySlot(slot?: string | null): DeliverySlotKind {
  if (slot === "FRANJA AM" || slot === "FRANJA AM 8-12") return "FRANJA AM 8-12"
  if (slot === "FRANJA PM" || slot === "FRANJA PM 2-6") return "FRANJA PM 2-6"
  return "EXPRESS 30-45 MIN"
}

const SaveDeliveryProfileSchema = z.object({
  recipientName: z.string().min(1, "Nombre de destinatario requerido").max(120),
  streetAddress: z.string().min(3, "Dirección requerida").max(250),
  complement: z.string().max(120).optional().default(""),
  city: z.string().min(1, "Ciudad requerida").max(100),
  department: z.string().min(1, "Departamento requerido").max(100),
  postalCode: z.string().max(20).optional().default(""),
  phone: z.string().min(7, "Teléfono requerido").max(30),
  deliveryNotes: z.string().max(600).optional().default(""),
  deliverySlot: DeliverySlotEnum.optional().default("EXPRESS 30-45 MIN"),
  orderId: z.string().uuid("ID de pedido inválido").optional(),
})

export type SaveDeliveryProfileInput = z.infer<typeof SaveDeliveryProfileSchema>

const GetDeliveryDetailsSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido"),
})

export type GetDeliveryDetailsInput = z.infer<typeof GetDeliveryDetailsSchema>

const GetClientReceptionCodeSchema = z
  .union([
    z.string().uuid("ID de pedido inválido").transform((orderId) => ({ orderId })),
    z.object({
      orderId: z.string().uuid("ID de pedido inválido").optional(),
    }),
    z.undefined().transform(() => ({ orderId: undefined })),
  ])

const DispatchOrderSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido"),
  deliverySlot: DeliverySlotEnum.optional(),
})

const VerifyOrderReceptionPinSchema = z.object({
  orderId: z.string().uuid("ID de pedido inválido"),
  pin: z.string().regex(/^\d{4}$/, "El PIN de recepción debe tener exactamente 4 dígitos"),
})

export interface OrderDeliveryMeta {
  id: string
  status: string
  fulfillmentStatus: string
  purchaseRef: string | null
  escrowAddress: string | null
  depositTxHash: string | null
  releaseTxHash: string | null
  pinVerified: boolean
  pinVerifiedAt: string | null
  pinAttempts: number
  maxPinAttempts: number
}

export interface ClientReceptionReceipt {
  orderId: string
  purchaseRef: string | null
  productTitle: string | null
  orderStatus: string
  fulfillmentStatus: string
  amountUsdm: string
  amountCopm: string
  escrowAddress: string | null
  txHash: string | null
  depositTxHash: string | null
  releaseTxHash: string | null
  deliverySlot: DeliverySlotKind
  maskedPhone: string | null
  maskedEmail?: string | null
  notificationStatus: string
  pin: string
  verified: boolean
  verifiedAt: string | null
  attempts: number
  maxAttempts: number
  createdAt: string
}

interface OrderVaultLookupRow {
  id: string
  client_id: string
  shopkeeper_id: string
  status: string
  fulfillment_status?: string | null
  delivery_vault_id?: string | null
  purchase_ref?: string | null
  escrow_address?: string | null
  deposit_tx_hash?: string | null
  release_tx_hash?: string | null
  tx_hash?: string | null
  amount_USDM_wei?: string | null
  total_USDM_wei?: string | null
  amount_cusd_wei?: string | null
  total_cusd_wei?: string | null
  created_at?: string
}

interface BuyerProfileLookupRow {
  display_name?: string | null
  full_name?: string | null
  delivery_address?: string | null
  phone?: string | null
  city?: string | null
  neighborhood?: string | null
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

/**
 * Idempotently logs `order.funded:<txHash>` in `domain_events_log` and ensures
 * the order's `delivery_vault` record holds an AES-256-GCM encrypted 4-digit reception PIN.
 */
export async function ensureOrderFundedEventAndPin(params: {
  orderId: string
  clientId: string
  txHash: string
  deliveryVaultId?: string | null
  emitNotification?: boolean
}): Promise<{ pin: string; vaultRow: VaultRowRecord | null }> {
  return ensureOrderFundedEventAndPinCore(params)
}

// ============================================================================
// Server Actions
// ============================================================================

/**
 * Encrypts and persists buyer delivery details into the zero-PII delivery_vault.
 * Returns only salted digests and masked presentation previews.
 */
export async function saveDeliveryVaultProfile(rawInput: unknown) {
  const parsed = SaveDeliveryProfileSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Parámetros de entrega inválidos",
    }
  }

  const input = parsed.data
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  try {
    // Check if user already has an existing salt/PIN in delivery_vault
    const { data: existingVault } = await supabase
      .from("delivery_vault")
      .select(
        "id, user_salt, reception_pin_ciphertext, reception_pin_iv, reception_pin_tag, reception_pin_attempts, reception_pin_verified_at",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{
        id: string
        user_salt: string
        reception_pin_ciphertext?: string | null
        reception_pin_iv?: string | null
        reception_pin_tag?: string | null
        reception_pin_attempts?: number | null
        reception_pin_verified_at?: string | null
      }>()

    const userSalt = existingVault?.user_salt ?? generateUserSalt()
    const normAddress = normalizeAddress(input.streetAddress)
    const normPhone = normalizePhone(input.phone)

    const addressHash = computeSaltedHash(normAddress, userSalt)
    const contactHash = computeSaltedHash(normPhone, userSalt)

    const payload: PlaintextDeliveryRecord = {
      recipientName: input.recipientName,
      streetAddress: input.streetAddress,
      complement: input.complement,
      city: input.city,
      department: input.department,
      postalCode: input.postalCode,
      phone: input.phone,
      deliveryNotes: input.deliveryNotes,
      deliverySlot: input.deliverySlot,
      normalizedAddress: normAddress,
      normalizedPhone: normPhone,
    }

    const encrypted = encryptVaultData(payload)

    // Insert new delivery_vault record preserving any active reception PIN
    const { data: vaultRecord, error: insertError } = await supabase
      .from("delivery_vault")
      .insert({
        user_id: user.id,
        order_id: input.orderId ?? null,
        user_salt: userSalt,
        address_hash: addressHash,
        contact_hash: contactHash,
        encrypted_data: encrypted.ciphertext,
        iv: encrypted.iv,
        auth_tag: encrypted.authTag,
        key_version: 1,
        reception_pin_ciphertext: existingVault?.reception_pin_ciphertext ?? null,
        reception_pin_iv: existingVault?.reception_pin_iv ?? null,
        reception_pin_tag: existingVault?.reception_pin_tag ?? null,
        reception_pin_attempts: existingVault?.reception_pin_attempts ?? 0,
        reception_pin_verified_at: existingVault?.reception_pin_verified_at ?? null,
      })
      .select("id")
      .single()

    if (insertError || !vaultRecord) {
      console.error("[delivery_vault] Failed to insert vault record:", insertError?.message)
      return { ok: false as const, error: "Error guardando información en bóveda segura" }
    }

    const vaultId = vaultRecord.id

    // Update profiles table with vault reference and hashes
    await supabase
      .from("profiles")
      .update({
        delivery_vault_id: vaultId,
        delivery_address_hash: addressHash,
        delivery_contact_hash: contactHash,
        delivery_address: maskAddress(input.streetAddress),
      })
      .eq("id", user.id)

    // If orderId is provided, link to the order
    if (input.orderId) {
      await supabase
        .from("orders")
        .update({
          delivery_vault_id: vaultId,
          delivery_address_hash: addressHash,
          delivery_contact_hash: contactHash,
        })
        .eq("id", input.orderId)
        .eq("client_id", user.id)
    }

    return {
      ok: true as const,
      vaultId,
      addressHash,
      contactHash,
      deliverySlot: input.deliverySlot,
      masked: {
        phone: maskPhone(input.phone),
        address: maskAddress(input.streetAddress),
      },
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error inesperado en bóveda"
    console.error("[delivery_vault] saveDeliveryVaultProfile exception:", message)
    const isConfigError = message.includes("LANARK_VAULT_ENCRYPTION_KEY")
    return {
      ok: false as const,
      error: isConfigError
        ? "La bóveda segura de entregas no está configurada en el servidor. Contacta a soporte."
        : "No pudimos guardar tu dirección en la bóveda segura. Intenta de nuevo.",
    }
  }
}

/**
 * Role-locked retrieval and decryption of delivery details for an order.
 * Strictly verifies caller role and order payment state (Shopkeeper Anti-IDOR).
 */
export async function getDeliveryDetailsForOrder(rawInput: unknown) {
  const parsed = GetDeliveryDetailsSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "ID de pedido inválido",
    }
  }

  const { orderId } = parsed.data
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  try {
    // 1. Fetch user's role
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()

    const role = profile?.role ?? "client"

    // 2. Fetch order metadata
    const admin = createAdminClient()
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, status, fulfillment_status, delivery_vault_id, purchase_ref, escrow_address, deposit_tx_hash, release_tx_hash, tx_hash",
      )
      .eq("id", orderId)
      .maybeSingle<OrderVaultLookupRow>()

    if (orderError || !order) {
      return { ok: false as const, error: "Pedido no encontrado" }
    }

    // 3. Enforce role-locking access policy (strict Anti-IDOR: order.shopkeeper_id === user.id for shopkeeper)
    const authResult = authorizeVaultAccess({
      role,
      userId: user.id,
      order: {
        id: order.id,
        client_id: order.client_id,
        shopkeeper_id: order.shopkeeper_id,
        status: order.status,
        fulfillment_status: order.fulfillment_status ?? null,
      },
    })

    if (!authResult.authorized) {
      return {
        ok: false as const,
        error: authResult.error ?? "Acceso no autorizado a los datos de entrega",
        reason: authResult.reason,
      }
    }

    // 4. Ensure funded order has a reception PIN generated in delivery_vault
    const txKey = order.deposit_tx_hash ?? order.tx_hash ?? order.id
    const { vaultRow } = await ensureOrderFundedEventAndPin({
      orderId: order.id,
      clientId: order.client_id,
      txHash: txKey,
      deliveryVaultId: order.delivery_vault_id,
    })

    const orderMeta: OrderDeliveryMeta = {
      id: order.id,
      status: order.status,
      fulfillmentStatus: order.fulfillment_status ?? "pending_review",
      purchaseRef: order.purchase_ref ?? null,
      escrowAddress: order.escrow_address ?? null,
      depositTxHash: order.deposit_tx_hash ?? order.tx_hash ?? null,
      releaseTxHash: order.release_tx_hash ?? null,
      pinVerified: Boolean(
        vaultRow?.reception_pin_verified_at || order.fulfillment_status === "delivered",
      ),
      pinVerifiedAt: vaultRow?.reception_pin_verified_at ?? null,
      pinAttempts: vaultRow?.reception_pin_attempts ?? 0,
      maxPinAttempts: MAX_PIN_ATTEMPTS,
    }

    if (!vaultRow || !vaultRow.encrypted_data) {
      return {
        ok: false as const,
        error: "Registro de entrega no encontrado en bóveda",
        orderMeta,
      }
    }

    // 5. Decrypt payload
    const decrypted = decryptVaultData<PlaintextDeliveryRecord>({
      ciphertext: vaultRow.encrypted_data,
      iv: vaultRow.iv,
      authTag: vaultRow.auth_tag,
    })

    return {
      ok: true as const,
      data: decrypted,
      orderMeta,
      masked: {
        phone: maskPhone(decrypted.phone),
        address: maskAddress(decrypted.streetAddress),
      },
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error descifrando datos de entrega"
    console.error("[delivery_vault] getDeliveryDetailsForOrder exception:", message)
    return { ok: false as const, error: message }
  }
}

/**
 * Buyer-only Server Action: returns the 4-digit reception PIN, dynamic Celoscan links,
 * delivery slot, and notification status for the buyer's funded/shipped/delivered order(s).
 * Enforces strict Anti-IDOR: `order.client_id === user.id`.
 */
export async function getClientReceptionCode(rawInput?: unknown) {
  const parsed = GetClientReceptionCodeSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Parámetros inválidos",
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  try {
    const admin = createAdminClient()
    const requestedOrderId = parsed.data.orderId

    const fundedStatuses = [
      "funded",
      "escrowed",
      "packed",
      "preparing",
      "shipped",
      "dispatched",
      "delivered",
      "settled",
      "confirmed",
    ]

    let ordersList: OrderVaultLookupRow[] = []

    if (requestedOrderId) {
      const { data: singleOrder, error: singleErr } = await admin
        .from("orders")
        .select(
          "id, client_id, shopkeeper_id, status, fulfillment_status, delivery_vault_id, purchase_ref, escrow_address, deposit_tx_hash, release_tx_hash, tx_hash, amount_USDM_wei, total_USDM_wei, created_at",
        )
        .eq("id", requestedOrderId)
        .maybeSingle<OrderVaultLookupRow>()

      if (singleErr || !singleOrder) {
        return { ok: false as const, error: "Pedido no encontrado" }
      }
      if (singleOrder.client_id !== user.id) {
        return { ok: false as const, error: "Acceso denegado: este pedido no pertenece a tu cuenta" }
      }
      if (
        !fundedStatuses.includes(singleOrder.status) &&
        !["accepted", "preparing", "packed", "shipped", "dispatched", "delivered"].includes(
          singleOrder.fulfillment_status ?? "",
        )
      ) {
        return {
          ok: false as const,
          error: "El código PIN de recepción se habilita cuando el pedido tiene pago asegurado",
          reason: "order_not_funded" as const,
        }
      }
      ordersList = [singleOrder]
    } else {
      const { data: buyerOrders } = await admin
        .from("orders")
        .select(
          "id, client_id, shopkeeper_id, status, fulfillment_status, delivery_vault_id, purchase_ref, escrow_address, deposit_tx_hash, release_tx_hash, tx_hash, amount_USDM_wei, total_USDM_wei, created_at",
        )
        .eq("client_id", user.id)
        .in("status", fundedStatuses)
        .order("created_at", { ascending: false })
        .limit(5)

      ordersList = (buyerOrders ?? []) as OrderVaultLookupRow[]
    }

    if (ordersList.length === 0) {
      return {
        ok: true as const,
        receipt: null,
        receipts: [] as ClientReceptionReceipt[],
      }
    }

    // Resolve fallback buyer profile phone & auth email once outside loop
    const buyerContact = await resolveUserNotificationContact(admin, {
      userId: user.id,
    })
    const maskedEmail = maskEmail(buyerContact.email)

    const receipts: ClientReceptionReceipt[] = []

    for (const ord of ordersList) {
      if (ord.client_id !== user.id) continue

      const txKey = ord.deposit_tx_hash ?? ord.tx_hash ?? ord.id
      const { pin, vaultRow } = await ensureOrderFundedEventAndPin({
        orderId: ord.id,
        clientId: user.id,
        txHash: txKey,
        deliveryVaultId: ord.delivery_vault_id,
      })

      let deliverySlot: DeliverySlotKind = "EXPRESS 30-45 MIN"
      let rawPhone = buyerContact.phone

      if (vaultRow?.encrypted_data && vaultRow?.iv && vaultRow?.auth_tag) {
        try {
          const decrypted = decryptVaultData<PlaintextDeliveryRecord>({
            ciphertext: vaultRow.encrypted_data,
            iv: vaultRow.iv,
            authTag: vaultRow.auth_tag,
          })
          if (decrypted.deliverySlot) {
            deliverySlot = normalizeDeliverySlot(decrypted.deliverySlot)
          }
          const vaultPhone = normalizeColombianPhone(decrypted.phone)
          if (vaultPhone) {
            rawPhone = vaultPhone
          }
        } catch (err: unknown) {
          const reason = err instanceof Error ? err.name : "vault_parse_fallback"
          console.warn("[delivery_vault] fallback slot/phone:", reason)
        }
      }

      // Look up latest order item title if available
      const { data: firstItem } = await admin
        .from("order_items")
        .select("title_snapshot")
        .eq("order_id", ord.id)
        .limit(1)
        .maybeSingle<{ title_snapshot: string | null }>()

      // Look up latest notification attempt status honestly
      const { data: latestNotification } = await admin
        .from("notifications")
        .select("status, kind, channel, error, provider")
        .eq("order_id", ord.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle<{
          status: string | null
          kind: string | null
          channel: string | null
          error: string | null
          provider: string | null
        }>()

      const wei = safeWei(ord.total_USDM_wei ?? ord.amount_USDM_wei)
      const verified = Boolean(
        vaultRow?.reception_pin_verified_at || ord.fulfillment_status === "delivered",
      )

      const notificationStatus = resolveHonestDeliveryStatus(
        latestNotification
          ? {
              status: latestNotification.status ?? undefined,
              channel: latestNotification.channel,
              error: latestNotification.error ?? undefined,
              provider: latestNotification.provider,
            }
          : null,
      )

      receipts.push({
        orderId: ord.id,
        purchaseRef: ord.purchase_ref ?? null,
        productTitle: firstItem?.title_snapshot ?? null,
        orderStatus: ord.status,
        fulfillmentStatus: ord.fulfillment_status ?? "pending_review",
        amountUsdm: USDMWeiToHuman(wei),
        amountCopm: formatCopm(wei),
        escrowAddress: ord.escrow_address ?? null,
        txHash: ord.deposit_tx_hash ?? ord.tx_hash ?? ord.release_tx_hash ?? null,
        depositTxHash: ord.deposit_tx_hash ?? ord.tx_hash ?? null,
        releaseTxHash: ord.release_tx_hash ?? null,
        deliverySlot,
        maskedPhone: rawPhone ? maskPhone(rawPhone) : null,
        maskedEmail,
        notificationStatus,
        pin,
        verified,
        verifiedAt: vaultRow?.reception_pin_verified_at ?? null,
        attempts: vaultRow?.reception_pin_attempts ?? 0,
        maxAttempts: MAX_PIN_ATTEMPTS,
        createdAt: ord.created_at ?? new Date().toISOString(),
      })
    }

    const primary = receipts[0] ?? null
    return {
      ok: true as const,
      receipt: primary,
      receipts,
      pin: primary?.pin ?? null,
      verified: primary?.verified ?? false,
      verifiedAt: primary?.verifiedAt ?? null,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error obteniendo código de recepción"
    console.error("[delivery_vault] getClientReceptionCode exception:", message)
    return { ok: false as const, error: message }
  }
}

/**
 * Shopkeeper Server Action: dispatches a funded order and sends an automated
 * zero-PII notification to the buyer via `lib/notify/index.ts`.
 * Enforces strict Anti-IDOR: `order.shopkeeper_id === user.id`.
 */
export async function dispatchOrderWithNotification(rawInput: unknown) {
  const parsed = DispatchOrderSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Parámetros de despacho inválidos",
    }
  }

  const { orderId, deliverySlot } = parsed.data
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  try {
    const admin = createAdminClient()
    const { data: order, error: orderErr } = await admin
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, status, fulfillment_status, delivery_vault_id, purchase_ref, escrow_address, amount_USDM_wei, total_USDM_wei",
      )
      .eq("id", orderId)
      .maybeSingle<OrderVaultLookupRow>()

    if (orderErr || !order) {
      return { ok: false as const, error: "Pedido no encontrado" }
    }

    // Strict Anti-IDOR: only the assigned shopkeeper may dispatch the order
    if (order.shopkeeper_id !== user.id) {
      return { ok: false as const, error: "Acceso denegado (Anti-IDOR): este pedido no pertenece a tu tienda" }
    }

    if (order.fulfillment_status === "delivered") {
      return {
        ok: true as const,
        fulfillment_status: "delivered" as const,
        alreadyDelivered: true,
      }
    }

    const { error: updateErr } = await admin
      .from("orders")
      .update({ fulfillment_status: "dispatched" })
      .eq("id", order.id)
      .eq("shopkeeper_id", user.id)

    if (updateErr) {
      return { ok: false as const, error: "No se pudo actualizar el estado de despacho" }
    }

    const nowIso = new Date().toISOString()

    // Log idempotent domain event
    try {
      await admin.from("domain_events_log").upsert(
        {
          event_key: `order.shipped:${order.id}`,
          topic: "order.shipped",
          aggregate_id: order.id,
          payload_hash: sha256Hex({
            orderId: order.id,
            shopkeeperId: user.id,
            fulfillmentStatus: "dispatched",
            deliverySlot: deliverySlot ?? "EXPRESS 30-45 MIN",
          }),
          status: "processed",
          processed_at: nowIso,
        },
        { onConflict: "event_key", ignoreDuplicates: true },
      )
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "domain_event_shipped_skipped"
      console.warn("[delivery_vault] domain_events_log shipped note:", reason)
    }

    await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: user.id,
      event_type: "shipped",
      payload: {
        fulfillment_status: "dispatched",
        by: "shopkeeper",
        delivery_slot: deliverySlot ?? "EXPRESS 30-45 MIN",
      },
    })

    // Resolve buyer email & phone in-memory only for notification (never logged in plaintext)
    const buyerContact = await resolveUserNotificationContact(admin, {
      userId: order.client_id,
      orderId: order.id,
      deliveryVaultId: order.delivery_vault_id,
    })

    const wei = safeWei(order.total_USDM_wei ?? order.amount_USDM_wei)
    const refLabel = order.purchase_ref ?? order.id.slice(0, 8)
    const slotLabel = deliverySlot ?? "EXPRESS 30-45 MIN"

    const notifyRes = await notifyUser({
      userId: order.client_id,
      email: buyerContact.email,
      phone: buyerContact.phone,
      recipientRole: "buyer",
      kind: "order.dispatched",
      subject: `Tu pedido ${refLabel} va en camino`,
      body: `Tu pedido ${refLabel} va en camino (${slotLabel}). Ten listo tu PIN de 4 dígitos para entregarlo al domiciliario al recibir.`,
      orderId: order.id,
      purchaseRef: refLabel,
      amountUsdm: USDMWeiToHuman(wei),
      amountCopm: formatCopm(wei),
      amountWei: wei.toString(),
      escrowAddress: order.escrow_address ?? undefined,
      metadata: {
        purchaseRef: refLabel,
        deliverySlot: slotLabel,
      },
    })

    revalidatePath("/dashboard")
    return {
      ok: true as const,
      fulfillment_status: "dispatched" as const,
      notificationStatus: notifyRes.status,
      maskedPhone: buyerContact.phone ? maskPhone(buyerContact.phone) : null,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error al despachar el pedido"
    console.error("[delivery_vault] dispatchOrderWithNotification exception:", message)
    return { ok: false as const, error: message }
  }
}

/**
 * Shopkeeper Server Action: verifies the buyer's 4-digit reception PIN using
 * constant-time comparison (`crypto.timingSafeEqual`).
 * - Enforces strict Anti-IDOR (`order.shopkeeper_id === user.id`).
 * - Enforces max 5 failed attempts (`MAX_PIN_ATTEMPTS = 5`).
 * - On match: sets `reception_pin_verified_at = now()`, transitions `fulfillment_status = 'delivered'`,
 *   and records `order.delivered:<orderId>` in `domain_events_log` and `order_events`.
 */
export async function verifyOrderReceptionPin(rawInput: unknown) {
  const parsed = VerifyOrderReceptionPinSchema.safeParse(rawInput)
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "El PIN debe tener exactamente 4 dígitos",
    }
  }

  const { orderId, pin } = parsed.data
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  try {
    const admin = createAdminClient()
    const { data: order, error: orderErr } = await admin
      .from("orders")
      .select(
        "id, client_id, shopkeeper_id, status, fulfillment_status, delivery_vault_id, purchase_ref, escrow_address, deposit_tx_hash, tx_hash, amount_USDM_wei, total_USDM_wei",
      )
      .eq("id", orderId)
      .maybeSingle<OrderVaultLookupRow>()

    if (orderErr || !order) {
      return { ok: false as const, error: "Pedido no encontrado" }
    }

    // Strict Anti-IDOR check
    if (order.shopkeeper_id !== user.id) {
      return {
        ok: false as const,
        error: "Acceso denegado (Anti-IDOR): este pedido no pertenece a tu tienda",
      }
    }

    // Ensure vault record and PIN exist for this order
    const txKey = order.deposit_tx_hash ?? order.tx_hash ?? order.id
    const { vaultRow } = await ensureOrderFundedEventAndPin({
      orderId: order.id,
      clientId: order.client_id,
      txHash: txKey,
      deliveryVaultId: order.delivery_vault_id,
    })

    if (
      !vaultRow ||
      !vaultRow.reception_pin_ciphertext ||
      !vaultRow.reception_pin_iv ||
      !vaultRow.reception_pin_tag
    ) {
      return {
        ok: false as const,
        error: "El pedido aún no cuenta con un PIN de recepción activo en bóveda",
      }
    }

    // Idempotent: if already verified, return success
    if (vaultRow.reception_pin_verified_at && order.fulfillment_status === "delivered") {
      return {
        ok: true as const,
        fulfillment_status: "delivered" as const,
        verifiedAt: vaultRow.reception_pin_verified_at,
        alreadyVerified: true,
      }
    }

    const currentAttempts = vaultRow.reception_pin_attempts ?? 0
    if (currentAttempts >= MAX_PIN_ATTEMPTS) {
      return {
        ok: false as const,
        error: "PIN bloqueado por alcanzar el máximo de 5 intentos fallidos.",
        locked: true,
        attempts: currentAttempts,
        remainingAttempts: 0,
      }
    }

    const expectedPin = decryptReceptionPin(
      vaultRow.reception_pin_ciphertext,
      vaultRow.reception_pin_iv,
      vaultRow.reception_pin_tag,
    )

    const isMatch = verifyReceptionPinConstantTime(pin, expectedPin)

    if (!isMatch) {
      const nextAttempts = currentAttempts + 1
      await admin
        .from("delivery_vault")
        .update({
          reception_pin_attempts: nextAttempts,
          updated_at: new Date().toISOString(),
        })
        .eq("id", vaultRow.id)

      const remaining = Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts)
      return {
        ok: false as const,
        error:
          remaining > 0
            ? `PIN incorrecto. Te quedan ${remaining} ${remaining === 1 ? "intento" : "intentos"}.`
            : "PIN incorrecto. Se alcanzó el límite de 5 intentos fallidos.",
        locked: nextAttempts >= MAX_PIN_ATTEMPTS,
        attempts: nextAttempts,
        remainingAttempts: remaining,
      }
    }

    // Match! Mark reception_pin_verified_at and transition order fulfillment_status to 'delivered'
    const nowIso = new Date().toISOString()

    await admin
      .from("delivery_vault")
      .update({
        reception_pin_verified_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", vaultRow.id)

    const { error: orderUpdateErr } = await admin
      .from("orders")
      .update({ fulfillment_status: "delivered" })
      .eq("id", order.id)
      .eq("shopkeeper_id", user.id)

    if (orderUpdateErr) {
      return { ok: false as const, error: "Error al marcar el pedido como entregado" }
    }

    // Record idempotent domain event `order.delivered:<orderId>`
    try {
      await admin.from("domain_events_log").upsert(
        {
          event_key: `order.delivered:${order.id}`,
          topic: "order.delivered",
          aggregate_id: order.id,
          payload_hash: sha256Hex({
            orderId: order.id,
            shopkeeperId: user.id,
            verifiedAt: nowIso,
            fulfillmentStatus: "delivered",
          }),
          status: "processed",
          processed_at: nowIso,
        },
        { onConflict: "event_key", ignoreDuplicates: true },
      )
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "domain_event_delivered_skipped"
      console.warn("[delivery_vault] domain_events_log delivered note:", reason)
    }

    await admin.from("order_events").insert({
      order_id: order.id,
      actor_id: user.id,
      event_type: "delivered",
      payload: {
        fulfillment_status: "delivered",
        by: "shopkeeper",
        pin_verified: true,
        verified_at: nowIso,
      },
    })

    // Notify buyer of verified delivery (zero raw PII in logs)
    const wei = safeWei(order.total_USDM_wei ?? order.amount_USDM_wei)
    const refLabel = order.purchase_ref ?? order.id.slice(0, 8)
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
      kind: "order.delivered",
      subject: `Entrega confirmada · ${refLabel}`,
      body: `Entrega confirmada con tu PIN para el pedido ${refLabel}. Garantía lista para liquidación en Celo.`,
      orderId: order.id,
      purchaseRef: refLabel,
      amountUsdm: USDMWeiToHuman(wei),
      amountCopm: formatCopm(wei),
      amountWei: wei.toString(),
      escrowAddress: order.escrow_address ?? undefined,
    })

    revalidatePath("/dashboard")
    return {
      ok: true as const,
      fulfillment_status: "delivered" as const,
      verifiedAt: nowIso,
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error verificando el PIN de recepción"
    console.error("[delivery_vault] verifyOrderReceptionPin exception:", message)
    return { ok: false as const, error: message }
  }
}

/**
 * Returns masked delivery details for the authenticated user's active profile.
 */
export async function getMaskedDeliveryProfile() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false as const, error: "No autenticado" }
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("delivery_address, phone, delivery_address_hash")
    .eq("id", user.id)
    .maybeSingle()

  if (!profile) {
    return { ok: false as const, error: "Perfil no encontrado" }
  }

  return {
    ok: true as const,
    hasSavedAddress: Boolean(profile.delivery_address || profile.delivery_address_hash),
    maskedAddress: profile.delivery_address ? maskAddress(profile.delivery_address) : null,
    maskedPhone: profile.phone ? maskPhone(profile.phone) : null,
  }
}

