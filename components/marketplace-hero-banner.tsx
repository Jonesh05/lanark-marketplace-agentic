"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowUpRightIcon, ChatIcon, SearchIcon } from "@/components/brand/icons"
import { type RequestRegion } from "@/lib/geo"
import { BrowseLocationPicker } from "@/components/location/browse-location-picker"
import { StoreDiscovery } from "@/components/marketplace/store-discovery"
import { discoveryHref } from "@/components/marketplace/discovery"
import { MobileSearch } from "@/components/marketplace/mobile-search"
import { foldSpanishSearchText } from "@/domain/value-objects/catalog-search"
import { resolveCanonicalMarketplaceCategory } from "@/domain/value-objects/marketplace-taxonomy"

export interface HeroStore {
  name: string
  slug: string
  category?: string | null
  country?: string | null
  city?: string | null
  logoUrl?: string | null
  municipalityCode?: string | null
}

export interface MarketplaceHeroBannerProps {
  region: RequestRegion
  stores: HeroStore[]
  categories: Array<{
    key?: string
    name: string
    count: number
    storeCount?: number
  }>
  totalProducts: number
  initialQuery?: string
  storesLabel?: string
  storesScopeName?: string | null
  selectedRegion?: RequestRegion
  onRegionChange?: (region: RequestRegion) => void
  availableStores?: HeroStore[]
  activeCategory?: string
  activeStore?: string
  storesError?: boolean
  categoriesError?: boolean
}

export function MarketplaceHeroBanner({
  region, stores, categories, totalProducts, initialQuery = "",
  selectedRegion, onRegionChange, availableStores, activeCategory, activeStore,
  storesError = false, categoriesError = false,
}: MarketplaceHeroBannerProps): React.JSX.Element {
  const [localRegion, setLocalRegion] = React.useState(region)
  const browseRegion = selectedRegion ?? localRegion
  const filter = { q: initialQuery, category: activeCategory, store: activeStore }
  const filtered = Boolean(initialQuery || activeCategory || activeStore)
  const activeCategoryKey = activeCategory
    ? resolveCanonicalMarketplaceCategory(activeCategory)?.key ?? null
    : null
  const foldedActiveCategory = activeCategory ? foldSpanishSearchText(activeCategory) : ""

  return (
    <>
      <section aria-labelledby="marketplace-title" className="border-b border-border">
        <div className="mx-auto max-w-7xl px-4 pb-6 pt-4 sm:px-6 lg:px-8 lg:pb-8">
          <div className="mb-5 flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0 flex-1 sm:max-w-sm">
              <BrowseLocationPicker
              region={browseRegion}
              automaticRegion={region}
              stores={availableStores ?? stores}
              onChange={(choice) => { setLocalRegion(choice); onRegionChange?.(choice) }}
              />
            </div>
            <MobileSearch filter={filter} />
          </div>
          <div className="grid min-w-0 grid-cols-1 items-end gap-6 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-12">
            <div className="min-w-0">
              <h1 id="marketplace-title" className="max-w-3xl font-serif text-4xl leading-[1.05] tracking-tight text-foreground sm:text-6xl">
                ¿Qué necesitas <span className="text-accent">hoy?</span>
              </h1>
              <p className="mt-3 hidden text-base leading-relaxed text-muted-foreground sm:block">Explora productos y conoce quién los vende.</p>
              <form action="/" method="GET" role="search" className="mt-5 hidden min-h-14 min-w-0 max-w-full items-center gap-2 rounded-xl border border-foreground/20 bg-foreground p-1.5 text-background focus-within:ring-2 focus-within:ring-accent sm:flex">
                {activeCategory && <input type="hidden" name="category" value={activeCategory} />}
                {activeStore && <input type="hidden" name="store" value={activeStore} />}
                <SearchIcon className="ml-2 size-5 shrink-0 opacity-60 sm:ml-3" />
                <input type="search" name="q" defaultValue={initialQuery} maxLength={160} placeholder="¿Qué estás buscando?" aria-label="Buscar productos" className="min-h-11 w-0 min-w-0 flex-1 bg-transparent px-1 text-base placeholder:text-background/60 focus:outline-none" />
                <button type="submit" className="min-h-11 shrink-0 rounded-lg bg-background px-4 text-sm font-medium text-foreground hover:bg-background/90 sm:px-6">Buscar</button>
              </form>
            </div>
            <Link href="/app" className="group flex min-w-0 items-center gap-4 rounded-xl border border-accent/25 bg-accent/5 p-4 transition-colors hover:border-accent/60 focus-visible:outline-2 focus-visible:outline-accent lg:block lg:p-5">
              <ChatIcon className="size-6 shrink-0 text-accent lg:mb-4" />
              <div className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-3 text-base font-medium">Compra con el agente <ArrowUpRightIcon className="size-5 shrink-0 text-accent" /></span>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Cuéntale qué necesitas y continúa en el chat.</p>
              </div>
            </Link>
          </div>
          <nav aria-label="Categorías del catálogo" className="mt-6 flex items-center gap-1 overflow-x-auto border-t border-border pt-2">
            <Link href={discoveryHref(filter, { category: undefined })} aria-current={!activeCategory ? "page" : undefined} className={`inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm ${!activeCategory ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Todo</Link>
            {categories.map((category) => {
              const categoryKey =
                category.key ?? resolveCanonicalMarketplaceCategory(category.name)?.key ?? null
              const isActive = Boolean(
                activeCategory &&
                  (activeCategory === category.name ||
                    (activeCategoryKey !== null &&
                      categoryKey !== null &&
                      activeCategoryKey === categoryKey) ||
                    (foldedActiveCategory.length > 0 &&
                      foldSpanishSearchText(category.name) === foldedActiveCategory)),
              )
              const productLabel = category.count === 1 ? "producto" : "productos"
              const categoryTitle =
                category.storeCount && category.storeCount > 1
                  ? `${category.name} · ${category.count} ${productLabel} en ${category.storeCount} comercios`
                  : `${category.name} · ${category.count} ${productLabel}`
              return (
                <Link
                  key={category.key ?? category.name}
                  href={discoveryHref(filter, { category: category.name })}
                  aria-current={isActive ? "page" : undefined}
                  title={categoryTitle}
                  className={`inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-sm ${isActive ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                >
                  {category.name}
                  <span className="text-xs tabular-nums text-muted-foreground">{category.count}</span>
                </Link>
              )
            })}
          </nav>
          {categoriesError && <p role="status" className="mt-2 text-sm text-muted-foreground">No pudimos cargar las categorías. Puedes buscar productos o recargar la página.</p>}
        </div>
      </section>
      <StoreDiscovery stores={stores} region={browseRegion} filtered={filtered} error={storesError} totalProducts={totalProducts} />
    </>
  )
}
