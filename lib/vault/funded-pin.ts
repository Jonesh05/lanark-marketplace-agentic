import crypto from "node:crypto"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  encryptVaultData,
  computeSaltedHash,
  generateUserSalt,
  generateReceptionPin,
  encryptReceptionPin,
  decryptReceptionPin,
} from "@/lib/vault/crypto"
import { notifyUser } from "@/lib/notify"
import { resolveUserNotificationContact } from "@/lib/notify/contacts"
import { CELO_CHAIN_ID } from "@/lib/celo"

export type DeliverySlotKind =
  | "EXPRESS 30-45 MIN"
  | "FRANJA AM 8-12"
  | "FRANJA PM 2-6"
  | "FRANJA AM"
  | "FRANJA PM"

export interface PlaintextDeliveryRecord {
  recipientName: string
  streetAddress: string
  complement?: string
  city: string
  department: string
  postalCode?: string
  phone: string
  deliveryNotes?: string
  deliverySlot?: DeliverySlotKind
  normalizedAddress: string
  normalizedPhone: string
  [key: string]: unknown
}

export interface VaultRowRecord {
  id: string
  user_id: string
  order_id: string | null
  user_salt: string
  encrypted_data: string
  iv: string
  auth_tag: string
  reception_pin_ciphertext?: string | null
  reception_pin_iv?: string | null
  reception_pin_tag?: string | null
  reception_pin_attempts?: number | null
  reception_pin_verified_at?: string | null
}

export function sha256Hex(payload: Record<string, unknown>): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
}

export async function resolveVaultRowForOrder(
  admin: ReturnType<typeof createAdminClient>,
  order: { id: string; client_id: string; delivery_vault_id?: string | null },
): Promise<VaultRowRecord | null> {
  const selectCols =
    "id, user_id, order_id, user_salt, encrypted_data, iv, auth_tag, reception_pin_ciphertext, reception_pin_iv, reception_pin_tag, reception_pin_attempts, reception_pin_verified_at"

  if (order.delivery_vault_id) {
    const { data } = await admin
      .from("delivery_vault")
      .select(selectCols)
      .eq("id", order.delivery_vault_id)
      .maybeSingle<VaultRowRecord>()
    if (data) return data
  }

  const { data: byOrder } = await admin
    .from("delivery_vault")
    .select(selectCols)
    .eq("order_id", order.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<VaultRowRecord>()
  if (byOrder) return byOrder

  const { data: byUser } = await admin
    .from("delivery_vault")
    .select(selectCols)
    .eq("user_id", order.client_id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<VaultRowRecord>()

  return byUser ?? null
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
  const admin = createAdminClient()
  const nowIso = new Date().toISOString()
  const effectiveTxKey = params.txHash.trim() || params.orderId

  try {
    const payloadHash = sha256Hex({
      orderId: params.orderId,
      clientId: params.clientId,
      txHash: effectiveTxKey,
      chainId: CELO_CHAIN_ID,
    })
    await admin.from("domain_events_log").upsert(
      {
        event_key: `order.funded:${effectiveTxKey}`,
        topic: "order.funded",
        aggregate_id: params.orderId,
        payload_hash: payloadHash,
        status: "processed",
        processed_at: nowIso,
      },
      { onConflict: "event_key", ignoreDuplicates: true },
    )
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "domain_event_log_skipped"
    console.warn("[delivery_vault] domain_events_log upsert note:", reason)
  }

  const existingVault = await resolveVaultRowForOrder(admin, {
    id: params.orderId,
    client_id: params.clientId,
    delivery_vault_id: params.deliveryVaultId,
  })

  if (
    existingVault?.reception_pin_ciphertext &&
    existingVault?.reception_pin_iv &&
    existingVault?.reception_pin_tag
  ) {
    try {
      const existingPin = decryptReceptionPin(
        existingVault.reception_pin_ciphertext,
        existingVault.reception_pin_iv,
        existingVault.reception_pin_tag,
      )
      return { pin: existingPin, vaultRow: existingVault }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "pin_decrypt_regen"
      console.warn(
        "[delivery_vault] regenerating unreadable reception pin:",
        reason,
      )
    }
  }

  const newPin = generateReceptionPin()
  const encryptedPin = encryptReceptionPin(newPin)

  if (existingVault) {
    const { data: updated } = await admin
      .from("delivery_vault")
      .update({
        order_id: existingVault.order_id ?? params.orderId,
        reception_pin_ciphertext: encryptedPin.ciphertext,
        reception_pin_iv: encryptedPin.iv,
        reception_pin_tag: encryptedPin.authTag,
        reception_pin_attempts: existingVault.reception_pin_attempts ?? 0,
        updated_at: nowIso,
      })
      .eq("id", existingVault.id)
      .select(
        "id, user_id, order_id, user_salt, encrypted_data, iv, auth_tag, reception_pin_ciphertext, reception_pin_iv, reception_pin_tag, reception_pin_attempts, reception_pin_verified_at",
      )
      .maybeSingle<VaultRowRecord>()

    if (!params.deliveryVaultId) {
      await admin
        .from("orders")
        .update({ delivery_vault_id: existingVault.id })
        .eq("id", params.orderId)
    }

    if (params.emitNotification !== false) {
      try {
        const contact = await resolveUserNotificationContact(admin, {
          userId: params.clientId,
          orderId: params.orderId,
          deliveryVaultId: existingVault.id,
        })
        await notifyUser({
          userId: params.clientId,
          email: contact.email,
          phone: contact.phone,
          recipientRole: "buyer",
          kind: "order.accepted",
          orderId: params.orderId,
          subject: "Pago asegurado y PIN de recepción listo",
          body: `LANARK: tu pago en garantía quedó asegurado. Tu código PIN de recepción de 4 dígitos ya está disponible en tu panel.`,
        })
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.name : "funded_notify_skipped"
        console.warn("[delivery_vault] funded notification note:", reason)
      }
    }

    return {
      pin: newPin,
      vaultRow: updated ?? {
        ...existingVault,
        reception_pin_ciphertext: encryptedPin.ciphertext,
        reception_pin_iv: encryptedPin.iv,
        reception_pin_tag: encryptedPin.authTag,
      },
    }
  }

  const userSalt = generateUserSalt()
  const placeholderAddressHash = computeSaltedHash(
    "pending_buyer_address",
    userSalt,
  )
  const placeholderContactHash = computeSaltedHash("unprovided", userSalt)
  const placeholderPayload: PlaintextDeliveryRecord = {
    recipientName: "Cliente Verificado",
    streetAddress: "Pendiente por confirmar dirección",
    complement: "",
    city: "Bogotá",
    department: "Cundinamarca",
    postalCode: "",
    phone: "",
    deliveryNotes: "",
    deliverySlot: "EXPRESS 30-45 MIN",
    normalizedAddress: "pendiente por confirmar direccion",
    normalizedPhone: "",
  }
  const encryptedData = encryptVaultData(placeholderPayload)

  const { data: created } = await admin
    .from("delivery_vault")
    .insert({
      user_id: params.clientId,
      order_id: params.orderId,
      user_salt: userSalt,
      address_hash: placeholderAddressHash,
      contact_hash: placeholderContactHash,
      encrypted_data: encryptedData.ciphertext,
      iv: encryptedData.iv,
      auth_tag: encryptedData.authTag,
      key_version: 1,
      reception_pin_ciphertext: encryptedPin.ciphertext,
      reception_pin_iv: encryptedPin.iv,
      reception_pin_tag: encryptedPin.authTag,
      reception_pin_attempts: 0,
    })
    .select(
      "id, user_id, order_id, user_salt, encrypted_data, iv, auth_tag, reception_pin_ciphertext, reception_pin_iv, reception_pin_tag, reception_pin_attempts, reception_pin_verified_at",
    )
    .maybeSingle<VaultRowRecord>()

  if (created?.id) {
    await admin
      .from("orders")
      .update({ delivery_vault_id: created.id })
      .eq("id", params.orderId)
  }

  if (params.emitNotification !== false) {
    try {
      const contact = await resolveUserNotificationContact(admin, {
        userId: params.clientId,
        orderId: params.orderId,
        deliveryVaultId: created?.id ?? null,
      })
      await notifyUser({
        userId: params.clientId,
        email: contact.email,
        phone: contact.phone,
        recipientRole: "buyer",
        kind: "order.accepted",
        orderId: params.orderId,
        subject: "Pago asegurado y PIN de recepción listo",
        body: `LANARK: tu pago en garantía quedó asegurado. Tu código PIN de recepción de 4 dígitos ya está disponible en tu panel.`,
      })
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "funded_notify_skipped"
      console.warn("[delivery_vault] funded notification note:", reason)
    }
  }

  return { pin: newPin, vaultRow: created ?? null }
}
