/**
 * PSE Webhook & Incremental PostgreSQL Store Sales Metrics — unit & static guards.
 *
 * Covers:
 *   1. Cryptographic HMAC-SHA256 verification (`verifyPseWebhookSignature`) fail-closed behavior.
 *   2. COP protocol fee split at 100 bps (1.00%), aligned to Celo Mainnet `LanarkEscrowFactory`.
 *   3. Pure daily/weekly/monthly rollup aggregation (`buildRollupsFromOrders`),
 *      `celo_onchain` vs `pse_colombia` rail breakdown, and separation of `preinscribed` orders.
 *   4. `loadStoreSalesRollups` PostgreSQL query path + safe fallback before migration.
 *   5. Static guards on `app/api/payments/pse/webhook/route.ts` and
 *      `sql/2026_12_03_colombia_territory_kyc_metrics.sql`.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createHash, createHmac } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const {
  verifyPseWebhookSignature,
  verifyEpaycoConfirmationSignature,
  mapEpaycoResponseCode,
  POST: pseWebhookPost,
} = jiti("../app/api/payments/pse/webhook/route.ts")
const {
  calculateCopFeeSplit,
  buildRollupsFromOrders,
  loadStoreSalesRollups,
} = jiti("../lib/metrics/daily-store-metrics.ts")
const { DEFAULT_PROTOCOL_FEE_BPS } = jiti("../lib/pricing.ts")

const ONE_USDM = 10n ** 18n
const usdmWei = (n) => (BigInt(n) * ONE_USDM).toString()

function signBody(body, secret) {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex")
}

function signEpaycoConfirmation({
  custId,
  pKey,
  x_ref_payco,
  x_transaction_id,
  x_amount,
  x_currency_code,
}) {
  return createHash("sha256")
    .update(
      `${custId}^${pKey}^${x_ref_payco}^${x_transaction_id}^${x_amount}^${x_currency_code}`,
      "utf8",
    )
    .digest("hex")
}

let seq = 0
function makeOrder(status, isoDate, extra = {}) {
  seq += 1
  return {
    id: `ord-${seq}`,
    offer_id: null,
    product_id: null,
    client_id: `cli-${seq}`,
    shopkeeper_id: "shop-1",
    qty: 1,
    amount_USDM_wei: usdmWei(10),
    total_USDM_wei: usdmWei(10),
    tx_hash: null,
    user_op_hash: null,
    status,
    created_at: isoDate,
    confirmed_at: status === "settled" || status === "confirmed" ? isoDate : null,
    settled_at: status === "settled" ? isoDate : null,
    ...extra,
  }
}

describe("PSE webhook HMAC-SHA256 verification (fail-closed)", () => {
  it("accepts valid HMAC-SHA256 signatures with provider-specific and fallback secrets", () => {
    const rawBody = JSON.stringify({
      provider: "koywe",
      eventId: "evt_001",
      orderRef: "LNK-261203-ABC123",
      status: "paid",
      amountCop: 120000,
    })

    const prevKoywe = process.env.KOYWE_WEBHOOK_SECRET
    const prevFallback = process.env.PSE_WEBHOOK_SECRET
    process.env.KOYWE_WEBHOOK_SECRET = "koywe-test-secret-01"
    delete process.env.PSE_WEBHOOK_SECRET

    try {
      const sig = signBody(rawBody, "koywe-test-secret-01")
      assert.equal(verifyPseWebhookSignature(rawBody, sig, "koywe"), true)
      assert.equal(verifyPseWebhookSignature(rawBody, `sha256=${sig}`, "koywe"), true)
      assert.equal(verifyPseWebhookSignature(rawBody, `HMAC-SHA256=${sig.toUpperCase()}`, "koywe"), true)

      // Different provider without its own secret or fallback fails closed
      assert.equal(verifyPseWebhookSignature(rawBody, sig, "blindpay"), false)

      // Fallback PSE_WEBHOOK_SECRET works when provider-specific secret is absent
      process.env.PSE_WEBHOOK_SECRET = "pse-fallback-secret-02"
      const fallbackSig = signBody(rawBody, "pse-fallback-secret-02")
      assert.equal(verifyPseWebhookSignature(rawBody, fallbackSig, "blindpay"), true)
    } finally {
      if (prevKoywe === undefined) delete process.env.KOYWE_WEBHOOK_SECRET
      else process.env.KOYWE_WEBHOOK_SECRET = prevKoywe
      if (prevFallback === undefined) delete process.env.PSE_WEBHOOK_SECRET
      else process.env.PSE_WEBHOOK_SECRET = prevFallback
    }
  })

  it("fails closed on wrong, missing, malformed, or unconfigured secrets", () => {
    const rawBody = JSON.stringify({ eventId: "evt_bad", status: "paid" })
    const prevKoywe = process.env.KOYWE_WEBHOOK_SECRET
    const prevBlindpay = process.env.BLINDPAY_WEBHOOK_SECRET
    const prevEpayco = process.env.EPAYCO_WEBHOOK_SECRET
    const prevFallback = process.env.PSE_WEBHOOK_SECRET

    delete process.env.KOYWE_WEBHOOK_SECRET
    delete process.env.BLINDPAY_WEBHOOK_SECRET
    delete process.env.EPAYCO_WEBHOOK_SECRET
    delete process.env.PSE_WEBHOOK_SECRET

    try {
      // Unconfigured secret -> fail closed
      const sig = signBody(rawBody, "some-secret")
      assert.equal(verifyPseWebhookSignature(rawBody, sig, "koywe"), false)

      // Configured secret, bad inputs -> fail closed
      process.env.EPAYCO_WEBHOOK_SECRET = "epayco-real-secret"
      const wrongSig = signBody(rawBody, "wrong-secret")
      const tamperedBodySig = signBody(rawBody + " ", "epayco-real-secret")

      assert.equal(verifyPseWebhookSignature(rawBody, wrongSig, "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, tamperedBodySig, "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, "", "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, null, "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, undefined, "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, "not-valid-hex", "epayco_davivienda"), false)
      assert.equal(verifyPseWebhookSignature(rawBody, "abcd", "epayco_davivienda"), false)
    } finally {
      if (prevKoywe === undefined) delete process.env.KOYWE_WEBHOOK_SECRET
      else process.env.KOYWE_WEBHOOK_SECRET = prevKoywe
      if (prevBlindpay === undefined) delete process.env.BLINDPAY_WEBHOOK_SECRET
      else process.env.BLINDPAY_WEBHOOK_SECRET = prevBlindpay
      if (prevEpayco === undefined) delete process.env.EPAYCO_WEBHOOK_SECRET
      else process.env.EPAYCO_WEBHOOK_SECRET = prevEpayco
      if (prevFallback === undefined) delete process.env.PSE_WEBHOOK_SECRET
      else process.env.PSE_WEBHOOK_SECRET = prevFallback
    }
  })
})

describe("ePayco native confirmation webhook (x_signature SHA-256 & x_cod_response)", () => {
  const CUST_ID = "123456"
  const P_KEY = "epayco-test-p-key-999"

  function makeValidEpaycoPayload(overrides = {}) {
    const base = {
      x_cust_id_cliente: CUST_ID,
      x_ref_payco: "987654321",
      x_id_invoice: "LNK-261203-EPAY01",
      x_transaction_id: "tx-epayco-001",
      x_amount: "150000",
      x_currency_code: "COP",
      x_cod_response: "1",
      x_franchise: "PSE",
      x_bank_name: "Banco Davivienda",
      ...overrides,
    }
    const x_signature =
      overrides.x_signature !== undefined
        ? overrides.x_signature
        : signEpaycoConfirmation({
            custId: CUST_ID,
            pKey: P_KEY,
            x_ref_payco: base.x_ref_payco,
            x_transaction_id: base.x_transaction_id,
            x_amount: base.x_amount,
            x_currency_code: base.x_currency_code,
          })
    return { ...base, x_signature }
  }

  it("accepts valid ePayco x_signature SHA-256 with explicit credentials and env vars", () => {
    const payload = makeValidEpaycoPayload()
    assert.equal(verifyEpaycoConfirmationSignature(payload, CUST_ID, P_KEY), true)

    // Uppercase hex signature is normalized safely
    const upperPayload = { ...payload, x_signature: payload.x_signature.toUpperCase() }
    assert.equal(verifyEpaycoConfirmationSignature(upperPayload, CUST_ID, P_KEY), true)

    // Numeric fields from JSON payloads also verify cleanly
    const numericPayload = makeValidEpaycoPayload({
      x_ref_payco: 987654321,
      x_transaction_id: 555001,
      x_amount: 150000,
    })
    assert.equal(verifyEpaycoConfirmationSignature(numericPayload, CUST_ID, P_KEY), true)

    // Reads EPAYCO_P_CUST_ID & EPAYCO_P_KEY from process.env when omitted
    const prevCustId = process.env.EPAYCO_P_CUST_ID
    const prevPKey = process.env.EPAYCO_P_KEY
    process.env.EPAYCO_P_CUST_ID = CUST_ID
    process.env.EPAYCO_P_KEY = P_KEY
    try {
      assert.equal(verifyEpaycoConfirmationSignature(payload), true)
    } finally {
      if (prevCustId === undefined) delete process.env.EPAYCO_P_CUST_ID
      else process.env.EPAYCO_P_CUST_ID = prevCustId
      if (prevPKey === undefined) delete process.env.EPAYCO_P_KEY
      else process.env.EPAYCO_P_KEY = prevPKey
    }
  })

  it("fails closed on tampered fields, wrong x_signature, mismatched cust_id, or malformed hex", () => {
    const valid = makeValidEpaycoPayload()

    // Tampered amount
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_amount: "150001" }, CUST_ID, P_KEY),
      false,
    )
    // Tampered x_ref_payco
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_ref_payco: "987654322" }, CUST_ID, P_KEY),
      false,
    )
    // Tampered x_transaction_id
    assert.equal(
      verifyEpaycoConfirmationSignature(
        { ...valid, x_transaction_id: "tx-tampered" },
        CUST_ID,
        P_KEY,
      ),
      false,
    )
    // Tampered currency
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_currency_code: "USD" }, CUST_ID, P_KEY),
      false,
    )
    // Wrong pKey used to sign
    const wrongKeySig = signEpaycoConfirmation({
      custId: CUST_ID,
      pKey: "wrong-p-key",
      x_ref_payco: valid.x_ref_payco,
      x_transaction_id: valid.x_transaction_id,
      x_amount: valid.x_amount,
      x_currency_code: valid.x_currency_code,
    })
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_signature: wrongKeySig }, CUST_ID, P_KEY),
      false,
    )
    // Mismatched x_cust_id_cliente
    assert.equal(
      verifyEpaycoConfirmationSignature(
        { ...valid, x_cust_id_cliente: "999999" },
        CUST_ID,
        P_KEY,
      ),
      false,
    )
    // Malformed / missing signatures
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_signature: "" }, CUST_ID, P_KEY),
      false,
    )
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_signature: "not-hex" }, CUST_ID, P_KEY),
      false,
    )
    assert.equal(
      verifyEpaycoConfirmationSignature({ ...valid, x_signature: "abcd1234" }, CUST_ID, P_KEY),
      false,
    )
  })

  it("fails closed when EPAYCO_P_CUST_ID or EPAYCO_P_KEY is missing", () => {
    const valid = makeValidEpaycoPayload()
    const prevCustId = process.env.EPAYCO_P_CUST_ID
    const prevPKey = process.env.EPAYCO_P_KEY
    delete process.env.EPAYCO_P_CUST_ID
    delete process.env.EPAYCO_P_KEY

    try {
      // Both missing
      assert.equal(verifyEpaycoConfirmationSignature(valid), false)

      // Only EPAYCO_P_CUST_ID present
      process.env.EPAYCO_P_CUST_ID = CUST_ID
      assert.equal(verifyEpaycoConfirmationSignature(valid), false)

      // Only EPAYCO_P_KEY present
      delete process.env.EPAYCO_P_CUST_ID
      process.env.EPAYCO_P_KEY = P_KEY
      assert.equal(verifyEpaycoConfirmationSignature(valid), false)

      // Explicit empty strings also fail closed
      assert.equal(verifyEpaycoConfirmationSignature(valid, "", P_KEY), false)
      assert.equal(verifyEpaycoConfirmationSignature(valid, CUST_ID, ""), false)
    } finally {
      if (prevCustId === undefined) delete process.env.EPAYCO_P_CUST_ID
      else process.env.EPAYCO_P_CUST_ID = prevCustId
      if (prevPKey === undefined) delete process.env.EPAYCO_P_KEY
      else process.env.EPAYCO_P_KEY = prevPKey
    }
  })

  it("maps ePayco x_cod_response values (1, 2, 3, 4) cleanly and rejects unknown codes", () => {
    assert.equal(mapEpaycoResponseCode("1"), "paid")
    assert.equal(mapEpaycoResponseCode(1), "paid")
    assert.equal(mapEpaycoResponseCode("2"), "failed")
    assert.equal(mapEpaycoResponseCode(2), "failed")
    assert.equal(mapEpaycoResponseCode("3"), "pending")
    assert.equal(mapEpaycoResponseCode(3), "pending")
    assert.equal(mapEpaycoResponseCode("4"), "failed")
    assert.equal(mapEpaycoResponseCode(4), "failed")
    assert.equal(mapEpaycoResponseCode("99"), null)
    assert.equal(mapEpaycoResponseCode(""), null)
    assert.equal(mapEpaycoResponseCode(null), null)
    assert.equal(mapEpaycoResponseCode(undefined), null)
  })

  it("POST parses application/x-www-form-urlencoded ePayco webhooks, enforces Wompi 403 and fails closed 401", async () => {
    const prevCustId = process.env.EPAYCO_P_CUST_ID
    const prevPKey = process.env.EPAYCO_P_KEY
    process.env.EPAYCO_P_CUST_ID = CUST_ID
    process.env.EPAYCO_P_KEY = P_KEY

    try {
      // 1. Forbidden Wompi gateway reference in form-urlencoded payload -> 403
      const forbiddenBody = new URLSearchParams(
        makeValidEpaycoPayload({ x_bank_name: "Wompi PSE" }),
      ).toString()
      const forbiddenRes = await pseWebhookPost(
        new Request("https://lanark.local/api/payments/pse/webhook", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: forbiddenBody,
        }),
      )
      assert.equal(forbiddenRes.status, 403)
      const forbiddenJson = await forbiddenRes.json()
      assert.equal(forbiddenJson.error, "bancolombia_provider_forbidden")

      // 2. Bancolombia as ACH PSE buyer bank with tampered signature fails at 401 (NOT 403)
      const bancolombiaBadSigBody = new URLSearchParams(
        makeValidEpaycoPayload({ x_bank_name: "Bancolombia", x_signature: "0".repeat(64) }),
      ).toString()
      const bancolombiaBadSigRes = await pseWebhookPost(
        new Request("https://lanark.local/api/payments/pse/webhook", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: bancolombiaBadSigBody,
        }),
      )
      assert.equal(bancolombiaBadSigRes.status, 401)

      // 3. Tampered x_signature in form-urlencoded payload -> 401
      const badSigBody = new URLSearchParams(
        makeValidEpaycoPayload({ x_signature: "0".repeat(64) }),
      ).toString()
      const badSigRes = await pseWebhookPost(
        new Request("https://lanark.local/api/payments/pse/webhook", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: badSigBody,
        }),
      )
      assert.equal(badSigRes.status, 401)
      const badSigJson = await badSigRes.json()
      assert.equal(badSigJson.error, "invalid_webhook_signature")

      // 3. Missing env credentials -> 401 fail-closed
      delete process.env.EPAYCO_P_KEY
      const validBody = new URLSearchParams(makeValidEpaycoPayload()).toString()
      const missingKeyRes = await pseWebhookPost(
        new Request("https://lanark.local/api/payments/pse/webhook", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: validBody,
        }),
      )
      assert.equal(missingKeyRes.status, 401)
    } finally {
      if (prevCustId === undefined) delete process.env.EPAYCO_P_CUST_ID
      else process.env.EPAYCO_P_CUST_ID = prevCustId
      if (prevPKey === undefined) delete process.env.EPAYCO_P_KEY
      else process.env.EPAYCO_P_KEY = prevPKey
    }
  })
})

describe("calculateCopFeeSplit (100 bps protocol fee invariant)", () => {
  it("splits gross COP into 1% protocol fee (100 bps) and 99% seller net", () => {
    assert.equal(Number(DEFAULT_PROTOCOL_FEE_BPS), 100)

    const standard = calculateCopFeeSplit(100_000)
    assert.deepEqual(standard, {
      grossCop: 100_000,
      protocolFeeCop: 1_000,
      sellerNetCop: 99_000,
      feeBps: 100,
    })
    assert.equal(standard.protocolFeeCop + standard.sellerNetCop, standard.grossCop)

    const odd = calculateCopFeeSplit(12_345, 100)
    assert.equal(odd.protocolFeeCop, 123)
    assert.equal(odd.sellerNetCop, 12_222)
    assert.equal(odd.protocolFeeCop + odd.sellerNetCop, odd.grossCop)

    const zero = calculateCopFeeSplit(0)
    assert.deepEqual(zero, {
      grossCop: 0,
      protocolFeeCop: 0,
      sellerNetCop: 0,
      feeBps: 100,
    })
  })

  it("rejects negative gross amounts or invalid fee bps", () => {
    assert.throws(() => calculateCopFeeSplit(-1000))
    assert.throws(() => calculateCopFeeSplit(Number.NaN))
    assert.throws(() => calculateCopFeeSplit(10000, -1))
    assert.throws(() => calculateCopFeeSplit(10000, 10001))
    assert.throws(() => calculateCopFeeSplit(10000, 12.5))
  })
})

describe("buildRollupsFromOrders & loadStoreSalesRollups", () => {
  it("separates preinscribed from verified settled sales and aggregates daily/weekly/monthly by rail", () => {
    const orders = [
      // Verified PSE Colombia sale on 2026-12-03 (Bogota) — week of 2026-11-30, month 2026-12-01
      makeOrder("settled", "2026-12-03T15:00:00Z", {
        payment_rail: "pse_colombia",
        gross_cop: 200_000,
        protocol_fee_bps: 100,
        protocol_fee_cop: 2_000,
        seller_net_cop: 198_000,
      }),
      // Verified Celo On-Chain sale on 2026-12-03 (Bogota) — same day
      makeOrder("settled", "2026-12-03T19:00:00Z", {
        payment_rail: "celo_onchain",
        gross_cop: 100_000,
        protocol_fee_bps: 100,
        protocol_fee_cop: 1_000,
        seller_net_cop: 99_000,
      }),
      // Verified Celo On-Chain sale on 2026-11-28 (Bogota) — previous week (2026-11-23), previous month (2026-11-01)
      makeOrder("confirmed", "2026-11-28T16:00:00Z", {
        payment_rail: "celo_onchain",
        gross_cop: 50_000,
      }),
      // Non-revenue statuses MUST NEVER enter daily/weekly/monthly rollups:
      makeOrder("preinscribed", "2026-12-03T16:00:00Z", {
        payment_rail: "pse_colombia",
        gross_cop: 900_000,
      }),
      makeOrder("pending", "2026-12-03T16:05:00Z", {
        gross_cop: 300_000,
      }),
      makeOrder("escrowed", "2026-12-03T16:10:00Z", {
        gross_cop: 150_000,
      }),
      makeOrder("cancelled", "2026-12-03T16:15:00Z", {
        gross_cop: 250_000,
      }),
    ]

    const rollups = buildRollupsFromOrders(orders)

    assert.equal(rollups.source, "orders_fallback")
    assert.equal(rollups.feeBps, 100)

    // Order separation explicitly isolates preinscribed vs verified settled
    assert.deepEqual(rollups.orderSeparation, {
      verifiedSettledCount: 3,
      verifiedSettledGrossCop: 350_000,
      preinscribedCount: 1,
      preinscribedEstimatedCop: 900_000,
      pendingPaymentCount: 1,
      inEscrowCount: 1,
    })

    // Daily buckets (descending): 2026-12-03 and 2026-11-28
    assert.equal(rollups.daily.length, 2)
    assert.deepEqual(rollups.daily[0], {
      periodKey: "2026-12-03",
      ordersCount: 2,
      grossCop: 300_000,
      protocolFeeCop: 3_000,
      sellerNetCop: 297_000,
      avgTicketCop: 150_000,
      celoOnchainOrders: 1,
      celoOnchainGrossCop: 100_000,
      pseColombiaOrders: 1,
      pseColombiaGrossCop: 200_000,
    })
    assert.deepEqual(rollups.daily[1], {
      periodKey: "2026-11-28",
      ordersCount: 1,
      grossCop: 50_000,
      protocolFeeCop: 500,
      sellerNetCop: 49_500,
      avgTicketCop: 50_000,
      celoOnchainOrders: 1,
      celoOnchainGrossCop: 50_000,
      pseColombiaOrders: 0,
      pseColombiaGrossCop: 0,
    })

    // Weekly buckets (ISO Monday start): 2026-11-30 and 2026-11-23
    assert.deepEqual(
      rollups.weekly.map((w) => w.periodKey),
      ["2026-11-30", "2026-11-23"],
    )
    assert.equal(rollups.weekly[0].grossCop, 300_000)
    assert.equal(rollups.weekly[1].grossCop, 50_000)

    // Monthly buckets: 2026-12-01 and 2026-11-01
    assert.deepEqual(
      rollups.monthly.map((m) => m.periodKey),
      ["2026-12-01", "2026-11-01"],
    )
    assert.equal(rollups.totals.monthly.grossCop, 350_000)
    assert.equal(rollups.totals.monthly.protocolFeeCop, 3_500)
    assert.equal(rollups.totals.monthly.sellerNetCop, 346_500)
    assert.equal(rollups.totals.monthly.celoOnchainOrders, 2)
    assert.equal(rollups.totals.monthly.celoOnchainGrossCop, 150_000)
    assert.equal(rollups.totals.monthly.pseColombiaOrders, 1)
    assert.equal(rollups.totals.monthly.pseColombiaGrossCop, 200_000)
  })

  it("reads PostgreSQL metrics tables/views when available and falls back safely before migration", async () => {
    const pgTables = {
      store_sales_metrics_daily: [
        {
          metric_date: "2026-12-03",
          orders_count: 2,
          gross_cop: "180000.00",
          protocol_fee_cop: "1800.00",
          seller_net_cop: "178200.00",
          avg_ticket_cop: "90000.00",
          celo_onchain_orders: 1,
          celo_onchain_gross_cop: "80000.00",
          pse_colombia_orders: 1,
          pse_colombia_gross_cop: "100000.00",
        },
      ],
      store_sales_metrics_weekly: [
        {
          week_start: "2026-11-30",
          orders_count: 2,
          gross_cop: "180000.00",
          protocol_fee_cop: "1800.00",
          seller_net_cop: "178200.00",
          avg_ticket_cop: "90000.00",
          celo_onchain_orders: 1,
          celo_onchain_gross_cop: "80000.00",
          pse_colombia_orders: 1,
          pse_colombia_gross_cop: "100000.00",
        },
      ],
      store_sales_metrics_monthly: [
        {
          month_start: "2026-12-01",
          orders_count: 2,
          gross_cop: "180000.00",
          protocol_fee_cop: "1800.00",
          seller_net_cop: "178200.00",
          avg_ticket_cop: "90000.00",
          celo_onchain_orders: 1,
          celo_onchain_gross_cop: "80000.00",
          pse_colombia_orders: 1,
          pse_colombia_gross_cop: "100000.00",
        },
      ],
    }

    const okSupabase = {
      from(table) {
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => Promise.resolve({ data: pgTables[table] ?? [], error: null }),
        }
        return query
      },
    }

    const pgResult = await loadStoreSalesRollups(okSupabase, "shop-1", [])
    assert.equal(pgResult.source, "postgres_metrics")
    assert.equal(pgResult.totals.daily.grossCop, 180_000)
    assert.equal(pgResult.totals.daily.protocolFeeCop, 1_800)
    assert.equal(pgResult.totals.daily.sellerNetCop, 178_200)
    assert.equal(pgResult.totals.daily.pseColombiaGrossCop, 100_000)

    const missingTableSupabase = {
      from() {
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () =>
            Promise.resolve({
              data: null,
              error: { code: "42P01", message: "relation does not exist" },
            }),
        }
        return query
      },
    }

    const fallbackOrder = makeOrder("settled", "2026-12-03T14:00:00Z", {
      payment_rail: "pse_colombia",
      gross_cop: 40_000,
    })
    const fallbackResult = await loadStoreSalesRollups(missingTableSupabase, "shop-1", [
      fallbackOrder,
    ])
    assert.equal(fallbackResult.source, "orders_fallback")
    assert.equal(fallbackResult.totals.daily.grossCop, 40_000)
    assert.equal(fallbackResult.totals.daily.protocolFeeCop, 400)
    assert.equal(fallbackResult.totals.daily.sellerNetCop, 39_600)
  })
})

describe("Static policy & SQL architecture guards", () => {
  it("PSE webhook route enforces assertNonBancolombiaProvider, HMAC timingSafeEqual, and pse_webhook_events idempotency", () => {
    const routeSrc = readFileSync(
      new URL("../app/api/payments/pse/webhook/route.ts", import.meta.url),
      "utf8",
    )

    assert.match(routeSrc, /assertNonBancolombiaProvider/)
    assert.match(routeSrc, /ForbiddenBankProviderError/)
    assert.match(routeSrc, /status:\s*403/)
    assert.match(routeSrc, /timingSafeEqual/)
    assert.match(routeSrc, /verifyPseWebhookSignature/)
    assert.match(routeSrc, /verifyEpaycoConfirmationSignature/)
    assert.match(routeSrc, /mapEpaycoResponseCode/)
    assert.match(routeSrc, /application\/x-www-form-urlencoded/)
    assert.match(routeSrc, /epayco_davivienda/)
    assert.match(routeSrc, /status:\s*401/)
    assert.match(routeSrc, /from\(["']pse_webhook_events["']\)/)
    assert.match(routeSrc, /["']23505["']/)
    assert.match(routeSrc, /idempotent:\s*true/)
    assert.match(routeSrc, /payment_rail:\s*["']pse_colombia["']/)
    assert.match(routeSrc, /DEFAULT_PROTOCOL_FEE_BPS/)
    assert.doesNotMatch(routeSrc, /pse_bancolombia/i)
  })

  it("SQL migration defines PostgreSQL incremental metrics views/trigger and Colombia PSE rail without Bancolombia", () => {
    const sqlSrc = readFileSync(
      new URL("../sql/2026_12_03_colombia_territory_kyc_metrics.sql", import.meta.url),
      "utf8",
    )

    assert.match(sqlSrc, /store_sales_metrics_daily/)
    assert.match(sqlSrc, /store_sales_metrics_weekly/)
    assert.match(sqlSrc, /store_sales_metrics_monthly/)
    assert.match(sqlSrc, /AFTER UPDATE ON public\.orders/)
    assert.match(sqlSrc, /NEW\.status IS (?:NOT )?DISTINCT FROM OLD\.status/)
    assert.match(sqlSrc, /pse_colombia/)
    assert.doesNotMatch(sqlSrc, /pse_bancolombia/i)
  })
})
