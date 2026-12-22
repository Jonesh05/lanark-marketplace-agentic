"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRightIcon, CloseIcon, SearchIcon } from "@/components/brand/icons"
import { ProductTile, type ProductTileSize } from "@/components/product-tile"
import { ProductRail } from "@/components/product-rail"
import {
  MobileStoreCategoryStrip,
  StoreCategoryRail,
} from "@/components/store/store-category-rail"
import { useCart } from "@/components/cart/cart-provider"
import {
  matchesFoldedSearchTokens,
  tokenizeFoldedSearchQuery,
} from "@/domain/value-objects/catalog-search"
import {
  applyCatalogFilterSlots,
  buildStoreCatalogUrl,
  countActiveCatalogFilters,
  type CatalogFilterSlots,
  type CatalogSortOption,
} from "@/domain/value-objects/catalog-filter-slots"
import {
  buildStoreNavigationTree,
  type StoreSectionKey,
} from "@/domain/value-objects/store-navigation-tree"
import {
  clusterProductVariants,
  type ProductVariantCluster,
} from "@/domain/value-objects/store-aisle-algorithm"
import { formatLocalCatalogPrice } from "@/lib/catalog-price"
import type { Product } from "@/lib/types"
import { cn } from "@/lib/utils"

const SORT_OPTIONS: ReadonlyArray<{ value: CatalogSortOption; label: string }> = [
  { value: "relevance", label: "Relevancia" },
  { value: "price_asc", label: "Menor precio" },
  { value: "price_desc", label: "Mayor precio" },
  { value: "discount_desc", label: "Mayor descuento" },
  { value: "newest", label: "Más recientes" },
]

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
        className="min-w-0"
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
        className="min-w-0 flex-1"
      />
      <div
        role="radiogroup"
        aria-label="Variantes disponibles"
        className="mt-2 flex flex-wrap gap-1 border-t border-border/50 pt-2"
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
              className={`min-h-7 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                isSelected
                  ? "bg-foreground text-background"
                  : "bg-secondary/60 text-muted-foreground hover:text-foreground"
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

export function StoreCatalog({
  products,
  storeName,
  storeSlug,
  initialSlots,
  initialAisle = "",
  initialSearch = "",
}: {
  products: Product[]
  storeName: string
  storeSlug?: string
  initialSlots?: CatalogFilterSlots
  initialAisle?: string
  initialSearch?: string
}) {
  const cart = useCart()
  const navTree = useMemo(() => buildStoreNavigationTree(products), [products])

  const initialCategoryKey = useMemo(() => {
    const candidate = initialSlots?.category ?? initialAisle
    if (!candidate) return undefined
    const matched = navTree.categories.find(
      (cat) =>
        cat.key === candidate ||
        cat.label.toLowerCase() === candidate.toLowerCase(),
    )
    return matched?.key
  }, [navTree.categories, initialAisle, initialSlots?.category])

  const [slots, setSlots] = useState<CatalogFilterSlots>(() => ({
    ...(initialSlots ?? {}),
    q: initialSlots?.q ?? (initialSearch || undefined),
    category: initialCategoryKey,
  }))
  const [searchDraft, setSearchDraft] = useState(slots.q ?? "")
  const [viewMode, setViewMode] = useState<"shelves" | "grid">("shelves")
  const [priceMenuOpen, setPriceMenuOpen] = useState(false)
  const [minDraft, setMinDraft] = useState(slots.minPriceCop ? String(slots.minPriceCop) : "")
  const [maxDraft, setMaxDraft] = useState(slots.maxPriceCop ? String(slots.maxPriceCop) : "")
  const priceMenuRef = useRef<HTMLDivElement>(null)

  // Close price popover on outside click
  useEffect(() => {
    if (!priceMenuOpen) return
    const handleClick = (event: MouseEvent) => {
      if (priceMenuRef.current && !priceMenuRef.current.contains(event.target as Node)) {
        setPriceMenuOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClick)
    return () => document.removeEventListener("mousedown", handleClick)
  }, [priceMenuOpen])

  // Sync URL cleanly via window.history.replaceState (zero Next RSC re-mount, zero focus loss!)
  useEffect(() => {
    if (!storeSlug || typeof window === "undefined") return
    const target = buildStoreCatalogUrl(storeSlug, slots)
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState(window.history.state, "", target)
    }
  }, [slots, storeSlug])

  // Debounce search input so typing stays instant with zero jank
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const normalized = searchDraft.trim() || undefined
      setSlots((prev) => (prev.q === normalized ? prev : { ...prev, q: normalized }))
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchDraft])

  const updateSlots = useCallback((patch: Partial<CatalogFilterSlots>) => {
    setSlots((prev) => ({ ...prev, ...patch }))
  }, [])

  const handleResetAll = useCallback(() => {
    setSearchDraft("")
    setMinDraft("")
    setMaxDraft("")
    setSlots({})
  }, [])

  const handleSelectAll = useCallback(() => {
    setSlots((prev) => ({
      ...prev,
      section: undefined,
      category: undefined,
      subcategory: undefined,
    }))
  }, [])

  const handleSelectSection = useCallback((sectionKey: StoreSectionKey) => {
    setSlots((prev) => ({
      ...prev,
      section: prev.section === sectionKey ? undefined : sectionKey,
      category: undefined,
      subcategory: undefined,
      onSale: sectionKey === "offers" ? undefined : prev.onSale,
    }))
  }, [])

  const handleSelectCategory = useCallback(
    (categoryKey: string, subcategoryKey?: string) => {
      setSlots((prev) => ({
        ...prev,
        section: undefined,
        category: categoryKey,
        subcategory: subcategoryKey,
      }))
    },
    [],
  )

  const selectedSection = navTree.sections.find((s) => s.key === slots.section)
  const selectedCategory = navTree.categories.find((c) => c.key === slots.category)
  const selectedSubcategory = selectedCategory?.subcategories.find(
    (sub) => sub.key === slots.subcategory,
  )

  const queryTokens = useMemo(
    () => tokenizeFoldedSearchQuery(slots.q ?? ""),
    [slots.q],
  )

  const activeFilterCount = countActiveCatalogFilters(slots)
  const isFilteredMode = activeFilterCount > 0 || viewMode === "grid" || !navTree.shouldUseExplorationShelves

  const visibleProducts = useMemo(() => {
    let base: readonly Product[] = products
    if (selectedSection) {
      base = selectedSection.items
    } else if (selectedSubcategory) {
      base = selectedSubcategory.items
    } else if (selectedCategory) {
      base = selectedCategory.items
    }

    const bySearch =
      queryTokens.length === 0
        ? base
        : base.filter((product) =>
            matchesFoldedSearchTokens(
              [
                product.title,
                product.brand,
                product.category,
                product.subcategory,
                product.sku,
                product.variant,
              ],
              queryTokens,
            ),
          )

    return applyCatalogFilterSlots(bySearch, slots)
  }, [products, selectedSection, selectedCategory, selectedSubcategory, queryTokens, slots])

  const visibleClusters = useMemo(
    () => clusterProductVariants(visibleProducts),
    [visibleProducts],
  )

  // Live subtotal for THIS store inside the buyer's cart (zero extra fetches)
  const storeCartSummary = useMemo(() => {
    if (!cart) return null
    let units = 0
    let subtotalCents = 0
    let lineCount = 0
    for (const product of products) {
      const qty = cart.getQuantity(product.id)
      if (qty > 0) {
        lineCount += 1
        units += qty
        subtotalCents += product.price_cents * qty
      }
    }
    if (units <= 0) return null
    return { lineCount, units, subtotalCents }
  }, [cart, products])

  const activeChips = useMemo(() => {
    const list: Array<{ label: string; onClear: () => void }> = []
    if (slots.q) {
      list.push({
        label: `"${slots.q}"`,
        onClear: () => {
          setSearchDraft("")
          updateSlots({ q: undefined })
        },
      })
    }
    if (selectedSection) {
      list.push({
        label: selectedSection.label,
        onClear: () => updateSlots({ section: undefined }),
      })
    }
    if (selectedCategory) {
      list.push({
        label: selectedCategory.label,
        onClear: () => updateSlots({ category: undefined, subcategory: undefined }),
      })
    }
    if (selectedSubcategory) {
      list.push({
        label: selectedSubcategory.label,
        onClear: () => updateSlots({ subcategory: undefined }),
      })
    }
    if (slots.onSale) {
      list.push({
        label: "Con descuento",
        onClear: () => updateSlots({ onSale: undefined }),
      })
    }
    if (slots.inStock) {
      list.push({
        label: "Solo disponibles",
        onClear: () => updateSlots({ inStock: undefined }),
      })
    }
    if (slots.minPriceCop) {
      list.push({
        label: `Desde $${slots.minPriceCop.toLocaleString("es-CO")}`,
        onClear: () => {
          setMinDraft("")
          updateSlots({ minPriceCop: undefined })
        },
      })
    }
    if (slots.maxPriceCop) {
      list.push({
        label: `Hasta $${slots.maxPriceCop.toLocaleString("es-CO")}`,
        onClear: () => {
          setMaxDraft("")
          updateSlots({ maxPriceCop: undefined })
        },
      })
    }
    if (slots.sort && slots.sort !== "relevance") {
      const sortLabel = SORT_OPTIONS.find((s) => s.value === slots.sort)?.label ?? slots.sort
      list.push({
        label: sortLabel,
        onClear: () => updateSlots({ sort: undefined }),
      })
    }
    return list
  }, [slots, selectedSection, selectedCategory, selectedSubcategory, updateSlots])

  const headingTitle = selectedSubcategory
    ? selectedSubcategory.label
    : selectedCategory
      ? selectedCategory.label
      : selectedSection
        ? selectedSection.label
        : storeName

  return (
    <div className="md:grid md:grid-cols-[232px_minmax(0,1fr)] md:items-start md:gap-7 lg:grid-cols-[256px_minmax(0,1fr)] lg:gap-8">
      {/* Desktop Left Visual Category Rail (100% pure navigation — zero shadcn form bloat) */}
      {products.length > 0 && (
        <aside className="hidden md:block md:sticky md:top-20 md:max-h-[calc(100svh-6rem)] md:overflow-y-auto md:border-r md:border-border/40 md:pr-4">
          <StoreCategoryRail
            sections={navTree.sections}
            categories={navTree.categories}
            activeSection={slots.section}
            activeCategory={slots.category}
            activeSubcategory={slots.subcategory}
            onSelectAll={handleSelectAll}
            onSelectSection={handleSelectSection}
            onSelectCategory={handleSelectCategory}
          />
        </aside>
      )}

      {/* Right Content Pane: Horizontal Utility Bar + Shelves (Exploration) or Dense Grid (Filtered) */}
      <section aria-label={`Catálogo de ${storeName}`} className="min-w-0">
        {products.length > 0 && (
          <>
            <MobileStoreCategoryStrip
              sections={navTree.sections}
              categories={navTree.categories}
              activeSection={slots.section}
              activeCategory={slots.category}
              onSelectAll={handleSelectAll}
              onSelectSection={handleSelectSection}
              onSelectCategory={(catKey) => handleSelectCategory(catKey)}
            />

            {/* Sleek Horizontal Utility Bar: Search + Calm Filter Pills + Sort (zero shadcn sidebar clutter) */}
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder={`Buscar en ${storeName} (nombre, marca o SKU)`}
                  aria-label={`Buscar productos en ${storeName}`}
                  className="h-10 w-full rounded-xl bg-secondary/55 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:bg-secondary/80 focus:outline-none focus:ring-1 focus:ring-foreground/30"
                />
              </div>

              {navTree.discountedCount > 0 && (
                <button
                  type="button"
                  aria-pressed={Boolean(slots.onSale)}
                  onClick={() => updateSlots({ onSale: slots.onSale ? undefined : true })}
                  className={cn(
                    "h-10 shrink-0 rounded-xl px-3.5 text-xs font-medium transition-colors",
                    slots.onSale
                      ? "bg-foreground text-background"
                      : "bg-secondary/55 text-foreground/85 hover:bg-secondary",
                  )}
                >
                  Con descuento
                </button>
              )}

              <button
                type="button"
                aria-pressed={Boolean(slots.inStock)}
                onClick={() => updateSlots({ inStock: slots.inStock ? undefined : true })}
                className={cn(
                  "h-10 shrink-0 rounded-xl px-3.5 text-xs font-medium transition-colors",
                  slots.inStock
                    ? "bg-foreground text-background"
                    : "bg-secondary/55 text-foreground/85 hover:bg-secondary",
                )}
              >
                Disponibles
              </button>

              {/* Compact Price Popover */}
              <div ref={priceMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={priceMenuOpen}
                  onClick={() => setPriceMenuOpen((o) => !o)}
                  className={cn(
                    "h-10 shrink-0 rounded-xl px-3.5 text-xs font-medium transition-colors",
                    slots.minPriceCop || slots.maxPriceCop
                      ? "bg-foreground text-background"
                      : "bg-secondary/55 text-foreground/85 hover:bg-secondary",
                  )}
                >
                  Precio ▾
                </button>
                {priceMenuOpen && (
                  <div className="absolute right-0 top-12 z-30 w-64 rounded-xl border border-border/70 bg-card p-3.5 shadow-xl">
                    <p className="mb-2 text-xs font-medium text-muted-foreground">
                      Rango en pesos (COP)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="Mínimo"
                        value={minDraft}
                        onChange={(e) => setMinDraft(e.target.value.replace(/[^\d]/g, ""))}
                        className="h-9 rounded-lg bg-secondary/70 px-2.5 text-xs tabular-nums text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/30"
                      />
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="Máximo"
                        value={maxDraft}
                        onChange={(e) => setMaxDraft(e.target.value.replace(/[^\d]/g, ""))}
                        className="h-9 rounded-lg bg-secondary/70 px-2.5 text-xs tabular-nums text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/30"
                      />
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setMinDraft("")
                          setMaxDraft("")
                          updateSlots({ minPriceCop: undefined, maxPriceCop: undefined })
                          setPriceMenuOpen(false)
                        }}
                        className="text-xs text-muted-foreground hover:text-foreground"
                      >
                        Limpiar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const min = minDraft ? Number.parseInt(minDraft, 10) : undefined
                          const max = maxDraft ? Number.parseInt(maxDraft, 10) : undefined
                          updateSlots({
                            minPriceCop: min && min > 0 ? min : undefined,
                            maxPriceCop: max && max > 0 ? max : undefined,
                          })
                          setPriceMenuOpen(false)
                        }}
                        className="rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background"
                      >
                        Aplicar
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <label className="sr-only" htmlFor="store-sort-select">
                Ordenar productos
              </label>
              <select
                id="store-sort-select"
                value={slots.sort ?? "relevance"}
                onChange={(e) => {
                  const val = e.target.value as CatalogSortOption
                  updateSlots({ sort: val === "relevance" ? undefined : val })
                }}
                className="h-10 shrink-0 rounded-xl bg-secondary/55 px-3 text-xs font-medium text-foreground/90 hover:bg-secondary focus:outline-none focus:ring-1 focus:ring-foreground/30"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-card text-foreground">
                    {opt.label}
                  </option>
                ))}
              </select>

              {navTree.shouldUseExplorationShelves && activeFilterCount === 0 && (
                <div
                  role="group"
                  aria-label="Modo de vista"
                  className="hidden items-center rounded-xl bg-secondary/55 p-0.5 sm:inline-flex"
                >
                  <button
                    type="button"
                    aria-pressed={viewMode === "shelves"}
                    onClick={() => setViewMode("shelves")}
                    className={cn(
                      "h-9 rounded-lg px-2.5 text-xs font-medium transition-colors",
                      viewMode === "shelves"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Pasillos
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === "grid"}
                    onClick={() => setViewMode("grid")}
                    className={cn(
                      "h-9 rounded-lg px-2.5 text-xs font-medium transition-colors",
                      viewMode === "grid"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Todo
                  </button>
                </div>
              )}
            </div>

            {/* Subcategory quick pills when a category with real subcategories is active */}
            {selectedCategory && selectedCategory.subcategories.length > 0 && (
              <div
                aria-label={`Subcategorías de ${selectedCategory.label}`}
                className="no-scrollbar mb-4 flex items-center gap-1.5 overflow-x-auto pb-1"
              >
                <button
                  type="button"
                  onClick={() => updateSlots({ subcategory: undefined })}
                  className={cn(
                    "h-8 shrink-0 rounded-full px-3 text-xs transition-colors",
                    !slots.subcategory
                      ? "bg-foreground font-medium text-background"
                      : "bg-secondary/60 text-foreground/80 hover:bg-secondary",
                  )}
                >
                  Todo en {selectedCategory.label}
                </button>
                {selectedCategory.subcategories.map((sub) => {
                  const active = slots.subcategory === sub.key
                  return (
                    <button
                      key={sub.key}
                      type="button"
                      onClick={() =>
                        updateSlots({ subcategory: active ? undefined : sub.key })
                      }
                      className={cn(
                        "h-8 shrink-0 rounded-full px-3 text-xs transition-colors",
                        active
                          ? "bg-foreground font-medium text-background"
                          : "bg-secondary/60 text-foreground/80 hover:bg-secondary",
                      )}
                    >
                      {sub.label}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Removable active filter chips */}
            {activeChips.length > 0 && (
              <div aria-label="Filtros activos" className="mb-4 flex flex-wrap items-center gap-1.5">
                {activeChips.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={chip.onClear}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-3 text-xs text-foreground hover:bg-secondary/80"
                  >
                    <span className="max-w-48 truncate">{chip.label}</span>
                    <CloseIcon className="size-3 text-muted-foreground" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="px-2 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  Limpiar todo
                </button>
              </div>
            )}
          </>
        )}

        {/* Empty store */}
        {products.length === 0 ? (
          <div className="border-t border-border/50 py-14">
            <h2 className="font-serif text-2xl text-foreground">
              Esta tienda aún no tiene productos publicados.
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Explora otros comercios activos del marketplace mientras este comercio actualiza su catálogo.
            </p>
            <Link
              href="/"
              className="mt-4 inline-flex min-h-10 items-center text-sm text-accent underline underline-offset-4"
            >
              Volver al mercado
            </Link>
          </div>
        ) : !isFilteredMode ? (
          /* MODE 1: EXPLORATION SHELVES (Offers -> Season -> New -> Category Shelves with Subcategory Chips) */
          <div className="flex flex-col gap-8">
            {navTree.sections.map((section) => (
              <section key={section.key} aria-label={section.label} className="min-w-0">
                <div className="mb-3 flex items-baseline justify-between gap-3">
                  <h2 className="font-sans text-lg font-semibold tracking-tight text-foreground">
                    {section.label}
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleSelectSection(section.key)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>Ver todos</span>
                    <ArrowUpRightIcon className="size-3.5" />
                  </button>
                </div>
                <ProductRail
                  items={[...section.items]}
                  label={section.label}
                  limit={10}
                  showStore={false}
                  className="min-w-0"
                />
              </section>
            ))}

            {navTree.categories.map((category) => (
              <section
                key={category.key}
                aria-label={category.label}
                className="min-w-0 border-t border-border/40 pt-6 first:border-t-0 first:pt-0"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="font-sans text-lg font-semibold tracking-tight text-foreground">
                      {category.label}
                    </h2>
                    {category.subcategories.slice(0, 4).map((sub) => (
                      <button
                        key={sub.key}
                        type="button"
                        onClick={() => handleSelectCategory(category.key, sub.key)}
                        className="rounded-full bg-secondary/55 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectCategory(category.key)}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>Ver todos</span>
                    <ArrowUpRightIcon className="size-3.5" />
                  </button>
                </div>

                <ProductRail
                  items={[...category.items]}
                  label={category.label}
                  limit={10}
                  showStore={false}
                  className="min-w-0"
                />
              </section>
            ))}
          </div>
        ) : visibleClusters.length === 0 ? (
          <div className="border-t border-border/50 py-14">
            <h2 className="font-serif text-2xl text-foreground">
              Sin coincidencias para estos filtros.
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Ajusta tu búsqueda o limpia los filtros activos para ver el catálogo completo.
            </p>
            <button
              type="button"
              onClick={handleResetAll}
              className="mt-4 min-h-10 text-sm text-accent underline underline-offset-4"
            >
              Limpiar filtros
            </button>
          </div>
        ) : (
          /* MODE 2: DENSE FILTERED GRID (2 mobile, 3 md, 4 lg, 5 xl, 6 2xl) */
          <div>
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h2 className="font-sans text-lg font-semibold tracking-tight text-foreground">
                {headingTitle}
              </h2>
              <span className="text-xs tabular-nums text-muted-foreground">
                {visibleProducts.length}{" "}
                {visibleProducts.length === 1 ? "resultado" : "resultados"}
              </span>
            </div>
            <ul className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
              {visibleClusters.map((cluster, index) => (
                <li key={cluster.clusterKey} className="min-w-0">
                  <VariantClusterCard
                    cluster={cluster}
                    size="grid"
                    eager={index < 6}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Store-scoped mini cart summary bar when shopper has items from this store */}
        {storeCartSummary && (
          <div className="sticky bottom-16 z-30 mt-8 md:bottom-4">
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-card/95 px-4 py-3 shadow-2xl ring-1 ring-white/12 backdrop-blur-md">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-foreground">
                  En tu carrito de {storeName}
                </p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {storeCartSummary.units}{" "}
                  {storeCartSummary.units === 1 ? "unidad" : "unidades"} ·{" "}
                  <span className="font-semibold text-foreground">
                    {formatLocalCatalogPrice(storeCartSummary.subtotalCents, "COP", null)}
                  </span>
                </p>
              </div>
              <Link
                href="/cart"
                className="inline-flex min-h-10 shrink-0 items-center rounded-xl bg-foreground px-4 text-xs font-semibold text-background transition-opacity hover:opacity-90"
              >
                Ver carrito →
              </Link>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
