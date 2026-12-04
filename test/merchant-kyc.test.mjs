import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createHmac, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const {
  ColombianNit,
  DIAN_PRIME_WEIGHTS,
  computeDianVerificationDigit,
} = jiti("../domain/value-objects/colombian-nit.ts")

const {
  ColombianMerchantKycAdapter,
  detectKycDocumentMime,
  encryptNitRecord,
  decryptNitRecord,
  isValidKycStoragePath,
  validateAndHashNit,
  verifyReviewerToken,
  verifyWebhookSignature,
} = jiti("../infrastructure/adapters/merchant-kyc/index.ts")

const { redactEvent } = jiti("../lib/observability/redact.ts")
const { sanitizeNotificationMetadata } = jiti(
  "../infrastructure/adapters/notification/pii.ts",
)

describe("ColombianNit — DIAN Modulo-11 verification digit", () => {
  it("uses the official 15-element DIAN right-to-left prime weight vector", () => {
    assert.deepEqual(
      [...DIAN_PRIME_WEIGHTS],
      [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71],
    )
  })

  it("computes official DIAN verification digits for real Colombian NITs", () => {
    // DIAN: 800197268-4
    assert.equal(computeDianVerificationDigit("800197268"), 4)
    // Banco de la República: 860005216-7
    assert.equal(computeDianVerificationDigit("860005216"), 7)
    // Ecopetrol: 899999068-1 (remainder === 1 => DV === 1)
    assert.equal(computeDianVerificationDigit("899999068"), 1)
    // Remainder === 0 edge case: 800197262-0 (715 % 11 === 0 => DV === 0)
    assert.equal(computeDianVerificationDigit("800197262"), 0)
    // Example 9-digit NIT: 900123456-8
    assert.equal(computeDianVerificationDigit("900123456"), 8)
  })

  it("parses hyphenated, dotted, and contiguous NIT formats canonically", () => {
    const dian1 = ColombianNit.parse("800197268-4")
    const dian2 = ColombianNit.parse("800.197.268-4")
    const dian3 = ColombianNit.parse("8001972684")

    assert.equal(dian1.baseDigits, "800197268")
    assert.equal(dian1.verificationDigit, 4)
    assert.equal(dian1.formatted, "800197268-4")
    assert.equal(dian1.masked, "NIT ••••••268-4")
    assert.equal(dian2.formatted, "800197268-4")
    assert.equal(dian3.formatted, "800197268-4")

    const banrep = ColombianNit.parse("860.005.216-7")
    assert.equal(banrep.formatted, "860005216-7")
    assert.equal(banrep.masked, "NIT ••••••216-7")

    const ecopetrol = ColombianNit.parse("899999068-1")
    assert.equal(ecopetrol.formatted, "899999068-1")
    assert.equal(ecopetrol.masked, "NIT ••••••068-1")

    const example = ColombianNit.parse("900.123.456-8")
    assert.equal(example.formatted, "900123456-8")
    assert.equal(example.masked, "NIT ••••••456-8")
  })

  it("rejects mismatched verification digits and malformed NIT inputs with Spanish errors", () => {
    const badInputs = [
      "800197268-5",
      "860005216-0",
      "899999068-2",
      "900123456-0",
      "12345-1", // too short (< 6 base digits)
      "1234567890123456-1", // too long (> 15 base digits)
      "80019726A-4", // non-digits
      "800-197-268-4", // multiple hyphens
      "000000000-0", // all zeros
      "",
      "   ",
    ]

    for (const bad of badInputs) {
      assert.throws(
        () => ColombianNit.parse(bad),
        (err) => err instanceof Error && err.message.length > 10,
        `Expected NIT "${bad}" to be rejected`,
      )
      const safe = ColombianNit.safeParse(bad)
      assert.equal(safe.ok, false)
    }
  })
})

describe("Merchant KYC adapter — AES-256-GCM encryption & salted HMAC hashing", () => {
  it("encrypts and round-trips NIT via AES-256-GCM without leaking plaintext", () => {
    const rec1 = encryptNitRecord("800.197.268-4")
    const rec2 = encryptNitRecord("800197268-4")

    assert.equal(rec1.formatted, "800197268-4")
    assert.equal(rec1.masked, "NIT ••••••268-4")
    assert.equal(rec1.normalizedBase, "800197268")
    assert.equal(rec1.verificationDigit, 4)

    // Unique IV, salt, and ciphertext per encryption call
    assert.notEqual(rec1.taxIdIv, rec2.taxIdIv)
    assert.notEqual(rec1.taxIdSalt, rec2.taxIdSalt)
    assert.notEqual(rec1.taxIdEncrypted, rec2.taxIdEncrypted)

    // Ciphertext and masked form must never contain raw NIT
    assert.equal(rec1.taxIdEncrypted.includes("800197268"), false)
    assert.equal(rec1.masked.includes("800197268"), false)

    // Deterministic HMAC-SHA256 hash across formatting variants
    assert.equal(rec1.hash, rec2.hash)
    assert.match(rec1.hash, /^[0-9a-f]{64}$/)

    // Decrypt round-trip succeeds
    const decrypted = decryptNitRecord({
      ciphertext: rec1.taxIdEncrypted,
      iv: rec1.taxIdIv,
      authTag: rec1.taxIdAuthTag,
    })
    assert.equal(decrypted.nit, "800197268-4")
    assert.equal(decrypted.baseDigits, "800197268")
    assert.equal(decrypted.verificationDigit, 4)
    assert.equal(decrypted.salt, rec1.taxIdSalt)

    // Tampered authTag fails closed
    const badTag =
      (rec1.taxIdAuthTag.startsWith("aa") ? "bb" : "aa") +
      rec1.taxIdAuthTag.slice(2)
    assert.throws(() =>
      decryptNitRecord({
        ciphertext: rec1.taxIdEncrypted,
        iv: rec1.taxIdIv,
        authTag: badTag,
      }),
    )
  })

  it("supports deterministic store-salted hashing", () => {
    const hA1 = validateAndHashNit("860005216-7", "store-salt-alpha")
    const hA2 = validateAndHashNit("860.005.216-7", "store-salt-alpha")
    const hB = validateAndHashNit("860005216-7", "store-salt-beta")

    assert.equal(hA1.hash, hA2.hash)
    assert.notEqual(hA1.hash, hB.hash)
    assert.equal(hA1.masked, "NIT ••••••216-7")
  })

  it("reports provider configuration accurately from environment variables", () => {
    const adapter = new ColombianMerchantKycAdapter()
    assert.deepEqual(adapter.getProviderStatus("lanark_internal"), {
      provider: "lanark_internal",
      configured: true,
    })

    const prevTruoraKey = process.env.TRUORA_API_KEY
    const prevTruoraSecret = process.env.TRUORA_WEBHOOK_SECRET
    try {
      delete process.env.TRUORA_API_KEY
      delete process.env.TRUORA_WEBHOOK_SECRET
      assert.equal(adapter.getProviderStatus("truora").configured, false)

      process.env.TRUORA_API_KEY = "truora-test-key"
      assert.equal(adapter.getProviderStatus("truora").configured, false)

      process.env.TRUORA_WEBHOOK_SECRET = "truora-test-secret"
      assert.equal(adapter.getProviderStatus("truora").configured, true)
    } finally {
      if (prevTruoraKey === undefined) delete process.env.TRUORA_API_KEY
      else process.env.TRUORA_API_KEY = prevTruoraKey
      if (prevTruoraSecret === undefined) delete process.env.TRUORA_WEBHOOK_SECRET
      else process.env.TRUORA_WEBHOOK_SECRET = prevTruoraSecret
    }
  })
})

describe("Merchant KYC webhook HMAC signature & reviewer token verification", () => {
  it("accepts valid HMAC-SHA256 webhook signatures and fails closed on tampering or missing secrets", () => {
    const prevSecret = process.env.VERIFIK_WEBHOOK_SECRET
    const testSecret = "verifik-webhook-secret-test-2026"
    const rawBody = JSON.stringify({
      provider: "verifik",
      externalReferenceId: "vfk_12345",
      status: "verified",
    })

    try {
      // Missing secret => fails closed
      delete process.env.VERIFIK_WEBHOOK_SECRET
      const sigWithUnknownSecret = createHmac("sha256", testSecret)
        .update(rawBody, "utf8")
        .digest("hex")
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody,
          signatureHeader: sigWithUnknownSecret,
        }),
        false,
      )

      // Configured secret => valid raw hex and sha256=-prefixed pass
      process.env.VERIFIK_WEBHOOK_SECRET = testSecret
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody,
          signatureHeader: sigWithUnknownSecret,
        }),
        true,
      )
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody,
          signatureHeader: `sha256=${sigWithUnknownSecret}`,
        }),
        true,
      )

      // Tampered payload => fails closed
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody: rawBody.replace("verified", "rejected"),
          signatureHeader: sigWithUnknownSecret,
        }),
        false,
      )

      // Missing / malformed signature => fails closed
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody,
          signatureHeader: null,
        }),
        false,
      )
      assert.equal(
        verifyWebhookSignature({
          provider: "verifik",
          rawBody,
          signatureHeader: "not-hex-at-all",
        }),
        false,
      )
    } finally {
      if (prevSecret === undefined) delete process.env.VERIFIK_WEBHOOK_SECRET
      else process.env.VERIFIK_WEBHOOK_SECRET = prevSecret
    }
  })

  it("verifies reviewer bearer tokens in constant time and fails closed when unset", () => {
    const prev = process.env.LANARK_KYC_REVIEWER_TOKEN
    try {
      delete process.env.LANARK_KYC_REVIEWER_TOKEN
      assert.equal(verifyReviewerToken("anything"), false)

      process.env.LANARK_KYC_REVIEWER_TOKEN = "super-secret-reviewer-token"
      assert.equal(verifyReviewerToken("super-secret-reviewer-token"), true)
      assert.equal(verifyReviewerToken("wrong-token"), false)
      assert.equal(verifyReviewerToken(null), false)
    } finally {
      if (prev === undefined) delete process.env.LANARK_KYC_REVIEWER_TOKEN
      else process.env.LANARK_KYC_REVIEWER_TOKEN = prev
    }
  })
})

describe("KYC document magic-byte detection & storage path validation", () => {
  it("accepts real PDF, PNG, JPEG, and WebP buffers", () => {
    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8")
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
    const webp = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ])

    assert.deepEqual(detectKycDocumentMime(pdf), { mime: "application/pdf", ext: "pdf" })
    assert.deepEqual(detectKycDocumentMime(png), { mime: "image/png", ext: "png" })
    assert.deepEqual(detectKycDocumentMime(jpeg), { mime: "image/jpeg", ext: "jpg" })
    assert.deepEqual(detectKycDocumentMime(webp), { mime: "image/webp", ext: "webp" })
  })

  it("rejects SVG, HTML, plain text, executables, and truncated buffers", () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const html = Buffer.from("<!DOCTYPE html><html><body>pwn</body></html>")
    const text = Buffer.from("NIT 800197268-4 plain text")
    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])
    const empty = Buffer.alloc(0)

    assert.equal(detectKycDocumentMime(svg), null)
    assert.equal(detectKycDocumentMime(html), null)
    assert.equal(detectKycDocumentMime(text), null)
    assert.equal(detectKycDocumentMime(elf), null)
    assert.equal(detectKycDocumentMime(empty), null)
  })

  it("enforces strict UUIDv4 storage paths and blocks full URLs or path traversal", () => {
    const ownerId = randomUUID()
    const otherOwner = randomUUID()
    const docId = randomUUID()

    assert.equal(isValidKycStoragePath(`${ownerId}/rut-${docId}.pdf`, ownerId), true)
    assert.equal(isValidKycStoragePath(`${ownerId}/chamber-${docId}.png`, ownerId), true)
    assert.equal(isValidKycStoragePath(`${otherOwner}/rut-${docId}.pdf`, ownerId), false)
    assert.equal(isValidKycStoragePath(`https://evil.com/${ownerId}/rut-${docId}.pdf`), false)
    assert.equal(isValidKycStoragePath(`../${ownerId}/rut-${docId}.pdf`), false)
    assert.equal(isValidKycStoragePath(`${ownerId}/rut-${docId}.svg`, ownerId), false)
    assert.equal(isValidKycStoragePath(`${ownerId}/rut-12345.pdf`, ownerId), false)
  })
})

describe("Ley 1581 PII redaction — Sentry redactEvent & notification metadata sanitizer", () => {
  it("redacts nit, tax_id, taxid, rut, documentNumber, and document_number in Sentry events", () => {
    const event = {
      extra: {
        nit: "800197268-4",
        tax_id: "860005216-7",
        taxId: "899999068-1",
        taxid: "900123456-8",
        rut: "rut-raw-payload",
        documentNumber: "1020304050",
        document_number: "1020304050",
        safeField: "ok-visible",
      },
      contexts: {
        kyc: {
          NIT: "800197268-4",
          maskedNit: "NIT ••••••268-4",
        },
      },
    }

    const scrubbed = redactEvent(event, {})
    assert.equal(scrubbed.extra.nit, "[redacted]")
    assert.equal(scrubbed.extra.tax_id, "[redacted]")
    assert.equal(scrubbed.extra.taxId, "[redacted]")
    assert.equal(scrubbed.extra.taxid, "[redacted]")
    assert.equal(scrubbed.extra.rut, "[redacted]")
    assert.equal(scrubbed.extra.documentNumber, "[redacted]")
    assert.equal(scrubbed.extra.document_number, "[redacted]")
    assert.equal(scrubbed.extra.safeField, "ok-visible")
    assert.equal(scrubbed.contexts.kyc.NIT, "[redacted]")
    assert.equal(scrubbed.contexts.kyc.maskedNit, "NIT ••••••268-4")
  })

  it("strips nit, tax_id, taxid, rut, documentNumber, and document_number from notification metadata without breaking safe keys", () => {
    const clean = sanitizeNotificationMetadata({
      nit: "800197268-4",
      merchantNit: "860005216-7",
      tax_id: "899999068-1",
      taxid: "900123456-8",
      rut: "bucket/rut.pdf",
      documentNumber: "1020304050",
      document_number: "1020304050",
      unit_price: 25000,
      order_id: "ord_123",
    })

    assert.equal("nit" in clean, false)
    assert.equal("merchantNit" in clean, false)
    assert.equal("tax_id" in clean, false)
    assert.equal("taxid" in clean, false)
    assert.equal("rut" in clean, false)
    assert.equal("documentNumber" in clean, false)
    assert.equal("document_number" in clean, false)
    assert.equal(clean.unit_price, 25000)
    assert.equal(clean.order_id, "ord_123")
  })
})
