"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowUpRightIcon, LocationIcon } from "@/components/brand/icons"
import type { HeroStore } from "@/components/marketplace-hero-banner"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { regionCountryName, type RequestRegion } from "@/lib/geo"
import { isInBrowseCity, rankDiscovery } from "./discovery"

function StoreList({ stores }: { stores: HeroStore[] }) {
  return (
    <ul
      tabIndex={0}
      aria-label="Comercios disponibles"
      className="no-scrollbar flex min-w-0 snap-x gap-3 overflow-x-auto pb-1 sm:grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
    >
      {stores.map((store) => (
        <li key={store.slug} className="w-[216px] min-w-0 shrink-0 snap-start sm:w-auto">
          <Link
            href={`/store/${store.slug}`}
            className="group flex items-center gap-3 rounded-lg border border-border/60 bg-card/50 px-3 py-2.5 transition-colors hover:border-foreground/30 hover:bg-card"
          >
            <StoreBrandLogo
              name={store.name}
              logoUrl={store.logoUrl}
              category={store.category}
              size="sm"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground group-hover:text-accent">
                {store.name}
              </span>
              {(store.city || store.category) && (
                <span className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground">
                  {store.city ? (
                    <>
                      <LocationIcon className="size-3 shrink-0" />
                      <span className="truncate">
                        {[store.city, store.country ? regionCountryName(store.country) : null]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </>
                  ) : (
                    <span className="truncate">{store.category}</span>
                  )}
                </span>
              )}
            </span>
            <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

export function StoreDiscovery({
  stores,
  region,
  filtered,
  error,
}: {
  stores: HeroStore[]
  region: RequestRegion
  filtered: boolean
  error: boolean
  totalProducts: number
}) {
  const [expanded, setExpanded] = useState(false)
  const ordered = rankDiscovery(stores, region, (store) => store)
  const local = ordered.filter((store) => isInBrowseCity(store, region))
  const others = ordered.filter((store) => !isInBrowseCity(store, region))
  const visibleStores = expanded ? ordered : ordered.slice(0, 10)
  const hiddenCount = ordered.length - visibleStores.length

  if (!error && stores.length === 0 && !filtered) return null

  return (
    <section
      id="stores"
      aria-labelledby="stores-title"
      className="mx-auto max-w-[1440px] px-4 pb-2 pt-4 sm:px-6 lg:px-8"
    >
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <h2
          id="stores-title"
          className="font-sans text-sm font-semibold tracking-tight text-foreground"
        >
          {filtered ? "Comercios en esta búsqueda" : "Comercios activos"}
        </h2>
        {local.length > 0 && others.length > 0 && !region.isDefaultFallback && (
          <span className="text-xs text-muted-foreground">
            {local.length} en {region.city} · {ordered.length} en total
          </span>
        )}
      </div>

      {error ? (
        <p role="status" className="rounded-lg border border-border p-4 text-xs text-muted-foreground">
          No pudimos cargar los comercios. Recarga la página para volver a intentarlo.
        </p>
      ) : stores.length === 0 ? (
        <p className="rounded-lg border border-border p-4 text-xs text-muted-foreground">
          No hay comercios en esta selección. Prueba otra búsqueda o limpia los filtros.
        </p>
      ) : (
        <>
          <StoreList stores={visibleStores} />
          {(hiddenCount > 0 || expanded) && (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
              className="mt-2 inline-flex min-h-9 items-center text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              {expanded ? "Mostrar menos" : `Ver ${hiddenCount} comercios más`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
