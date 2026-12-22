"use client"

import * as React from "react"
import Link from "next/link"
import { ChatIcon, SearchIcon } from "@/components/brand/icons"
import { type RequestRegion } from "@/lib/geo"
import { BrowseLocationPicker } from "@/components/location/browse-location-picker"
import { StoreDiscovery } from "@/components/marketplace/store-discovery"
import { MobileSearch } from "@/components/marketplace/mobile-search"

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
  region,
  stores,
  totalProducts,
  initialQuery = "",
  selectedRegion,
  onRegionChange,
  availableStores,
  activeCategory,
  activeStore,
  storesError = false,
}: MarketplaceHeroBannerProps): React.JSX.Element {
  const [localRegion, setLocalRegion] = React.useState(region)
  const browseRegion = selectedRegion ?? localRegion
  const filter = { q: initialQuery, category: activeCategory, store: activeStore }
  const filtered = Boolean(initialQuery || activeCategory || activeStore)

  return (
    <>
      <section aria-labelledby="marketplace-title" className="border-b border-border/60">
        <div className="mx-auto max-w-[1440px] px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1 id="marketplace-title" className="sr-only">
              LANARK — Marketplace mayorista y directo
            </h1>

            <div className="min-w-0 shrink-0">
              <BrowseLocationPicker
                region={browseRegion}
                automaticRegion={region}
                stores={availableStores ?? stores}
                onChange={(choice) => {
                  setLocalRegion(choice)
                  onRegionChange?.(choice)
                }}
              />
            </div>

            <form
              action="/"
              method="GET"
              role="search"
              className="hidden min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border/80 bg-secondary/50 px-3 focus-within:border-foreground/40 sm:flex"
            >
              <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
              <input
                type="search"
                name="q"
                defaultValue={initialQuery}
                maxLength={160}
                placeholder="Buscar comercios o productos por nombre, marca o SKU"
                aria-label="Buscar comercios o productos"
                className="min-h-9 w-0 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              <button
                type="submit"
                className="min-h-8 shrink-0 rounded-md bg-foreground px-3.5 text-xs font-medium text-background transition-opacity hover:opacity-90"
              >
                Buscar
              </button>
            </form>

            <a
              href="#zonas-activas"
              className="hidden min-h-10 shrink-0 items-center rounded-lg px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground xl:inline-flex"
            >
              Mapa de zonas
            </a>

            <Link
              href="/app"
              className="hidden min-h-10 shrink-0 items-center gap-2 rounded-lg border border-border/70 px-3.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/40 hover:bg-secondary/50 lg:inline-flex"
            >
              <ChatIcon className="size-4 text-accent" />
              <span>Asistente</span>
            </Link>

            <div className="ml-auto sm:hidden">
              <MobileSearch filter={filter} />
            </div>
          </div>
        </div>
      </section>

      <StoreDiscovery
        stores={stores}
        region={browseRegion}
        filtered={filtered}
        error={storesError}
        totalProducts={totalProducts}
      />
    </>
  )
}
