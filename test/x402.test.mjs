/**
 * LANARK Phase 1+ Evolution — E2E Test Suite (Tier 1 & Tier 2)
 * x402 HTTP 402 Challenge Generation & X-PAYMENT Proof Verification
 *
 * Requirements:
 * - ORIGINAL_REQUEST.md § R2, Acceptance Criteria § Payment Agent, PayBox x402 Plugin
 * - PROJECT.md § F5 (MoonPay PayBox Compatible x402 Plugin) & § Interface Contracts (X402Port)
 * - Chain truth: Celo 42220, canonical USDm 0x765DE816845861e75A25fCA122bb6898B8B1282a, 18-decimal wei
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { getAddress, isAddress, parseUnits, formatUnits } from "viem"

// ============================================================================
// Canonical Constants & Types
// ============================================================================
export const CELO_CHAIN_ID = 42220
export const CANONICAL_USDM_TOKEN = "0x765DE816845861e75A25fCA122bb6898B8B1282a"
export const USDM_DECIMALS = 18
export const EVM_TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/

// ============================================================================
// x402 Protocol Implementation Under Test (Opaque-box Verification)
// ============================================================================

import createJiti from "jiti"
import { fileURLToPath } from "node:url"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
export const {
  isPaymentSpecSignable,
  normalizePaymentSpec,
  generateX402Challenge,
  parsePaymentHeader,
  verifyPaymentProof,
} = jiti("../lib/x402.ts")

// ============================================================================
// Test Suite: Tier 1 — Feature Coverage
// ============================================================================

describe("Tier 1: x402 HTTP 402 Challenge Generation", () => {
  const sampleOrderId = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"
  const sampleEscrow = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"
  const sampleWei = parseUnits("2.50", 18) // 2.50 USDm

  it("emits standard HTTP 402 challenge with valid JSON specification", () => {
    const challenge = generateX402Challenge({
      orderId: sampleOrderId,
      amountWei: sampleWei,
      escrowAddress: sampleEscrow,
    })

    assert.equal(challenge.status, 402)
    assert.equal(challenge.body.x402Version, "1.0")
    assert.equal(challenge.body.orderId, sampleOrderId)
    assert.equal(challenge.body.amountWei, "2500000000000000000")
    assert.equal(challenge.body.amountHuman, "2.50")
    assert.equal(challenge.body.currency, "USDm")

    // Accepts specification array
    assert.ok(Array.isArray(challenge.body.accepts))
    assert.equal(challenge.body.accepts.length, 1)

    const opt = challenge.body.accepts[0]
    assert.equal(opt.network, "celo")
    assert.equal(opt.chainId, 42220)
    assert.equal(opt.token, CANONICAL_USDM_TOKEN)
    assert.equal(opt.symbol, "USDm")
    assert.equal(opt.decimals, 18)
    assert.equal(opt.amountWei, "2500000000000000000")
    assert.equal(opt.payee, getAddress(sampleEscrow))
  })

  it("generates PAYMENT-REQUIRED header matching JSON body base64", () => {
    const challenge = generateX402Challenge({
      orderId: sampleOrderId,
      amountWei: sampleWei,
      escrowAddress: sampleEscrow,
    })

    const header = challenge.headers["PAYMENT-REQUIRED"]
    assert.ok(header)
    const decoded = JSON.parse(Buffer.from(header, "base64").toString("utf8"))
    assert.equal(decoded.orderId, sampleOrderId)
    assert.equal(decoded.amountWei, "2500000000000000000")
    assert.equal(decoded.accepts[0].chainId, 42220)
  })

  it("validates payment specs using isPaymentSpecSignable", () => {
    assert.equal(
      isPaymentSpecSignable({ payee: sampleEscrow, amount: "1.5" }),
      true,
    )
    assert.equal(
      isPaymentSpecSignable({ payee: "not_an_address", amount: "1.5" }),
      false,
    )
    assert.equal(
      isPaymentSpecSignable({ payee: sampleEscrow, amount: "0" }),
      false,
    )
    assert.equal(
      isPaymentSpecSignable({ payee: sampleEscrow, amount: "-5" }),
      false,
    )
  })

  it("normalizes flexible payment spec shapes using normalizePaymentSpec", () => {
    // Nested payment_spec
    const nested = normalizePaymentSpec({
      payment_spec: {
        amount: "3.00",
        payee: sampleEscrow,
        token: "USDm",
      },
    })
    assert.equal(nested.amount, "3.00")
    assert.equal(nested.payee, sampleEscrow)
    assert.equal(nested.currency, "USDm")

    // Root object with alternative field names
    const alt = normalizePaymentSpec({
      value: "5.50",
      payee_address: sampleEscrow,
      currency: "USDM",
      note: "Delivery to Chapinero",
    })
    assert.equal(alt.amount, "5.50")
    assert.equal(alt.payee, sampleEscrow)
    assert.equal(alt.memo, "Delivery to Chapinero")
  })
})

describe("Tier 1: x402 X-PAYMENT Proof Parsing & Verification", () => {
  const validTx = "0x7a3e8c9b2f1d4e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90"
  const escrowAddr = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"
  const orderAmountWei = "2500000000000000000"

  const baseOrder = {
    id: "order-1234",
    status: "awaiting_settlement",
    total_USDM_wei: orderAmountWei,
    escrow_address: escrowAddr,
  }

  it("parses raw txHash string in X-PAYMENT header", () => {
    const res = parsePaymentHeader(validTx)
    assert.equal(res.ok, true)
    assert.equal(res.txHash, validTx)
  })

  it("parses JSON payload in X-PAYMENT header", () => {
    const payload = JSON.stringify({ txHash: validTx, orderId: "order-1234" })
    const res = parsePaymentHeader(payload)
    assert.equal(res.ok, true)
    assert.equal(res.txHash, validTx)
    assert.equal(res.payload.orderId, "order-1234")
  })

  it("parses Base64 encoded JSON payload in X-PAYMENT header", () => {
    const payload = Buffer.from(JSON.stringify({ txHash: validTx })).toString("base64")
    const res = parsePaymentHeader(payload)
    assert.equal(res.ok, true)
    assert.equal(res.txHash, validTx)
  })

  it("successfully verifies valid on-chain payment proof and transitions to escrowed", async () => {
    const mockOracle = async (txHash) => ({
      status: 1,
      to: escrowAddr,
      depositedAmountWei: orderAmountWei,
    })

    const res = await verifyPaymentProof({
      order: baseOrder,
      headerValue: validTx,
      receiptOracle: mockOracle,
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.status, "escrowed")
    assert.equal(res.body.txHash, validTx)
    assert.equal(res.body.escrowState, 1) // State.Funded
  })
})

// ============================================================================
// Test Suite: Tier 2 — Boundary, Corner & Error Cases
// ============================================================================

describe("Tier 2: x402 Boundary & Failure Handling", () => {
  const validTx = "0x7a3e8c9b2f1d4e5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90"
  const escrowAddr = "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45"
  const orderAmountWei = "2500000000000000000"

  const baseOrder = {
    id: "order-1234",
    status: "awaiting_settlement",
    total_USDM_wei: orderAmountWei,
    escrow_address: escrowAddr,
  }

  it("returns HTTP 402 challenge when X-PAYMENT header is completely missing", async () => {
    const res = await verifyPaymentProof({
      order: baseOrder,
      headerValue: null,
      receiptOracle: async () => null,
    })

    assert.equal(res.status, 402)
    assert.ok(res.headers["PAYMENT-REQUIRED"])
    assert.equal(res.body.orderId, "order-1234")
    assert.equal(res.body.amountWei, orderAmountWei)
  })

  it("rejects malformed txHash in X-PAYMENT header with HTTP 400", async () => {
    const invalidHashes = [
      "not_a_hash",
      "0x123", // too short
      "0x" + "a".repeat(63), // 63 chars instead of 64
      "0x" + "g".repeat(64), // invalid non-hex char 'g'
      "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef", // missing 0x prefix
    ]

    for (const badHash of invalidHashes) {
      const res = await verifyPaymentProof({
        order: baseOrder,
        headerValue: badHash,
        receiptOracle: async () => null,
      })
      assert.equal(res.status, 400, `Expected 400 for bad hash: ${badHash}`)
      assert.equal(res.body.ok, false)
    }
  })

  it("rejects reverted on-chain transaction (receipt status = 0) with HTTP 422", async () => {
    const mockOracle = async () => ({
      status: 0, // reverted
      to: escrowAddr,
      depositedAmountWei: orderAmountWei,
    })

    const res = await verifyPaymentProof({
      order: baseOrder,
      headerValue: validTx,
      receiptOracle: mockOracle,
    })

    assert.equal(res.status, 422)
    assert.equal(res.body.error, "transaction_reverted")
  })

  it("rejects underfunded transaction with HTTP 422", async () => {
    const mockOracle = async () => ({
      status: 1,
      to: escrowAddr,
      depositedAmountWei: "1000000000000000000", // 1.0 USDm instead of required 2.5 USDm
    })

    const res = await verifyPaymentProof({
      order: baseOrder,
      headerValue: validTx,
      receiptOracle: mockOracle,
    })

    assert.equal(res.status, 422)
    assert.equal(res.body.error, "insufficient_deposit_amount")
  })

  it("rejects payment sent to wrong target address with HTTP 422", async () => {
    const wrongContract = "0x1111111111111111111111111111111111111111"
    const mockOracle = async () => ({
      status: 1,
      to: wrongContract,
      depositedAmountWei: orderAmountWei,
    })

    const res = await verifyPaymentProof({
      order: baseOrder,
      headerValue: validTx,
      receiptOracle: mockOracle,
    })

    assert.equal(res.status, 422)
    assert.equal(res.body.error, "invalid_escrow_target")
  })

  it("handles idempotent re-submissions for already escrowed or settled orders", async () => {
    const escrowedOrder = {
      ...baseOrder,
      status: "escrowed",
      deposit_tx_hash: validTx,
    }

    const res = await verifyPaymentProof({
      order: escrowedOrder,
      headerValue: validTx,
      receiptOracle: async () => null, // Should not even call oracle
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.idempotent, true)
    assert.equal(res.body.orderStatus, "escrowed")
  })

  it("throws on invalid parameters to generateX402Challenge", () => {
    assert.throws(
      () => generateX402Challenge({ orderId: "", amountWei: 100n, escrowAddress: escrowAddr }),
      /invalid_order_id/,
    )
    assert.throws(
      () => generateX402Challenge({ orderId: "123", amountWei: 0n, escrowAddress: escrowAddr }),
      /invalid_amount_wei/,
    )
    assert.throws(
      () => generateX402Challenge({ orderId: "123", amountWei: -10n, escrowAddress: escrowAddr }),
      /invalid_amount_wei/,
    )
    assert.throws(
      () => generateX402Challenge({ orderId: "123", amountWei: 100n, escrowAddress: "bad_addr" }),
      /invalid_escrow_address/,
    )
  })
})
