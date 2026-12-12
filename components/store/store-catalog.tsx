"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { ProductTile, type ProductTileSize } from "@/components/product-tile"
import { buildAisles, type AisleLabels } from "@/components/store/aisles"
import {
  matchesFoldedSearchTokens,
  tokenizeFoldedSearchQuery,
} from "@/domain/value-objects/catalog-search"
import {
  clusterProductVariants,
  type ProductVariantCluster,
} from "@/domain/value-objects/store-aisle-algorithm"
import type { Product } from "@/lib/types"

const labels: AisleLabels = {
  offers: "",
  offersShort: "",
  rest: "Más productos",
  restShort: "Más productos",
  everything: "Catálogo",
}

interface VariantClusterCardProps {
  cluster: ProductVariantCluster<Product>
  size: ProductTileSize
  eager: boolean
}

function VariantClusterCard({ cluster, size, eager }: VariantClusterCardProps) {
  const [selectedVariantId, setSelectedVariantId] = useState(cluster.primary.id)

  if (cluster.variants.length === 1) {
    return (
      <ProductTile
        product={cluster.primary}
        size={size}
        showStore={false}
        eager={eager}
        className="min-w-0 [&_[data-tile-media]]:aspect-[4/3]"
      />
    )
  }

  const activeProduct =
    cluster.variants.find((entry) => entry.product.id === selectedVariantId)
      ?.product ?? cluster.primary

  return (
    <div className="flex h-full min-w-0 flex-col">
      <ProductTile
        product={activeProduct}
        size={size}
        showStore={false}
        eager={eager}
        className="min-w-0 flex-1 [&_[data-tile-media]]:aspect-[4/3]"
      />
      <div
        role="radiogroup"
        aria-label="Variantes disponibles"
        className="mt-2.5 flex flex-wrap gap-1.5 border-t border-border pt-2.5"
      >
        {cluster.variants.map((entry) => {
          const isSelected = entry.product.id === activeProduct.id
          return (
            <button
              key={entry.product.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              onClick={() => setSelectedVariantId(entry.product.id)}
              className={`min-h-8 border px-2.5 py-1 text-xs font-medium tracking-tight transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                isSelected
                  ? "border-accent text-foreground"
                  : "border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground"
              }`}
            >
              {entry.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function StoreCatalog({ products, storeName, initialAisle = "", initialSearch = "" }: {
  products: Product[]
  storeName: string
  initialAisle?: string
  initialSearch?: string
}) {
  const aisles = useMemo(() => buildAisles(products, labels), [products])
  const [search, setSearch] = useState(initialSearch)
  const [category, setCategory] = useState(aisles.some((aisle) => aisle.key === initialAisle) ? initialAisle : "")
  const selected = aisles.find((aisle) => aisle.key === category)
  const queryTokens = useMemo(() => tokenizeFoldedSearchQuery(search), [search])
  const hasSearch = queryTokens.length > 0
  const visible = useMemo(
    () =>
      (selected?.items ?? products).filter((product) =>
        matchesFoldedSearchTokens(
          [
            product.title,
            product.brand,
            product.category,
            product.sku,
            product.variant,
          ],
          queryTokens,
        ),
      ),
    [selected, products, queryTokens],
  )
  const visibleClusters = useMemo(
    () => clusterProductVariants(visible),
    [visible],
  )

  return (
    <section aria-label={`Catálogo de ${storeName}`} className="min-w-0 border-t border-border [&_.catalog-tile>div]:min-w-0 [&_.catalog-tile>div>p:first-of-type]:min-h-14 [&_.tile-price]:min-w-0 [&_.tile-price]:max-w-full [&_.tile-price]:text-xl [&_.tile-price]:[overflow-wrap:anywhere] sm:[&_.tile-price]:text-2xl [&_.tile-price+span]:basis-full [&_.tile-price+span]:leading-4">
      <div className="flex flex-col gap-4 py-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-serif text-3xl sm:text-4xl">Elige lo que necesitas.</h2>
          <p aria-live="polite" className="mt-2 text-sm text-muted-foreground">
            {hasSearch || selected ? `${visible.length} de ${products.length}` : products.length} {products.length === 1 ? "producto" : "productos"}
            {selected ? ` · ${selected.title}` : ""}
          </p>
        </div>
        {products.length > 0 && (
          <div className="w-full sm:w-80">
            <label htmlFor="store-search" className="mb-2 block text-sm text-muted-foreground">Buscar en esta tienda</label>
            <input id="store-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Nombre, marca, categoría o variante"
              className="min-h-12 w-full rounded-lg border border-border bg-secondary px-4 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-accent" />
          </div>
        )}
      </div>
      {aisles.length > 1 && (
        <nav aria-label="Categorías de la tienda" className="no-scrollbar mb-6 flex gap-6 overflow-x-auto border-b border-border">
          {[{ key: "", title: "Todo", count: products.length }, ...aisles.map((aisle) => ({ key: aisle.key, title: aisle.shortTitle, count: aisle.items.length }))].map((item) => {
            const isActive = category === item.key
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={isActive}
                onClick={() => setCategory(item.key)}
                className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 pb-2 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                  isActive
                    ? "border-accent font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {item.title}
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              </button>
            )
          })}
        </nav>
      )}
      {products.length === 0 ? (
        <div className="border-t border-border py-12">
          <h3 className="font-serif text-3xl">Esta tienda aún no tiene productos publicados.</h3>
          <p className="mt-3 text-base text-muted-foreground">Puedes seguir explorando otras tiendas del mercado.</p>
          <Link href="/" className="mt-5 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">Volver al mercado</Link>
        </div>
      ) : visibleClusters.length === 0 ? (
        <div className="border-t border-border py-12">
          <h3 className="font-serif text-3xl">No encontramos productos con esos filtros.</h3>
          <p className="mt-3 text-base text-muted-foreground">Prueba otro nombre o vuelve a ver el catálogo completo.</p>
          <button type="button" onClick={() => { setSearch(""); setCategory("") }} className="mt-5 min-h-11 text-sm text-accent underline underline-offset-4">Limpiar filtros</button>
        </div>
      ) : (
        <ul className={`grid min-w-0 gap-x-3 gap-y-8 py-2 sm:gap-x-6 ${visibleClusters.length === 1 ? "mx-auto max-w-80 grid-cols-1" : visibleClusters.length === 2 ? "mx-auto max-w-2xl grid-cols-2" : visibleClusters.length === 3 ? "grid-cols-2 md:grid-cols-3" : "grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"}`}>
          {visibleClusters.map((cluster, index) => (
            <li key={cluster.clusterKey} className="min-w-0">
              <VariantClusterCard
                cluster={cluster}
                size={visibleClusters.length === 1 ? "feature" : "grid"}
                eager={index < 3}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
