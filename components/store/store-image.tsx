"use client"

import { useState, type ReactNode } from "react"

/** Seller-supplied media only; missing or broken media never gets a stock image. */
export function StoreImage({ src, alt, fallback, className }: {
  src?: string | null
  alt: string
  fallback: ReactNode
  className?: string
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  if (!src || failedSource === src) return <>{fallback}</>
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} onError={() => setFailedSource(src)} />
}
