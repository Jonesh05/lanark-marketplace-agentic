import { ProductRail } from "@/components/product-rail"
import type { Product } from "@/lib/types"
import copy from "@/lib/copy/en"

function resolveRailStoreName(name: string, items: Product[]): string {
  const cleaned = name.trim()
  if (cleaned && cleaned.toLowerCase() !== "tienda") {
    return cleaned
  }
  const fromItem = items[0]?.store_name?.trim()
  if (fromItem && fromItem.toLowerCase() !== "tienda") {
    return fromItem
  }
  return "Tienda sin nombre"
}

/**
 * Client-facing seller aisle: one store's products on a horizontal rail. The
 * store name is the way into that seller's storefront (/store/[slug]), and so
 * is the rail's closing cell. This is the buyer's "browse by seller" surface;
 * a shopkeeper never renders this.
 *
 * The count is the number of products handed to the rail.
 */
export function StoreRail({
  name,
  slug,
  items,
}: {
  name: string
  slug: string | null
  items: Product[]
}) {
  if (items.length === 0) return null

  const resolvedName = resolveRailStoreName(name, items)
  const href = slug ? `/store/${slug}` : undefined
  const count = items.length

  return (
    <ProductRail
      items={items}
      title={resolvedName}
      titleHref={href}
      eyebrow={`${count} ${count === 1 ? copy.store.product : copy.store.products}`}
      label={`${copy.store.rail.productsOf} ${resolvedName}`}
      seeAllHref={href}
      seeAllLabel={copy.store.viewStore}
      showStore={false}
    />
  )
}
