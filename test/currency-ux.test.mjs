/**
 * LANARK Marketplace — Currency & Cart UX Verification Suite
 *
 * Covers:
 * - Default COP (es-CO, 0-fraction) formatting in lib/format.ts
 * - productUSDM "0.00" fallback & 100 bps protocolFeeSplit invariants in lib/pricing.ts
 * - Static SQL concurrency & uniqueness guards (reserve_stock, checkout_cart, products_owner_sku_uq)
 * - Static UI & Ley 1581 privacy guards on shopper-facing cart/quick-view/state-board surfaces
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseUnits } from "viem"
import createJiti from "jiti"

const ROOT = process.cwd()
const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": ROOT },
})

const { formatPrice, formatCop, shortAddress } = jiti("../lib/format.ts")
const {
  productUSDM,
  priceLabel,
  DEFAULT_PROTOCOL_FEE_BPS,
  protocolFeeSplit,
  COP_PER_USD,
} = jiti("../lib/pricing.ts")
const { formatCatalogPrice, formatLocalCatalogPrice, toLocalCopCents } = jiti(
  "../lib/catalog-price.ts",
)

function normalizeSpaces(str) {
  return str.replace(/\u00a0/g, " ").trim()
}

describe("lib/format.ts — COP default & es-CO 0-fraction formatting", () => {
  it("formatPrice defaults to COP with es-CO 0-fraction formatting", () => {
    assert.equal(normalizeSpaces(formatPrice(1_200_000)), "$ 12.000")
    assert.equal(normalizeSpaces(formatPrice(850_000_000)), "$ 8.500.000")
    assert.equal(normalizeSpaces(formatPrice(0)), "$ 0")
  })

  it("formatCop defaults to COP with es-CO 0-fraction formatting", () => {
    assert.equal(normalizeSpaces(formatCop(1_200_000)), "$ 12.000")
    assert.equal(normalizeSpaces(formatCop(850_000_000)), "$ 8.500.000")
  })

  it("retains explicit USD formatting and shortAddress export", () => {
    assert.equal(formatPrice(4999, "USD"), "$49.99")
    assert.equal(
      shortAddress("0x765DE816845861e75A25fCA122bb6898B8B1282a"),
      "0x765D…282a",
    )
    assert.equal(shortAddress(null), "")
  })

  it("formatCatalogPrice formats whole COP prices cleanly without decimals", () => {
    assert.equal(normalizeSpaces(formatCatalogPrice(1_200_000, "COP")), "$ 12.000")
    assert.equal(normalizeSpaces(formatCatalogPrice(850_000_000, "COP")), "$ 8.500.000")
  })

  it("removes stale cUSD references from lib/format.ts", () => {
    const src = readFileSync(resolve(ROOT, "lib/format.ts"), "utf8")
    assert.doesNotMatch(src, /cUSD/)
  })
})

describe("lib/pricing.ts — productUSDM fallback & 100 bps protocol fee invariant", () => {
  it("falls through to priceCents when price_USDM is '0.00', '0', '0.000', or non-positive", () => {
    const expectedFromCop = 12_000 / COP_PER_USD
    assert.equal(productUSDM(1_200_000, "COP", "0.00"), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", "0"), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", "0.000"), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", 0), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", "-5"), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", "NaN"), expectedFromCop)
    assert.equal(productUSDM(1_200_000, "COP", "Infinity"), expectedFromCop)
  })

  it("uses positive explicit price_USDM decimals including sub-cent values", () => {
    assert.equal(productUSDM(1_200_000, "COP", "0.001"), 0.001)
    assert.equal(productUSDM(1_200_000, "COP", "0.05"), 0.05)
    assert.equal(productUSDM(1_200_000, "COP", "2.75"), 2.75)
  })

  it("preserves DEFAULT_PROTOCOL_FEE_BPS = 100n (1.00%) and protocolFeeSplit math", () => {
    assert.equal(DEFAULT_PROTOCOL_FEE_BPS, 100n)

    const gross = parseUnits("100", 18)
    const split = protocolFeeSplit(gross)
    assert.equal(split.feeBps, 100n)
    assert.equal(split.grossWei, gross)
    assert.equal(split.feeWei, parseUnits("1", 18))
    assert.equal(split.sellerNetWei, parseUnits("99", 18))
    assert.equal(split.netWei, parseUnits("99", 18))
    assert.equal(split.feeWei + split.sellerNetWei, gross)
  })

  it("keeps priceLabel returning technical USDm equivalence for settlement receipts", () => {
    const label = priceLabel(1_200_000, "COP", "3.00")
    assert.match(label, /COP/)
    assert.match(label, /3\.00 USDm/)
  })
})

describe("SQL concurrency & schema invariants (static verification)", () => {
  const territorySql = readFileSync(
    resolve(ROOT, "sql/2026_12_03_colombia_territory_kyc_metrics.sql"),
    "utf8",
  )
  const syncProductsSql = readFileSync(
    resolve(ROOT, "sql/2026_11_15_sync_products_usdm_and_catalog.sql"),
    "utf8",
  )

  it("defines reserve_stock with FOR UPDATE row locking and p_qty <= 0 guard", () => {
    const match = territorySql.match(
      /CREATE OR REPLACE FUNCTION public\.reserve_stock[\s\S]*?\$\$;/,
    )
    assert.ok(match, "reserve_stock function must exist")
    const fnBody = match[0]
    assert.match(fnBody, /p_qty\s*<=\s*0/, "reserve_stock must guard p_qty <= 0")
    assert.match(fnBody, /FOR UPDATE/, "reserve_stock must lock row with FOR UPDATE")
  })

  it("defines checkout_cart with deterministic ORDER BY ci.product_id ASC and FOR UPDATE OF p", () => {
    const match = territorySql.match(
      /CREATE OR REPLACE FUNCTION public\.checkout_cart[\s\S]*?\$function\$;/,
    )
    assert.ok(match, "checkout_cart function must exist")
    const fnBody = match[0]
    assert.match(
      fnBody,
      /ORDER BY ci\.product_id ASC/,
      "checkout_cart must order locked products by ci.product_id ASC",
    )
    assert.match(
      fnBody,
      /FOR UPDATE OF p/,
      "checkout_cart must lock product rows with FOR UPDATE OF p",
    )
  })

  it("defines products_owner_sku_uq unique index in 2026_11_15_sync_products_usdm_and_catalog.sql", () => {
    assert.match(
      syncProductsSql,
      /CREATE UNIQUE INDEX IF NOT EXISTS products_owner_sku_uq/,
      "products_owner_sku_uq unique index must exist",
    )
  })
})

describe("Shopper-facing currency UX & Ley 1581 privacy guards (static verification)", () => {
  const cartViewSrc = readFileSync(
    resolve(ROOT, "components/cart/cart-view.tsx"),
    "utf8",
  )
  const quickViewSrc = readFileSync(
    resolve(ROOT, "components/product-quick-view.tsx"),
    "utf8",
  )
  const stateBoardSrc = readFileSync(
    resolve(ROOT, "components/state-board.tsx"),
    "utf8",
  )
  const cartPageSrc = readFileSync(
    resolve(ROOT, "app/cart/page.tsx"),
    "utf8",
  )

  it("formatLocalCatalogPrice converts USD listings to clean local COP", () => {
    assert.equal(toLocalCopCents(4999, "USD"), 19_996_000)
    assert.equal(normalizeSpaces(formatLocalCatalogPrice(4999, "USD")), "$ 199.960")
    assert.equal(
      normalizeSpaces(formatLocalCatalogPrice(4999, "USD", 210_000)),
      "$ 210.000",
    )
    assert.equal(
      normalizeSpaces(formatLocalCatalogPrice(850_000_000, "COP")),
      "$ 8.500.000",
    )
    assert.equal(formatLocalCatalogPrice(0, "COP"), "Precio no disponible")
  })

  it("components/product-quick-view.tsx renders clean local COP prices without cUSD or settle_token badges", () => {
    assert.match(quickViewSrc, /formatLocalCatalogPrice/)
    assert.doesNotMatch(quickViewSrc, /settle_token/)
    assert.doesNotMatch(quickViewSrc, /cUSD/)
  })

  it("components/cart/cart-view.tsx hides COPm/USDm/cUSD/settle_token badges and renders unified COP", () => {
    assert.match(cartViewSrc, /formatCatalogPrice/)
    assert.match(cartViewSrc, /toLocalCopCents/)
    assert.doesNotMatch(cartViewSrc, /cUSD/)
    assert.doesNotMatch(cartViewSrc, /settle_token/)
    assert.doesNotMatch(cartViewSrc, /OPERATIONAL_SYMBOL/)
    assert.doesNotMatch(cartViewSrc, /SETTLEMENT_SYMBOL/)
    assert.doesNotMatch(cartViewSrc, /\bCOPm\b/)
    assert.doesNotMatch(cartViewSrc, /\bUSDm\b/)
    assert.match(cartViewSrc, /formatPrice\(settlementCopCents,\s*"COP"\)/)
  })

  it("components/state-board.tsx defaults fallback currency to COP", () => {
    assert.match(stateBoardSrc, /p\.currency\s*\?\?\s*"COP"/)
    assert.doesNotMatch(stateBoardSrc, /p\.currency\s*\?\?\s*"USD"/)
  })

  it("app/cart/page.tsx uses explicit public store columns without select('*') or tax_id", () => {
    assert.doesNotMatch(
      cartPageSrc,
      /\.from\("stores"\)\s*\.select\("\*"\)/,
      "stores query must not use select('*')",
    )
    assert.doesNotMatch(cartPageSrc, /\btax_id\b/, "cart page must never reference tax_id")
    assert.match(
      cartPageSrc,
      /id, owner_id, name, slug, country, country_code, city, logo_url, kyc_status, active/,
    )
  })
})
