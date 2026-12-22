import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), { alias: { "@": process.cwd() } })
const {
  isStorePubliclyActive,
  partitionHomeStorePreviews,
  HOME_RAIL_PREVIEW_LIMIT,
} = jiti("../domain/value-objects/store-visibility.ts")

describe("Domain: StoreVisibility & Fair Multi-Store Home Partition", () => {
  it("allows verified, legacy null kyc_status, and Live Lite (pending_review + live) stores", () => {
    assert.equal(isStorePubliclyActive({ active: true, slug: "tech-bros", kyc_status: "verified" }, { requireSlug: true }), true)
    assert.equal(isStorePubliclyActive({ active: true, slug: "sams-club", kyc_status: null }, { requireSlug: true }), true)
    assert.equal(
      isStorePubliclyActive(
        { active: true, slug: "variety-cromosoft", kyc_status: "pending_review", onboarding_stage: "live" },
        { requireSlug: true },
      ),
      true,
    )
  })

  it("excludes inactive, staging, under_review, rejected, or slugless stores when slug required", () => {
    assert.equal(isStorePubliclyActive({ active: false, slug: "tech-bros", kyc_status: "verified" }), false)
    assert.equal(isStorePubliclyActive({ active: true, slug: "draft", kyc_status: "pending_review", onboarding_stage: "staging" }), false)
    assert.equal(isStorePubliclyActive({ active: true, slug: "review", kyc_status: "under_review", onboarding_stage: "live" }), false)
    assert.equal(isStorePubliclyActive({ active: true, slug: "bad", kyc_status: "rejected" }), false)
    assert.equal(isStorePubliclyActive({ active: true, slug: "", kyc_status: "verified" }, { requireSlug: true }), false)
  })

  it("caps each store to HOME_RAIL_PREVIEW_LIMIT on '/' without letting one store starve others", () => {
    const products = [
      ...Array.from({ length: 60 }, (_, i) => ({ id: `a-${i}`, store_slug: "variety" })),
      ...Array.from({ length: 15 }, (_, i) => ({ id: `b-${i}`, store_slug: "tech-bros" })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `c-${i}`, store_slug: "sams-club" })),
    ]

    const result = partitionHomeStorePreviews(products, HOME_RAIL_PREVIEW_LIMIT)
    assert.equal(result.storeTotals["variety"], 60)
    assert.equal(result.storeTotals["tech-bros"], 15)
    assert.equal(result.storeTotals["sams-club"], 5)

    const varietyShown = result.items.filter((p) => p.store_slug === "variety").length
    const techShown = result.items.filter((p) => p.store_slug === "tech-bros").length
    const samsShown = result.items.filter((p) => p.store_slug === "sams-club").length

    assert.equal(varietyShown, 10)
    assert.equal(techShown, 10)
    assert.equal(samsShown, 5)
    assert.equal(result.items.length, 25)
  })
})
