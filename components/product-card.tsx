import type { Product } from "@/lib/types"
import { ProductTile, ProductTileSkeleton } from "@/components/product-tile"

/**
 * Bottom room for a tile inside a grid. Tiles have no border to separate one
 * row from the next, so the rhythm is whitespace, and the grids that call
 * ProductCard only leave a small gap between rows.
 */
const GRID_CELL = "h-full min-w-0 pb-4 sm:pb-6"

export function ProductCardSkeleton() {
  return (
    <div className={GRID_CELL}>
      <ProductTileSkeleton size="grid" />
    </div>
  )
}

/**
 * Catalog cell for grids (home, favorites). Kept for its call sites: it is the
 * product tile at its `grid` size. See components/product-tile.tsx.
 */
export function ProductCard({
  product,
  loading,
}: {
  product?: Product
  loading?: boolean
}) {
  if (loading || !product) return <ProductCardSkeleton />

  return (
    <div className={GRID_CELL}>
      <ProductTile product={product} size="grid" />
    </div>
  )
}
