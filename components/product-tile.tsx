import Link from "next/link"
import type { Product } from "@/lib/types"
import {
  formatLocalCatalogPrice,
  hasCatalogPrice,
  LOCAL_DISPLAY_CURRENCY,
} from "@/lib/catalog-price"
import { cn } from "@/lib/utils"
import AddToListButton from "@/components/ui/add-to-list"
import FavoriteButton from "@/components/ui/favorite-button"
import { ProductMedia } from "@/components/catalog/product-media"

/** `feature` remains compatible, but never changes a product's visual hierarchy. */
export type ProductTileSize = "rail" | "grid" | "feature"

export interface ProductTileProps {
  product: Product
  size?: ProductTileSize
  eager?: boolean
  showStore?: boolean
  className?: string
}

/**
 * One shopping primitive across discovery, stores, grids and favorites.
 * Prices are the listing's native price; display-only promotions and alternate
 * currency fields cannot change what we imply the shopper will pay.
 */
export function ProductTile({
  product,
  size = "grid",
  eager = false,
  showStore = true,
  className,
}: ProductTileProps) {
  // Normalize all catalog display prices into Colombia's local currency (COP).
  // Missing currency must not silently become USD, nor zero become a free sale.
  const hasPrice = hasCatalogPrice(product.price_cents, product.currency)
  const price = formatLocalCatalogPrice(
    product.price_cents,
    product.currency,
    product.price_cop,
  )
  const displayCurrency = LOCAL_DISPLAY_CURRENCY
  const unavailable = !hasPrice || product.active === false || !(product.stock > 0)
  const availability = product.active === false
    ? "No disponible"
    : !(product.stock > 0) ? "Agotado" : !hasPrice ? "No disponible" : "Disponible"
  const storeName = product.store_name?.trim()

  return (
    <article
      data-size={size}
      data-availability={unavailable ? "unavailable" : "available"}
      className={cn("catalog-tile group/tile relative flex h-full min-w-0 flex-col", className)}
    >
      <Link
        href={`/marketplace/${product.id}`}
        aria-label={`${product.title}, ${price}${hasPrice ? ` ${displayCurrency}` : ""}, ${availability}`}
        className="block outline-0 after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-accent"
      >
        <ProductMedia
          src={product.image_url || product.thumbnail_url || null}
          title={product.title}
          eager={eager}
          sizes={size === "rail"
            ? "(min-width: 640px) 220px, 38vw"
            : "(min-width: 1024px) 280px, (min-width: 640px) 30vw, 50vw"}
        />
      </Link>

      <FavoriteButton
        productId={product.id}
        productTitle={product.title}
        className={cn(
          "absolute z-10",
          size === "rail"
            ? "top-1.5 right-1.5 sm:top-2.5 sm:right-2.5"
            : "top-2.5 right-2.5",
        )}
      />

      <div className={cn("flex flex-1 flex-col", size === "rail" ? "pt-2 sm:pt-3" : "pt-3")}>
        <h3
          className={cn(
            "catalog-product-name line-clamp-2 font-sans font-medium tracking-tight text-foreground",
            size === "rail"
              ? "min-h-8 text-xs leading-4 sm:min-h-10 sm:text-[15px] sm:leading-5"
              : "min-h-10 text-sm leading-5 sm:text-[15px]",
          )}
        >
          {product.title}
        </h3>
        <p
          className={cn(
            "catalog-price-slot flex flex-wrap items-baseline gap-x-1 font-sans tabular-nums",
            size === "rail" ? "mt-1 sm:mt-1.5 sm:gap-x-1.5" : "mt-1.5 gap-x-1.5",
          )}
        >
          {hasPrice ? (
            <>
              <span
                className={cn(
                  "tile-price font-semibold tracking-tight text-foreground",
                  size === "rail" && "text-sm! sm:text-lg!",
                )}
              >
                {price}
              </span>
              <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase sm:text-[11px]">{displayCurrency}</span>
            </>
          ) : (
            <span className="text-xs leading-4 font-medium text-muted-foreground sm:text-sm sm:leading-5">{price}</span>
          )}
        </p>

        <div
          className={cn(
            "flex flex-col gap-1",
            size === "rail" ? "mt-1 mb-2 sm:mt-2 sm:mb-3" : "mt-2 mb-3",
          )}
        >
          {showStore && (
            <div className="min-w-0">
              {storeName && product.store_slug ? (
                <Link
                  href={`/store/${product.store_slug}`}
                  className="relative z-10 inline-flex max-w-full items-center py-0.5 text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  aria-label={`Ver tienda: ${storeName}`}
                >
                  <span className="truncate">{storeName}</span>
                </Link>
              ) : (
                <span className="block truncate py-0.5 text-xs text-muted-foreground">
                  {storeName || "Tienda sin nombre"}
                </span>
              )}
            </div>
          )}

          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                unavailable ? "bg-muted-foreground/60" : "bg-accent",
              )}
            />
            <span>{availability}</span>
          </p>
        </div>

        {unavailable ? (
          <button
            type="button"
            disabled
            className={cn(
              "mt-auto w-full rounded-lg border border-border/80 bg-muted/20 font-medium text-muted-foreground",
              size === "rail"
                ? "min-h-9 px-2.5 text-xs sm:min-h-10 sm:px-3 sm:text-sm"
                : "min-h-10 px-3 text-sm",
            )}
          >
            {availability}
          </button>
        ) : (
          <AddToListButton
            productId={product.id}
            productTitle={product.title}
            storeSlug={product.store_slug}
            className={cn(
              "catalog-add relative z-10 mt-auto w-full rounded-lg! border-accent! bg-accent! font-sans! font-semibold! tracking-normal! text-accent-foreground! normal-case! shadow-sm transition-colors hover:bg-accent/90! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              size === "rail"
                ? "min-h-9 px-2.5! py-1.5! text-xs! sm:min-h-10 sm:px-3.5! sm:py-2! sm:text-sm!"
                : "min-h-10 px-3.5! py-2! text-sm!",
            )}
          />
        )}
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
      <div className="aspect-square rounded-xl bg-secondary/50" />
      <div className="mt-3 h-4 w-4/5 rounded-md bg-secondary" />
      <div className="mt-1.5 h-4 w-3/5 rounded-md bg-secondary/60" />
      <div className="mt-2 h-5 w-1/2 rounded-md bg-secondary" />
      <div className="mt-2.5 h-3.5 w-2/5 rounded-md bg-secondary/60" />
      <div className="mt-3 h-10 rounded-lg bg-secondary" />
    </div>
  )
}
