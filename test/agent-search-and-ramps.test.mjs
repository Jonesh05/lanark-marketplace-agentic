import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const { buildTools } = jiti("../lib/agent/tools.ts")
const {
  resolveStoreBrandTheme,
  buildStoreFacts,
  isBrandPresetUri,
} = jiti("../domain/value-objects/store-brand.ts")
const {
  assertNonBancolombiaProvider,
  COLOMBIAN_PSE_BANKS,
  ForbiddenBankProviderError,
} = jiti("../domain/ports/pse-ramp.port.ts")
const { ColombiaPseRampAdapter } = jiti(
  "../infrastructure/adapters/pse-ramp/index.ts",
)
const {
  ColombianHumanVerificationAdapter,
  hashKycDocument,
  maskKycDocument,
  validateColombianKycInput,
} = jiti("../infrastructure/adapters/human-verification/index.ts")
const { CeloX402Adapter } = jiti(
  "../infrastructure/adapters/x402/celo-x402.adapter.ts",
)

function makeCatalogSupabaseStub(rows, { hasSearchText = true } = {}) {
  const NORMALIZED_COLS = new Set(["search_text", "category_normalized", "brand_normalized"])
  const sqlNormalize = (val) =>
    String(val ?? "")
      .replace(/[\u0000-\u001F\u007F]+/g, " ")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()

  const pgIlikeMatch = (value, pattern) => {
    const escaped = String(pattern)
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*")
      .replace(/_/g, ".")
    return new RegExp(`^${escaped}$`, "s").test(String(value ?? "").toLowerCase())
  }

  const enrichedRows = rows.map((r) =>
    hasSearchText
      ? {
          ...r,
          search_text:
            r.search_text ??
            sqlNormalize([r.title, r.description, r.category, r.brand, r.sku, r.store_name].filter(Boolean).join(" ")),
          category_normalized: r.category_normalized ?? (r.category ? sqlNormalize(r.category) : null),
          brand_normalized: r.brand_normalized ?? (r.brand ? sqlNormalize(r.brand) : null),
        }
      : { ...r },
  )

  function makeQuery() {
    const filters = []
    const orders = []
    let limitCount = null
    let missingCol = null

    const checkCol = (col) => {
      if (!hasSearchText && NORMALIZED_COLS.has(col) && !missingCol) missingCol = col
    }

    const builder = {
      select() {
        return builder
      },
      eq(col, val) {
        checkCol(col)
        filters.push((r) => String(r[col] ?? "") === String(val ?? ""))
        return builder
      },
      gt(col, val) {
        filters.push((r) => Number(r[col] ?? 0) > Number(val))
        return builder
      },
      lte(col, val) {
        filters.push((r) => Number(r[col] ?? 0) <= Number(val))
        return builder
      },
      ilike(col, pat) {
        checkCol(col)
        filters.push((r) => pgIlikeMatch(r[col], pat))
        return builder
      },
      or(expr) {
        const clauses = String(expr)
          .split(",")
          .map((c) => {
            const m = c.trim().match(/^([^.]+)\.(ilike|eq)\.(.+)$/i)
            if (!m) return null
            checkCol(m[1])
            return { col: m[1], op: m[2].toLowerCase(), val: m[3] }
          })
          .filter(Boolean)
        if (clauses.length > 0) {
          filters.push((r) =>
            clauses.some((cl) =>
              cl.op === "eq" ? String(r[cl.col] ?? "") === cl.val : pgIlikeMatch(r[cl.col], cl.val),
            ),
          )
        }
        return builder
      },
      order(col, opts = {}) {
        orders.push({ col, ascending: opts.ascending !== false, nullsFirst: Boolean(opts.nullsFirst) })
        return builder
      },
      limit(n) {
        limitCount = n
        return builder
      },
      then(resolve, reject) {
        try {
          if (missingCol) {
            resolve({ data: null, count: null, error: { code: "42703", message: `column public_catalog.${missingCol} does not exist` } })
            return
          }
          let items = enrichedRows.filter((r) => filters.every((fn) => fn(r)))
          const preLimitCount = items.length
          if (orders.length > 0) {
            items = [...items].sort((a, b) => {
              for (const o of orders) {
                const av = a[o.col]
                const bv = b[o.col]
                const aNull = av === null || av === undefined
                const bNull = bv === null || bv === undefined
                if (aNull && bNull) continue
                if (aNull) return o.nullsFirst ? -1 : 1
                if (bNull) return o.nullsFirst ? 1 : -1
                const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv))
                if (cmp !== 0) return o.ascending ? cmp : -cmp
              }
              return 0
            })
          }
          if (typeof limitCount === "number") items = items.slice(0, limitCount)
          resolve({ data: items, count: preLimitCount, error: null })
        } catch (err) {
          if (reject) reject(err)
          else throw err
        }
      },
    }
    return builder
  }

  return {
    from(table) {
      if (table === "public_catalog") return makeQuery()
      return {
        insert: async () => ({ error: null }),
        select: () => makeQuery(),
      }
    },
  }
}

describe("Agent searchProducts anti-vague and zero-substitution guards", () => {
  const sampleCatalog = [
    {
      id: "prod-macbook",
      title: "MacBook Pro M5 de 14",
      description: "Computador portátil profesional Apple M5",
      category: "Tecnología",
      brand: "Apple",
      store_name: "Tech Bros",
      price_cents: 850000000,
      currency: "COP",
      stock: 4,
      rating: 4.9,
      metadata: {},
    },
    {
      id: "prod-agua",
      title: "Botella de Agua Pura 600ml",
      description: "Bebida hidratante sin gas",
      category: "Bebidas",
      brand: "Manantial",
      store_name: "Mercado Local",
      price_cents: 350000,
      currency: "COP",
      stock: 25,
      rating: 4.5,
      metadata: {},
    },
  ]

  it("rejects vague queries like 'cualquier cosa' without dumping or selecting products", async () => {
    const tools = buildTools({
      supabase: makeCatalogSupabaseStub(sampleCatalog),
      userId: null,
      role: "client",
      threadId: "thread-test-vague",
      isGuest: true,
    })

    const res = await tools.searchProducts.execute({
      query: "cualquier cosa",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })

    assert.equal(res.ok, true)
    assert.equal(res.vagueQuery, true)
    assert.deepEqual(res.items, [])
  })

  it("never substitutes unrelated MacBook Pro when 'una botella de agua' is absent", async () => {
    const electronicsOnly = [sampleCatalog[0]]
    const tools = buildTools({
      supabase: makeCatalogSupabaseStub(electronicsOnly),
      userId: null,
      role: "client",
      threadId: "thread-test-nomatch",
      isGuest: true,
    })

    const res = await tools.searchProducts.execute({
      query: "una botella de agua",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })

    assert.equal(res.ok, true)
    assert.equal(res.noMatch, true)
    assert.deepEqual(res.items, [])
  })

  it("returns matching bottle ranked #1 and excludes unrelated electronics", async () => {
    const tools = buildTools({
      supabase: makeCatalogSupabaseStub(sampleCatalog),
      userId: null,
      role: "client",
      threadId: "thread-test-match",
      isGuest: true,
    })

    const res = await tools.searchProducts.execute({
      query: "una botella de agua",
      maxPrice: null,
      category: null,
      brand: null,
      limit: 8,
    })

    assert.equal(res.ok, true)
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].id, "prod-agua")
  })
})

describe("PSP gateway policy + Colombia PSE ramp", () => {
  it("forbids Wompi and direct Bancolombia/Nequi PSP providers while allowing Bancolombia (1007), Nequi (1507), and Daviplata (1551) as ACH PSE buyer banks", async () => {
    for (const bad of [
      { provider: "wompi" },
      { provider: "bancolombia" },
      { provider: "nequi" },
      { provider: "bancolombia_qr" },
      { provider: "grupo_bancolombia" },
      { bankName: "Wompi PSE" },
    ]) {
      assert.throws(() => assertNonBancolombiaProvider(bad), ForbiddenBankProviderError)
    }

    // Official ACH PSE buyer banks via ePayco / Davivienda are allowed
    for (const okBank of [
      { provider: "epayco_davivienda", bankCode: "1007", bankName: "Bancolombia" },
      { provider: "epayco_davivienda", bankCode: "1507", bankName: "Nequi" },
      { provider: "epayco_davivienda", bankCode: "1551", bankName: "Daviplata" },
    ]) {
      assert.doesNotThrow(() => assertNonBancolombiaProvider(okBank))
    }

    assert.equal(
      COLOMBIAN_PSE_BANKS.some((b) => b.code === "1007" && b.name === "Bancolombia"),
      true,
    )
    assert.equal(
      COLOMBIAN_PSE_BANKS.some((b) => b.code === "1507" && b.name === "Nequi"),
      true,
    )
    assert.equal(
      COLOMBIAN_PSE_BANKS.some((b) => b.code === "1551" && b.name === "Daviplata"),
      true,
    )
    assert.equal(
      COLOMBIAN_PSE_BANKS.some((b) => /wompi/i.test(`${b.name} ${b.code}`)),
      false,
    )

    const adapter = new ColombiaPseRampAdapter()
    const denied = await adapter.initiatePseOnRamp({
      orderId: "00000000-0000-4000-8000-000000000001",
      userId: "user-1",
      provider: "wompi",
      bankCode: "1007",
      bankName: "Bancolombia",
      copAmount: 50000,
      usdmAmount: 12.5,
      payerEmail: "buyer@example.com",
      payerDocumentType: "CC",
      payerDocumentNumber: "1020304050",
      returnUrl: "https://lanark.app/dashboard",
    })
    assert.equal(denied.ok, false)
    assert.equal(denied.error, "bancolombia_provider_forbidden")
  })

  it("reports missing Koywe credentials honestly without fake approvals, and supports MiniPay Add Cash", async () => {
    const adapter = new ColombiaPseRampAdapter()
    const koywePrevId = process.env.KOYWE_CLIENT_ID
    const koywePrevSecret = process.env.KOYWE_SECRET
    delete process.env.KOYWE_CLIENT_ID
    delete process.env.KOYWE_SECRET

    try {
      const koyweRes = await adapter.initiatePseOnRamp({
        orderId: "00000000-0000-4000-8000-000000000002",
        userId: "user-2",
        provider: "koywe",
        bankCode: "1001",
        bankName: "Banco de Bogotá",
        copAmount: 80000,
        usdmAmount: 20,
        payerEmail: "buyer@example.com",
        payerDocumentType: "CC",
        payerDocumentNumber: "1020304050",
        returnUrl: "https://lanark.app/dashboard",
      })
      assert.equal(koyweRes.ok, false)
      assert.equal(koyweRes.error, "provider_credentials_required")
      assert.ok(koyweRes.missingEnvVars.includes("KOYWE_CLIENT_ID"))
      assert.match(koyweRes.fallbackAddCashUrl, /link\.minipay\.xyz\/add_cash/)

      const minipayRes = await adapter.initiatePseOnRamp({
        orderId: "00000000-0000-4000-8000-000000000002",
        userId: "user-2",
        provider: "eldorado_minipay",
        bankCode: "1051",
        bankName: "Banco Davivienda",
        copAmount: 80000,
        usdmAmount: 20,
        payerEmail: "buyer@example.com",
        payerDocumentType: "CC",
        payerDocumentNumber: "1020304050",
        returnUrl: "https://lanark.app/dashboard",
      })
      assert.equal(minipayRes.ok, true)
      assert.match(minipayRes.checkoutUrl, /link\.minipay\.xyz\/add_cash/)
    } finally {
      if (koywePrevId !== undefined) process.env.KOYWE_CLIENT_ID = koywePrevId
      if (koywePrevSecret !== undefined) process.env.KOYWE_SECRET = koywePrevSecret
    }
  })
})

describe("Storefront Brand Logo & Human KYC / x402 MiniPay helpers", () => {
  it("resolves deterministic tech emblem for Tech Bros and grounded store facts", () => {
    const theme = resolveStoreBrandTheme({ name: "TECH BROS", category: "Hardware" })
    assert.equal(theme.preset, "tech")
    assert.equal(theme.monogram, "TB")
    assert.equal(isBrandPresetUri("lanark-brand://tech"), true)
    assert.equal(isBrandPresetUri("https://cdn.example.com/logo.png"), false)

    const facts = buildStoreFacts({
      city: "Bogotá",
      countryLabel: "Colombia",
      rubric: "Tecnología",
      productCount: 6,
      aisleCount: 2,
      prepTimeMinutes: 15,
    })
    assert.ok(facts.includes("Bogotá, Colombia"))
    assert.ok(facts.includes("6 productos · 2 pasillos"))
    assert.ok(facts.includes("Alistamiento ~15 min"))
  })

  it("verifies signed human anti-bot challenge and validates/hashes Colombian KYC cleanly", () => {
    const hv = new ColombianHumanVerificationAdapter("unit-test-hmac-secret")
    const ch = hv.issueChallenge()
    assert.equal(
      hv.verifyChallengeResponse({
        ...ch,
        answer: String(ch.a + ch.b),
      }),
      true,
    )
    assert.equal(
      hv.verifyChallengeResponse({
        ...ch,
        answer: String(ch.a + ch.b + 1),
      }),
      false,
    )

    const validKyc = validateColombianKycInput({
      documentType: "CC",
      documentNumber: "1020304050",
      fullName: "Camila Andrea Gómez",
      phone: "3101234567",
      acceptDataPolicy: true,
    })
    assert.equal(validKyc.ok, true)
    if (validKyc.ok) {
      assert.equal(validKyc.data.phone, "+573101234567")
      assert.equal(maskKycDocument("CC", validKyc.data.documentNumber), "CC ••••4050")
      const digest = hashKycDocument("user-123", "CC", validKyc.data.documentNumber, "unit-test-hmac-secret")
      assert.equal(digest.length, 64)
      assert.equal(digest.includes("1020304050"), false)
    }

    const badKyc = validateColombianKycInput({
      documentType: "CC",
      documentNumber: "123",
      fullName: "Ana",
      phone: "12345",
      acceptDataPolicy: false,
    })
    assert.equal(badKyc.ok, false)
  })

  it("emits Celo x402 challenge carrying CIP-64 feeCurrency and MiniPay Add Cash", () => {
    const adapter = new CeloX402Adapter()
    const spec = adapter.generateChallenge(
      "00000000-0000-4000-8000-000000000099",
      BigInt("10000000000000000000"),
      "0x1111111111111111111111111111111111111111",
    )
    assert.equal(spec.x402Version, "1.0")
    assert.equal(spec.accepts[0].chainId, 42220)
    assert.equal(
      spec.accepts[0].feeCurrency?.toLowerCase(),
      "0x765de816845861e75a25fca122bb6898b8b1282a",
    )
    assert.match(spec.accepts[0].minipayAddCashUrl ?? "", /link\.minipay\.xyz\/add_cash/)
  })
})
