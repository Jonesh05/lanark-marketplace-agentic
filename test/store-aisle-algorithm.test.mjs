import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const { resolveCanonicalMarketplaceCategory } = jiti(
  "../domain/value-objects/marketplace-taxonomy.ts",
)
const { consolidateStoreAisles, clusterProductVariants } = jiti(
  "../domain/value-objects/store-aisle-algorithm.ts",
)

function makeProduct(index, overrides = {}) {
  return {
    id: `prod-${index}`,
    title: `Producto ${index}`,
    category: "Despensa",
    variant: null,
    sku: `SKU-${index}`,
    price_cents: 1000000,
    price_cop: 10000,
    ...overrides,
  }
}

describe("1. Expanded Grocery / Mercado Canonical Verticals", () => {
  it("folds Colombian grocery and supermarket subcategories into canonical 'despensa' ('Despensa y abarrotes')", () => {
    const grocerySubcategories = [
      "Aceites",
      "Aceites y grasas",
      "Grasas",
      "Granos",
      "Granos y cereales",
      "Cereales",
      "Enlatados",
      "Conservas",
      "Lácteos",
      "Lácteos y huevos",
      "Huevos",
      "Carnes",
      "Carnes y embutidos",
      "Pollo",
      "Pescados",
      "Frutas",
      "Verduras",
      "Frutas y verduras",
      "Fruver",
      "Condimentos",
      "Especias",
      "Salsas",
      "Harinas",
      "Pastas",
      "Arroz",
      "Azúcar",
      "Congelados",
      "Charcutería",
      "Canasta familiar",
    ]

    for (const raw of grocerySubcategories) {
      const resolved = resolveCanonicalMarketplaceCategory(raw)
      assert.ok(resolved, `Expected resolution for "${raw}"`)
      assert.equal(
        resolved.key,
        "despensa",
        `"${raw}" should fold into canonical key "despensa", got "${resolved.key}"`,
      )
      assert.equal(resolved.label, "Despensa y abarrotes")
      assert.equal(resolved.source, "canonical")
    }
  })

  it("consolidates mixed oil, grains, dairy, and produce SKUs into a single Despensa aisle", () => {
    const products = [
      makeProduct(1, { title: "Aceite Gourmet 1L", category: "Aceites y grasas" }),
      makeProduct(2, { title: "Arroz Diana 1kg", category: "Granos y cereales" }),
      makeProduct(3, { title: "Huevos AA x30", category: "Lácteos y huevos" }),
      makeProduct(4, { title: "Tomate Chonto 500g", category: "Frutas y verduras" }),
      makeProduct(5, { title: "Café Sello Rojo 500g", category: "Bebidas" }),
      makeProduct(6, { title: "Agua Cristal 600ml", category: "Bebidas" }),
    ]

    const aisles = consolidateStoreAisles(products)
    assert.equal(aisles.length, 2)
    assert.equal(aisles[0].key, "despensa")
    assert.equal(aisles[0].label, "Despensa y abarrotes")
    assert.equal(aisles[0].count, 4)
    assert.equal(aisles[1].key, "bebidas")
    assert.equal(aisles[1].count, 2)
  })
})

describe("2. Anti-Orphan Folding & Adaptive Aisle Caps", () => {
  it("never renders a 1-product orphan shelf when a lone trailing category exists", () => {
    const products = [
      makeProduct(1, { category: "Aceites y grasas" }),
      makeProduct(2, { category: "Arroz" }),
      makeProduct(3, { category: "Lácteos" }),
      makeProduct(4, { category: "Bebidas" }),
      makeProduct(5, { category: "Café" }),
      // Lone 1-product category across the entire store:
      makeProduct(6, { category: "Artesanías Únicas" }),
    ]

    const aisles = consolidateStoreAisles(products)
    assert.equal(aisles.length, 2)
    for (const aisle of aisles) {
      assert.ok(
        aisle.count >= 2,
        `Aisle "${aisle.label}" has orphan count ${aisle.count}`,
      )
    }
    // The lone orphan is absorbed into the largest canonical aisle ("Despensa y abarrotes")
    assert.equal(aisles[0].key, "despensa")
    assert.equal(aisles[0].count, 4)
    assert.equal(aisles[1].key, "bebidas")
    assert.equal(aisles[1].count, 2)
  })

  it("folds 2+ orphan categories into a single 'Más productos' aisle placed last", () => {
    const products = [
      makeProduct(1, { category: "Tecnología" }),
      makeProduct(2, { category: "Celulares" }),
      makeProduct(3, { category: "Laptops" }),
      makeProduct(4, { category: "Mascotas" }),
      makeProduct(5, { category: "Juguetería" }),
    ]

    const aisles = consolidateStoreAisles(products)
    assert.equal(aisles.length, 2)
    assert.equal(aisles[0].key, "tecnologia")
    assert.equal(aisles[0].count, 3)
    assert.equal(aisles[0].isOverflowBucket, false)
    assert.equal(aisles[1].key, "otros")
    assert.equal(aisles[1].label, "Más productos")
    assert.equal(aisles[1].count, 2)
    assert.equal(aisles[1].isOverflowBucket, true)
  })

  it("collapses into a single unified 'Catálogo' aisle when every category has only 1 item", () => {
    const products = [
      makeProduct(1, { category: "Tecnología" }),
      makeProduct(2, { category: "Moda" }),
      makeProduct(3, { category: "Mascotas" }),
      makeProduct(4, { category: "Deportes" }),
    ]

    const aisles = consolidateStoreAisles(products)
    assert.equal(aisles.length, 1)
    assert.equal(aisles[0].key, "catalogo")
    assert.equal(aisles[0].label, "Catálogo")
    assert.equal(aisles[0].count, 4)
  })

  it("enforces adaptive aisle caps for N<=8 (max 3), N<=24 (max 5), N<=60 (max 6), and N>60 (max 8)", () => {
    const buildCatalog = (categoryCount, itemsPerCategory) => {
      const list = []
      let idx = 1
      for (let c = 0; c < categoryCount; c += 1) {
        const catName = `Pasillo Especial ${String(c + 1).padStart(2, "0")}`
        for (let k = 0; k < itemsPerCategory; k += 1) {
          list.push(makeProduct(idx++, { category: catName }))
        }
      }
      return list
    }

    // N = 8 (4 categories x 2 items) -> max 3 aisles
    const small = consolidateStoreAisles(buildCatalog(4, 2))
    assert.ok(small.length <= 3, `Expected <= 3 aisles for N=8, got ${small.length}`)
    assert.equal(small[small.length - 1].key, "otros")

    // N = 24 (8 categories x 3 items) -> max 5 aisles
    const medium = consolidateStoreAisles(buildCatalog(8, 3))
    assert.ok(medium.length <= 5, `Expected <= 5 aisles for N=24, got ${medium.length}`)
    assert.equal(medium[medium.length - 1].key, "otros")

    // N = 60 (10 categories x 6 items) -> max 6 aisles
    const large = consolidateStoreAisles(buildCatalog(10, 6))
    assert.ok(large.length <= 6, `Expected <= 6 aisles for N=60, got ${large.length}`)
    assert.equal(large[large.length - 1].key, "otros")

    // N = 72 (12 categories x 6 items) -> max 8 aisles
    const xl = consolidateStoreAisles(buildCatalog(12, 6))
    assert.ok(xl.length <= 8, `Expected <= 8 aisles for N=72, got ${xl.length}`)
    assert.equal(xl[xl.length - 1].key, "otros")

    // Verify zero products lost across all caps
    for (const [expectedTotal, result] of [
      [8, small],
      [24, medium],
      [60, large],
      [72, xl],
    ]) {
      const sum = result.reduce((acc, a) => acc + a.count, 0)
      assert.equal(sum, expectedTotal)
    }
  })
})

describe("3. Product Variant Clustering", () => {
  it("clusters sibling SKUs sharing a normalized Spanish base title while keeping every real SKU", () => {
    const products = [
      makeProduct(1, {
        title: "Café Molido Huila",
        variant: "250 g",
        sku: "CAF-250",
        price_cop: 14000,
      }),
      makeProduct(2, {
        title: "cafe molido huila",
        variant: "500 g",
        sku: "CAF-500",
        price_cop: 26000,
      }),
      makeProduct(3, {
        title: "Aceite de Oliva Extra Virgen",
        variant: "500 ml",
        sku: "ACE-500",
        price_cop: 32000,
      }),
    ]

    const clusters = clusterProductVariants(products)
    assert.equal(clusters.length, 2)

    const coffee = clusters[0]
    assert.equal(coffee.clusterKey, "cafe molido huila")
    assert.equal(coffee.primary.id, "prod-1")
    assert.equal(coffee.variants.length, 2)
    assert.deepEqual(
      coffee.variants.map((v) => v.label),
      ["250 g", "500 g"],
    )
    assert.deepEqual(
      coffee.variants.map((v) => v.product.sku),
      ["CAF-250", "CAF-500"],
    )

    const oil = clusters[1]
    assert.equal(oil.variants.length, 1)
    assert.equal(oil.variants[0].label, "500 ml")
    assert.equal(oil.primary.id, "prod-3")
  })
})
