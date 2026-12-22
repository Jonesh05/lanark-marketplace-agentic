"use client"

import * as React from "react"
import type {
  StoreNavCategory,
  StoreNavSection,
  StoreNavigationProductLike,
  StoreSectionKey,
} from "@/domain/value-objects/store-navigation-tree"
import { cn } from "@/lib/utils"

export interface StoreCategoryRailProps<T extends StoreNavigationProductLike> {
  sections: readonly StoreNavSection<T>[]
  categories: readonly StoreNavCategory<T>[]
  activeSection?: StoreSectionKey
  activeCategory?: string
  activeSubcategory?: string
  onSelectAll: () => void
  onSelectSection: (section: StoreSectionKey) => void
  onSelectCategory: (categoryKey: string, subcategoryKey?: string) => void
  className?: string
}

/**
 * Dynamic photographic mini-thumbnail for a category or section row.
 * Uses a real product image from the merchant's own catalog — zero hardcoded
 * clipart, zero emojis, zero wireframe Lucide icons. Soft elevated dark container
 * keeps white-background grocery photos clean in dark mode.
 */
function CategoryVisualThumb({
  src,
  label,
  accentDot = false,
}: {
  src: string | null
  label: string
  accentDot?: boolean
}) {
  const [failed, setFailed] = React.useState(false)
  const initial = label.trim().slice(0, 1).toLocaleUpperCase("es-CO") || "•"

  if (src && !failed) {
    return (
      <span className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-card ring-1 ring-white/10">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
        {accentDot && (
          <span
            aria-hidden
            className="absolute bottom-0.5 right-0.5 h-2 w-2 rounded-full bg-accent ring-1 ring-background"
          />
        )}
      </span>
    )
  }

  return (
    <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary/70 text-xs font-medium text-foreground/75 ring-1 ring-white/8">
      {initial}
      {accentDot && (
        <span
          aria-hidden
          className="absolute bottom-0.5 right-0.5 h-2 w-2 rounded-full bg-accent ring-1 ring-background"
        />
      )}
    </span>
  )
}

/**
 * Brand-grade vertical Store Category Rail (desktop md+/lg+) inspired by
 * flagship retail & wholesale storefronts (Rappi / Instacart / Faire):
 * - Real product visual thumbnails per aisle (100% dynamic, never hardcoded).
 * - Zero product count numbers ("75") cluttering navigation.
 * - Zero shadcn checkboxes, sliders, selects, or 1px form boxes.
 * - Clean 2-level Category -> Subcategory drill-down only when real subcategories exist.
 */
export function StoreCategoryRail<T extends StoreNavigationProductLike>({
  sections,
  categories,
  activeSection,
  activeCategory,
  activeSubcategory,
  onSelectAll,
  onSelectSection,
  onSelectCategory,
  className,
}: StoreCategoryRailProps<T>) {
  const isAllActive = !activeSection && !activeCategory

  return (
    <nav
      aria-label="Pasillos y secciones de la tienda"
      className={cn("flex flex-col gap-1", className)}
    >
      {/* Dynamic top sections (Ofertas, Temporada, Recién llegados — strictly real data only) */}
      {sections.length > 0 && (
        <div className="mb-1 flex flex-col gap-0.5 pb-2 border-b border-border/40">
          {sections.map((section) => {
            const active = activeSection === section.key
            return (
              <button
                key={section.key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectSection(section.key)}
                className={cn(
                  "group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                  active
                    ? "bg-secondary/80 font-medium text-foreground"
                    : "text-foreground/80 hover:bg-secondary/40 hover:text-foreground",
                )}
              >
                <CategoryVisualThumb
                  src={section.thumbnailUrl}
                  label={section.label}
                  accentDot={section.key === "offers"}
                />
                <span className="truncate">{section.label}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Merchant's real categories & expandable subcategories */}
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          aria-current={isAllActive ? "page" : undefined}
          onClick={onSelectAll}
          className={cn(
            "flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
            isAllActive
              ? "bg-secondary/80 font-medium text-foreground"
              : "text-foreground/75 hover:bg-secondary/40 hover:text-foreground",
          )}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-secondary/60 text-[11px] font-medium text-foreground/80 ring-1 ring-white/8">
            <span aria-hidden className="grid grid-cols-2 gap-0.5">
              <span className="h-1.5 w-1.5 rounded-[1px] bg-current opacity-80" />
              <span className="h-1.5 w-1.5 rounded-[1px] bg-current opacity-80" />
              <span className="h-1.5 w-1.5 rounded-[1px] bg-current opacity-80" />
              <span className="h-1.5 w-1.5 rounded-[1px] bg-current opacity-50" />
            </span>
          </span>
          <span className="truncate">Explorar todo</span>
        </button>

        {categories.map((category) => {
          const isCatActive = !activeSection && activeCategory === category.key
          const hasSubcategories = category.subcategories.length > 0

          return (
            <div key={category.key} className="flex flex-col">
              <button
                type="button"
                aria-current={isCatActive && !activeSubcategory ? "page" : undefined}
                aria-expanded={hasSubcategories ? isCatActive : undefined}
                onClick={() => onSelectCategory(category.key)}
                className={cn(
                  "group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                  isCatActive
                    ? "bg-secondary/80 font-medium text-foreground"
                    : "text-foreground/80 hover:bg-secondary/40 hover:text-foreground",
                )}
              >
                <CategoryVisualThumb
                  src={category.thumbnailUrl}
                  label={category.label}
                />
                <span className="min-w-0 flex-1 truncate">{category.label}</span>
              </button>

              {hasSubcategories && isCatActive && (
                <ul className="mt-0.5 mb-1 ml-11 flex flex-col gap-0.5 pl-2 border-l border-border/50">
                  {category.subcategories.map((sub) => {
                    const isSubActive = activeSubcategory === sub.key
                    return (
                      <li key={sub.key}>
                        <button
                          type="button"
                          aria-current={isSubActive ? "page" : undefined}
                          onClick={() =>
                            onSelectCategory(
                              category.key,
                              isSubActive ? undefined : sub.key,
                            )
                          }
                          className={cn(
                            "w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                            isSubActive
                              ? "bg-secondary/75 font-medium text-foreground"
                              : "text-muted-foreground hover:bg-secondary/35 hover:text-foreground",
                          )}
                        >
                          <span className="truncate">{sub.label}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </nav>
  )
}

/**
 * Mobile horizontal visual category strip (<768px) with the same dynamic
 * photographic thumbnails and zero cluttered count numbers.
 */
export function MobileStoreCategoryStrip<T extends StoreNavigationProductLike>({
  sections,
  categories,
  activeSection,
  activeCategory,
  onSelectAll,
  onSelectSection,
  onSelectCategory,
}: Omit<StoreCategoryRailProps<T>, "activeSubcategory" | "className">) {
  const isAllActive = !activeSection && !activeCategory

  return (
    <div
      role="navigation"
      aria-label="Categorías de la tienda"
      className="no-scrollbar mb-4 flex items-center gap-2 overflow-x-auto pb-1 md:hidden"
    >
      <button
        type="button"
        onClick={onSelectAll}
        className={cn(
          "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full px-3.5 text-xs transition-colors",
          isAllActive
            ? "bg-foreground font-medium text-background"
            : "bg-secondary/60 text-foreground/80 hover:bg-secondary",
        )}
      >
        Todo
      </button>

      {sections.map((section) => {
        const active = activeSection === section.key
        return (
          <button
            key={section.key}
            type="button"
            onClick={() => onSelectSection(section.key)}
            className={cn(
              "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-xs transition-colors",
              active
                ? "bg-foreground font-medium text-background"
                : "bg-secondary/60 text-foreground/85 hover:bg-secondary",
            )}
          >
            <CategoryVisualThumb
              src={section.thumbnailUrl}
              label={section.label}
              accentDot={section.key === "offers"}
            />
            <span>{section.label}</span>
          </button>
        )
      })}

      {categories.map((cat) => {
        const active = !activeSection && activeCategory === cat.key
        return (
          <button
            key={cat.key}
            type="button"
            onClick={() => onSelectCategory(cat.key)}
            className={cn(
              "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-xs transition-colors",
              active
                ? "bg-foreground font-medium text-background"
                : "bg-secondary/60 text-foreground/85 hover:bg-secondary",
            )}
          >
            <CategoryVisualThumb src={cat.thumbnailUrl} label={cat.label} />
            <span>{cat.label}</span>
          </button>
        )
      })}
    </div>
  )
}
