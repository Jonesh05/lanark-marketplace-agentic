"use client"

import { useState, type ReactNode } from "react"

function isSafeImageSrc(src?: string | null): src is string {
  const trimmed = src?.trim()
  if (!trimmed) return false
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:"
  } catch {
    return false
  }
}

/** Seller-supplied media only; missing or broken media never gets a stock image. */
export function StoreImage({ src, alt, fallback, className }: {
  src?: string | null
  alt: string
  fallback: ReactNode
  className?: string
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  if (!isSafeImageSrc(src) || failedSource === src) return <>{fallback}</>
  // eslint-disable-next-line @next/next/no-img-element
  return (
    <img
      src={src}
      alt={alt}
      decoding="async"
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setFailedSource(src)}
    />
  )
}
