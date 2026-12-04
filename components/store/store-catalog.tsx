"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { ProductRail } from "@/components/product-rail"
import { ProductTile } from "@/components/product-tile"
import { buildAisles } from "@/components/store/aisles"
import type { Product } from "@/lib/types"

const labels = { offers: "", offersShort: "", rest: "Otros productos", restShort: "Otros", everything: "Productos" }
const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es")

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
  const needle = normalize(search.trim())
  const visible = (selected?.items ?? products).filter((product) =>
    normalize([product.title, product.brand, product.category].filter(Boolean).join(" ")).includes(needle),
  )
  const grouped = !needle && !selected && products.length > 8 && aisles.length > 1

  return (
    <section aria-label={`Catálogo de ${storeName}`} className="min-w-0 border-t border-border [&_.catalog-tile>div]:min-w-0 [&_.catalog-tile>div>p:first-of-type]:min-h-14 [&_.tile-price]:min-w-0 [&_.tile-price]:max-w-full [&_.tile-price]:text-xl [&_.tile-price]:[overflow-wrap:anywhere] sm:[&_.tile-price]:text-2xl [&_.tile-price+span]:basis-full [&_.tile-price+span]:leading-4">
      <div className="flex flex-col gap-4 py-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-serif text-3xl sm:text-4xl">Elige lo que necesitas.</h2>
          <p aria-live="polite" className="mt-2 text-sm text-muted-foreground">
            {needle || selected ? `${visible.length} de ${products.length}` : products.length} {products.length === 1 ? "producto" : "productos"}
            {selected ? ` · ${selected.title}` : ""}
          </p>
        </div>
        {products.length > 0 && (
          <div className="w-full sm:w-80">
            <label htmlFor="store-search" className="mb-2 block text-sm text-muted-foreground">Buscar en esta tienda</label>
            <input id="store-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Nombre, marca o categoría"
              className="min-h-12 w-full rounded-lg border border-border bg-secondary px-4 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-accent" />
          </div>
        )}
      </div>
      {aisles.length > 1 && (
        <nav aria-label="Categorías de la tienda" className="mb-6 flex gap-2 overflow-x-auto pb-2">
          {[{ key: "", title: "Todo", count: products.length }, ...aisles.map((aisle) => ({ key: aisle.key, title: aisle.shortTitle, count: aisle.items.length }))].map((item) => (
            <button key={item.key} type="button" aria-pressed={category === item.key} onClick={() => setCategory(item.key)}
              className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-accent ${category === item.key ? "border-accent bg-accent text-accent-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
              {item.title}<span className="tabular-nums opacity-70">{item.count}</span>
            </button>
          ))}
        </nav>
      )}
      {products.length === 0 ? (
        <div className="border-t border-border py-12">
          <h3 className="font-serif text-3xl">Esta tienda aún no tiene productos publicados.</h3>
          <p className="mt-3 text-base text-muted-foreground">Puedes seguir explorando otras tiendas del mercado.</p>
          <Link href="/" className="mt-5 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">Volver al mercado</Link>
        </div>
      ) : visible.length === 0 ? (
        <div className="border-t border-border py-12">
          <h3 className="font-serif text-3xl">No encontramos productos con esos filtros.</h3>
          <p className="mt-3 text-base text-muted-foreground">Prueba otro nombre o vuelve a ver el catálogo completo.</p>
          <button type="button" onClick={() => { setSearch(""); setCategory("") }} className="mt-5 min-h-11 text-sm text-accent underline underline-offset-4">Limpiar filtros</button>
        </div>
      ) : grouped ? (
        <div className="space-y-8">
          {aisles.map((aisle) => (
            <ProductRail key={aisle.key} items={aisle.items} title={aisle.title}
              id={aisle.anchor} showStore={false} headingLevel={3} layout="grid" />
          ))}
        </div>
      ) : (
        <ul className={`grid min-w-0 gap-x-3 gap-y-8 py-2 sm:gap-x-6 ${visible.length === 1 ? "mx-auto max-w-80 grid-cols-1" : visible.length === 2 ? "mx-auto max-w-2xl grid-cols-2" : visible.length === 3 ? "grid-cols-2 md:grid-cols-3" : "grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"}`}>
          {visible.map((product, index) => (
            <li key={product.id} className="min-w-0">
              <ProductTile product={product} size={visible.length === 1 ? "feature" : "grid"}
                showStore={false} eager={index < 3}
                className="min-w-0 [&_[data-tile-media]]:aspect-[4/3]" />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
