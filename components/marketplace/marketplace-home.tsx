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
import { resolveCanonicalMarketplaceCategory } from "@/domain/value-objects/marketplace-taxonomy"
import { regionCountryName, type RequestRegion } from "@/lib/geo"
import type { MarketplaceData } from "./data"
import {
  discoveryHref, groupDiscoveryProducts, productPlace, rankDiscovery,
  type DiscoveryFilter,
} from "./discovery"

export function MarketplaceHome({
  data, initialRegion, filter,
}: {
  data: MarketplaceData
  initialRegion: RequestRegion
  filter: DiscoveryFilter
}) {
  // Deliberately scoped to this mount; never mirror this state to storage/URL.
  const [region, setRegion] = React.useState(initialRegion)
  const items = rankDiscovery(data.items, region, productPlace)
  const foldedQuery = filter.q ? foldSpanishSearchText(filter.q) : ""
  const queryTokens = tokenizeFoldedSearchQuery(filter.q)
  const productStores = new Set(items.map((item) => item.store_slug).filter(Boolean))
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
  const activeStore = data.stores.find((store) => store.slug === filter.store)
  const activeCategoryCanonical = filter.category
    ? resolveCanonicalMarketplaceCategory(filter.category)
    : null
  const foldedActiveCategory = filter.category ? foldSpanishSearchText(filter.category) : ""
  const activeCategoryLabel = filter.category
    ? data.categories.find((category) => {
        if (category.name === filter.category) return true
        const categoryKey =
          category.key ?? resolveCanonicalMarketplaceCategory(category.name)?.key ?? null
        if (activeCategoryCanonical && categoryKey && activeCategoryCanonical.key === categoryKey) {
          return true
        }
        return (
          foldedActiveCategory.length > 0 &&
          foldSpanishSearchText(category.name) === foldedActiveCategory
        )
      })?.name ?? filter.category
    : undefined
  const hasFilters = Boolean(filter.q || filter.category || filter.store)
  const groups = groupDiscoveryProducts(items)
  return (
    <main id="main-content">
      <MarketplaceHeroBanner region={initialRegion} selectedRegion={region} onRegionChange={setRegion} stores={stores} availableStores={data.stores} categories={data.categories} totalProducts={data.total} initialQuery={filter.q} activeCategory={filter.category} activeStore={filter.store} storesError={data.storesError} categoriesError={data.categoriesError} />
      <section id="catalog" aria-labelledby="catalog-title" className="mx-auto max-w-7xl scroll-mt-24 px-4 pb-12 pt-7 sm:px-6 lg:px-8">
        {data.coverage && (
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
        )}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="catalog-title" className="font-serif text-3xl tracking-tight sm:text-4xl">{hasFilters ? "Lo que estás buscando" : "Los productos, tienda por tienda."}</h2>
            <p aria-live="polite" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {region.isDefaultFallback
                ? "Explora el catálogo publicado por cada tienda."
                : `Primero las coincidencias con ${region.city}; después, otras ubicaciones.`}
            </p>
          </div>
          {!data.catalogError && <span className="text-sm tabular-nums text-muted-foreground">{items.length < data.total ? `${items.length} de ${data.total}` : items.length} productos</span>}
        </div>
        {hasFilters && (
          <div className="mb-5 flex flex-wrap items-center gap-2" aria-label="Filtros activos">
            {(["q", "category", "store"] as const).map((key) => {
              if (!filter[key]) return null
              const chipLabel =
                key === "store"
                  ? activeStore?.name ?? filter[key]
                  : key === "category"
                    ? activeCategoryLabel ?? filter[key]
                    : filter[key]
              return (
                <Link key={key} href={discoveryHref(filter, { [key]: undefined })} className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-border px-3 text-sm hover:border-accent" aria-label={`Quitar filtro ${chipLabel}`}>
                  <span className="truncate">{chipLabel}</span><CloseIcon className="size-4 shrink-0" />
                </Link>
              )
            })}
            <Link href="/" className="inline-flex min-h-11 items-center px-3 text-sm text-accent underline underline-offset-4">Limpiar filtros</Link>
          </div>
        )}
        {data.catalogError ? (
          <div role="status" className="rounded-xl border border-border bg-card p-6">
            <h3 className="text-lg font-medium">No pudimos cargar los productos</h3>
            <p className="mt-2 text-sm text-muted-foreground">Tu búsqueda no se perdió. Vuelve a intentarlo para consultar el catálogo.</p>
            <a href={discoveryHref(filter, {})} className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm">Volver a intentar</a>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 sm:p-8">
            <h3 className="font-serif text-2xl">{hasFilters ? "No encontramos productos con estos filtros." : "El catálogo está por llegar."}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{hasFilters ? "Prueba otra palabra o explora los catálogos de las tiendas de arriba." : "Cuando las tiendas publiquen productos, podrás encontrarlos aquí."}</p>
            <Link href={hasFilters ? "/" : "/app"} className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground">{hasFilters ? "Ver todo el catálogo" : "Continuar con el agente"}</Link>
          </div>
        ) : hasFilters ? (
          <ProductRail items={items} layout="grid" label="Resultados de la búsqueda" />
        ) : (
          <div>
            {groups.map((group) => {
              const product = group.items[0]
              const place = group.slug
                ? [product.store_city, product.store_country ? regionCountryName(product.store_country) : null].filter(Boolean).join(", ")
                : null
              return (
                <section key={group.slug ?? "unlinked-catalog"} aria-label={group.name} data-shopfront={group.slug ?? "unlinked-catalog"} className="grid min-w-0 grid-cols-1 gap-3 border-t border-border py-5 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-8 lg:py-6">
                  <div className="flex min-w-0 items-start justify-between gap-4 lg:block">
                    <div className="min-w-0">
                      <h3 className="break-words font-serif text-2xl leading-tight text-foreground lg:text-3xl">{group.name}</h3>
                      <p className="mt-1 text-sm tabular-nums text-muted-foreground">
                        {place && <span>{place} · </span>}{group.items.length} {group.items.length === 1 ? "producto" : "productos"}
                      </p>
                      {!group.slug && <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">Estos productos aún no tienen una tienda enlazada. Consulta los detalles de cada uno.</p>}
                    </div>
                    {group.slug && <Link href={`/store/${group.slug}`} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 text-sm text-accent underline underline-offset-4 lg:mt-3">Ver tienda <ArrowUpRightIcon className="size-4" /></Link>}
                  </div>
                  <div className="min-w-0">
                    <ProductRail items={group.items} label={`Productos: ${group.name}`} showStore={false} className="min-w-0 [--rail-cell-width:clamp(11rem,58vw,13.5rem)] [--rail-gap:1rem] [--rail-bleed:0px]" />
                  </div>
                </section>
              )
            })}
          </div>
        )}
        {items.length < data.total && <p className="mt-5 text-sm text-muted-foreground">Esta selección muestra hasta 48 productos. Usa la búsqueda o las categorías para afinar los resultados; entra a una tienda para ver su catálogo.</p>}
      </section>
    </main>
  )
}
