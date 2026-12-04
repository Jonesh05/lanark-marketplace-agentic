"use client"

import { useEffect, useRef, useState } from "react"
import Image from "next/image"
import { ImageOff, LoaderCircle } from "lucide-react"

const OPTIMIZED_IMAGE_HOSTS = new Set([
  "res.cloudinary.com",
  "images.cloudinary.com",
  "collection.cloudinary.com",
  "images.unsplash.com",
  "lh3.googleusercontent.com",
  "blobs.vusercontent.net",
])

function resolveImageSource(value: string | null): string | null {
  const source = value?.trim()
  if (!source) return null
  if (source.startsWith("/") && !source.startsWith("//")) return source
  try {
    const url = new URL(source)
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null
  } catch {
    return null
  }
}

function isOptimizedImageSource(src: string): boolean {
  if (src.startsWith("/") && !src.startsWith("//")) return true
  try {
    const url = new URL(src)
    if (url.protocol !== "https:") return false
    const host = url.hostname.toLowerCase()
    if (OPTIMIZED_IMAGE_HOSTS.has(host)) return true
    return /^[^.]+\.supabase\.co$/i.test(host)
  } catch {
    return false
  }
}

/** A failed source is as explicit as an absent one; never substitute fake art. */
export function ProductMedia({
  src: source,
  title,
  eager = false,
  sizes,
}: {
  src: string | null
  title: string
  eager?: boolean
  sizes: string
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const [loadedSource, setLoadedSource] = useState<string | null>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const src = resolveImageSource(source)
  const available = Boolean(src && src !== failedSource)
  const loading = available && src !== loadedSource
  const useNextImage = Boolean(src && isOptimizedImageSource(src))

  // An eagerly loaded/cached image can finish before React attaches onLoad.
  useEffect(() => {
    const image = imageRef.current
    if (src && image?.complete) {
      if (image.naturalWidth > 0) setLoadedSource(src)
      else setFailedSource(src)
    }
  }, [src])

  return (
    <div
      data-tile-media
      data-image-available={available}
      data-image-loading={loading}
      aria-busy={loading}
      className="catalog-media relative aspect-square overflow-hidden rounded-xl"
    >
      {available && src ? (
        useNextImage ? (
          <Image
            ref={imageRef}
            src={src}
            alt={title}
            fill
            sizes={sizes}
            loading={eager ? "eager" : "lazy"}
            onLoad={() => setLoadedSource(src)}
            onError={() => setFailedSource(src)}
            className="object-cover transition-transform duration-300 group-hover/tile:scale-[1.03]"
          />
        ) : (
          // Arbitrary third-party merchant URLs outside Next.js remotePatterns
          // render natively so seller catalogs never break on unconfigured hosts.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imageRef}
            src={src}
            alt={title}
            loading={eager ? "eager" : "lazy"}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setLoadedSource(src)}
            onError={() => setFailedSource(src)}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover/tile:scale-[1.03]"
          />
        )
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-muted-foreground">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-secondary/50">
            <ImageOff aria-hidden className="h-5 w-5" strokeWidth={1.25} />
          </span>
          <span className="text-center font-sans text-xs leading-5">Imagen no disponible</span>
        </div>
      )}
      {loading && (
        <div className="catalog-media-loading absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-muted-foreground">
          <LoaderCircle aria-hidden className="h-5 w-5 motion-safe:animate-spin" strokeWidth={1.5} />
          <span className="text-center font-sans text-xs leading-5">Cargando imagen</span>
        </div>
      )}
    </div>
  )
}
