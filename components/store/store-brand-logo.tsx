"use client"

import { StoreImage } from "@/components/store/store-image"
import {
  isBrandPresetUri,
  resolveStoreBrandTheme,
  type StoreBrandTheme,
} from "@/domain/value-objects/store-brand"

/** Clean editorial typographic monogram shown only when a merchant has not uploaded a real logo yet. */
export function StoreBrandEmblem({
  theme,
  sizeClass = "h-full w-full",
}: {
  theme: StoreBrandTheme
  sizeClass?: string
}) {
  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden ${sizeClass}`}
      style={{ backgroundColor: theme.bg }}
      aria-hidden
    >
      <span
        className="select-none font-serif text-lg font-semibold tracking-wider sm:text-xl"
        style={{ color: theme.secondary }}
      >
        {theme.monogram}
      </span>
    </div>
  )
}

export function StoreBrandLogo({
  name,
  logoUrl,
  rubric,
  category,
  size = "md",
  className = "",
}: {
  name: string
  logoUrl?: string | null
  rubric?: string | null
  category?: string | null
  size?: "sm" | "md" | "lg"
  className?: string
}) {
  const theme = resolveStoreBrandTheme({ name, rubric, category, logoUrl })
  const sizeBox =
    size === "sm"
      ? "h-14 w-14 rounded-xl"
      : size === "lg"
        ? "h-20 w-20 rounded-2xl sm:h-24 sm:w-24"
        : "h-16 w-16 rounded-xl"

  const useMonogramOnly = !logoUrl || isBrandPresetUri(logoUrl)

  return (
    <div
      className={`relative shrink-0 overflow-hidden shadow-sm ${
        useMonogramOnly ? "border" : "bg-white ring-1 ring-border/60"
      } ${sizeBox} ${className}`}
      style={
        useMonogramOnly
          ? {
              borderColor: `${theme.border}55`,
              backgroundColor: theme.bg,
            }
          : undefined
      }
    >
      {useMonogramOnly ? (
        <StoreBrandEmblem theme={theme} />
      ) : (
        <StoreImage
          src={logoUrl}
          alt={`Logo de ${name}`}
          fallback={<StoreBrandEmblem theme={theme} />}
          className="h-full w-full object-cover"
        />
      )}
    </div>
  )
}
