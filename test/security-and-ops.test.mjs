import { describe, it } from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const {
  buildCspHeader,
  buildSecurityHeaders,
  detectDowngradedHttp,
  extractClientIp,
  sanitizeRedirectPath,
  resolveCanonicalOrigin,
} = await import("../lib/security/http-hardening.mjs")

const {
  ColombianHumanVerificationAdapter,
  signHumanGateCookie,
  isHumanGateCookieValid,
} = jiti("../infrastructure/adapters/human-verification/index.ts")

const { ColombiaPseRampAdapter } = jiti(
  "../infrastructure/adapters/pse-ramp/index.ts",
)

const {
  EmailNotificationAdapter,
  buildTransactionalEmailHtml,
} = jiti("../infrastructure/adapters/notification/email.adapter.ts")

const { SmsNotificationAdapter } = jiti(
  "../infrastructure/adapters/notification/sms.adapter.ts",
)

const {
  verifyArcSignature,
} = jiti("../infrastructure/adapters/notification/arc-webhook.adapter.ts")

const {
  isDeliverableEmail,
  isPlaceholderPhone,
  maskEmail,
  maskPhone,
  normalizeColombianPhone,
  sanitizeNotificationMetadata,
} = jiti("../infrastructure/adapters/notification/pii.ts")

const { resolveHonestDeliveryStatus } = jiti("../lib/notify/types.ts")

describe("Cloudflare anti-SSL-stripping & HTTP hardening", () => {
  it("detects downgraded HTTP via cf-visitor and x-forwarded-proto while exempting localhost", () => {
    const cfHttpHeaders = new Headers({
      "cf-visitor": JSON.stringify({ scheme: "http" }),
      "x-forwarded-proto": "http",
    })
    assert.equal(detectDowngradedHttp(cfHttpHeaders, "http:", "lanark.app"), true)
    assert.equal(detectDowngradedHttp(cfHttpHeaders, "http:", "localhost:3000"), false)
    assert.equal(detectDowngradedHttp(cfHttpHeaders, "http:", "127.0.0.1:3000"), false)

    const cfHttpsHeaders = new Headers({
      "cf-visitor": JSON.stringify({ scheme: "https" }),
    })
    assert.equal(detectDowngradedHttp(cfHttpsHeaders, "https:", "lanark.app"), false)

    const proxyHttpHeaders = new Headers({ "x-forwarded-proto": "http" })
    assert.equal(detectDowngradedHttp(proxyHttpHeaders, "https:", "lanark.app"), true)
  })

  it("emits HSTS preload and upgrade-insecure-requests in prod only", () => {
    const prodHeaders = buildSecurityHeaders({ isProduction: true })
    const hsts = prodHeaders.find((h) => h.key === "Strict-Transport-Security")
    assert.ok(hsts)
    assert.equal(hsts.value, "max-age=63072000; includeSubDomains; preload")

    const prodCsp = buildCspHeader(true)
    assert.match(prodCsp, /upgrade-insecure-requests/)
    assert.match(prodCsp, /frame-ancestors 'none'/)
    assert.match(prodCsp, /https:\/\/challenges\.cloudflare\.com/)

    const devHeaders = buildSecurityHeaders({ isProduction: false })
    assert.equal(
      devHeaders.find((h) => h.key === "Strict-Transport-Security"),
      undefined,
    )
    assert.equal(buildCspHeader(false).includes("upgrade-insecure-requests"), false)
  })

  it("prioritizes Cloudflare real IP header over spoofable X-Forwarded-For", () => {
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4, 5.6.7.8",
      "cf-connecting-ip": "186.154.22.99",
    })
    assert.equal(extractClientIp(headers), "186.154.22.99")
  })

  it("sanitizes open redirect paths strictly", () => {
    assert.equal(sanitizeRedirectPath("/dashboard?tab=orders#top"), "/dashboard?tab=orders#top")
    assert.equal(sanitizeRedirectPath("https://evil.com"), "/dashboard")
    assert.equal(sanitizeRedirectPath("//evil.com"), "/dashboard")
    assert.equal(sanitizeRedirectPath("/\\evil.com"), "/dashboard")
    assert.equal(sanitizeRedirectPath("/%5cevil.com"), "/dashboard")
    assert.equal(sanitizeRedirectPath("dashboard"), "/dashboard")
  })

  it("resolves trusted canonical origin ignoring non-https overrides", () => {
    assert.equal(
      resolveCanonicalOrigin("http://internal.host:3000/api/payments/pse", "https://lanark.app/foo"),
      "https://lanark.app",
    )
    assert.equal(
      resolveCanonicalOrigin("https://lanark.app/api/payments/pse", "http://evil-downgrade.com"),
      "https://lanark.app",
    )
  })
})

describe("Human verification single-use challenge & cookie integrity", () => {
  it("consumes challenge nonce on first verification and blocks replay", () => {
    const adapter = new ColombianHumanVerificationAdapter("unit-test-challenge-secret")
    const challenge = adapter.issueChallenge()
    const expected = String(challenge.a + challenge.b)

    const wrongOk = adapter.verifyChallengeResponse({
      nonce: challenge.nonce,
      a: challenge.a,
      b: challenge.b,
      answer: String(challenge.a + challenge.b + 1),
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
      signature: challenge.signature,
    })
    assert.equal(wrongOk, false)

    const firstOk = adapter.verifyChallengeResponse({
      nonce: challenge.nonce,
      a: challenge.a,
      b: challenge.b,
      answer: expected,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
      signature: challenge.signature,
    })
    assert.equal(firstOk, true)

    const replayOk = adapter.verifyChallengeResponse({
      nonce: challenge.nonce,
      a: challenge.a,
      b: challenge.b,
      answer: expected,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
      signature: challenge.signature,
    })
    assert.equal(replayOk, false)
  })

  it("validates HMAC cookie independent of SUPABASE_SERVICE_ROLE_KEY", () => {
    const prevKey = process.env.HUMAN_CHALLENGE_SECRET
    const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY
    process.env.HUMAN_CHALLENGE_SECRET = "isolated-human-secret"
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-should-not-matter"

    try {
      const cookie = signHumanGateCookie("nonce-abc", Date.now() + 60_000)
      assert.equal(isHumanGateCookieValid(cookie), true)
      assert.equal(isHumanGateCookieValid(`${cookie}tamper`), false)
    } finally {
      if (prevKey === undefined) delete process.env.HUMAN_CHALLENGE_SECRET
      else process.env.HUMAN_CHALLENGE_SECRET = prevKey
      if (prevSvc === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc
    }
  })
})

describe("PSE provider operational filtering (no env error badges)", () => {
  it("lists only truly configured providers when filtering by configured === true", () => {
    const prevKoywe = process.env.KOYWE_CLIENT_ID
    const prevKoyweSecret = process.env.KOYWE_CLIENT_SECRET
    const prevBlindPay = process.env.BLINDPAY_API_KEY
    const prevBlindPayInst = process.env.BLINDPAY_INSTANCE_ID
    const prevEpaycoKey = process.env.EPAYCO_PUBLIC_KEY
    const prevEpaycoPriv = process.env.EPAYCO_PRIVATE_KEY

    delete process.env.KOYWE_CLIENT_ID
    delete process.env.KOYWE_CLIENT_SECRET
    delete process.env.BLINDPAY_API_KEY
    delete process.env.BLINDPAY_INSTANCE_ID
    delete process.env.EPAYCO_PUBLIC_KEY
    delete process.env.EPAYCO_PRIVATE_KEY

    try {
      const adapter = new ColombiaPseRampAdapter()
      const operational = adapter.listProviders().filter((p) => p.configured)
      assert.equal(operational.length, 1)
      assert.equal(operational[0].id, "eldorado_minipay")
    } finally {
      if (prevKoywe !== undefined) process.env.KOYWE_CLIENT_ID = prevKoywe
      if (prevKoyweSecret !== undefined) process.env.KOYWE_CLIENT_SECRET = prevKoyweSecret
      if (prevBlindPay !== undefined) process.env.BLINDPAY_API_KEY = prevBlindPay
      if (prevBlindPayInst !== undefined) process.env.BLINDPAY_INSTANCE_ID = prevBlindPayInst
      if (prevEpaycoKey !== undefined) process.env.EPAYCO_PUBLIC_KEY = prevEpaycoKey
      if (prevEpaycoPriv !== undefined) process.env.EPAYCO_PRIVATE_KEY = prevEpaycoPriv
    }
  })
})

describe("Transactional Email, Open-Standard SMTP, SMS & PII hygiene", () => {
  it("filters synthetic contacts and masks real emails & Colombian phones cleanly", () => {
    assert.equal(isPlaceholderPhone("+57 300 000 0040"), true)
    assert.equal(isPlaceholderPhone("+573000000040"), true)
    assert.equal(isPlaceholderPhone("+57 311 456 7890"), false)

    assert.equal(normalizeColombianPhone("3114567890"), "+573114567890")
    assert.equal(normalizeColombianPhone("+57 300 000 0040"), null)
    assert.equal(maskPhone("+57 311 456 7890"), "+57 *** ** 90")
    assert.equal(maskPhone("+57 300 000 0040"), null)

    assert.equal(isDeliverableEmail("0x1179c5e9@wallet.lanark.local"), false)
    assert.equal(isDeliverableEmail("comprador@ejemplo.co"), true)
    assert.equal(maskEmail("comprador@ejemplo.co"), "co***@ejemplo.co")
    assert.equal(maskEmail("0x1179@wallet.lanark.local"), null)

    const cleanMeta = sanitizeNotificationMetadata({
      purchaseRef: "LNK-1234",
      buyerEmail: "secret@user.com",
      rawPhone: "+573114567890",
      receptionPin: "1234",
      documentNumber: "102030",
      deliverySlot: "EXPRESS 30-45 MIN",
    })
    assert.deepEqual(cleanMeta, {
      purchaseRef: "LNK-1234",
      deliverySlot: "EXPRESS 30-45 MIN",
    })
  })

  it("dispatches email cleanly via Resend and skips unconfigured or synthetic addresses honestly", async () => {
    const unconfigured = new EmailNotificationAdapter({
      resendApiKey: null,
      notificationApiClientId: null,
      notificationApiClientSecret: null,
      smtp: null,
    })

    const uncfgRes = await unconfigured.send({
      userId: "user-1",
      to: "cliente@ejemplo.co",
      subject: "Confirmación",
      text: "Pedido confirmado",
      html: "<p>Pedido confirmado</p>",
      kind: "order_paid",
    })
    assert.equal(uncfgRes.ok, false)
    assert.equal(uncfgRes.status, "unconfigured")
    assert.equal(resolveHonestDeliveryStatus(uncfgRes), "Aviso pendiente (sin proveedor configurado)")

    const syntheticRes = await unconfigured.send({
      userId: "user-1",
      to: "0xabc@wallet.lanark.local",
      subject: "Confirmación",
      text: "Pedido confirmado",
      html: "<p>Pedido confirmado</p>",
      kind: "order_paid",
    })
    assert.equal(syntheticRes.status, "skipped")

    let sentPayload = null
    const resendAdapter = new EmailNotificationAdapter({
      resendApiKey: "re_test_key",
      resendFromEmail: "LANARK <avisos@lanark.app>",
      notificationApiClientId: null,
      notificationApiClientSecret: null,
      smtp: null,
      transport: async (url, init) => {
        sentPayload = { url, headers: init.headers, body: JSON.parse(init.body) }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: "email_123" }),
        }
      },
    })

    const html = buildTransactionalEmailHtml({
      subject: "Pago protegido",
      body: "Tu compra LNK-99 quedó confirmada.",
      purchaseRef: "LNK-99",
    })
    const okRes = await resendAdapter.send({
      userId: "user-1",
      to: "cliente@ejemplo.co",
      subject: "Pago protegido",
      text: "Tu compra LNK-99 quedó confirmada.",
      html,
      kind: "order_paid",
      purchaseRef: "LNK-99",
    })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.status, "sent")
    assert.equal(okRes.provider, "resend")
    assert.equal(sentPayload.url, "https://api.resend.com/emails")
    assert.equal(sentPayload.headers.Authorization, "Bearer re_test_key")
    assert.deepEqual(sentPayload.body.to, ["cliente@ejemplo.co"])
    assert.equal(resolveHonestDeliveryStatus(okRes), "Aviso por correo enviado ✓")
  })

  it("sends multipart UTF-8 email over open-standard SMTP protocol", async () => {
    let receivedData = ""
    let authCommand = ""

    const server = net.createServer((socket) => {
      let buffer = ""
      let readingData = false
      socket.write("220 localhost ESMTP Mock\r\n")
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8")
        if (readingData) {
          const endIdx = buffer.indexOf("\r\n.\r\n")
          if (endIdx !== -1) {
            receivedData = buffer.slice(0, endIdx)
            buffer = buffer.slice(endIdx + 5)
            readingData = false
            socket.write("250 2.0.0 OK queued\r\n")
          }
          return
        }
        let idx = buffer.indexOf("\r\n")
        while (idx !== -1) {
          const line = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          if (line.startsWith("EHLO")) {
            socket.write("250-localhost Hello\r\n250 AUTH PLAIN\r\n")
          } else if (line.startsWith("AUTH PLAIN")) {
            authCommand = line
            socket.write("235 2.7.0 Authentication successful\r\n")
          } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
            socket.write("250 2.1.5 Ok\r\n")
          } else if (line === "DATA") {
            readingData = true
            socket.write("354 End data with <CR><LF>.<CR><LF>\r\n")
            break
          } else if (line === "QUIT") {
            socket.write("221 Bye\r\n")
            socket.end()
          }
          idx = buffer.indexOf("\r\n")
        }
      })
    })

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address()
    const port = typeof addr === "object" && addr ? addr.port : 0

    try {
      const adapter = new EmailNotificationAdapter({
        resendApiKey: null,
        notificationApiClientId: null,
        notificationApiClientSecret: null,
        smtp: {
          host: "127.0.0.1",
          port,
          secure: false,
          user: "mailer",
          pass: "secret-smtp",
          from: "LANARK <noreply@lanark.app>",
        },
      })

      const res = await adapter.send({
        userId: "user-smtp",
        to: "comprador@correo.co",
        subject: "Confirmación de envío",
        text: "Tu pedido LNK-77 va en camino.",
        html: "<p>Tu pedido LNK-77 va en camino.</p>",
        kind: "order.dispatched",
        orderId: "ord-smtp-77",
      })

      assert.equal(res.ok, true)
      assert.equal(res.provider, "smtp")
      assert.ok(authCommand.startsWith("AUTH PLAIN "))
      assert.match(receivedData, /To: comprador@correo\.co/)
      assert.match(receivedData, /Subject: =\?UTF-8\?B\?/)
      assert.match(receivedData, /Tu pedido LNK-77 va en camino/)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it("signs open-source SMS webhook payloads and calls NotificationAPI correctly", async () => {
    const webhookSecret = "sms-webhook-signing-secret"
    let webhookCall = null
    const smsWebhook = new SmsNotificationAdapter({
      notificationApiClientId: null,
      notificationApiClientSecret: null,
      twilioAccountSid: null,
      twilioAuthToken: null,
      twilioFromNumber: null,
      smsWebhookUrl: "https://sms-gateway.local/send",
      smsWebhookSecret: webhookSecret,
      transport: async (url, init) => {
        webhookCall = { url, headers: init.headers, body: init.body }
        return { ok: true, status: 202, text: async () => "{}" }
      },
    })

    const webhookRes = await smsWebhook.send({
      userId: "buyer-1",
      to: "3125551234",
      body: "Tu pedido LNK-10 va en camino.",
      kind: "order.dispatched",
      orderId: "ord-10",
      purchaseRef: "LNK-10",
    })

    assert.equal(webhookRes.ok, true)
    assert.equal(webhookRes.provider, "sms_webhook")
    assert.equal(
      verifyArcSignature(webhookCall.body, webhookCall.headers["X-LANARK-SIGNATURE"], webhookSecret),
      true,
    )
    assert.equal(JSON.parse(webhookCall.body).to, "+573125551234")
    assert.equal(resolveHonestDeliveryStatus(webhookRes), "Aviso SMS/WhatsApp enviado ✓")

    let notifyApiCall = null
    const notifyApi = new SmsNotificationAdapter({
      notificationApiClientId: "client_id_1",
      notificationApiClientSecret: "client_secret_1",
      notificationApiRegion: "us",
      twilioAccountSid: null,
      twilioAuthToken: null,
      twilioFromNumber: null,
      smsWebhookUrl: null,
      transport: async (url, init) => {
        notifyApiCall = { url, headers: init.headers, body: JSON.parse(init.body) }
        return { ok: true, status: 200, text: async () => "{}" }
      },
    })

    const apiRes = await notifyApi.send({
      userId: "buyer-2",
      to: "+57 315 888 9900",
      body: "Pago confirmado en LANARK.",
      kind: "order_paid",
      purchaseRef: "LNK-22",
    })
    assert.equal(apiRes.ok, true)
    assert.equal(apiRes.provider, "notificationapi")
    assert.equal(notifyApiCall.url, "https://api.notificationapi.com/client_id_1/sender")
    assert.equal(notifyApiCall.body.to.number, "+573158889900")
    assert.equal(resolveHonestDeliveryStatus(apiRes), "Aviso correo y SMS enviado ✓")
  })
})
