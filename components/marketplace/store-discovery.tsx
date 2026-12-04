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
    <ul tabIndex={0} aria-label="Tiendas de esta selección" className="flex min-w-0 snap-x gap-x-6 overflow-x-auto pb-2 focus-visible:outline-2 focus-visible:outline-accent sm:grid sm:grid-cols-2 lg:grid-cols-3">
      {stores.map((store) => (
        <li key={store.slug} className="w-[240px] min-w-0 shrink-0 snap-start border-b border-border sm:w-auto">
          <Link href={`/store/${store.slug}`} className="group flex min-h-28 items-center gap-3 py-4 focus-visible:outline-2 focus-visible:outline-accent sm:gap-4">
            <StoreBrandLogo
              name={store.name}
              logoUrl={store.logoUrl}
              category={store.category}
              size="sm"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-medium text-foreground group-hover:text-accent">{store.name}</span>
              <span className="mt-1 block truncate text-sm text-muted-foreground">{store.category || "Catálogo disponible"}</span>
              {(store.city || store.country) && <span className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><LocationIcon className="size-3.5 shrink-0" /><span className="truncate">{[store.city, store.country ? regionCountryName(store.country) : null].filter(Boolean).join(", ")}</span></span>}
            </span>
            <ArrowUpRightIcon className="size-5 shrink-0 text-muted-foreground group-hover:text-accent" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

export function StoreDiscovery({
  stores, region, filtered, error, totalProducts,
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
  const knownCity = !region.isDefaultFallback
  const localPreview = expanded ? local : local.slice(0, others.length ? 3 : 6)
  const otherPreview = expanded ? others : others.slice(0, local.length ? 3 : 6)
  const hiddenCount = stores.length - localPreview.length - otherPreview.length
  return (
    <section id="stores" aria-labelledby="stores-title" className="mx-auto max-w-7xl px-4 pb-3 pt-7 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="stores-title" className="font-serif text-3xl tracking-tight">{filtered ? "Tiendas para tu búsqueda" : "Entra. Mira. Encuentra."}</h2>
        <a href="#catalog" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground">Ver productos {totalProducts > 0 && <span className="tabular-nums">({totalProducts})</span>} <ArrowUpRightIcon className="size-4" /></a>
      </div>
      <p className="mb-3 text-sm leading-relaxed text-muted-foreground">Explora catálogos activos y condiciones de entrega.</p>
      {error ? (
        <p role="status" className="rounded-xl border border-border p-5 text-sm text-muted-foreground">No pudimos cargar las tiendas. Recarga la página para volver a intentarlo; el catálogo se muestra abajo si está disponible.</p>
      ) : stores.length === 0 ? (
        <p className="rounded-xl border border-border p-5 text-sm text-muted-foreground">{filtered ? "No hay tiendas en esta selección. Prueba otra búsqueda o quita los filtros." : "Aún no hay tiendas publicadas en esta selección. Vuelve más tarde para explorar sus catálogos."}</p>
      ) : (
        <>
          {local.length > 0 && (
            <div>
              <h3 className="mt-3 text-sm font-medium text-accent">Tiendas en {region.city}</h3>
              <StoreList stores={localPreview} />
            </div>
          )}
          {others.length > 0 && (
            <div className={local.length ? "mt-5" : ""}>
              <h3 className="text-sm font-medium text-foreground">{knownCity ? "Más tiendas en Colombia" : "Tiendas para descubrir"}</h3>
              {knownCity && local.length === 0 && <p role="status" className="mt-1 text-sm text-muted-foreground">No hay coincidencias con {region.city} en esta selección. Explora también estos catálogos.</p>}
              <StoreList stores={otherPreview} />
            </div>
          )}
          {(hiddenCount > 0 || expanded) && (
            <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="mt-3 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">
              {expanded ? "Mostrar menos tiendas" : `Ver ${hiddenCount} tiendas más`}
            </button>
          )}
          {stores.length > 1 && <p className="mt-2 text-xs text-muted-foreground sm:hidden">Desliza para explorar las tiendas.</p>}
        </>
      )}
    </section>
  )
}
