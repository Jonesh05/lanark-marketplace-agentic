/**
 * Server-only helper to resolve real notification targets (email & phone) in memory
 * for buyers and shopkeepers from delivery_vault, profiles, and Supabase Auth.
 *
 * Strictly filters synthetic wallet emails (@wallet.lanark.local) and placeholder
 * phone numbers (+573000000040), and never logs plaintext contacts.
 */
import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { decryptVaultData } from "@/lib/vault/crypto"
import {
  isDeliverableEmail,
  normalizeColombianPhone,
  notifyUser,
  type NotifyResult,
} from "@/lib/notify"

export interface NotificationContact {
  email: string | null
  phone: string | null
  displayName: string | null
}

interface EncryptedVaultSnippet {
  encrypted_data: string | null
  iv: string | null
  auth_tag: string | null
}

interface ProfileContactRow {
  phone: string | null
  display_name: string | null
}

export async function resolveUserNotificationContact(
  admin: ReturnType<typeof createAdminClient>,
  params: {
    userId: string
    orderId?: string | null
    deliveryVaultId?: string | null
  },
): Promise<NotificationContact> {
  let phone: string | null = null
  let email: string | null = null
  let displayName: string | null = null

  // 1. If tied to a delivery vault order, try reading encrypted phone first
  if (params.deliveryVaultId || params.orderId) {
    try {
      let vaultRow: EncryptedVaultSnippet | null = null
      if (params.deliveryVaultId) {
        const { data } = await admin
          .from("delivery_vault")
          .select("encrypted_data, iv, auth_tag")
          .eq("id", params.deliveryVaultId)
          .maybeSingle<EncryptedVaultSnippet>()
        vaultRow = data ?? null
      } else if (params.orderId) {
        const { data } = await admin
          .from("delivery_vault")
          .select("encrypted_data, iv, auth_tag")
          .eq("order_id", params.orderId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle<EncryptedVaultSnippet>()
        vaultRow = data ?? null
      }

      if (vaultRow?.encrypted_data && vaultRow.iv && vaultRow.auth_tag) {
        const decrypted = decryptVaultData<{ phone?: string; recipientName?: string }>({
          ciphertext: vaultRow.encrypted_data,
          iv: vaultRow.iv,
          authTag: vaultRow.auth_tag,
        })
        phone = normalizeColombianPhone(decrypted.phone)
        if (!displayName && decrypted.recipientName) {
          displayName = decrypted.recipientName
        }
      }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "vault_contact_lookup_skipped"
      console.warn("[notify/contacts] vault lookup skipped:", reason)
    }
  }

  // 2. Fallback to public.profiles
  try {
    const { data: profile } = await admin
      .from("profiles")
      .select("phone, display_name")
      .eq("id", params.userId)
      .maybeSingle<ProfileContactRow>()

    if (!phone) {
      phone = normalizeColombianPhone(profile?.phone)
    }
    if (!displayName && profile?.display_name) {
      displayName = profile.display_name
    }
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "profile_contact_lookup_skipped"
    console.warn("[notify/contacts] profile lookup skipped:", reason)
  }

  // 3. Resolve Auth user email & fallback phone (service-role admin lookup)
  try {
    const { data } = await admin.auth.admin.getUserById(params.userId)
    const authUser = data?.user
    if (authUser) {
      if (isDeliverableEmail(authUser.email)) {
        email = authUser.email!.trim()
      }
      if (!phone) {
        phone = normalizeColombianPhone(authUser.phone)
      }
    }
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.name : "auth_contact_lookup_skipped"
    console.warn("[notify/contacts] auth lookup skipped:", reason)
  }

  return { email, phone, displayName }
}

export interface NotifyOrderPartiesInput {
  orderId: string
  clientId: string
  shopkeeperId?: string | null
  deliveryVaultId?: string | null
  purchaseRef?: string | null
  storeName?: string | null
  amountUsdm?: string
  amountCopm?: string
  amountWei?: string | bigint
  escrowAddress?: string | null
  txUrl?: string | null
  kind:
    | "order_created"
    | "order_paid"
    | "order_dispatched"
    | "order_delivered"
    | "order_settled"
  buyerBody: string
  buyerSubject?: string
  shopkeeperBody?: string | null
  shopkeeperSubject?: string
}

export async function notifyOrderParties(
  admin: ReturnType<typeof createAdminClient>,
  input: NotifyOrderPartiesInput,
): Promise<{ buyer: NotifyResult; shopkeeper: NotifyResult | null }> {
  const ref = input.purchaseRef ?? input.orderId.slice(0, 8)
  const buyerContact = await resolveUserNotificationContact(admin, {
    userId: input.clientId,
    orderId: input.orderId,
    deliveryVaultId: input.deliveryVaultId,
  })

  const buyerPromise = notifyUser({
    userId: input.clientId,
    email: buyerContact.email,
    phone: buyerContact.phone,
    recipientRole: "buyer",
    kind: input.kind,
    subject: input.buyerSubject,
    body: input.buyerBody,
    orderId: input.orderId,
    purchaseRef: ref,
    storeName: input.storeName ?? undefined,
    amountUsdm: input.amountUsdm,
    amountCopm: input.amountCopm,
    amountWei: input.amountWei,
    escrowAddress: input.escrowAddress ?? undefined,
    txUrl: input.txUrl ?? undefined,
  })

  let shopkeeperPromise: Promise<NotifyResult | null> = Promise.resolve(null)
  if (input.shopkeeperId && input.shopkeeperBody) {
    const shopkeeperId = input.shopkeeperId
    const shopkeeperBody = input.shopkeeperBody
    shopkeeperPromise = resolveUserNotificationContact(admin, {
      userId: shopkeeperId,
    }).then((sellerContact) =>
      notifyUser({
        userId: shopkeeperId,
        email: sellerContact.email,
        phone: sellerContact.phone,
        recipientRole: "shopkeeper",
        kind: `${input.kind}_merchant`,
        subject: input.shopkeeperSubject,
        body: shopkeeperBody,
        orderId: input.orderId,
        purchaseRef: ref,
        storeName: input.storeName ?? undefined,
        amountUsdm: input.amountUsdm,
        amountCopm: input.amountCopm,
        amountWei: input.amountWei,
        escrowAddress: input.escrowAddress ?? undefined,
        txUrl: input.txUrl ?? undefined,
      }),
    )
  }

  const [buyer, shopkeeper] = await Promise.all([buyerPromise, shopkeeperPromise])
  return { buyer, shopkeeper }
}
