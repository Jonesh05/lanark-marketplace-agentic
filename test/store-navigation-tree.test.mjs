import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const { buildStoreNavigationTree } = jiti("../domain/value-objects/store-navigation-tree.ts")

describe("Domain: StoreNavigationTree (Dynamic Photo Thumbs, Sections & Subcategories)", () => {
  it("builds Offers, Season, and Category -> Subcategory hierarchy strictly from real inventory", () => {
    const products = [
      { id: "1", title: "Fríjol Diana 500g", category: "Granos", image_url: "https://cdn.example.com/frijol.webp", price_cents: 800_000, compare_at_price_cents: 1_000_000, stock: 10, active: true, created_at: "2026-12-18T00:00:00Z" },
      { id: "2", title: "Lenteja Diana 500g", category: "Granos", image_url: "https://cdn.example.com/lenteja.webp", price_cents: 260_000, compare_at_price_cents: null, stock: 10, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "3", title: "Arveja San Jorge 170g", category: "Enlatados", image_url: "https://cdn.example.com/arveja.webp", price_cents: 500_000, compare_at_price_cents: null, stock: 10, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "4", title: "Atún Van Camps", category: "Enlatados", image_url: "https://cdn.example.com/atun.webp", price_cents: 700_000, compare_at_price_cents: null, stock: 8, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "5", title: "Vino Sansón 750ml", category: "Licores", season_tag: "Navidad", image_url: "https://cdn.example.com/vino.webp", price_cents: 3_490_000, compare_at_price_cents: null, stock: 5, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "6", title: "Whisky Buchanan's", category: "Licores", season_tag: "Navidad", image_url: "https://cdn.example.com/whisky.webp", price_cents: 5_690_000, compare_at_price_cents: null, stock: 5, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "7", title: "Arroz Diana 1kg", category: "Granos", image_url: "https://cdn.example.com/arroz.webp", price_cents: 450_000, compare_at_price_cents: null, stock: 10, active: true, created_at: "2026-10-01T00:00:00Z" },
      { id: "8", title: "Aceite Gourmet 1L", category: "Despensa", image_url: "https://cdn.example.com/aceite.webp", price_cents: 1_500_000, compare_at_price_cents: null, stock: 10, active: true, created_at: "2026-10-01T00:00:00Z" },
    ]

    const tree = buildStoreNavigationTree(products, { now: new Date("2026-12-20T00:00:00Z") })

    // Offers + Navidad season sections derived from real items
    assert.deepEqual(tree.sections.map((s) => s.key), ["offers", "season"])
    assert.equal(tree.sections[0].thumbnailUrl, "https://cdn.example.com/frijol.webp")
    assert.equal(tree.sections[1].label, "Navidad")
    assert.equal(tree.sections[1].thumbnailUrl, "https://cdn.example.com/vino.webp")

    // Consolidated Despensa aisle preserves real subcategories (Granos + Enlatados) with real thumbs
    const despensa = tree.categories.find((c) => c.label.toLowerCase().includes("despensa"))
    assert.ok(despensa)
    assert.ok(despensa.thumbnailUrl)
    const subLabels = despensa.subcategories.map((s) => s.label)
    assert.ok(subLabels.includes("Granos"))
    assert.ok(subLabels.includes("Enlatados"))

    // Licores aisle preserves merchant's own label "Licores" (single raw category)
    const licores = tree.categories.find((c) => c.label === "Licores")
    assert.ok(licores)
    assert.equal(licores.thumbnailUrl, "https://cdn.example.com/vino.webp")
    assert.equal(tree.shouldUseExplorationShelves, true)
  })

  it("never invents Offers or Season sections when inventory has no discounts or tags", () => {
    const plain = [
      { id: "1", title: "Mouse USB", category: "Periféricos", image_url: null, price_cents: 450_000, stock: 4, active: true },
      { id: "2", title: "Teclado Mecánico", category: "Periféricos", image_url: null, price_cents: 1_500_000, stock: 2, active: true },
    ]
    const tree = buildStoreNavigationTree(plain)
    assert.equal(tree.sections.length, 0)
    assert.equal(tree.categories.length, 1)
    assert.equal(tree.categories[0].thumbnailUrl, null)
    assert.equal(tree.shouldUseExplorationShelves, false)
  })
})
