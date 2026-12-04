import type { RequestRegion, RegionLocationResolver } from "@/lib/geo"
import { normalizePlaceName } from "@/lib/location/normalize"
import type { Product } from "@/lib/types"

export type DiscoveryFilter = { q?: string; category?: string; store?: string }
export type DiscoveryPlace = { country?: string | null; city?: string | null; municipalityCode?: string | null }
export type DiscoveryProduct = Product & { discoveryMunicipalityCode?: string | null }

/** Resolve published store text only when unambiguous; never use centroids. */
export function discoveryMunicipality(place: DiscoveryPlace, resolver: Pick<RegionLocationResolver, "country" | "matchMunicipality">): string | null {
  if (place.country?.toUpperCase() !== resolver.country) return null
  const match = resolver.matchMunicipality(place.city)
  return match.status === "matched" ? match.municipality.code : null
}

/** Text similarity is a browsing hint, not a municipality or delivery boundary. */
export function isInBrowseCity(place: DiscoveryPlace, region: RequestRegion): boolean {
  return (
    !region.isDefaultFallback &&
    Boolean(normalizePlaceName(region.city)) &&
    (place.country ?? "").toUpperCase() === region.country.toUpperCase() &&
    (region.municipalityCode
      ? place.municipalityCode === region.municipalityCode
      : normalizePlaceName(place.city) === normalizePlaceName(region.city))
  )
}

/** Keep every result; stable sorting preserves catalog order inside each tier. */
export function rankDiscovery<T>(
  items: readonly T[],
  region: RequestRegion,
  placeOf: (item: T) => DiscoveryPlace,
): T[] {
  const score = (item: T) => {
    const place = placeOf(item)
    if (isInBrowseCity(place, region)) return 0
    if (place.country?.toUpperCase() === region.country.toUpperCase()) return 1
    return 2
  }
  return [...items].sort((a, b) => score(a) - score(b))
}

export function productPlace(product: DiscoveryProduct): DiscoveryPlace {
  return { country: product.store_country, city: product.store_city, municipalityCode: product.discoveryMunicipalityCode }
}

export function discoveryHref(
  current: DiscoveryFilter,
  patch: Partial<Record<keyof DiscoveryFilter, string | undefined>>,
): string {
  const next = { ...current, ...patch }
  const params = new URLSearchParams()
  if (next.q) params.set("q", next.q)
  if (next.category) params.set("category", next.category)
  if (next.store) params.set("store", next.store)
  return params.size ? `/?${params}` : "/"
}

export function groupDiscoveryProducts(items: Product[]) {
  const groups = new Map<string, { name: string; slug: string | null; items: Product[] }>()
  for (const product of items) {
    // A seller ID alone is not a storefront. Keep every unlinked product in
    // one explicit catalog group instead of inventing a store per owner.
    const slug = product.store_slug?.trim() || null
    const key = slug ?? "unassigned"
    const group = groups.get(key) ?? {
      name: slug ? product.store_name?.trim() || "Catálogo de la tienda" : "Más productos del catálogo",
      slug,
      items: [],
    }
    group.items.push(product)
    groups.set(key, group)
  }
  return Array.from(groups.values())
}
