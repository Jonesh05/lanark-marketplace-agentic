/**
 * LANARK Empirical Challenger M5 — Stress Harness & Adversarial Probes
 *
 * Directly tests the real codebase modules:
 * - domain/value-objects/negotiation-band.ts
 * - domain/value-objects/settlement-amount.ts
 * - domain/value-objects/lanark-role.ts
 * - domain/value-objects/vault-hash.ts
 * - lib/pricing.ts
 * - lib/celo.ts
 * - lib/x402.ts
 * - lib/vault/crypto.ts
 */

import path from "node:path"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const __filename = fileURLToPath(import.meta.url)
const projectRoot = path.resolve(__filename, "../..")
const jiti = createJiti(path.join(projectRoot, "index.js"), {
  alias: { "@": projectRoot },
})

// Load actual codebase modules
const { NegotiationBand } = jiti("./domain/value-objects/negotiation-band.ts")
const { SettlementAmount } = jiti("./domain/value-objects/settlement-amount.ts")
const { LanarkRole } = jiti("./domain/value-objects/lanark-role.ts")
const { VaultHash } = jiti("./domain/value-objects/vault-hash.ts")
const { productUnitPriceWei, productUSDM } = jiti("./lib/pricing.ts")
const { USDMToWei, USDMWeiToHuman, microToWei, USDM_DECIMALS, CELO_CHAIN_ID, USDM_ADDRESS } = jiti("./lib/celo.ts")
const {
  generateX402Challenge,
  parsePaymentHeader,
  verifyPaymentProof,
  CANONICAL_USDM_TOKEN,
} = jiti("./lib/x402.ts")
const {
  encryptVaultData,
  decryptVaultData,
  computeSaltedHash,
  generateUserSalt,
  getVaultMasterKey,
  authorizeVaultAccess,
  maskPhone,
  maskAddress,
} = jiti("./lib/vault/crypto.ts")

const results = {
  passed: 0,
  failed: 0,
  findings: [],
}

function recordPass(testName) {
  results.passed++
  console.log(`[PASS] ${testName}`)
}

function recordFinding(severity, title, detail) {
  results.findings.push({ severity, title, detail })
  console.log(`[FINDING - ${severity}] ${title}: ${detail}`)
}

console.log("================================================================================")
console.log("LANARK EMPIRICAL CHALLENGER — ADVERSARIAL STRESS TEST SUITE")
console.log("================================================================================\n")

// ============================================================================
// SUITE 1: 18-Decimal USDm Pricing Math & Negotiation Band (82%–100%)
// ============================================================================
console.log(">>> Probing Suite 1: Pricing Math & Negotiation Band Boundaries...\n")

// 1.1 Precision boundary: 81.999% vs 82.000%
{
  const listPrice = 1000000000000000000n // 1.00 USDm
  const band = NegotiationBand.fromWei(listPrice)
  const floor = band.floorWei // 820000000000000000n (82%)

  // Exactly 82%
  const validAtFloor = band.validate(floor)
  if (validAtFloor.valid) {
    recordPass("NegotiationBand: accepts exactly 82.000% floor")
  } else {
    recordFinding("HIGH", "NegotiationBand floor rejection", "Rejected offer at exact 82% floor")
  }

  // 82% minus 1 wei (81.9999999999999999%)
  const belowFloor = floor - 1n
  const rejectedBelow = band.validate(belowFloor)
  if (!rejectedBelow.valid) {
    recordPass("NegotiationBand: strictly rejects 82% - 1 wei (81.9999999999999999%)")
  } else {
    recordFinding("CRITICAL", "NegotiationBand floor leak", "Accepted offer below 82% floor")
  }

  // Exactly 100% list price (ceiling)
  const validAtCeiling = band.validate(listPrice)
  if (validAtCeiling.valid) {
    recordPass("NegotiationBand: accepts exactly 100.000% ceiling")
  } else {
    recordFinding("HIGH", "NegotiationBand ceiling rejection", "Rejected offer at exact 100% ceiling")
  }

  // 100% plus 1 wei
  const aboveCeiling = listPrice + 1n
  const rejectedAbove = band.validate(aboveCeiling)
  if (!rejectedAbove.valid) {
    recordPass("NegotiationBand: strictly rejects 100% + 1 wei")
  } else {
    recordFinding("HIGH", "NegotiationBand ceiling leak", "Accepted offer above 100% ceiling")
  }
}

// 1.2 Zero / Negative / Non-positive probes in NegotiationBand
{
  // Constructor on zero list price
  let threwOnZero = false
  try {
    NegotiationBand.fromWei(0n)
  } catch (e) {
    threwOnZero = true
  }
  if (threwOnZero) {
    recordPass("NegotiationBand: throws on 0 wei list price")
  } else {
    recordFinding("HIGH", "NegotiationBand zero price", "Allowed 0 wei list price")
  }

  // Constructor on negative list price
  let threwOnNegative = false
  try {
    NegotiationBand.fromWei(-1000n)
  } catch (e) {
    threwOnNegative = true
  }
  if (threwOnNegative) {
    recordPass("NegotiationBand: throws on negative wei list price")
  } else {
    recordFinding("HIGH", "NegotiationBand negative price", "Allowed negative wei list price")
  }

  // Probe: 1 wei item allows 0 wei offer because integer division (1n * 82n)/100n = 0n
  const microBand = NegotiationBand.fromWei(1n)
  const zeroOfferCheck = microBand.validate(0n)
  if (zeroOfferCheck.valid) {
    recordFinding(
      "MEDIUM",
      "NegotiationBand sub-100-wei truncation allows 0 wei offer",
      `For list price = 1 wei, floorWei evaluates to 0 wei due to integer truncation ((1n * 82n) / 100n = 0n). As a result, microBand.validate(0n) returned { valid: true }, validating a 0-wei free purchase.`
    )
  } else {
    recordPass("NegotiationBand: rejects 0 wei offer on 1 wei item")
  }
}

// 1.3 SettlementAmount negative decimal vulnerability probe
{
  // Test SettlementAmount.fromUSDM("-0.50")
  let threwOnNegativeUSDM = false
  let negUSDM = null
  try {
    negUSDM = SettlementAmount.fromUSDM("-0.50")
  } catch {
    threwOnNegativeUSDM = true
  }

  if (threwOnNegativeUSDM) {
    recordPass("SettlementAmount.fromUSDM: strictly throws on negative fraction")
  } else if (negUSDM && negUSDM.toWei() > 0n) {
    recordFinding(
      "HIGH",
      "SettlementAmount.fromUSDM converts negative fraction to positive wei",
      `SettlementAmount.fromUSDM("-0.50") evaluates to positive ${negUSDM.toWeiString()} wei (+0.5 USDm) because BigInt("-0") evaluates to 0n, losing the negative sign before adding the fraction.`
    )
  } else {
    recordPass("SettlementAmount: handles negative USDM correctly")
  }

  // Test SettlementAmount.fromCents negative
  let threwOnNegativeCents = false
  try {
    SettlementAmount.fromCents(-500)
  } catch {
    threwOnNegativeCents = true
  }
  if (threwOnNegativeCents) {
    recordPass("SettlementAmount.fromCents: strictly throws on negative cents")
  } else {
    recordFinding("HIGH", "SettlementAmount cents", "Did not throw on negative cents")
  }
}

// 1.4 productUnitPriceWei with sub-cent micro amounts
{
  // 1 wei (0.000000000000000001 USDm)
  const oneWei = productUnitPriceWei(0, "USD", "0.000000000000000001")
  if (oneWei === 1n) {
    recordPass("productUnitPriceWei: converts 1 wei (10^-18 USDm) accurately")
  } else {
    recordFinding("HIGH", "productUnitPriceWei precision", `Expected 1n, got ${oneWei}`)
  }

  // Sub-wei precision (19 decimals: 0.0000000000000000001)
  const subWei = productUnitPriceWei(0, "USD", "0.0000000000000000001")
  if (subWei === 0n) {
    recordFinding(
      "LOW",
      "productUnitPriceWei sub-wei rounding to zero",
      `When price is 19 decimals (0.1 wei), it truncates to 0n, contradicting the documentation comment 'Never returns 0 for a product with a positive configured price'.`
    )
  } else {
    recordPass("productUnitPriceWei: handles sub-wei")
  }
}

// ============================================================================
// SUITE 2: MoonPay PayBox compatible HTTP 402 Challenge & X-PAYMENT Verification
// ============================================================================
console.log("\n>>> Probing Suite 2: x402 Challenge & X-PAYMENT Verification...\n")

const validEscrow = "0x1234567890123456789012345678901234567890"

// 2.1 HTTP 402 challenge generation
{
  const challenge = generateX402Challenge({
    orderId: "order-test-uuid-1",
    amountWei: 5000000000000000000n, // 5 USDm
    escrowAddress: validEscrow,
  })

  if (
    challenge.status === 402 &&
    challenge.headers["PAYMENT-REQUIRED"] &&
    challenge.body.x402Version === "1.0" &&
    challenge.body.accepts[0].token.toLowerCase() === CANONICAL_USDM_TOKEN.toLowerCase() &&
    challenge.body.accepts[0].chainId === 42220 &&
    challenge.body.accepts[0].amountWei === "5000000000000000000"
  ) {
    recordPass("generateX402Challenge: produces MoonPay PayBox compatible 402 challenge")
  } else {
    recordFinding("CRITICAL", "x402 challenge format", "Challenge did not meet MoonPay PayBox specification")
  }
}

// 2.2 Corrupted headers probe
{
  const corruptHeaders = [
    { name: "null", val: null, expectedErr: "missing_payment_header" },
    { name: "empty", val: "", expectedErr: "missing_payment_header" },
    { name: "whitespace", val: "   ", expectedErr: "missing_payment_header" },
    { name: "short hex", val: "0x1234", expectedErr: "malformed_payment_header" },
    { name: "invalid hex chars", val: "0x" + "z".repeat(64), expectedErr: "malformed_payment_header" },
    { name: "raw text junk", val: "Bearer token-12345", expectedErr: "malformed_payment_header" },
    { name: "json without txHash", val: JSON.stringify({ amount: "100" }), expectedErr: "malformed_payment_header" },
    { name: "base64 of non-json", val: Buffer.from("random payload").toString("base64"), expectedErr: "malformed_payment_header" },
  ]

  let allCorruptRejected = true
  for (const h of corruptHeaders) {
    const res = parsePaymentHeader(h.val)
    if (res.ok || res.error !== h.expectedErr) {
      allCorruptRejected = false
      recordFinding("HIGH", `Corrupted header accepted or wrong error: ${h.name}`, JSON.stringify(res))
    }
  }
  if (allCorruptRejected) {
    recordPass("parsePaymentHeader: strictly rejects all 8 corrupted header variants")
  }
}

// 2.3 On-chain receipt verification: Reverted transaction probe
{
  const mockOrder = {
    id: "order-rev-1",
    status: "pending",
    total_USDM_wei: "5000000000000000000",
    escrow_address: validEscrow,
  }

  const revertedTx = "0x" + "1".repeat(64)
  const revResult = await verifyPaymentProof({
    order: mockOrder,
    headerValue: revertedTx,
    receiptOracle: async () => ({
      status: 0, // Reverted
      to: validEscrow,
      depositedAmountWei: "5000000000000000000",
    }),
  })

  if (revResult.status === 422 && revResult.body.error === "transaction_reverted") {
    recordPass("verifyPaymentProof: strictly rejects reverted transaction with HTTP 422")
  } else {
    recordFinding("CRITICAL", "Reverted tx accepted", `Expected 422 transaction_reverted, got ${revResult.status}`)
  }
}

// 2.4 Underfunded deposit probe (explicit oracle)
{
  const mockOrder = {
    id: "order-under-1",
    status: "pending",
    total_USDM_wei: "10000000000000000000", // 10 USDm
    escrow_address: validEscrow,
  }

  const underTx = "0x" + "2".repeat(64)
  const underResult = await verifyPaymentProof({
    order: mockOrder,
    headerValue: underTx,
    receiptOracle: async () => ({
      status: 1, // Success
      to: validEscrow,
      depositedAmountWei: "5000000000000000000", // 5 USDm (only 50% of expected 10 USDm)
    }),
  })

  if (underResult.status === 422 && underResult.body.error === "insufficient_deposit_amount") {
    recordPass("verifyPaymentProof: strictly rejects underfunded deposit (5 USDm on 10 USDm order)")
  } else {
    recordFinding("CRITICAL", "Underfunded deposit accepted", `Expected 422 insufficient_deposit_amount, got ${underResult.status}`)
  }
}

// 2.5 Live-mode receipt gap probe (receipt lacks depositedAmountWei)
{
  const mockOrder = {
    id: "order-gap-1",
    status: "pending",
    total_USDM_wei: "10000000000000000000", // 10 USDm
    escrow_address: validEscrow,
  }

  const tx = "0x" + "3".repeat(64)
  // Simulate standard Viem getTransactionReceipt shape without custom depositedAmountWei
  const gapResult = await verifyPaymentProof({
    order: mockOrder,
    headerValue: tx,
    receiptOracle: async () => ({
      status: 1,
      to: validEscrow,
      // no depositedAmountWei property
    }),
  })

  if (gapResult.status === 200 && gapResult.body.status === "escrowed") {
    recordFinding(
      "HIGH",
      "verifyPaymentProof live-mode fallback bypasses deposit amount check",
      `In lib/x402.ts:462, when receipt.depositedAmountWei is undefined (the standard Viem getTransactionReceipt return value in live mode), depositedWei defaults to order.total_USDM_wei. This allows any transaction sent to the escrow address to pass as fully funded regardless of the actual amount deposited.`
    )
  } else {
    recordPass("verifyPaymentProof: enforces deposit amount when depositedAmountWei is missing")
  }
}

// 2.6 Replay attack probes
{
  // A: Replay against DIFFERENT order with DIFFERENT escrow
  const orderA = {
    id: "order-A",
    status: "pending",
    total_USDM_wei: "1000000000000000000",
    escrow_address: "0x1111111111111111111111111111111111111111",
  }
  const replayTx = "0x" + "4".repeat(64)

  const replayDiffEscrow = await verifyPaymentProof({
    order: orderA,
    headerValue: replayTx,
    receiptOracle: async () => ({
      status: 1,
      to: "0x2222222222222222222222222222222222222222", // Different escrow
      depositedAmountWei: "1000000000000000000",
    }),
  })

  if (replayDiffEscrow.status === 422 && replayDiffEscrow.body.error === "invalid_escrow_target") {
    recordPass("verifyPaymentProof: strictly rejects cross-escrow replay with 422 invalid_escrow_target")
  } else {
    recordFinding("CRITICAL", "Cross-escrow replay accepted", `Expected 422 invalid_escrow_target, got ${replayDiffEscrow.status}`)
  }

  // B: Idempotent replay on already escrowed order
  const escrowedOrder = {
    id: "order-B",
    status: "escrowed",
    total_USDM_wei: "1000000000000000000",
    escrow_address: validEscrow,
    deposit_tx_hash: replayTx,
  }

  const idempotentResult = await verifyPaymentProof({
    order: escrowedOrder,
    headerValue: replayTx,
  })

  if (idempotentResult.status === 200 && idempotentResult.body.idempotent === true) {
    recordPass("verifyPaymentProof: handles idempotent resubmission safely with idempotent: true")
  } else {
    recordFinding("HIGH", "Idempotency failed", `Expected 200 with idempotent: true, got ${JSON.stringify(idempotentResult)}`)
  }
}

// ============================================================================
// SUITE 3: Delivery Vault AES-256-GCM & Salted Keccak256
// ============================================================================
console.log("\n>>> Probing Suite 3: Delivery Vault AES-256-GCM & Salted Keccak256...\n")

const masterKey = getVaultMasterKey()
const samplePII = {
  recipientName: "María Camila Restrepo",
  streetAddress: "Calle 85 # 11-53, Apto 402",
  city: "Bogotá",
  department: "Cundinamarca",
  phone: "+573105558899",
  deliveryNotes: "Dejar en portería",
}

// 3.1 Round-trip encryption / decryption
const enc = encryptVaultData(samplePII, masterKey)
const dec = decryptVaultData(enc, masterKey)
if (dec.streetAddress === samplePII.streetAddress && dec.phone === samplePII.phone) {
  recordPass("AES-256-GCM: successful authenticated round-trip encryption/decryption")
} else {
  recordFinding("CRITICAL", "AES-256-GCM round-trip failed", "Decrypted plaintext does not match original")
}

// 3.2 Tamper Resistance: Bit-flip in ciphertext
{
  const flippedCiphertext = enc.ciphertext.slice(0, 10) + (enc.ciphertext[10] === "a" ? "b" : "a") + enc.ciphertext.slice(11)
  let threwOnBitFlip = false
  try {
    decryptVaultData({ ...enc, ciphertext: flippedCiphertext }, masterKey)
  } catch (e) {
    threwOnBitFlip = true
  }
  if (threwOnBitFlip) {
    recordPass("AES-256-GCM: tamper resistance confirmed (bit-flipped ciphertext rejected)")
  } else {
    recordFinding("CRITICAL", "AES-256-GCM tamper failure", "Decrypted bit-flipped ciphertext without authentication failure")
  }
}

// 3.3 Tamper Resistance: Modified auth tag
{
  const corruptedTag = "a".repeat(32)
  let threwOnCorruptTag = false
  try {
    decryptVaultData({ ...enc, authTag: corruptedTag }, masterKey)
  } catch {
    threwOnCorruptTag = true
  }
  if (threwOnCorruptTag) {
    recordPass("AES-256-GCM: tamper resistance confirmed (corrupted auth tag rejected)")
  } else {
    recordFinding("CRITICAL", "AES-256-GCM auth tag failure", "Decrypted with corrupted auth tag")
  }
}

// 3.4 Tamper Resistance: Wrong 32-byte key
{
  const wrongKey = Buffer.from("deadbeef".repeat(8), "hex")
  let threwOnWrongKey = false
  try {
    decryptVaultData(enc, wrongKey)
  } catch {
    threwOnWrongKey = true
  }
  if (threwOnWrongKey) {
    recordPass("AES-256-GCM: key isolation confirmed (wrong 32-byte key rejected)")
  } else {
    recordFinding("CRITICAL", "AES-256-GCM key failure", "Decrypted with wrong key")
  }
}

// 3.5 Salt Collision & Domain Separation Probe
{
  // Probe: length-extension boundary collision due to un-delimited concatenation
  const salt1 = "0123456789abcdef" // 16 chars
  const val1 = "XYZ"
  const hash1 = computeSaltedHash(val1, salt1)

  const salt2 = "0123456789abcdefX" // 17 chars
  const val2 = "YZ"
  const hash2 = computeSaltedHash(val2, salt2)

  if (hash1 === hash2) {
    recordFinding(
      "MEDIUM",
      "Salted Keccak256 lacks domain separator or fixed-length salt constraint",
      `computeSaltedHash(value, userSalt) performs un-delimited concatenation concat([saltBytes, valueBytes]). Variable length salts allow cross-boundary collision: salt "0123456789abcdef" + val "XYZ" produced identical hash to salt "0123456789abcdefX" + val "YZ".`
    )
  } else {
    recordPass("computeSaltedHash: no boundary collision found")
  }

  // Probe: Random 256-bit salt uniqueness
  const saltSet = new Set()
  const ITERATIONS = 1000
  let collisionDetected = false
  for (let i = 0; i < ITERATIONS; i++) {
    const s = generateUserSalt()
    if (saltSet.has(s)) {
      collisionDetected = true
      break
    }
    saltSet.add(s)
  }
  if (!collisionDetected && saltSet.size === ITERATIONS) {
    recordPass(`generateUserSalt: 100% collision-free across ${ITERATIONS} random 256-bit salts`)
  } else {
    recordFinding("CRITICAL", "Salt collision", "Found collision in random 256-bit salts")
  }
}

// 3.6 Unauthorized Role Decryption Probes
{
  const buyerId = "buyer-uuid-1"
  const sellerId = "seller-uuid-2"
  const intruderId = "intruder-uuid-3"

  const fundedOrder = {
    id: "order-funded-1",
    client_id: buyerId,
    shopkeeper_id: sellerId,
    status: "escrowed",
    fulfillment_status: "pending_review",
  }

  const unfundedOrder = {
    id: "order-unfunded-2",
    client_id: buyerId,
    shopkeeper_id: sellerId,
    status: "pending",
    fulfillment_status: "pending_review",
  }

  // A: Intruder client accessing buyer's order
  const intruderCheck = authorizeVaultAccess({
    role: "client",
    userId: intruderId,
    order: fundedOrder,
  })
  if (!intruderCheck.authorized && intruderCheck.reason === "unauthorized") {
    recordPass("authorizeVaultAccess: strictly blocks unauthorized client from foreign order")
  } else {
    recordFinding("CRITICAL", "Unauthorized client access", "Intruder was authorized to view foreign order PII")
  }

  // B: Intruder merchant accessing competitor's order
  const competitorCheck = authorizeVaultAccess({
    role: "shopkeeper",
    userId: intruderId,
    order: fundedOrder,
  })
  if (!competitorCheck.authorized && competitorCheck.reason === "unauthorized") {
    recordPass("authorizeVaultAccess: strictly blocks unauthorized merchant from competitor order")
  } else {
    recordFinding("CRITICAL", "Unauthorized merchant access", "Competitor merchant was authorized to view order PII")
  }

  // C: Assigned merchant accessing unfunded order
  const unfundedCheck = authorizeVaultAccess({
    role: "shopkeeper",
    userId: sellerId,
    order: unfundedOrder,
  })
  if (!unfundedCheck.authorized && unfundedCheck.reason === "order_not_funded") {
    recordPass("authorizeVaultAccess: strictly blocks assigned merchant when order is unfunded (status: pending)")
  } else {
    recordFinding("CRITICAL", "Premature merchant access", "Assigned merchant decrypted PII before escrow was funded")
  }

  // D: Undefined userId probe (Security Defect)
  const undefinedUserCheck = authorizeVaultAccess({
    role: "client",
    userId: undefined,
    order: { status: "pending" }, // client_id is also undefined
  })
  if (undefinedUserCheck.authorized) {
    recordFinding(
      "HIGH",
      "authorizeVaultAccess undefined userId equality leak",
      `When userId is undefined and order.client_id is undefined, (buyerId === userId) evaluates to true (undefined === undefined), granting authorized: true to unauthenticated requests.`
    )
  } else {
    recordPass("authorizeVaultAccess: rejects undefined userId")
  }

  // E: LanarkRole.canAccessDeliveryData vs authorizeVaultAccess divergence probe
  const shopkeeperRole = LanarkRole.fromString("shopkeeper")
  const roleDecision = shopkeeperRole.canAccessDeliveryData({
    isBuyer: false,
    isSeller: true,
    orderStatus: "pending", // UNPAID
    fulfillmentStatus: "accepted", // ACCEPTED by seller
  })

  if (roleDecision.allowed) {
    recordFinding(
      "MEDIUM",
      "LanarkRole.canAccessDeliveryData allows premature PII access on unpaid orders",
      `In domain/value-objects/lanark-role.ts:100-105, isFulfillmentActive (fulfillmentStatus: "accepted") overrides orderStatus ("pending"), allowing a merchant to access buyer delivery details before escrow is funded on-chain.`
    )
  } else {
    recordPass("LanarkRole.canAccessDeliveryData: blocks unfunded order regardless of fulfillmentStatus")
  }
}

console.log("\n================================================================================")
console.log(`SUMMARY: ${results.passed} tests passed, ${results.findings.length} findings discovered.`)
console.log("================================================================================\n")

if (results.findings.length > 0) {
  console.log("FINDINGS SUMMARY:")
  results.findings.forEach((f, idx) => {
    console.log(`${idx + 1}. [${f.severity}] ${f.title}`)
    console.log(`   ${f.detail}\n`)
  })
}

// Exit code based on findings
const criticals = results.findings.filter((f) => f.severity === "CRITICAL")
if (criticals.length > 0) {
  console.log(`EXIT: CRITICAL findings detected (${criticals.length}).`)
  process.exit(1)
} else {
  console.log("EXIT: Stress tests completed without CRITICAL failures.")
  process.exit(0)
}
