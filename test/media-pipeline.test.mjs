import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  isBlockedIpAddress,
  validateRemoteImageUrl,
  detectSafeImageMagicBytes,
} = jiti("../infrastructure/media/safe-remote-image.ts")
const { parseCatalogSheet, isLowResThumbnailUrl, planCatalogImport, buildCatalogUpsertRecords } =
  jiti("../lib/catalog-import/index.ts")

describe("Zero-Trust media pipeline SSRF & magic-byte guards", () => {
  it("blocks private, loopback, link-local, CGNAT, and IPv4-mapped IPv6 addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.10",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
    ]) {
      assert.equal(isBlockedIpAddress(ip), true, `expected ${ip} to be blocked`)
    }
    assert.equal(isBlockedIpAddress("8.8.8.8"), false)
    assert.equal(isBlockedIpAddress("1.1.1.1"), false)
  })

  it("enforces https port 443 without credentials or internal hosts", () => {
    assert.equal(validateRemoteImageUrl("http://cdn.example.com/a.jpg").ok, false)
    assert.equal(validateRemoteImageUrl("https://user:pass@cdn.example.com/a.jpg").ok, false)
    assert.equal(validateRemoteImageUrl("https://cdn.example.com:8443/a.jpg").ok, false)
    assert.equal(validateRemoteImageUrl("https://169.254.169.254/latest/meta-data").ok, false)
    assert.equal(validateRemoteImageUrl("https://localhost/a.png").ok, false)
    assert.equal(validateRemoteImageUrl("https://images.openfoodfacts.org/images/products/1.jpg").ok, true)
  })

  it("accepts real PNG (8-byte), JPEG, and WebP magic bytes and rejects SVG/HTML", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1])
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>")

    assert.equal(detectSafeImageMagicBytes(png), "png")
    assert.equal(detectSafeImageMagicBytes(jpeg), "jpeg")
    assert.equal(detectSafeImageMagicBytes(webp), "webp")
    assert.equal(detectSafeImageMagicBytes(svg), null)
  })

  it("recognizes Enlace de la fotografia, warns on Google encrypted-tbn thumbnails, and computes Excel discounts", () => {
    const sheet = [
      ["Nombre", "SKU", "Precio normal", "Descuento", "Stock", "Estado", "Categoría", "Enlace de la fotografia"],
      [
        "Cerveza Poker 330ml",
        "POKER-330",
        3000,
        10,
        24,
        "publicado",
        "Cervezas",
        "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTest123",
      ],
    ]
    const parsed = parseCatalogSheet(sheet)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.ignoredColumns.length, 0)
    assert.equal(parsed.rows[0].errors.length, 0)
    assert.equal(isLowResThumbnailUrl(parsed.rows[0].data.imageUrl), true)
    assert.ok(parsed.rows[0].warnings.some((w) => /baja resolución/i.test(w)))

    const plan = planCatalogImport([parsed.rows[0].data], new Map())
    const [record] = buildCatalogUpsertRecords(plan, { shopkeeperId: "s1", storeId: "st1" })
    assert.equal(record.compare_at_price_cents, 300_000)
    assert.equal(record.price_cents, 270_000)
    assert.equal(record.discount_percentage, 10)
    assert.equal(record.image_url, "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTest123")
  })
})
