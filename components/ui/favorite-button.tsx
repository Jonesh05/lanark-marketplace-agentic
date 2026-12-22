"use client"

import * as React from "react"
import { Heart } from "lucide-react"
import { useFavorites } from "@/components/favorites/favorites-provider"
import copy from "@/lib/copy/en"

/**
 * Heart toggle for saving a product. Lives over product media (tiles) or beside
 * a product title (detail). Reads/writes shared favorites state, so the same
 * product reflects the same state everywhere without per-card fetches.
 *
 * The 44px control has a quiet dark backdrop so its outline stays readable
 * on both light and dark photographs; pressed, the heart is solid accent.
 */
export default function FavoriteButton({
  productId,
  productTitle,
  className,
}: {
  productId: string
  productTitle?: string
  className?: string
}) {
  const fav = useFavorites()
  const active = fav?.isFavorite(productId) ?? false
  const label = `${active ? copy.favorites.remove : copy.favorites.add}${productTitle ? `: ${productTitle}` : ""}`

  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        fav?.toggle(productId)
      }}
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={!fav}
      className={
        "relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-background/85 text-foreground backdrop-blur-xs transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-background disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent " +
        (className ?? "")
      }
    >
      <Heart
        aria-hidden
        strokeWidth={1.75}
        className={
          "h-4 w-4 transition-colors duration-150 " +
          (active
            ? "fill-accent text-accent"
            : "fill-transparent text-foreground")
        }
      />
    </button>
  )
}
