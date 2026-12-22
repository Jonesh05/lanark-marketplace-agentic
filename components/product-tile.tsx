import Link from "next/link"
import type { Product } from "@/lib/types"
import {
  formatLocalCatalogPrice,
  hasCatalogPrice,
} from "@/lib/catalog-price"
import { resolveProductDiscountDisplay } from "@/domain/value-objects/promotional-pricing"
import { cn } from "@/lib/utils"
import { CardQuantityControl } from "@/components/ui/card-quantity-control"
import FavoriteButton from "@/components/ui/favorite-button"
import { ProductMedia } from "@/components/catalog/product-media"

/** `feature` remains compatible, but keeps a calm visual weight across cards. */
export type ProductTileSize = "rail" | "grid" | "feature"

export interface ProductTileProps {
  product: Product
  size?: ProductTileSize
  eager?: boolean
  showStore?: boolean
  className?: string
}

/**
 * Compact retail & wholesale product card primitive.
 * - No "Disponible" noise: published inventory implies availability; only
 *   out-of-stock/inactive exceptions are labelled ("Agotado").
 * - Discounts render strictly as strikethrough anchor + current price + `-XX%`
 *   badge (zero promotional buzzwords or photo overlays).
 * - Inline stock-safe quantity stepper supports both 1-tap retail and bulk wholesale.
 */
export function ProductTile({
  product,
  size = "grid",
  eager = false,
  showStore = true,
  className,
}: ProductTileProps) {
  const hasPrice = hasCatalogPrice(product.price_cents, product.currency)
  const price = formatLocalCatalogPrice(
    product.price_cents,
    product.currency,
    product.price_cop,
  )
  const discount = hasPrice
    ? resolveProductDiscountDisplay({
        priceCents: product.price_cents,
        compareAtPriceCents: product.compare_at_price_cents,
        promoEndsAt: product.promo_ends_at,
      })
    : { hasDiscount: false, discountPct: 0, compareAtPriceCents: null }

  const compareAtFormatted =
    discount.hasDiscount && discount.compareAtPriceCents
      ? formatLocalCatalogPrice(discount.compareAtPriceCents, product.currency, null)
      : null

  const unavailable = !hasPrice || product.active === false || !(product.stock > 0)
  const unavailableLabel =
    product.active === false
      ? "No disponible"
      : !(product.stock > 0)
        ? "Agotado"
        : "No disponible"
  const storeName = product.store_name?.trim()

  return (
    <article
      data-size={size}
      data-availability={unavailable ? "unavailable" : "available"}
      className={cn("catalog-tile group/tile relative flex h-full min-w-0 flex-col", className)}
    >
      <Link
        href={`/marketplace/${product.id}`}
        aria-label={`${product.title}, ${price}${discount.hasDiscount ? `, -${discount.discountPct}%` : ""}${unavailable ? `, ${unavailableLabel}` : ""}`}
        className="block outline-0 after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-accent"
      >
        <ProductMedia
          src={product.image_url || product.thumbnail_url || null}
          title={product.title}
          eager={eager}
          sizes={
            size === "rail"
              ? "(min-width: 1024px) 176px, (min-width: 640px) 168px, 38vw"
              : "(min-width: 1280px) 200px, (min-width: 640px) 25vw, 48vw"
          }
        />
      </Link>

      <FavoriteButton
        productId={product.id}
        productTitle={product.title}
        className="absolute right-2 top-2 z-10"
      />

      <div className="flex flex-1 flex-col pt-2">
        <h3 className="catalog-product-name line-clamp-2 min-h-8 font-sans text-xs font-medium leading-4 tracking-tight text-foreground sm:text-[13px] sm:leading-[1.15rem]">
          {product.title}
        </h3>

        <div className="catalog-price-slot mt-1.5 flex flex-col justify-end">
          {discount.hasDiscount && compareAtFormatted && (
            <s className="text-[11px] font-normal leading-3.5 text-muted-foreground/75 tabular-nums decoration-muted-foreground/60">
              <span className="sr-only">Antes </span>
              {compareAtFormatted}
            </s>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {hasPrice ? (
              <>
                <span className="font-sans text-sm font-semibold leading-5 tracking-tight tabular-nums text-foreground sm:text-[15px]">
                  {price}
                </span>
                {discount.hasDiscount && (
                  <span className="inline-flex items-center rounded bg-[var(--discount-bg)] px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums text-[var(--discount-fg)]">
                    -{discount.discountPct}%
                  </span>
                )}
              </>
            ) : (
              <span className="text-xs font-medium text-muted-foreground">{price}</span>
            )}
          </div>
        </div>

        {showStore && storeName && (
          <div className="mt-1 min-w-0">
            {product.store_slug ? (
              <Link
                href={`/store/${product.store_slug}`}
                className="relative z-10 inline-flex max-w-full items-center text-[11px] text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                aria-label={`Ver tienda: ${storeName}`}
              >
                <span className="truncate">{storeName}</span>
              </Link>
            ) : (
              <span className="block truncate text-[11px] text-muted-foreground">
                {storeName}
              </span>
            )}
          </div>
        )}

        <div className="relative z-20 mt-auto pt-2.5">
          <CardQuantityControl
            productId={product.id}
            productTitle={product.title}
            storeSlug={product.store_slug}
            stock={product.stock}
            unavailable={unavailable}
            unavailableLabel={unavailableLabel}
            variant="card"
          />
        </div>
      </div>
    </article>
  )
}

export function ProductTileSkeleton({
  size = "grid",
  className,
}: {
  size?: ProductTileSize
  className?: string
}) {
  return (
    <div aria-hidden data-size={size} className={cn("flex h-full flex-col motion-safe:animate-pulse", className)}>
      <div className="aspect-[4/3] rounded-xl bg-secondary/50" />
      <div className="mt-2 h-3.5 w-4/5 rounded bg-secondary" />
      <div className="mt-1 h-3.5 w-3/5 rounded bg-secondary/60" />
      <div className="mt-2 h-4 w-1/2 rounded bg-secondary" />
      <div className="mt-2.5 h-8 rounded-md bg-secondary" />
    </div>
  )
}
