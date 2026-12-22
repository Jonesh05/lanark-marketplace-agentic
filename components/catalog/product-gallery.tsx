"use client"

import * as React from "react"
import FavoriteButton from "@/components/ui/favorite-button"
import { cn } from "@/lib/utils"

export interface ProductGalleryProps {
  productId: string
  title: string
  images: readonly string[]
}

/**
 * PDP Product Gallery with Vertical Thumbnail Rail (64px left column on sm+,
 * horizontal strip on mobile) when multiple images/variants are present,
 * degrading cleanly to a balanced single stage without empty gutters.
 */
export function ProductGallery({
  productId,
  title,
  images,
}: ProductGalleryProps) {
  const validImages = React.useMemo(
    () =>
      Array.from(
        new Set(
          images
            .map((src) => src?.trim() ?? "")
            .filter((src) => src.startsWith("/") || /^https:\/\//i.test(src)),
        ),
      ),
    [images],
  )

  const [activeIndex, setActiveIndex] = React.useState(0)
  const [failed, setFailed] = React.useState<Set<string>>(() => new Set())

  const safeIndex = activeIndex < validImages.length ? activeIndex : 0
  const currentSrc = validImages[safeIndex] ?? null
  const isBroken = !currentSrc || failed.has(currentSrc)
  const hasRail = validImages.length > 1

  const markFailed = React.useCallback((src: string) => {
    setFailed((prev) => {
      const next = new Set(prev)
      next.add(src)
      return next
    })
  }, [])

  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-3 sm:flex-row sm:items-start",
        !hasRail && "sm:max-w-[520px]",
      )}
    >
      {hasRail && (
        <div
          role="tablist"
          aria-label="Vistas del producto"
          className="no-scrollbar flex gap-2 overflow-x-auto sm:w-16 sm:shrink-0 sm:flex-col sm:overflow-y-auto"
        >
          {validImages.map((src, idx) => {
            const selected = idx === safeIndex
            return (
              <button
                key={src}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={`Ver imagen ${idx + 1} de ${validImages.length}`}
                onClick={() => setActiveIndex(idx)}
                className={cn(
                  "relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-secondary/50 transition-opacity focus-visible:outline-2 focus-visible:outline-accent",
                  selected
                    ? "opacity-100 ring-2 ring-foreground"
                    : "opacity-65 hover:opacity-100 ring-1 ring-border/60",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => markFailed(src)}
                  className="h-full w-full object-cover"
                />
              </button>
            )
          })}
        </div>
      )}

      <div className="relative flex aspect-square w-full max-h-[480px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-secondary/45">
        {!isBroken && currentSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={currentSrc}
            alt={title}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => markFailed(currentSrc)}
            className="h-full w-full object-contain p-5 sm:p-8"
          />
        ) : (
          <div className="px-8 text-center">
            <p className="text-sm font-medium text-foreground">
              Imagen no disponible
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Consulta las especificaciones y descripción del producto.
            </p>
          </div>
        )}
        <div className="absolute right-3 top-3">
          <FavoriteButton productId={productId} productTitle={title} />
        </div>
      </div>
    </div>
  )
}
