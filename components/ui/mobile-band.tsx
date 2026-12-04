import type { Product } from "@/lib/types"
import { ProductRail } from "@/components/product-rail"
import copy from "@/lib/copy/en"

/**
 * The phone's product band: a plain rail the shopper drives. It scrolls
 * natively with 200–260px upright tiles and a partial next tile. Sparse bands
 * use the same geometry; nothing moves on its own and no product is repeated.
 * Every product is on the rail, since the band has no full list to hand over to.
 */
export default function MobileBand({ items }: { items: Product[] }) {
  if (!items || items.length === 0) return null

  return <ProductRail items={items} label={copy.store.rail.available} />
}
