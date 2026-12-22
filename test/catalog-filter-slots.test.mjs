import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  parseCatalogFilterSlots,
  buildStoreCatalogUrl,
  buildMarketplaceCatalogUrl,
  applyCatalogFilterSlots,
  countActiveCatalogFilters,
} = jiti("../domain/value-objects/catalog-filter-slots.ts")

describe("Domain: CatalogFilterSlots (Dual Human Sidebar + AI Agent Contract)", () => {
  it("parses and round-trips URL searchParams for both store and marketplace routes", () => {
    const slots = parseCatalogFilterSlots({
      q: "  frijol  ",
      pasillo: "granos",
      inStock: "1",
      onSale: "true",
      minPrice: "2000",
      maxPrice: "20000",
      sort: "price_asc",
    })
    assert.deepEqual(slots, {
      q: "frijol",
      category: "granos",
      subcategory: undefined,
      section: undefined,
      store: undefined,
      inStock: true,
      onSale: true,
      minPriceCop: 2000,
      maxPriceCop: 20000,
      sort: "price_asc",
    })
    assert.equal(countActiveCatalogFilters(slots), 7)
    assert.equal(
      buildStoreCatalogUrl("variety-cromosoft", slots),
      "/store/variety-cromosoft?q=frijol&pasillo=granos&inStock=1&onSale=1&minPrice=2000&maxPrice=20000&sort=price_asc",
    )
    assert.equal(
      buildMarketplaceCatalogUrl({ category: "Granos", onSale: true }),
      "/?category=Granos&onSale=1",
    )
  })

  it("filters by stock, active discount, price bounds, and sorts deterministically", () => {
    const sample = [
      { id: "a", price_cents: 1_500_000, compare_at_price_cents: null, currency: "COP", stock: 10, active: true, created_at: "2026-12-01T00:00:00Z" },
      { id: "b", price_cents: 800_000, compare_at_price_cents: 1_000_000, currency: "COP", stock: 5, active: true, created_at: "2026-12-10T00:00:00Z" },
      { id: "c", price_cents: 400_000, compare_at_price_cents: 500_000, currency: "COP", stock: 0, active: true, created_at: "2026-12-12T00:00:00Z" },
    ]

    const inStockSale = applyCatalogFilterSlots(sample, {
      inStock: true,
      onSale: true,
      sort: "price_asc",
    })
    assert.deepEqual(inStockSale.map((x) => x.id), ["b"])

    const byPriceDesc = applyCatalogFilterSlots(sample, { sort: "price_desc" })
    assert.deepEqual(byPriceDesc.map((x) => x.id), ["a", "b", "c"])
  })
})
