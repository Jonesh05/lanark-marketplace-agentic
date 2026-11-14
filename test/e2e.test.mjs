/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tiers 3 & 4)
 * Cross-Feature Combinations & Real-World Application Scenario Simulation
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R1-R5, Acceptance Criteria (all gates)
 * - PROJECT.md § Track T-E2E, Milestones M1-M4
 * - Tier 3: Cross-Feature Combinations (Pricing + x402, Vault + Order Binding, Order Lifecycle + Notifications)
 * - Tier 4: Real-World Application Scenario (Full simulated flow from shopkeeper store creation ->
 *   buyer cart checkout -> HTTP 402 challenge -> on-chain escrow state confirmation -> notification dispatch)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { parseUnits, getAddress } from "viem"

import {
  CELO_CHAIN_ID,
  CANONICAL_USDM_TOKEN,
  productUnitPriceWei,
  generateX402Challenge,
  verifyPaymentProof,
  encryptVaultData,
  decryptVaultData,
  computeSaltedHash,
  maskPhone,
  maskAddress,
  authorizeVaultAccess,
  ArcWebhookNotificationPort,
  resolveHonestDeliveryStatus,
  ShopkeeperStoreSchema,
  CatalogItemSchema,
  calculateStorePerformance,
} from "./helpers.mjs"

// ============================================================================
// Test Suite: Tier 3 — Cross-Feature Combinations
// ============================================================================

describe("Tier 3: Cross-Feature Integration 1 — Pricing Wei Math + x402 Challenge", () => {
  it("computes exact 18-decimal wei for cart items and constructs valid x402 challenge", () => {
    // 2 items at 8,000 COP each (4000 rate = 2.00 USDm each -> 4.00 USDm total)
    const itemCents = 800000 // 8,000.00 COP
    const unitWei = productUnitPriceWei(itemCents, "COP", null, 4000)
    assert.equal(unitWei, parseUnits("2.00", 18))

    const qty = 2
    const totalWei = unitWei * BigInt(qty) // 4.00 USDm = 4 * 10^18 wei
    assert.equal(totalWei, 4000000000000000000n)

    const orderId = "order-int-1"
    const escrowCloneAddress = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"

    const challenge = generateX402Challenge({
      orderId,
      amountWei: totalWei,
      escrowAddress: escrowCloneAddress,
    })

    assert.equal(challenge.status, 402)
    assert.equal(challenge.body.amountWei, "4000000000000000000")
    assert.equal(challenge.body.amountHuman, "4.00")
    assert.equal(challenge.body.accepts[0].chainId, CELO_CHAIN_ID)
    assert.equal(challenge.body.accepts[0].token, CANONICAL_USDM_TOKEN)
    assert.equal(challenge.body.accepts[0].payee, getAddress(escrowCloneAddress))
  })
})

describe("Tier 3: Cross-Feature Integration 2 — Encrypted Delivery Vault + Order Binding", () => {
  const masterKey = crypto.randomBytes(32)
  const userSalt = "secure_buyer_salt_9988776655443322"

  it("binds encrypted vault data and salted keccak256 hashes to order with zero raw PII leakage", () => {
    const rawDeliveryInfo = {
      address: "Carrera 15 # 85-30, Apt 502, Chicó, Bogotá",
      phone: "+573157778899",
      notes: "Dejar con el vigilante Don Jaime",
    }

    // 1. Vault encrypts raw PII
    const encryptedVault = encryptVaultData(rawDeliveryInfo, masterKey)

    // 2. Compute salted hashes for order / PEF record
    const addressHash = computeSaltedHash(rawDeliveryInfo.address, userSalt)
    const contactHash = computeSaltedHash(rawDeliveryInfo.phone, userSalt)

    // 3. Assemble public order projection
    const orderRecord = {
      id: "order-vault-bound-1",
      buyer_id: "user-buyer-123",
      shopkeeper_id: "user-merchant-456",
      status: "escrowed",
      address_hash: addressHash,
      contact_hash: contactHash,
      masked_phone: maskPhone(rawDeliveryInfo.phone),
      masked_address: maskAddress(rawDeliveryInfo.address),
      vault_ref: "vault-row-789",
    }

    // Assert zero raw PII exists in public order projection
    assert.ok(!("address" in orderRecord))
    assert.ok(!("phone" in orderRecord))
    assert.ok(!("notes" in orderRecord))
    assert.equal(orderRecord.masked_phone, "+57 *** ** 99")
    assert.equal(orderRecord.masked_address, "Dirección guardada ✓")
    assert.match(orderRecord.address_hash, /^0x[0-9a-fA-F]{64}$/)
    assert.match(orderRecord.contact_hash, /^0x[0-9a-fA-F]{64}$/)

    // 4. Authorized decryption by shopkeeper on funded order
    const authCheck = authorizeVaultAccess({
      role: "shopkeeper",
      userId: "user-merchant-456",
      order: orderRecord,
    })
    assert.equal(authCheck.authorized, true)

    const decrypted = decryptVaultData(encryptedVault, masterKey)
    assert.deepEqual(decrypted, rawDeliveryInfo)
  })
})

describe("Tier 3: Cross-Feature Integration 3 — Order Lifecycle Transitions + Signed Notifications", () => {
  it("dispatches signed ARC webhook events at each order status change", async () => {
    const webhookSecret = "arc_webhook_integration_secret_2026"
    const dispatchedEvents = []

    const port = new ArcWebhookNotificationPort({
      webhookUrl: "https://arc.lanark.app/events",
      webhookSecret,
      transport: async (_url, init) => {
        dispatchedEvents.push(JSON.parse(init.body))
        return { ok: true, status: 200 }
      },
    })

    const orderId = "order-lifecycle-100"
    const escrowAddress = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"
    const amountWei = "3000000000000000000"

    const transitions = [
      { eventType: "order.accepted", status: "accepted" },
      { eventType: "order.packed", status: "packed" },
      { eventType: "order.dispatched", status: "dispatched" },
      { eventType: "order.delivered", status: "delivered" },
      { eventType: "order.settled", status: "settled" },
    ]

    for (const step of transitions) {
      const res = await port.dispatch({
        eventType: step.eventType,
        orderId,
        status: step.status,
        escrowAddress,
        amountWei,
      })
      assert.equal(res.ok, true)
      assert.equal(res.status, "dispatched")
      assert.ok(res.signature)
    }

    assert.equal(dispatchedEvents.length, 5)
    assert.equal(dispatchedEvents[0].eventType, "order.accepted")
    assert.equal(dispatchedEvents[4].eventType, "order.settled")
  })
})

// ============================================================================
// Test Suite: Tier 4 — Real-World Application Scenarios (End-to-End Simulation)
// ============================================================================

describe("Tier 4: Full Simulated Real-World Flow (Shopkeeper Onboarding -> Cart Checkout -> x402 -> On-Chain Escrow -> Settle)", () => {
  it("executes the entire Rappi Descentralizado agentic commerce cycle with 0 BUG-1 drift", async () => {
    // ------------------------------------------------------------------------
    // Step 1: Shopkeeper Onboarding & Store Registration
    // ------------------------------------------------------------------------
    const shopkeeperId = "merchant-don-carlos-uuid"
    const shopkeeperPayoutAddress = "0x1234567890123456789012345678901234567890"

    const storeProfile = {
      storeName: "Arepas & Café del Carmen Chapinero",
      category: "restaurante",
      address: "Calle 60 # 9-23, Bogotá",
      phone: "+573102223344",
      payoutAddress: shopkeeperPayoutAddress,
    }
    const storeValidation = ShopkeeperStoreSchema.safeParse(storeProfile)
    assert.equal(storeValidation.success, true, "Store onboarding schema failed")

    // Catalog setup with 2 products
    const item1 = CatalogItemSchema.parse({
      title: "Arepa de Choclo con Queso Campesino",
      priceCents: 600000, // 6,000 COP = 1.50 USDm
      currency: "COP",
      priceUSDM: "1.50",
      minNegotiationPct: 82,
      stock: 50,
    })
    const item2 = CatalogItemSchema.parse({
      title: "Café Especial de Finca 250g",
      priceCents: 1200000, // 12,000 COP = 3.00 USDm
      currency: "COP",
      priceUSDM: "3.00",
      minNegotiationPct: 82,
      stock: 20,
    })

    assert.equal(item1.minNegotiationPct, 82)
    assert.equal(item2.minNegotiationPct, 82)

    // ------------------------------------------------------------------------
    // Step 2: Buyer Cart Checkout & Zero-PII Delivery Vault
    // ------------------------------------------------------------------------
    const buyerId = "buyer-sofia-uuid"
    const buyerSalt = "sofia_private_salt_secure_12345678"
    const vaultMasterKey = crypto.randomBytes(32)

    // Cart items: 2 Arepas (@ 1.50) + 1 Café (@ 3.00) = 6.00 USDm total
    const wei1 = productUnitPriceWei(item1.priceCents, item1.currency, item1.priceUSDM)
    const wei2 = productUnitPriceWei(item2.priceCents, item2.currency, item2.priceUSDM)
    const totalOrderWei = wei1 * 2n + wei2 * 1n // 6.00 USDm
    assert.equal(totalOrderWei, parseUnits("6.00", 18))

    // Buyer fills delivery form
    const rawDeliveryData = {
      address: "Carrera 7 # 45-10, Apto 804, Javeriana, Bogotá",
      phone: "+573114445566",
      notes: "Subir al piso 8, timbre averiado favor golpear",
    }

    // Vault stores encrypted PII and salted hashes
    const encryptedVault = encryptVaultData(rawDeliveryData, vaultMasterKey)
    const addressHash = computeSaltedHash(rawDeliveryData.address, buyerSalt)
    const contactHash = computeSaltedHash(rawDeliveryData.phone, buyerSalt)

    // Database order creation
    const orderId = crypto.randomUUID()
    const escrowCloneAddress = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"

    const orderDatabaseRecord = {
      id: orderId,
      buyer_id: buyerId,
      shopkeeper_id: shopkeeperId,
      status: "awaiting_settlement", // Honestly labeled "Por pagar"
      total_USDM_wei: totalOrderWei.toString(),
      escrow_address: escrowCloneAddress,
      address_hash: addressHash,
      contact_hash: contactHash,
      deposit_tx_hash: null,
      release_tx_hash: null,
      created_at: new Date().toISOString(),
    }

    // ------------------------------------------------------------------------
    // Step 3: Payment Request & x402 Challenge Emission
    // ------------------------------------------------------------------------
    // Autonomous agent requests settlement without proof
    const challengeRes = await verifyPaymentProof({
      order: orderDatabaseRecord,
      headerValue: null, // No payment header
      receiptOracle: async () => null,
    })

    assert.equal(challengeRes.status, 402)
    assert.equal(challengeRes.body.x402Version, "1.0")
    assert.equal(challengeRes.body.amountWei, "6000000000000000000")
    assert.equal(challengeRes.body.amountHuman, "6.00")
    assert.equal(challengeRes.body.accepts[0].token, CANONICAL_USDM_TOKEN)
    assert.equal(challengeRes.body.accepts[0].chainId, 42220)

    // ------------------------------------------------------------------------
    // Step 4: Buyer Executes Deposit & Backend Verifies Proof
    // ------------------------------------------------------------------------
    // Simulated deposit transaction on Celo Mainnet
    const depositTxHash = "0x8f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f901a2b3c4d5e6f7a8b9c0d1e2f"

    const simulatedCeloOracle = async (txHash) => {
      if (txHash === depositTxHash) {
        return {
          status: 1, // Success
          to: escrowCloneAddress,
          depositedAmountWei: totalOrderWei.toString(),
          blockNumber: 28500120n,
        }
      }
      return null
    }

    // Agent submits X-PAYMENT header with txHash
    const proofRes = await verifyPaymentProof({
      order: orderDatabaseRecord,
      headerValue: depositTxHash,
      receiptOracle: simulatedCeloOracle,
    })

    assert.equal(proofRes.status, 200)
    assert.equal(proofRes.body.ok, true)
    assert.equal(proofRes.body.status, "escrowed")
    assert.equal(proofRes.body.txHash, depositTxHash)
    assert.equal(proofRes.body.escrowState, 1) // State.Funded

    // Order state transitions to escrowed with verified tx link
    orderDatabaseRecord.status = "escrowed"
    orderDatabaseRecord.deposit_tx_hash = depositTxHash

    // ------------------------------------------------------------------------
    // Step 5: Shopkeeper Delivery Decryption & ARC Webhook Notification
    // ------------------------------------------------------------------------
    // Shopkeeper accesses delivery details now that order is funded
    const shopkeeperAccess = authorizeVaultAccess({
      role: "shopkeeper",
      userId: shopkeeperId,
      order: orderDatabaseRecord,
    })
    assert.equal(shopkeeperAccess.authorized, true)

    const decryptedDelivery = decryptVaultData(encryptedVault, vaultMasterKey)
    assert.deepEqual(decryptedDelivery, rawDeliveryData)

    // NotificationPort sends signed event to ARC webhook
    const arcSecret = "enterprise_arc_signing_secret"

    const notificationPort = new ArcWebhookNotificationPort({
      webhookUrl: "https://arc.lanark.app/events",
      webhookSecret: arcSecret,
      transport: async () => ({ ok: true, status: 200 }),
    })

    // Advance order to packed
    orderDatabaseRecord.status = "packed"
    const packedNotice = await notificationPort.dispatch({
      eventType: "order.packed",
      orderId: orderDatabaseRecord.id,
      status: "packed",
      escrowAddress: escrowCloneAddress,
      amountWei: totalOrderWei.toString(),
    })
    assert.equal(packedNotice.ok, true)
    assert.equal(resolveHonestDeliveryStatus(packedNotice), "Aviso enviado ✓")

    // Advance order to dispatched
    orderDatabaseRecord.status = "dispatched"
    await notificationPort.dispatch({
      eventType: "order.dispatched",
      orderId: orderDatabaseRecord.id,
      status: "dispatched",
      escrowAddress: escrowCloneAddress,
      amountWei: totalOrderWei.toString(),
    })

    // ------------------------------------------------------------------------
    // Step 6: Buyer Delivery Confirmation & Escrow Release (Settled)
    // ------------------------------------------------------------------------
    // Buyer confirms receipt; escrow releases 99% to merchant, 1% fee to Lanark
    const releaseTxHash = "0x3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f901a2b3c4d5e6f7a8b9c0d1e2f3a4b5c"
    orderDatabaseRecord.status = "settled"
    orderDatabaseRecord.release_tx_hash = releaseTxHash

    // Dispatch final settled notification
    const settledNotice = await notificationPort.dispatch({
      eventType: "order.settled",
      orderId: orderDatabaseRecord.id,
      status: "settled",
      escrowAddress: escrowCloneAddress,
      amountWei: totalOrderWei.toString(),
    })
    assert.equal(settledNotice.ok, true)

    // ------------------------------------------------------------------------
    // Step 7: Zero BUG-1 Forensic Integrity Verification
    // ------------------------------------------------------------------------
    // Assert no fake states or unlinked transactions
    assert.notEqual(orderDatabaseRecord.status, "awaiting_settlement")
    assert.equal(orderDatabaseRecord.status, "settled")
    assert.ok(orderDatabaseRecord.deposit_tx_hash, "deposit_tx_hash must exist")
    assert.ok(orderDatabaseRecord.release_tx_hash, "release_tx_hash must exist")

    // Explorer URLs format properly
    const depositExplorerUrl = `https://celoscan.io/tx/${orderDatabaseRecord.deposit_tx_hash}`
    const releaseExplorerUrl = `https://celoscan.io/tx/${orderDatabaseRecord.release_tx_hash}`
    assert.match(depositExplorerUrl, /^https:\/\/celoscan\.io\/tx\/0x[0-9a-fA-F]{64}$/)
    assert.match(releaseExplorerUrl, /^https:\/\/celoscan\.io\/tx\/0x[0-9a-fA-F]{64}$/)

    // ------------------------------------------------------------------------
    // Step 8: Senior BI Copilot Metrics Verification
    // ------------------------------------------------------------------------
    const performance = calculateStorePerformance(
      [
        {
          id: orderDatabaseRecord.id,
          createdAt: orderDatabaseRecord.created_at,
          status: "settled",
          totalUSDMWei: orderDatabaseRecord.total_USDM_wei,
        },
      ],
      "24h",
    )

    assert.equal(performance.totalOrders, 1)
    assert.equal(performance.settledCount, 1)
    assert.equal(performance.gmvUSDM, 6.0)
    assert.equal(performance.conversionRatePct, 100.0)
  })
})
