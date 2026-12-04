import type { Product } from "@/lib/types"

/** Public base fields work before the optional store-profile migration. */
export type DiscoveryStoreRow = {
  id: string
  owner_id: string | null
  name: string | null
  slug: string | null
  country: string | null
  logo_url: string | null
  city?: string | null
  business_rubro?: string | null
  business_category?: string | null
}

type StoreReadResult = {
  data: DiscoveryStoreRow[] | null
  error: { code: string } | null
}

/** Retry schema drift only. Permission, network and missing-table errors stay errors. */
export async function readDiscoveryStores(
  read: (baseOnly: boolean) => PromiseLike<StoreReadResult>,
): Promise<StoreReadResult> {
  const result = await read(false)
  if (result.error && ["42703", "PGRST204"].includes(result.error.code)) return read(true)
  return result
}

export function hydrateDiscoveryProducts(products: Product[], stores: DiscoveryStoreRow[]): Product[] {
  const byId = new Map(stores.map((store) => [store.id, store]))
  const byOwner = new Map(stores.filter((store) => Boolean(store.owner_id)).map((store) => [store.owner_id, store]))
  return products.map((product) => {
    const store = (product.store_id ? byId.get(product.store_id) : undefined) ??
      (product.shopkeeper_id ? byOwner.get(product.shopkeeper_id) : undefined)
    return {
      ...product,
      store_id: product.store_id ?? store?.id ?? null,
      store_name: product.store_name?.trim() || store?.name?.trim() || null,
      store_slug: product.store_slug?.trim() || store?.slug?.trim() || null,
      store_country: product.store_country ?? store?.country ?? null,
      store_city: product.store_city ?? store?.city ?? null,
      store_logo_url: product.store_logo_url ?? store?.logo_url ?? null,
    }
  })
}
