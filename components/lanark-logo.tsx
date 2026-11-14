import React from "react"
import Image from "next/image"

export interface LanarkLogoProps extends React.SVGProps<SVGSVGElement> {
  size?: number | string
  className?: string
  useImage?: boolean
  alt?: string
}

/**
 * Official LANARK Monogram Logo
 * Architectural monolithic white (#F5F5F5) triangular/L-A monogram.
 * Renders as a lightweight inline vector SVG by default (0 layout shift, crisp at any DPI),
 * with optional high-DPI PNG fallback from /public/lanark-logo.png.
 */
export function LanarkLogo({
  size = 28,
  className = "",
  useImage = false,
  alt = "LANARK Monogram",
  ...props
}: LanarkLogoProps) {
  const numericSize = typeof size === "number" ? size : parseInt(String(size), 10) || 28

  if (useImage) {
    return (
      <Image
        src="/lanark-logo.png"
        alt={alt}
        width={numericSize}
        height={numericSize}
        className={`inline-block object-contain ${className}`}
        priority
      />
    )
  }

  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      className={`inline-block shrink-0 ${className}`}
      aria-label={alt}
      role="img"
      {...props}
    >
      {/* Facet 1: Architectural Left Tower / L-Monolith with portal cutout */}
      <path
        d="M 46 12 
           L 22 36 
           L 26 36 
           L 26 73 
           L 33 66 
           L 33 41 
           L 39 35 
           L 39 60 
           L 46 53 
           Z"
        fillRule="evenodd"
      />

      {/* Facet 2: Center-bottom stepped tier (upper horizontal beam) */}
      <path
        d="M 33 70 
           L 48 70 
           L 58 77 
           L 39 77 
           Z"
      />

      {/* Facet 3: Foundation base beam with sharp right spur */}
      <path
        d="M 22 82 
           L 63 82 
           L 73 85 
           L 63 85 
           L 29 82 
           Z"
      />

      {/* Facet 4: Right diagonal wing / buttress tapering to sharp point */}
      <path
        d="M 55 52 
           L 76 80 
           L 70 80 
           L 55 58 
           Z"
      />
    </svg>
  )
}

export default LanarkLogo
