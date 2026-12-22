"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowUpRightIcon, CloseIcon } from "@/components/brand/icons"
import { ColombiaCoverageMap } from "@/components/location/colombia-coverage-map"
import { municipalityRegion } from "@/components/location/municipality-search"
import { MarketplaceHeroBanner } from "@/components/marketplace-hero-banner"
import { ProductRail } from "@/components/product-rail"
import {
  foldSpanishSearchText,
  matchesFoldedSearchTokens,
  tokenizeFoldedSearchQuery,
} from "@/domain/value-objects/catalog-search"
import type { CatalogFilterSlots } from "@/domain/value-objects/catalog-filter-slots"
import { HOME_RAIL_PREVIEW_LIMIT } from "@/domain/value-objects/store-visibility"
import { regionCountryName, type RequestRegion } from "@/lib/geo"
import type { MarketplaceData } from "./data"
import {
  discoveryHref,
  groupDiscoveryProducts,
  productPlace,
  rankDiscovery,
  type DiscoveryFilter,
} from "./discovery"

export function MarketplaceHome({
  data,
  initialRegion,
  filter,
}: {
  data: MarketplaceData
  initialRegion: RequestRegion
  filter: DiscoveryFilter
  initialSlots?: CatalogFilterSlots
}) {
  // Deliberately scoped to this mount; never mirror this state to storage/URL.
  const [region, setRegion] = React.useState(initialRegion)

  const rankedItems = rankDiscovery(data.items, region, productPlace)
  const foldedQuery = filter.q ? foldSpanishSearchText(filter.q) : ""
  const queryTokens = tokenizeFoldedSearchQuery(filter.q)
  const productStores = new Set(rankedItems.map((item) => item.store_slug).filter(Boolean))

  const stores = data.stores.filter((store) => {
    if (filter.store && store.slug !== filter.store) return false
    if (filter.category && !productStores.has(store.slug)) return false
    if (!foldedQuery) return true
    if (productStores.has(store.slug)) return true
    if (queryTokens.length > 0) {
      return matchesFoldedSearchTokens([store.name, store.category], queryTokens)
    }
    return foldSpanishSearchText(`${store.name} ${store.category ?? ""}`).includes(foldedQuery)
  })

  const hasSearch = Boolean(filter.q || filter.category || filter.store)
  // Always keep products separated by independent merchant store (never concatenate stores into a single mixed grid).
  const groups = groupDiscoveryProducts(rankedItems)

  const coverageBlock = data.coverage ? (
    <div id="zonas-activas" className="mx-auto max-w-[1440px] scroll-mt-24 px-4 pb-12 pt-4 sm:px-6 lg:px-8">
      <ColombiaCoverageMap
        coverage={data.coverage}
        selectedMunicipalityCode={region.municipalityCode ?? null}
        onSelectMunicipality={(municipality) => {
          if (!municipality) {
            setRegion(initialRegion)
            return
          }
          setRegion(
            municipalityRegion({
              code: municipality.municipalityCode,
              name: municipality.municipalityName,
              departmentCode: municipality.departmentCode,
              departmentName: municipality.departmentName,
            }),
          )
        }}
      />
    </div>
  ) : null

  return (
    <main id="main-content">
      <MarketplaceHeroBanner
        region={initialRegion}
        selectedRegion={region}
        onRegionChange={setRegion}
        stores={stores}
        availableStores={data.stores}
        categories={data.categories}
        totalProducts={data.total}
        initialQuery={filter.q}
        activeCategory={filter.category}
        activeStore={filter.store}
        storesError={data.storesError}
        categoriesError={data.categoriesError}
      />

      <section
        id="catalog"
        aria-label="Catálogo por comercio"
        className="mx-auto max-w-[1440px] scroll-mt-24 px-4 pb-8 pt-3 sm:px-6 lg:px-8"
      >
        {hasSearch && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/40 px-3.5 py-2.5">
            <p className="text-xs text-muted-foreground">
              {filter.q ? (
                <>
                  Resultados para <span className="font-medium text-foreground">&ldquo;{filter.q}&rdquo;</span>{" "}
                  agrupados por comercio · cada comercio gestiona su propio pedido.
                </>
              ) : (
                <>Resultados agrupados por comercio · cada comercio gestiona su propio pedido.</>
              )}
            </p>
            <Link
              href="/"
              className="inline-flex min-h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
            >
              <span>Limpiar búsqueda</span>
              <CloseIcon className="size-3.5 text-muted-foreground" />
            </Link>
          </div>
        )}

        {data.catalogError ? (
          <div role="status" className="rounded-xl border border-border bg-card p-6">
            <h3 className="text-base font-medium">No pudimos cargar los productos</h3>
            <p className="mt-1.5 text-sm text-muted-foreground">
              Tu búsqueda no se perdió. Vuelve a intentarlo para consultar los comercios.
            </p>
            <a
              href={discoveryHref(filter, {})}
              className="mt-4 inline-flex min-h-10 items-center rounded-lg border border-border px-4 text-sm"
            >
              Volver a intentar
            </a>
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 sm:p-8">
            <h3 className="font-serif text-2xl">
              {hasSearch ? "No encontramos coincidencias en los comercios activos." : "El catálogo está por llegar."}
            </h3>
            <p className="mt-2 text-sm text-muted-foreground">
              {hasSearch
                ? "Prueba con otro término o entra directamente a cualquiera de los comercios activos arriba."
                : "Cuando los comercios publiquen productos, aparecerán organizados aquí por tienda."}
            </p>
            {hasSearch ? (
              <Link
                href="/"
                className="mt-4 inline-flex min-h-10 items-center rounded-lg bg-foreground px-4 text-sm font-medium text-background"
              >
                Ver todos los comercios
              </Link>
            ) : (
              <Link
                href="/app"
                className="mt-4 inline-flex min-h-10 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground"
              >
                Consultar con el asistente
              </Link>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {groups.map((group) => {
              const product = group.items[0]
              const place = group.slug
                ? [
                    product.store_city,
                    product.store_country ? regionCountryName(product.store_country) : null,
                  ]
                    .filter(Boolean)
                    .join(", ")
                : null
              const storeTotal =
                (group.slug && data.storeTotals?.[group.slug]) || group.items.length
              const storeSearchHref =
                group.slug && filter.q
                  ? `/store/${group.slug}?q=${encodeURIComponent(filter.q)}`
                  : group.slug
                    ? `/store/${group.slug}`
                    : undefined

              return (
                <section
                  key={group.slug ?? "unlinked-catalog"}
                  aria-label={group.name}
                  data-shopfront={group.slug ?? "unlinked-catalog"}
                  className="min-w-0 border-t border-border/50 pt-5 first:border-t-0 first:pt-2"
                >
                  <div className="mb-3 flex items-baseline justify-between gap-3">
                    <div className="min-w-0">
                      {storeSearchHref ? (
                        <Link
                          href={storeSearchHref}
                          className="group inline-flex max-w-full items-baseline gap-2"
                        >
                          <h2 className="truncate font-sans text-base font-semibold tracking-tight text-foreground group-hover:text-accent sm:text-lg">
                            {group.name}
                          </h2>
                          {place && (
                            <span className="hidden text-xs text-muted-foreground sm:inline">
                              · {place}
                            </span>
                          )}
                        </Link>
                      ) : (
                        <h2 className="truncate font-sans text-base font-semibold tracking-tight text-foreground sm:text-lg">
                          {group.name}
                        </h2>
                      )}
                    </div>

                    {storeSearchHref && (
                      <Link
                        href={storeSearchHref}
                        className="inline-flex min-h-9 shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <span>Ver tienda</span>
                        <ArrowUpRightIcon className="size-3.5" />
                      </Link>
                    )}
                  </div>

                  <ProductRail
                    items={group.items}
                    label={`Productos: ${group.name}`}
                    limit={HOME_RAIL_PREVIEW_LIMIT}
                    total={storeTotal}
                    seeAllHref={storeSearchHref}
                    showStore={false}
                    className="min-w-0"
                  />
                </section>
              )
            })}
          </div>
        )}
      </section>

      {/* Dedicated, centered territory map below ALL store bands so it never hides or interrupts merchants */}
      {coverageBlock}
    </main>
  )
}
