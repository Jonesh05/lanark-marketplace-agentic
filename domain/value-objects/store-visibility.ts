/**
 * Pure Domain Value Object: StoreVisibility
 *
 * Single source of truth for whether a merchant store is publicly visible
 * across "/", "/store/[slug]", territory coverage maps, checkout compliance,
 * and shopkeeper dashboard status.
 */

export const HOME_RAIL_PREVIEW_LIMIT = 10

export interface StoreVisibilityInput {
  active?: boolean | null
  slug?: string | null
  kyc_status?: string | null
  onboarding_stage?: string | null
}

/**
 * Mirrors public_catalog SQL visibility:
 * - Store must be active (or omitted when already filtered by `.eq("active", true)`).
 * - Legacy rows with null kyc_status remain visible.
 * - Explicitly `verified` stores are visible.
 * - Progressive Live Lite stores (`pending_review` + `onboarding_stage === "live"`)
 *   are visible and purchasable so onboarding and public storefront never contradict.
 */
export function isStorePubliclyActive(
  store: StoreVisibilityInput,
  options?: { requireSlug?: boolean },
): boolean {
  if (store.active === false) return false
  if (options?.requireSlug && !store.slug?.trim()) return false

  const kyc = store.kyc_status?.trim().toLowerCase() ?? ""
  if (!kyc || kyc === "verified") return true

  const stage = store.onboarding_stage?.trim().toLowerCase() ?? ""
  if (kyc === "pending_review" && stage === "live") return true

  return false
}

export interface StorePreviewPartitionResult<T> {
  readonly items: T[]
  readonly storeTotals: Record<string, number>
}

/**
 * Fair per-store preview cap for "/" so no single merchant monopolizes the root
 * storefront and no store dumps its entire catalog onto "/".
 * Clicking the store or "Ver todos" opens "/store/[slug]" with the full catalog.
 */
export function partitionHomeStorePreviews<
  T extends { store_slug?: string | null },
>(
  products: readonly T[],
  limitPerStore = HOME_RAIL_PREVIEW_LIMIT,
): StorePreviewPartitionResult<T> {
  const safeLimit = Math.max(1, Math.floor(limitPerStore))
  const storeTotals: Record<string, number> = {}
  const keptCounts = new Map<string, number>()
  const items: T[] = []

  for (const product of products) {
    const key = product.store_slug?.trim() || "__unlinked__"
    storeTotals[key] = (storeTotals[key] ?? 0) + 1
    const kept = keptCounts.get(key) ?? 0
    if (kept < safeLimit) {
      keptCounts.set(key, kept + 1)
      items.push(product)
    }
  }

  return { items, storeTotals }
}
