/**
 * PSE E2E Backend Flow — unit, adapter timeout/secret, and route static guards.
 *
 * Covers:
 *   1. `parseNumericWei` across bigint, integer, decimal, JS number, scientific notation,
 *      nullish, negative, invalid, and oversized inputs.
 *   2. `ColombiaPseRampAdapter.initiatePseOnRamp` for `eldorado_minipay` (`https://` checkoutUrl)
 *      and strict Bancolombia / Wompi / Nequi / bank code `1007` rejection.
 *   3. `KOYWE_SECRET` / `KOYWE_CLIENT_SECRET` compatibility preserving `missingEnvVars`.
 *   4. Outbound `fetch` timeout protection (`AbortSignal.timeout(12_000)`) — static + dynamic.
 *   5. Static guards on `app/api/payments/pse/route.ts` for `parseNumericWei`, legacy column
 *      fallback, `preinscribed` auto-authorization, non-payable 409 guard,
 *      `assertNonBancolombiaProvider`, consistent response shape, and JSON 500 fallback.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const { parseNumericWei } = jiti("../app/api/payments/pse/route.ts")
const {
  buildEpaycoSplitPayload,
  ColombiaPseRampAdapter,
  getPseProviderAvailability,
  isPseSandboxEnabled,
  signPseSandboxToken,
  verifyPseSandboxToken,
} = jiti("../infrastructure/adapters/pse-ramp/index.ts")
const { ForbiddenBankProviderError } = jiti("../domain/ports/pse-ramp.port.ts")

const BASE_INPUT = {
  orderId: "00000000-0000-4000-8000-000000000042",
  userId: "user-e2e-1",
  bankCode: "1001",
  bankName: "Banco de Bogotá",
  copAmount: 12000,
  usdmAmount: 3,
  payerEmail: "comprador@ejemplo.co",
  payerDocumentType: "CC",
  payerDocumentNumber: "1020304050",
  walletAddress: "0x1111111111111111111111111111111111111111",
  returnUrl: "https://lanark.app/dashboard?pay=00000000-0000-4000-8000-000000000042&pse=returned",
}

describe("parseNumericWei — PostgreSQL/PostgREST numeric & scientific notation resilience", () => {
  it("parses bigint, integer strings, decimal strings, JS numbers, and scientific strings accurately", () => {
    assert.equal(parseNumericWei(3000000000000000000n), 3000000000000000000n)
    assert.equal(parseNumericWei("3000000000000000000"), 3000000000000000000n)
    assert.equal(parseNumericWei("3000000000000000000.00"), 3000000000000000000n)
    assert.equal(parseNumericWei("  3000000000000000000.99  "), 3000000000000000000n)
    assert.equal(parseNumericWei(3e18), 3000000000000000000n)
    assert.equal(parseNumericWei(3e21), 3000000000000000000000n)
    assert.equal(parseNumericWei("3e+18"), 3000000000000000000n)
    assert.equal(parseNumericWei("1.5e+18"), 1500000000000000000n)
    assert.equal(parseNumericWei("1.5E18"), 1500000000000000000n)
    assert.equal(parseNumericWei(".5e+18"), 500000000000000000n)
    assert.equal(parseNumericWei("150e-1"), 15n)
    assert.equal(parseNumericWei("1.25e+2"), 125n)
  })

  it("normalizes null, undefined, zero, negative, sub-unit, and invalid inputs to 0n without throwing", () => {
    assert.equal(parseNumericWei(null), 0n)
    assert.equal(parseNumericWei(undefined), 0n)
    assert.equal(parseNumericWei(""), 0n)
    assert.equal(parseNumericWei("   "), 0n)
    assert.equal(parseNumericWei("invalid"), 0n)
    assert.equal(parseNumericWei("-5"), 0n)
    assert.equal(parseNumericWei("-3e+18"), 0n)
    assert.equal(parseNumericWei(-5n), 0n)
    assert.equal(parseNumericWei(0n), 0n)
    assert.equal(parseNumericWei("0"), 0n)
    assert.equal(parseNumericWei("0.00"), 0n)
    assert.equal(parseNumericWei("0e+18"), 0n)
    assert.equal(parseNumericWei("1e-7"), 0n)
    assert.equal(parseNumericWei(Number.NaN), 0n)
    assert.equal(parseNumericWei(Number.POSITIVE_INFINITY), 0n)
    assert.equal(parseNumericWei(Number.NEGATIVE_INFINITY), 0n)
    assert.equal(parseNumericWei(-3e18), 0n)
    assert.equal(parseNumericWei("1e999"), 0n)
    assert.equal(parseNumericWei("."), 0n)
  })
})

describe("ColombiaPseRampAdapter — MiniPay, Bancolombia ban, Koywe secret fallback & timeouts", () => {
  it("succeeds for eldorado_minipay with https:// checkoutUrl, blocks forbidden PSP providers, and allows Bancolombia/Nequi ACH buyer banks", async () => {
    const adapter = new ColombiaPseRampAdapter()

    const okRes = await adapter.initiatePseOnRamp({
      ...BASE_INPUT,
      provider: "eldorado_minipay",
    })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.provider, "eldorado_minipay")
    assert.equal(okRes.mode, "minipay_add_cash_redirect")
    assert.ok(okRes.checkoutUrl.startsWith("https://"))
    assert.match(okRes.checkoutUrl, /link\.minipay\.xyz\/add_cash/)

    const forbiddenPayloads = [
      { ...BASE_INPUT, provider: "wompi" },
      { ...BASE_INPUT, provider: "bancolombia" },
      { ...BASE_INPUT, provider: "nequi" },
      { ...BASE_INPUT, provider: "koywe", bankCode: "1001", bankName: "Wompi PSE" },
    ]

    for (const payload of forbiddenPayloads) {
      const res = await adapter.initiatePseOnRamp(payload)
      assert.equal(res.ok, false)
      assert.equal(res.error, "bancolombia_provider_forbidden")
    }

    // Bancolombia (1007) and Nequi (1507) are valid ACH buyer banks under allowed providers
    const bancolombiaBuyer = await adapter.initiatePseOnRamp({
      ...BASE_INPUT,
      provider: "eldorado_minipay",
      bankCode: "1007",
      bankName: "Bancolombia",
    })
    assert.equal(bancolombiaBuyer.ok, true)

    const nequiBuyer = await adapter.initiatePseOnRamp({
      ...BASE_INPUT,
      provider: "eldorado_minipay",
      bankCode: "1507",
      bankName: "Nequi",
    })
    assert.equal(nequiBuyer.ok, true)
  })

  it("supports both KOYWE_SECRET and KOYWE_CLIENT_SECRET while preserving missingEnvVars", () => {
    const prevId = process.env.KOYWE_CLIENT_ID
    const prevSecret = process.env.KOYWE_SECRET
    const prevClientSecret = process.env.KOYWE_CLIENT_SECRET

    try {
      delete process.env.KOYWE_CLIENT_ID
      delete process.env.KOYWE_SECRET
      delete process.env.KOYWE_CLIENT_SECRET

      const missing = getPseProviderAvailability().find((p) => p.id === "koywe")
      assert.ok(missing)
      assert.equal(missing.configured, false)
      assert.deepEqual(missing.missingEnvVars, ["KOYWE_CLIENT_ID", "KOYWE_SECRET"])

      process.env.KOYWE_CLIENT_ID = "test-client-id"
      process.env.KOYWE_CLIENT_SECRET = "test-fallback-secret"
      const viaFallback = getPseProviderAvailability().find((p) => p.id === "koywe")
      assert.ok(viaFallback)
      assert.equal(viaFallback.configured, true)
      assert.deepEqual(viaFallback.missingEnvVars, [])

      delete process.env.KOYWE_CLIENT_SECRET
      process.env.KOYWE_SECRET = "test-primary-secret"
      const viaPrimary = getPseProviderAvailability().find((p) => p.id === "koywe")
      assert.ok(viaPrimary)
      assert.equal(viaPrimary.configured, true)
      assert.deepEqual(viaPrimary.missingEnvVars, [])
    } finally {
      if (prevId === undefined) delete process.env.KOYWE_CLIENT_ID
      else process.env.KOYWE_CLIENT_ID = prevId
      if (prevSecret === undefined) delete process.env.KOYWE_SECRET
      else process.env.KOYWE_SECRET = prevSecret
      if (prevClientSecret === undefined) delete process.env.KOYWE_CLIENT_SECRET
      else process.env.KOYWE_CLIENT_SECRET = prevClientSecret
    }
  })

  it("attaches AbortSignal.timeout(12_000) to outbound provider fetches and handles timeouts cleanly", async () => {
    const adapterSource = readFileSync(
      new URL("../infrastructure/adapters/pse-ramp/index.ts", import.meta.url),
      "utf8",
    )
    const timeoutMatches = adapterSource.match(/AbortSignal\.timeout\(12_000\)/g) ?? []
    assert.equal(
      timeoutMatches.length,
      6,
      "Expected AbortSignal.timeout(12_000) on all 6 outbound fetch calls (2 Koywe, 1 BlindPay, 3 ePayco)",
    )

    const prevFetch = globalThis.fetch
    const prevEnv = {
      KOYWE_CLIENT_ID: process.env.KOYWE_CLIENT_ID,
      KOYWE_SECRET: process.env.KOYWE_SECRET,
      KOYWE_CLIENT_SECRET: process.env.KOYWE_CLIENT_SECRET,
      BLINDPAY_API_KEY: process.env.BLINDPAY_API_KEY,
      BLINDPAY_INSTANCE_ID: process.env.BLINDPAY_INSTANCE_ID,
      EPAYCO_PUBLIC_KEY: process.env.EPAYCO_PUBLIC_KEY,
      EPAYCO_PRIVATE_KEY: process.env.EPAYCO_PRIVATE_KEY,
    }

    const observedSignals = []

    try {
      process.env.KOYWE_CLIENT_ID = "koywe-id"
      delete process.env.KOYWE_SECRET
      process.env.KOYWE_CLIENT_SECRET = "koywe-fallback-secret"
      process.env.BLINDPAY_API_KEY = "bp-key"
      process.env.BLINDPAY_INSTANCE_ID = "bp-inst"
      process.env.EPAYCO_PUBLIC_KEY = "ep-pub"
      process.env.EPAYCO_PRIVATE_KEY = "ep-priv"

      globalThis.fetch = async (url, init) => {
        observedSignals.push({ url: String(url), hasSignal: init?.signal instanceof AbortSignal })
        const timeoutErr = new DOMException("The operation was aborted due to timeout", "TimeoutError")
        throw timeoutErr
      }

      const adapter = new ColombiaPseRampAdapter()
      for (const provider of ["koywe", "blindpay", "epayco_davivienda"]) {
        const res = await adapter.initiatePseOnRamp({ ...BASE_INPUT, provider })
        assert.equal(res.ok, false)
        assert.equal(res.error, "provider_api_error")
        assert.match(res.message, /tardó demasiado/i)
      }

      assert.equal(observedSignals.length, 3)
      for (const call of observedSignals) {
        assert.equal(call.hasSignal, true, `Expected AbortSignal on outbound fetch to ${call.url}`)
      }
    } finally {
      globalThis.fetch = prevFetch
      for (const [key, val] of Object.entries(prevEnv)) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  })
})

describe("app/api/payments/pse/route.ts — static architectural & security guards", () => {
  const routeSource = readFileSync(
    new URL("../app/api/payments/pse/route.ts", import.meta.url),
    "utf8",
  )

  it("exports and uses parseNumericWei plus tolerant legacy *_cusd_wei fallback", () => {
    assert.match(routeSource, /export function parseNumericWei\(/)
    assert.match(routeSource, /total_USDM_wei,\s*amount_USDM_wei/)
    assert.match(routeSource, /total_cusd_wei,\s*amount_cusd_wei/)
    assert.match(routeSource, /purchase_ref/)
  })

  it("auto-authorizes preinscribed orders to pending with non-fatal order_events audit and rejects non-payable orders with 409", () => {
    assert.match(routeSource, /=== "preinscribed"/)
    assert.match(routeSource, /\.update\(\{\s*status:\s*"pending"\s*\}\)/)
    assert.match(routeSource, /from\("order_events"\)\.insert\(/)
    assert.match(routeSource, /event_type:\s*"authorized"/)
    assert.match(routeSource, /error:\s*"order_not_payable"/)
    assert.match(routeSource, /status:\s*409/)
  })

  it("enforces assertNonBancolombiaProvider, consistent response shape, and structured JSON 500 fallback", () => {
    assert.match(routeSource, /assertNonBancolombiaProvider\(/)
    assert.match(routeSource, /error:\s*"pse_initiation_failed"/)
    for (const field of [
      "checkoutUrl",
      "provider",
      "mode",
      "externalRef",
      "copAmount",
      "formattedCop",
      "usdmAmount",
      "orderRef",
      "orderStatus",
    ]) {
      assert.match(
        routeSource,
        new RegExp(`\\b${field}\\b`),
        `Expected PSE response field '${field}' in app/api/payments/pse/route.ts`,
      )
    }
  })

  it("separates MiniPay from bank PSE, exposes directProviders metadata, and guards sandbox-complete with isPseSandboxEnabled + settlePseWebhookPayload", () => {
    assert.match(routeSource, /provider === "eldorado_minipay"/)
    assert.match(routeSource, /error:\s*"minipay_not_pse_gateway"/)
    assert.match(routeSource, /extractClientIp\(req\.headers\)/)
    assert.match(routeSource, /directProviders/)
    assert.match(routeSource, /directPseConfigured/)
    assert.match(routeSource, /primaryProvider:\s*"epayco_davivienda"/)
    assert.match(routeSource, /sandboxAvailable:\s*isPseSandboxEnabled\(\)/)
    assert.match(routeSource, /mode:\s*"sandbox_checkout"/)
    assert.doesNotMatch(routeSource, /fallbackAddCashUrl:\s*result\.fallbackAddCashUrl/)

    const sandboxRouteSource = readFileSync(
      new URL("../app/api/payments/pse/sandbox-complete/route.ts", import.meta.url),
      "utf8",
    )
    assert.match(sandboxRouteSource, /if\s*\(!isPseSandboxEnabled\(\)\)/)
    assert.match(sandboxRouteSource, /error:\s*"sandbox_disabled"/)
    assert.match(sandboxRouteSource, /status:\s*404/)
    assert.match(sandboxRouteSource, /verifyPseSandboxToken\(/)
    assert.match(sandboxRouteSource, /user\.id !== payload\.userId/)
    assert.match(sandboxRouteSource, /assertNonBancolombiaProvider\(/)
    assert.match(sandboxRouteSource, /settlePseWebhookPayload\(/)

    const webhookRouteSource = readFileSync(
      new URL("../app/api/payments/pse/webhook/route.ts", import.meta.url),
      "utf8",
    )
    assert.match(webhookRouteSource, /export async function settlePseWebhookPayload\(/)
    assert.match(webhookRouteSource, /await settlePseWebhookPayload\(parsed\.data,\s*rawBody\)/)
  })
})

describe("Colombia direct PSE gateway ordering, ePayco/Koywe/BlindPay payloads & sandbox tokens", () => {
  it("lists epayco_davivienda first as the primary Colombia bank PSE gateway and eldorado_minipay last", () => {
    const orderedIds = getPseProviderAvailability().map((p) => p.id)
    assert.deepEqual(orderedIds, [
      "epayco_davivienda",
      "koywe",
      "blindpay",
      "eldorado_minipay",
    ])
  })

  it("sends url_confirmation, orderRef invoice, and non-loopback clientIp in initiateEpaycoPse (plus orderRef/webhookUrl in Koywe & BlindPay)", async () => {
    const prevFetch = globalThis.fetch
    const prevEnv = {
      EPAYCO_PUBLIC_KEY: process.env.EPAYCO_PUBLIC_KEY,
      EPAYCO_PRIVATE_KEY: process.env.EPAYCO_PRIVATE_KEY,
      KOYWE_CLIENT_ID: process.env.KOYWE_CLIENT_ID,
      KOYWE_SECRET: process.env.KOYWE_SECRET,
      BLINDPAY_API_KEY: process.env.BLINDPAY_API_KEY,
      BLINDPAY_INSTANCE_ID: process.env.BLINDPAY_INSTANCE_ID,
    }

    const capturedCalls = []

    try {
      process.env.EPAYCO_PUBLIC_KEY = "ep-pub-test"
      process.env.EPAYCO_PRIVATE_KEY = "ep-priv-test"
      process.env.KOYWE_CLIENT_ID = "koywe-id-test"
      process.env.KOYWE_SECRET = "koywe-secret-test"
      process.env.BLINDPAY_API_KEY = "bp-key-test"
      process.env.BLINDPAY_INSTANCE_ID = "bp-inst-test"

      globalThis.fetch = async (url, init) => {
        const urlStr = String(url)
        const parsedBody =
          typeof init?.body === "string" ? JSON.parse(init.body) : null
        capturedCalls.push({ url: urlStr, body: parsedBody })

        if (urlStr.endsWith("/login")) {
          return new Response(JSON.stringify({ token: "epayco-jwt-token" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        if (urlStr.includes("/payment/process/pse")) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                ref_payco: "EPAYCO-REF-9001",
                urlbanco: "https://registro.pse.com.co/PSEUserRegister/StartTransaction?enc=test",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        if (urlStr.endsWith("/rest/auth")) {
          return new Response(JSON.stringify({ token: "koywe-jwt-token" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        if (urlStr.endsWith("/rest/orders")) {
          return new Response(
            JSON.stringify({
              orderId: "koywe-ord-1",
              paymentUrl: "https://pay.koywe.com/pse/koywe-ord-1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        if (urlStr.endsWith("/payins")) {
          return new Response(
            JSON.stringify({
              id: "bp-payin-1",
              checkout_url: "https://pay.blindpay.com/pse/bp-payin-1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        return new Response("not found", { status: 404 })
      }

      const adapter = new ColombiaPseRampAdapter()
      const webhookUrl = "https://lanark.app/api/payments/pse/webhook"

      const epaycoRealIp = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
        orderRef: "LNK-261203-E2E001",
        clientIp: "186.154.22.99",
        webhookUrl,
      })
      assert.equal(epaycoRealIp.ok, true)
      assert.equal(epaycoRealIp.mode, "provider_checkout")
      assert.equal(epaycoRealIp.externalRef, "EPAYCO-REF-9001")

      const epaycoCall1 = capturedCalls.find((c) => c.url.includes("/payment/process/pse"))
      assert.ok(epaycoCall1)
      assert.equal(epaycoCall1.body.invoice, "LNK-261203-E2E001")
      assert.equal(epaycoCall1.body.url_confirmation, webhookUrl)
      assert.equal(epaycoCall1.body.method_confirmation, "POST")
      assert.equal(epaycoCall1.body.url_response, BASE_INPUT.returnUrl)
      assert.equal(epaycoCall1.body.currency, "COP")
      assert.equal(epaycoCall1.body.country, "CO")
      assert.equal(epaycoCall1.body.ip, "186.154.22.99")

      // Loopback / anon IPs must never be sent as 127.0.0.1 to ePayco
      capturedCalls.length = 0
      const epaycoLoopback = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
        orderRef: "LNK-261203-E2E002",
        clientIp: "127.0.0.1",
        webhookUrl,
      })
      assert.equal(epaycoLoopback.ok, true)
      const epaycoCall2 = capturedCalls.find((c) => c.url.includes("/payment/process/pse"))
      assert.ok(epaycoCall2)
      assert.notEqual(epaycoCall2.body.ip, "127.0.0.1")
      assert.equal(epaycoCall2.body.ip, "190.0.0.1")

      // Koywe & BlindPay receive orderRef as externalId + webhookUrl / notification_url
      capturedCalls.length = 0
      const koyweRes = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "koywe",
        orderRef: "LNK-261203-KOY001",
        webhookUrl,
      })
      assert.equal(koyweRes.ok, true)
      const koyweOrderCall = capturedCalls.find((c) => c.url.endsWith("/rest/orders"))
      assert.ok(koyweOrderCall)
      assert.equal(koyweOrderCall.body.externalId, "LNK-261203-KOY001")
      assert.equal(koyweOrderCall.body.orderRef, "LNK-261203-KOY001")
      assert.equal(koyweOrderCall.body.webhookUrl, webhookUrl)

      capturedCalls.length = 0
      const blindpayRes = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "blindpay",
        orderRef: "LNK-261203-BP001",
        webhookUrl,
      })
      assert.equal(blindpayRes.ok, true)
      const bpCall = capturedCalls.find((c) => c.url.endsWith("/payins"))
      assert.ok(bpCall)
      assert.equal(bpCall.body.externalId, "LNK-261203-BP001")
      assert.equal(bpCall.body.webhookUrl, webhookUrl)
      assert.equal(bpCall.body.notification_url, webhookUrl)
    } finally {
      globalThis.fetch = prevFetch
      for (const [key, val] of Object.entries(prevEnv)) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  })

  it("guards isPseSandboxEnabled strictly against NODE_ENV=production", () => {
    const prevNodeEnv = process.env.NODE_ENV
    const prevSandbox = process.env.PSE_SANDBOX_MODE

    try {
      process.env.NODE_ENV = "production"
      process.env.PSE_SANDBOX_MODE = "true"
      assert.equal(isPseSandboxEnabled(), false)

      process.env.NODE_ENV = "development"
      process.env.PSE_SANDBOX_MODE = "false"
      assert.equal(isPseSandboxEnabled(), false)

      delete process.env.PSE_SANDBOX_MODE
      assert.equal(isPseSandboxEnabled(), false)

      process.env.PSE_SANDBOX_MODE = "true"
      assert.equal(isPseSandboxEnabled(), true)

      process.env.NODE_ENV = "test"
      process.env.PSE_SANDBOX_MODE = "TRUE"
      assert.equal(isPseSandboxEnabled(), true)
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
      if (prevSandbox === undefined) delete process.env.PSE_SANDBOX_MODE
      else process.env.PSE_SANDBOX_MODE = prevSandbox
    }
  })

  it("signs and verifies PSE sandbox tokens cleanly and rejects tampered, expired, forbidden, or production tokens", () => {
    const prevNodeEnv = process.env.NODE_ENV
    const prevSecret = process.env.PSE_SANDBOX_SECRET

    const payload = {
      orderId: "00000000-0000-4000-8000-000000000077",
      orderRef: "LNK-261203-SBX001",
      userId: "user-sandbox-1",
      provider: "epayco_davivienda",
      bankCode: "1051",
      bankName: "Banco Davivienda",
      copAmount: 85000,
      externalRef: "pse_sandbox_abc123def456",
      returnUrl: "http://localhost:3000/dashboard?pay=00000000-0000-4000-8000-000000000077&pse=returned",
      exp: Date.now() + 15 * 60 * 1000,
    }

    try {
      process.env.NODE_ENV = "test"
      process.env.PSE_SANDBOX_SECRET = "unit-test-pse-sandbox-secret"

      const token = signPseSandboxToken(payload)
      const verified = verifyPseSandboxToken(token)
      assert.deepEqual(verified, payload)

      // Tampered signature must fail
      const [encodedPart, sigPart] = token.split(".")
      const tamperedSig = `${encodedPart}.${sigPart.slice(0, -1)}${sigPart.endsWith("A") ? "B" : "A"}`
      assert.equal(verifyPseSandboxToken(tamperedSig), null)

      // Tampered payload with original signature must fail
      const forgedPayload = Buffer.from(
        JSON.stringify({ ...payload, copAmount: 1 }),
        "utf8",
      ).toString("base64url")
      assert.equal(verifyPseSandboxToken(`${forgedPayload}.${sigPart}`), null)

      // Expired token must fail
      const expiredToken = signPseSandboxToken({
        ...payload,
        exp: Date.now() - 1_000,
      })
      assert.equal(verifyPseSandboxToken(expiredToken), null)

      // Bancolombia (1007) and Nequi (1507) as ACH buyer banks ARE allowed in sandbox
      const bancolombiaToken = signPseSandboxToken({
        ...payload,
        bankCode: "1007",
        bankName: "Bancolombia",
      })
      assert.equal(verifyPseSandboxToken(bancolombiaToken)?.bankCode, "1007")

      // Wompi gateway must never be signed in sandbox
      assert.throws(
        () =>
          signPseSandboxToken({
            ...payload,
            bankName: "Wompi PSE",
          }),
        ForbiddenBankProviderError,
      )

      // Production MUST throw on both sign and verify
      process.env.NODE_ENV = "production"
      assert.throws(() => signPseSandboxToken(payload))
      assert.throws(() => verifyPseSandboxToken(token))
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
      if (prevSecret === undefined) delete process.env.PSE_SANDBOX_SECRET
      else process.env.PSE_SANDBOX_SECRET = prevSecret
    }
  })
})

describe("buildEpaycoSplitPayload — ePayco Split Payments dispersion helper", () => {
  it("returns null when split is disabled (default env or explicit enabled: false)", () => {
    const prevSplitEnabled = process.env.EPAYCO_SPLIT_ENABLED
    const prevCustId = process.env.EPAYCO_P_CUST_ID

    try {
      delete process.env.EPAYCO_SPLIT_ENABLED
      process.env.EPAYCO_P_CUST_ID = "123456"

      assert.equal(
        buildEpaycoSplitPayload({
          grossCopAmount: 100_000,
          receiverMerchantId: "987654",
        }),
        null,
      )

      process.env.EPAYCO_SPLIT_ENABLED = "true"
      assert.equal(
        buildEpaycoSplitPayload({
          grossCopAmount: 100_000,
          receiverMerchantId: "987654",
          enabled: false,
        }),
        null,
      )
    } finally {
      if (prevSplitEnabled === undefined) delete process.env.EPAYCO_SPLIT_ENABLED
      else process.env.EPAYCO_SPLIT_ENABLED = prevSplitEnabled
      if (prevCustId === undefined) delete process.env.EPAYCO_P_CUST_ID
      else process.env.EPAYCO_P_CUST_ID = prevCustId
    }
  })

  it("returns null when receiverMerchantId or primaryMerchantId is missing or non-numeric", () => {
    assert.equal(
      buildEpaycoSplitPayload({
        grossCopAmount: 50_000,
        primaryMerchantId: "123456",
        receiverMerchantId: null,
        enabled: true,
      }),
      null,
    )
    assert.equal(
      buildEpaycoSplitPayload({
        grossCopAmount: 50_000,
        primaryMerchantId: "123456",
        receiverMerchantId: "",
        enabled: true,
      }),
      null,
    )
    assert.equal(
      buildEpaycoSplitPayload({
        grossCopAmount: 50_000,
        primaryMerchantId: "123456",
        receiverMerchantId: "abc-9876",
        enabled: true,
      }),
      null,
    )
    assert.equal(
      buildEpaycoSplitPayload({
        grossCopAmount: 50_000,
        primaryMerchantId: "123456",
        receiverMerchantId: "123", // fewer than 4 digits
        enabled: true,
      }),
      null,
    )
    assert.equal(
      buildEpaycoSplitPayload({
        grossCopAmount: 50_000,
        primaryMerchantId: "",
        receiverMerchantId: "987654",
        enabled: true,
      }),
      null,
    )
  })

  it("builds exact ePayco Split Payments payload with 100 bps default fee and balanced integer COP math", () => {
    const payload = buildEpaycoSplitPayload({
      grossCopAmount: 100_000,
      primaryMerchantId: "123456",
      receiverMerchantId: "987654",
      enabled: true,
    })

    assert.deepEqual(payload, {
      splitpayment: "true",
      split_app_id: "123456",
      split_merchant_id: "123456",
      split_type: "01",
      split_primary_receiver: "123456",
      split_primary_receiver_fee: "1000",
      split_rule: "multiple",
      split_receivers: [
        {
          id: "987654",
          total: "99000",
          iva: "0",
          base_iva: "99000",
          fee: "1000",
        },
      ],
    })

    // Non-divisible amount still balances exactly in integer COP
    const oddPayload = buildEpaycoSplitPayload({
      grossCopAmount: 12_345,
      primaryMerchantId: "123456",
      receiverMerchantId: "987654",
      enabled: true,
    })
    assert.ok(oddPayload)
    const fee = Number(oddPayload.split_primary_receiver_fee)
    const net = Number(oddPayload.split_receivers[0].total)
    assert.equal(fee, 123)
    assert.equal(net, 12_222)
    assert.equal(fee + net, 12_345)
  })
})

describe("ePayco APIFY login & PSE resilience (sanitization, body/headers, nested tokens, 401 diagnostics)", () => {
  it("sanitizes surrounding quotes/whitespace on ePayco keys and sends body '{}' + Accept: application/json to /login", async () => {
    const prevFetch = globalThis.fetch
    const prevPub = process.env.EPAYCO_PUBLIC_KEY
    const prevPriv = process.env.EPAYCO_PRIVATE_KEY

    const loginCalls = []

    try {
      // Empty quoted values must be treated as missing/unconfigured
      process.env.EPAYCO_PUBLIC_KEY = '  ""  '
      process.env.EPAYCO_PRIVATE_KEY = "''"
      const unconfigured = getPseProviderAvailability().find((p) => p.id === "epayco_davivienda")
      assert.ok(unconfigured)
      assert.equal(unconfigured.configured, false)

      // Quoted keys with whitespace/newlines must be stripped cleanly before Basic auth
      process.env.EPAYCO_PUBLIC_KEY = '  "pub_live_123"\n'
      process.env.EPAYCO_PRIVATE_KEY = " 'priv_live_456'\r\n"

      const configured = getPseProviderAvailability().find((p) => p.id === "epayco_davivienda")
      assert.ok(configured)
      assert.equal(configured.configured, true)

      globalThis.fetch = async (url, init) => {
        const urlStr = String(url)
        if (urlStr.endsWith("/login")) {
          loginCalls.push({
            url: urlStr,
            method: init?.method,
            headers: init?.headers,
            body: init?.body,
          })
          return new Response(JSON.stringify({ token: "jwt-top-level" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        if (urlStr.includes("/payment/process/pse")) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                ref_payco: "REF-NU-1809",
                urlbanco: "https://registro.pse.com.co/PSEUserRegister/StartTransaction?enc=nu",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        return new Response("not found", { status: 404 })
      }

      const adapter = new ColombiaPseRampAdapter()
      const res = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
        bankCode: "1809",
        bankName: "Nu Colombia",
      })
      assert.equal(res.ok, true)
      assert.equal(loginCalls.length, 1)

      const call = loginCalls[0]
      assert.equal(call.url, "https://apify.epayco.co/login")
      assert.equal(call.method, "POST")
      assert.equal(call.body, "{}")
      assert.equal(call.headers["Accept"], "application/json")
      assert.equal(call.headers["Content-Type"], "application/json")
      const expectedBasic = Buffer.from("pub_live_123:priv_live_456").toString("base64")
      assert.equal(call.headers["Authorization"], `Basic ${expectedBasic}`)
    } finally {
      globalThis.fetch = prevFetch
      if (prevPub === undefined) delete process.env.EPAYCO_PUBLIC_KEY
      else process.env.EPAYCO_PUBLIC_KEY = prevPub
      if (prevPriv === undefined) delete process.env.EPAYCO_PRIVATE_KEY
      else process.env.EPAYCO_PRIVATE_KEY = prevPriv
    }
  })

  it("extracts JWT token from both { token } and { status: true, data: { token } } login responses", async () => {
    const prevFetch = globalThis.fetch
    const prevPub = process.env.EPAYCO_PUBLIC_KEY
    const prevPriv = process.env.EPAYCO_PRIVATE_KEY

    const bearerTokensSeen = []

    try {
      process.env.EPAYCO_PUBLIC_KEY = "pub-test"
      process.env.EPAYCO_PRIVATE_KEY = "priv-test"

      const loginPayloads = [
        { token: "jwt-shape-1" },
        { status: true, data: { token: "jwt-shape-2" } },
        { access_token: "jwt-shape-3" },
      ]

      for (const loginPayload of loginPayloads) {
        globalThis.fetch = async (url, init) => {
          const urlStr = String(url)
          if (urlStr.endsWith("/login")) {
            return new Response(JSON.stringify(loginPayload), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          }
          if (urlStr.includes("/payment/process/pse")) {
            bearerTokensSeen.push(init?.headers?.Authorization)
            return new Response(
              JSON.stringify({
                success: true,
                data: {
                  ref_payco: "REF-OK",
                  urlbanco: "https://registro.pse.com.co/PSEUserRegister/StartTransaction?enc=ok",
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            )
          }
          return new Response("not found", { status: 404 })
        }

        const adapter = new ColombiaPseRampAdapter()
        const res = await adapter.initiatePseOnRamp({
          ...BASE_INPUT,
          provider: "epayco_davivienda",
        })
        assert.equal(res.ok, true)
      }

      assert.deepEqual(bearerTokensSeen, [
        "Bearer jwt-shape-1",
        "Bearer jwt-shape-2",
        "Bearer jwt-shape-3",
      ])
    } finally {
      globalThis.fetch = prevFetch
      if (prevPub === undefined) delete process.env.EPAYCO_PUBLIC_KEY
      else process.env.EPAYCO_PUBLIC_KEY = prevPub
      if (prevPriv === undefined) delete process.env.EPAYCO_PRIVATE_KEY
      else process.env.EPAYCO_PRIVATE_KEY = prevPriv
    }
  })

  it("returns clear Spanish diagnostic message on 401 login rejection without leaking credentials and surfaces PSE gateway errors cleanly", async () => {
    const prevFetch = globalThis.fetch
    const prevWarn = console.warn
    const prevPub = process.env.EPAYCO_PUBLIC_KEY
    const prevPriv = process.env.EPAYCO_PRIVATE_KEY

    const warnLogs = []

    try {
      process.env.EPAYCO_PUBLIC_KEY = "secret-pub-key-never-log"
      process.env.EPAYCO_PRIVATE_KEY = "secret-priv-key-never-log"
      console.warn = (...args) => {
        warnLogs.push(args)
      }

      // Case 1: 401 Unauthorized on /login
      globalThis.fetch = async (url) => {
        if (String(url).endsWith("/login")) {
          return new Response(
            JSON.stringify({ error: "Unauthorized", message: "Invalid APIFY credentials" }),
            { status: 401, headers: { "Content-Type": "application/json" } },
          )
        }
        return new Response("unexpected", { status: 500 })
      }

      const adapter = new ColombiaPseRampAdapter()
      const res401 = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
      })
      assert.equal(res401.ok, false)
      assert.equal(res401.error, "provider_api_error")
      assert.match(res401.message, /HTTP 401/)
      assert.match(res401.message, /EPAYCO_PUBLIC_KEY/)
      assert.match(res401.message, /EPAYCO_PRIVATE_KEY/)
      assert.match(res401.message, /APIFY/i)

      const serializedWarn = JSON.stringify(warnLogs)
      assert.doesNotMatch(serializedWarn, /secret-pub-key-never-log/)
      assert.doesNotMatch(serializedWarn, /secret-priv-key-never-log/)
      assert.match(serializedWarn, /401/)

      // Case 2: PSE error where data is [] (must still surface textResponse)
      globalThis.fetch = async (url) => {
        const urlStr = String(url)
        if (urlStr.endsWith("/login")) {
          return new Response(JSON.stringify({ token: "jwt-ok" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        return new Response(
          JSON.stringify({
            success: false,
            titleResponse: "Error",
            textResponse: "Banco 1809 temporalmente no disponible en PSE",
            data: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }

      const resPseErr = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
        bankCode: "1809",
        bankName: "Nu Colombia",
      })
      assert.equal(resPseErr.ok, false)
      assert.equal(resPseErr.error, "provider_api_error")
      assert.equal(resPseErr.message, "Banco 1809 temporalmente no disponible en PSE")
    } finally {
      globalThis.fetch = prevFetch
      console.warn = prevWarn
      if (prevPub === undefined) delete process.env.EPAYCO_PUBLIC_KEY
      else process.env.EPAYCO_PUBLIC_KEY = prevPub
      if (prevPriv === undefined) delete process.env.EPAYCO_PRIVATE_KEY
      else process.env.EPAYCO_PRIVATE_KEY = prevPriv
    }
  })

  it("falls back to api.secure.payco.co/v1/auth/login (JSON public_key/private_key -> bearer_token) when apify.epayco.co/login returns Invalid client", async () => {
    const prevFetch = globalThis.fetch
    const prevPub = process.env.EPAYCO_PUBLIC_KEY
    const prevPriv = process.env.EPAYCO_PRIVATE_KEY
    const prevTestMode = process.env.EPAYCO_TEST_MODE

    const calls = []

    try {
      process.env.EPAYCO_PUBLIC_KEY = "pub-standard-key"
      process.env.EPAYCO_PRIVATE_KEY = "priv-standard-key"
      process.env.EPAYCO_TEST_MODE = "true"

      globalThis.fetch = async (url, init) => {
        const urlStr = String(url)
        calls.push({
          url: urlStr,
          method: init?.method,
          headers: init?.headers,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        })

        if (urlStr === "https://apify.epayco.co/login") {
          return new Response(
            JSON.stringify({ error: "Invalid client: client is invalid" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        if (urlStr === "https://api.secure.payco.co/v1/auth/login") {
          return new Response(
            JSON.stringify({ bearer_token: "secure-v1-jwt-token" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        if (urlStr === "https://apify.epayco.co/payment/process/pse") {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                ref_payco: "REF-FALLBACK-01",
                urlbanco: "https://registro.pse.com.co/PSEUserRegister/StartTransaction?enc=fallback",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
        return new Response("not found", { status: 404 })
      }

      const adapter = new ColombiaPseRampAdapter()
      const res = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
      })
      assert.equal(res.ok, true)
      assert.equal(res.externalRef, "REF-FALLBACK-01")
      assert.equal(calls.length, 3)

      assert.equal(calls[0].url, "https://apify.epayco.co/login")
      assert.equal(calls[1].url, "https://api.secure.payco.co/v1/auth/login")
      assert.deepEqual(calls[1].body, {
        public_key: "pub-standard-key",
        private_key: "priv-standard-key",
      })
      assert.equal(calls[2].url, "https://apify.epayco.co/payment/process/pse")
      assert.equal(calls[2].headers["Authorization"], "Bearer secure-v1-jwt-token")
      assert.equal(calls[2].body.testMode, true)
    } finally {
      globalThis.fetch = prevFetch
      if (prevPub === undefined) delete process.env.EPAYCO_PUBLIC_KEY
      else process.env.EPAYCO_PUBLIC_KEY = prevPub
      if (prevPriv === undefined) delete process.env.EPAYCO_PRIVATE_KEY
      else process.env.EPAYCO_PRIVATE_KEY = prevPriv
      if (prevTestMode === undefined) delete process.env.EPAYCO_TEST_MODE
      else process.env.EPAYCO_TEST_MODE = prevTestMode
    }
  })

  it("distinguishes Invalid client vs P_CUST_ID/P_KEY mixup when both ePayco login endpoints fail without leaking secrets", async () => {
    const prevFetch = globalThis.fetch
    const prevWarn = console.warn
    const prevPub = process.env.EPAYCO_PUBLIC_KEY
    const prevPriv = process.env.EPAYCO_PRIVATE_KEY
    const prevCustId = process.env.EPAYCO_P_CUST_ID
    const prevPKey = process.env.EPAYCO_P_KEY

    const warnLogs = []

    try {
      console.warn = (...args) => {
        warnLogs.push(args)
      }

      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ error: "Invalid client: client is invalid" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )

      // Case A: Distinct non-numeric keys rejected by both endpoints -> Invalid client guidance
      process.env.EPAYCO_PUBLIC_KEY = "pub-wrong-secret-never-log"
      process.env.EPAYCO_PRIVATE_KEY = "priv-wrong-secret-never-log"
      process.env.EPAYCO_P_CUST_ID = "123456"
      process.env.EPAYCO_P_KEY = "pkey-secret-never-log"

      const adapter = new ColombiaPseRampAdapter()
      const resInvalid = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
      })
      assert.equal(resInvalid.ok, false)
      assert.match(resInvalid.message, /Invalid client: client is invalid/)
      assert.match(resInvalid.message, /EPAYCO_PUBLIC_KEY/)
      assert.match(resInvalid.message, /P_CUST_ID/)

      // Case B: User accidentally pasted EPAYCO_P_KEY into EPAYCO_PRIVATE_KEY -> explicit mixup hint
      process.env.EPAYCO_PRIVATE_KEY = "pkey-secret-never-log"
      const resMixup = await adapter.initiatePseOnRamp({
        ...BASE_INPUT,
        provider: "epayco_davivienda",
      })
      assert.equal(resMixup.ok, false)
      assert.match(resMixup.message, /EPAYCO_P_CUST_ID o EPAYCO_P_KEY/)
      assert.match(resMixup.message, /Integraciones → Llaves API/)

      const serialized = JSON.stringify({ warnLogs, resInvalid, resMixup })
      assert.doesNotMatch(serialized, /pub-wrong-secret-never-log/)
      assert.doesNotMatch(serialized, /priv-wrong-secret-never-log/)
      assert.doesNotMatch(serialized, /pkey-secret-never-log/)
    } finally {
      globalThis.fetch = prevFetch
      console.warn = prevWarn
      if (prevPub === undefined) delete process.env.EPAYCO_PUBLIC_KEY
      else process.env.EPAYCO_PUBLIC_KEY = prevPub
      if (prevPriv === undefined) delete process.env.EPAYCO_PRIVATE_KEY
      else process.env.EPAYCO_PRIVATE_KEY = prevPriv
      if (prevCustId === undefined) delete process.env.EPAYCO_P_CUST_ID
      else process.env.EPAYCO_P_CUST_ID = prevCustId
      if (prevPKey === undefined) delete process.env.EPAYCO_P_KEY
      else process.env.EPAYCO_P_KEY = prevPKey
    }
  })
})
