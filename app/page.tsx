import Link from "next/link"
import { redirect } from "next/navigation"
import { headers } from "next/headers"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { ProductCard } from "@/components/product-card"
import MobileBand from "@/components/ui/mobile-band"
import { StoreRail } from "@/components/store-rail"
import type { Product, Store as StoreRecord } from "@/lib/types"
import { Button } from "@/components/ui/button"
import {
  ArrowUpRight,
  ShieldCheck,
  Sparkles,
  Store,
  SlidersHorizontal,
  MessageSquare,
  Coffee,
  Cpu,
  Utensils,
  HeartHandshake,
  CheckCircle2,
  X,
  Lock,
  CreditCard,
} from "lucide-react"
import { LanarkLogo } from "@/components/lanark-logo"
import { getRequestRegion } from "@/lib/geo"
import { MarketplaceHeroBanner } from "@/components/marketplace-hero-banner"

export const dynamic = "force-dynamic"

type Search = { category?: string; q?: string; store?: string }
type StoreChipData = {
  id: string
  ownerId: string | null
  name: string
  slug: string
  category: string | null
  country: string
  city: string | null
}

interface SellerIdentity {
  id: string
  display_name: string | null
  primary_address: string | null
  wallet_address: string | null
}

function isGenericStoreFallback(value: string | null | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  if (!trimmed) return true
  return trimmed.toLowerCase() === "tienda"
}

function resolveMerchantName(opts: {
  storeName?: string | null
  sellerDisplayName?: string | null
  walletOrId?: string | null
}): string {
  if (opts.storeName && !isGenericStoreFallback(opts.storeName)) {
    return opts.storeName.trim()
  }
  if (opts.sellerDisplayName && !isGenericStoreFallback(opts.sellerDisplayName)) {
    return opts.sellerDisplayName.trim()
  }
  return "Comercio Verificado"
}

function normalizeCountry(country: string | null | undefined): string {
  const cleaned = (country ?? "").trim().toUpperCase()
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : "CO"
}

function normalizeCityName(city: string | null | undefined): string {
  if (!city) return ""
  return city
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
}

function evaluateCityMatch(
  storeCity: string | null | undefined,
  selectedCity: string | null | undefined,
): { matches: boolean; priority: number } {
  const normSelected = normalizeCityName(selectedCity)
  if (!normSelected || normSelected === "seleccionar ciudad") {
    return { matches: true, priority: 0 }
  }
  const normStore = normalizeCityName(storeCity)
  if (!normStore) {
    return { matches: true, priority: 1 }
  }
  if (
    normStore === normSelected ||
    normStore.includes(normSelected) ||
    normSelected.includes(normStore)
  ) {
    return { matches: true, priority: 0 }
  }
  return { matches: false, priority: 2 }
}

async function fetchMarketplaceData(
  filter: Search,
  regionCountry: string,
  regionCity: string | null,
): Promise<{
  items: Product[]
  count: number
  categories: Array<{ name: string; count: number }>
  stores: StoreChipData[]
}> {
  try {
    const supabase = await createClient()

    let q = supabase
      .from("public_catalog")
      .select("*", { count: "exact" })
      .order("rating", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(48)

    if (filter.category) {
      q = q.eq("category", filter.category.toLowerCase())
    }
    if (filter.store) {
      q = q.eq("store_slug", filter.store)
    }
    if (filter.q && filter.q.trim().length > 0) {
      const t = filter.q.replace(/[%,]/g, " ").trim()
      q = q.or(`title.ilike.%${t}%,description.ilike.%${t}%`)
    }

    const [{ data: rawProducts }, { data: catRows }, { data: rawStores }] =
      await Promise.all([
        q,
        supabase
          .from("public_catalog")
          .select("category")
          .not("category", "is", null),
        supabase
          .from("stores")
          .select("*")
          .eq("active", true)
          .order("name", { ascending: true })
          .limit(48),
      ])

    const storeRows = (rawStores ?? []) as StoreRecord[]
    const productRows = (rawProducts ?? []) as Product[]

    // Collect seller IDs to hydrate display_name & wallet without exposing PII
    const sellerIds = Array.from(
      new Set(
        [
          ...storeRows.map((s) => s.owner_id),
          ...productRows.map((p) => p.shopkeeper_id),
        ].filter((id): id is string => Boolean(id)),
      ),
    )

    const sellerById = new Map<string, SellerIdentity>()
    if (sellerIds.length > 0) {
      const { data: sellerProfiles } = await supabase
        .from("profiles")
        .select("id, display_name, primary_address, wallet_address")
        .in("id", sellerIds)
      for (const row of (sellerProfiles ?? []) as SellerIdentity[]) {
        sellerById.set(row.id, row)
      }
    }

    const storeById = new Map<string, StoreRecord>()
    const storeByOwner = new Map<string, StoreRecord>()
    for (const s of storeRows) {
      storeById.set(s.id, s)
      if (s.owner_id && !storeByOwner.has(s.owner_id)) {
        storeByOwner.set(s.owner_id, s)
      }
    }

    const regionalStores: StoreChipData[] = storeRows
      .filter((s) => Boolean(s.slug))
      .map((s) => {
        const seller = s.owner_id ? sellerById.get(s.owner_id) : undefined
        const resolvedName = resolveMerchantName({
          storeName: s.name,
          sellerDisplayName: seller?.display_name,
          walletOrId:
            seller?.primary_address ??
            seller?.wallet_address ??
            s.owner_id ??
            s.id,
        })
        const storeCountry = normalizeCountry(s.country)
        const storeCity = s.city?.trim() ? s.city.trim() : null
        const cityEval = evaluateCityMatch(storeCity, regionCity)
        return {
          chip: {
            id: s.id,
            ownerId: s.owner_id ?? null,
            name: resolvedName,
            slug: s.slug as string,
            category: s.business_rubro ?? s.business_category ?? null,
            country: storeCountry,
            city: storeCity,
          },
          cityEval,
        }
      })
      .filter(
        ({ chip, cityEval }) =>
          chip.country === regionCountry && cityEval.matches,
      )
      .sort((a, b) => a.cityEval.priority - b.cityEval.priority)
      .map(({ chip }) => chip)

    const hydratedProducts: Product[] = productRows
      .map((p) => {
        const linkedStore =
          (p.store_id ? storeById.get(p.store_id) : undefined) ??
          (p.shopkeeper_id ? storeByOwner.get(p.shopkeeper_id) : undefined)
        const seller = p.shopkeeper_id
          ? sellerById.get(p.shopkeeper_id)
          : linkedStore?.owner_id
            ? sellerById.get(linkedStore.owner_id)
            : undefined

        const resolvedName = resolveMerchantName({
          storeName: p.store_name ?? linkedStore?.name,
          sellerDisplayName: seller?.display_name,
          walletOrId:
            seller?.primary_address ??
            seller?.wallet_address ??
            p.shopkeeper_id ??
            p.store_id ??
            p.id,
        })
        const resolvedSlug = p.store_slug ?? linkedStore?.slug ?? null
        const resolvedCountry = normalizeCountry(
          p.store_country ?? linkedStore?.country,
        )
        const resolvedCity = p.store_city ?? linkedStore?.city ?? null
        const resolvedRubro =
          p.store_rubro ??
          linkedStore?.business_rubro ??
          p.store_category ??
          linkedStore?.business_category ??
          null
        const resolvedCategory = resolvedRubro ?? p.category ?? null
        const cityEval = evaluateCityMatch(resolvedCity, regionCity)

        return {
          product: {
            ...p,
            store_name: resolvedName,
            store_slug: resolvedSlug,
            store_country: resolvedCountry,
            store_city: resolvedCity,
            store_rubro: resolvedRubro,
            store_category: resolvedCategory,
            store_ciiu:
              p.store_ciiu ??
              linkedStore?.internal_tax_code ??
              linkedStore?.ciiu_code ??
              null,
            store_logo_url: p.store_logo_url ?? linkedStore?.logo_url ?? null,
          },
          cityEval,
        }
      })
      .filter(
        ({ product, cityEval }) =>
          normalizeCountry(product.store_country) === regionCountry &&
          cityEval.matches,
      )
      .sort((a, b) => a.cityEval.priority - b.cityEval.priority)
      .map(({ product }) => product)

    const counts = new Map<string, number>()
    for (const row of (catRows ?? []) as Array<{ category: string | null }>) {
      const c = row.category
      if (!c) continue
      counts.set(c, (counts.get(c) ?? 0) + 1)
    }
    const categories = Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 16)

    return {
      items: hydratedProducts,
      count: hydratedProducts.length,
      categories,
      stores: regionalStores,
    }
  } catch {
    return { items: [], count: 0, categories: [], stores: [] }
  }
}

type StoreGroup = { name: string; slug: string | null; items: Product[] }

function groupByStore(items: Product[]): StoreGroup[] {
  const map = new Map<string, StoreGroup>()
  for (const p of items) {
    const slug = (p.store_slug ?? null) as string | null
    const resolvedName = resolveMerchantName({
      storeName: p.store_name,
      walletOrId: p.shopkeeper_id ?? p.store_id ?? p.id,
    })
    const key = slug ?? p.store_id ?? p.shopkeeper_id ?? resolvedName
    if (!map.has(key)) {
      map.set(key, { name: resolvedName, slug, items: [] })
    }
    map.get(key)!.items.push(p)
  }
  return Array.from(map.values())
}

const CURATED_BENTO_COLLECTIONS = [
  {
    key: "cafe",
    title: "Café de Origen & Tostadores",
    subtitle: "Lotes especiales, microlotes de altura y molienda fresca directo de finca.",
    badge: "Selección Especial",
    href: "/?q=cafe",
    gradient: "from-amber-500/15 via-card to-card",
    icon: Coffee,
  },
  {
    key: "tecnologia",
    title: "Tecnología & Audio",
    subtitle: "Accesorios, audio de estudio y equipos seleccionados con garantía de entrega.",
    badge: "Envío Rápido",
    href: "/?q=tecnologia",
    gradient: "from-emerald-500/15 via-card to-card",
    icon: Cpu,
  },
  {
    key: "gastronomia",
    title: "Gastronomía & Despensa",
    subtitle: "Sabores artesanales, infusiones orgánicas y productos locales frescos.",
    badge: "Favoritos",
    href: "/?q=gastronomia",
    gradient: "from-sky-500/15 via-card to-card",
    icon: Utensils,
  },
  {
    key: "bienestar",
    title: "Salud, Cuidado & Estilo",
    subtitle: "Esenciales diarios, botánica natural y bienestar directo de marcas locales.",
    badge: "Compra o Negocia",
    href: "/?q=salud",
    gradient: "from-purple-500/15 via-card to-card",
    icon: HeartHandshake,
  },
]

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Search>
}) {
  // Shopkeeper surface isolation: shopkeepers must never see the consumer catalog
  let shouldRedirectShopkeeper = false
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle()
      if (profile?.role === "shopkeeper") {
        shouldRedirectShopkeeper = true
      }
    }
  } catch {
    // Degrade gracefully for anonymous/guest browsing if auth is unreachable
  }

  if (shouldRedirectShopkeeper) {
    redirect("/dashboard")
  }

  const region = getRequestRegion(await headers())
  const params = await searchParams
  const filter: Search = {
    category: params.category?.toString(),
    q: params.q?.toString(),
    store: params.store?.toString(),
  }

  const {
    items: list,
    count: total,
    categories,
    stores,
  } = await fetchMarketplaceData(filter, region.country, region.city)

  const qTrimmed = filter.q?.trim().toLowerCase() ?? ""
  const matchingStores = (() => {
    if (!qTrimmed) return stores
    const productStoreSlugs = new Set(
      list
        .map((p) => p.store_slug)
        .filter((slug): slug is string => Boolean(slug)),
    )
    const filtered = stores.filter(
      (s) =>
        productStoreSlugs.has(s.slug) ||
        s.name.toLowerCase().includes(qTrimmed) ||
        (s.category ?? "").toLowerCase().includes(qTrimmed),
    )
    const seenSlugs = new Set(filtered.map((s) => s.slug))
    for (const p of list) {
      if (p.store_slug && !seenSlugs.has(p.store_slug)) {
        seenSlugs.add(p.store_slug)
        filtered.push({
          id: p.store_id ?? p.id,
          ownerId: p.shopkeeper_id ?? null,
          name: resolveMerchantName({
            storeName: p.store_name,
            walletOrId: p.shopkeeper_id ?? p.store_id ?? p.id,
          }),
          slug: p.store_slug,
          category: p.store_rubro ?? p.store_category ?? p.category ?? null,
          country: normalizeCountry(p.store_country),
          city: p.store_city ?? null,
        })
      }
    }
    return filtered
  })()

  const activeStore = filter.store
    ? stores.find((s) => s.slug === filter.store)?.name ?? filter.store
    : null

  const hasActiveFilter = Boolean(filter.store || filter.category || filter.q)
  const showRails = !hasActiveFilter
  const rails = showRails ? groupByStore(list) : []

  return (
    <div className="min-h-svh bg-background text-foreground">
      <SiteHeader />

      {/* 1. Marketplace Hero Banner & Regional Store Discovery (Section A) */}
      <MarketplaceHeroBanner
        region={region}
        stores={matchingStores}
        categories={categories}
        totalProducts={total}
        initialQuery={filter.q}
      />

      {/* 2. Curated Collections & Visual Category Bento Grid */}
      <section className="mx-auto max-w-6xl px-4 pt-12 sm:pt-16">
        <div className="mb-6 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <div>
            <div className="mb-2 flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-widest text-accent">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              Colecciones Destacadas
            </div>
            <h2 className="font-serif text-3xl tracking-tight sm:text-4xl">
              Explora por categoría y estilo de compra
            </h2>
          </div>
          <Link
            href="#catalog"
            className="inline-flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:text-accent"
          >
            <span>Ver todo el catálogo ({total})</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {CURATED_BENTO_COLLECTIONS.map((col, idx) => {
            const Icon = col.icon
            const matchedCat = categories[idx]
            const targetHref = matchedCat
              ? hrefWith(filter, { category: matchedCat.name, q: undefined })
              : col.href
            const displayCount = matchedCat ? `${matchedCat.count} productos` : col.badge

            return (
              <Link
                key={col.key}
                href={targetHref}
                className={`group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-border/70 bg-gradient-to-br ${col.gradient} p-5 transition-all duration-300 hover:-translate-y-1 hover:border-accent/50 hover:shadow-xl hover:shadow-black/25`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/70 bg-background/80 text-accent transition-transform duration-300 group-hover:scale-110">
                    <Icon className="h-5 w-5" />
                  </div>
                  <span className="rounded-full border border-border/60 bg-background/70 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                    {displayCount}
                  </span>
                </div>

                <div className="mt-6">
                  <h3 className="font-serif text-xl leading-snug text-foreground transition-colors group-hover:text-accent">
                    {matchedCat ? cap(matchedCat.name) : col.title}
                  </h3>
                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {col.subtitle}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-border/40 pt-3 font-mono text-[11px] uppercase tracking-wider text-foreground/80 group-hover:text-accent">
                  <span>Explorar colección</span>
                  <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </div>
              </Link>
            )
          })}
        </div>

        {/* Dynamic Category Filter Pills */}
        {categories.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <CategoryChip
              label="Todo el catálogo"
              href={hrefWith(filter, { category: undefined })}
              active={!filter.category}
              count={total}
            />
            {categories.map((c) => (
              <CategoryChip
                key={c.name}
                label={c.name}
                href={hrefWith(filter, { category: c.name })}
                active={filter.category === c.name}
                count={c.count}
              />
            ))}
          </div>
        )}
      </section>

      {/* 3. Featured Stores Showcase (Tiendas Destacadas) */}
      {stores.length > 0 && (
        <section className="mx-auto max-w-6xl px-4 pt-12">
          <div className="mb-5 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <div className="mb-1.5 flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-muted-foreground">
                <Store className="h-3.5 w-3.5 text-accent" />
                Tiendas Destacadas
              </div>
              <h2 className="font-serif text-2xl tracking-tight sm:text-3xl">
                Compra directo de tiendas verificadas
              </h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <StoreChip
                label="Todas las tiendas"
                href={hrefWith(filter, { store: undefined })}
                active={!filter.store}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {stores.slice(0, 8).map((s) => {
              const isSelected = filter.store === s.slug
              const monogram = s.name.trim().slice(0, 2).toUpperCase()
              return (
                <Link
                  key={s.slug}
                  href={hrefWith(filter, {
                    store: isSelected ? undefined : s.slug,
                  })}
                  className={
                    "group flex items-center justify-between gap-3 rounded-2xl border p-3.5 transition-all " +
                    (isSelected
                      ? "border-accent bg-accent/10 shadow-md"
                      : "border-border/60 bg-card/50 hover:border-accent/40 hover:bg-card")
                  }
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 font-serif text-sm font-semibold text-accent">
                      {monogram}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-foreground group-hover:text-accent">
                        {s.name}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-accent" />
                        <span className="truncate">
                          {s.category ?? "Comercio Verificado"}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-accent">
                        Ver {s.name} ↗
                      </div>
                    </div>
                  </div>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent" />
                </Link>
              )
            })}
          </div>
        </section>
      )}

      {/* 4. Section B: Live Product Catalog (#catalog - PRODUCTOS DISPONIBLES) */}
      <section id="catalog" className="mx-auto max-w-6xl px-4 py-12 sm:py-16">
        <div className="mb-8 flex flex-col justify-between gap-4 border-b border-border/60 pb-5 sm:flex-row sm:items-end">
          <div className="flex flex-col gap-1.5">
            <span className="font-mono text-[11px] uppercase tracking-widest text-accent">
              {activeStore
                ? `PRODUCTOS DISPONIBLES · ${activeStore}`
                : filter.category
                  ? `PRODUCTOS DISPONIBLES · ${filter.category}`
                  : filter.q
                    ? `PRODUCTOS DISPONIBLES · "${filter.q}"`
                    : "PRODUCTOS DISPONIBLES"}
            </span>
            <h2 className="font-serif text-3xl tracking-tight sm:text-4xl">
              {activeStore
                ? `${activeStore} · Productos disponibles`
                : filter.category
                  ? `${cap(filter.category)} disponibles`
                  : filter.q
                    ? `Búsqueda: "${filter.q}"`
                    : "Productos disponibles en tu zona"}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {hasActiveFilter && (
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-accent/50 hover:text-accent"
              >
                <X className="h-3.5 w-3.5" />
                <span>Limpiar filtros</span>
              </Link>
            )}
            <span className="rounded-full border border-border/60 bg-card/50 px-3 py-1 font-mono text-xs tabular-nums text-muted-foreground">
              {list.length} de {total} productos
            </span>
          </div>
        </div>

        {list.length === 0 ? (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border/70 bg-card/40 px-6 py-20 text-center">
            <span className="rounded-full border border-border/60 bg-background px-3 py-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
              Sin coincidencias
            </span>
            <h3 className="font-serif text-2xl text-foreground">
              No encontramos productos con esos filtros
            </h3>
            <p className="max-w-md text-sm text-muted-foreground">
              {activeStore
                ? `No hay productos publicados en ${activeStore} por ahora.`
                : filter.category
                  ? `No hay productos en la categoría ${filter.category} en este momento.`
                  : "Prueba buscando con otra palabra clave o explora todas las tiendas disponibles."}
            </p>
            <Button asChild variant="outline" size="sm">
              <Link href="/">Ver todo el catálogo</Link>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-10">
            <div>
              <div className="block md:hidden">
                <MobileBand items={list} />
              </div>
              <div className="hidden grid-cols-2 gap-4 md:grid md:grid-cols-3 lg:grid-cols-4">
                {list.map((p) => (
                  <ProductCard key={p.id} product={p} />
                ))}
              </div>
            </div>

            {showRails && rails.length > 0 && (
              <div className="flex flex-col gap-6 pt-2">
                {rails.map((r) => (
                  <StoreRail
                    key={r.slug ?? r.name}
                    name={r.name}
                    slug={r.slug}
                    items={r.items}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5. PayBox-Inspired Editorial Storytelling Sections (3-Column Kicker + 9-Column Content Grid) */}
      <section className="border-t border-border/60 bg-card/20">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
          {/* Editorial Block 01: Direct Buying & Live Price Negotiation */}
          <div className="grid gap-8 border-b border-border/60 pb-16 lg:grid-cols-12">
            <div className="flex flex-col gap-2 lg:col-span-3">
              <span className="font-mono text-xs uppercase tracking-widest text-accent">
                01 / La experiencia
              </span>
              <span className="text-xs text-muted-foreground">
                Trato directo con cada tienda
              </span>
            </div>

            <div className="flex flex-col gap-8 lg:col-span-9">
              <div className="max-w-2xl">
                <h2 className="font-serif text-3xl leading-tight tracking-tight sm:text-5xl">
                  Compra a tu manera: precio directo o negociación en vivo.
                </h2>
                <p className="mt-4 text-base leading-relaxed text-muted-foreground">
                  En LANARK no compras a ciegas. Cada producto pertenece a una tienda real con la que puedes comprar al instante, proponer una oferta justa en tiempo real o conversar desde el asistente de compras para armar tu pedido completo.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="flex flex-col justify-between rounded-2xl border border-border/70 bg-card/70 p-5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/15 text-accent">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <div className="mt-5">
                    <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Paso 01
                    </div>
                    <h3 className="mt-1 font-serif text-xl text-foreground">
                      Descubre catálogos reales
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      Filtra por tienda, categoría o marca y compara precios claros en pesos y dólares.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-2xl border border-border/70 bg-card/70 p-5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/15 text-accent">
                    <SlidersHorizontal className="h-4 w-4" />
                  </div>
                  <div className="mt-5">
                    <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Paso 02
                    </div>
                    <h3 className="mt-1 font-serif text-xl text-foreground">
                      Haz tu oferta en vivo
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      ¿Llevas varias unidades o buscas mejor precio? Envía tu oferta directa a la tienda en segundos.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-2xl border border-border/70 bg-card/70 p-5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/15 text-accent">
                    <MessageSquare className="h-4 w-4" />
                  </div>
                  <div className="mt-5">
                    <div className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      Paso 03
                    </div>
                    <h3 className="mt-1 font-serif text-xl text-foreground">
                      Pide por Chat o Checkout
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      Completa tu carrito tradicional o pídele al Chat que busque y arme tu pedido por ti.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Editorial Block 02: Buyer Trust, Delivery Protection & PayBox */}
          <div className="grid gap-8 pt-16 lg:grid-cols-12">
            <div className="flex flex-col gap-2 lg:col-span-3">
              <span className="font-mono text-xs uppercase tracking-widest text-accent">
                02 / Confianza total
              </span>
              <span className="text-xs text-muted-foreground">
                Resguardo y pagos simples
              </span>
            </div>

            <div className="flex flex-col gap-8 lg:col-span-9">
              <div className="max-w-2xl">
                <h2 className="font-serif text-3xl leading-tight tracking-tight sm:text-5xl">
                  Pago protegido en cada entrega y compatible con PayBox.
                </h2>
                <p className="mt-4 text-base leading-relaxed text-muted-foreground">
                  Tu tranquilidad va primero. Cuando realizas un pedido, tu pago queda resguardado de forma segura y solo se libera a la tienda cuando confirmas que recibiste tu compra en perfecto estado.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-2xl border border-border/70 bg-background/60 p-5">
                  <ShieldCheck className="h-5 w-5 text-accent" />
                  <h3 className="mt-3 font-serif text-lg text-foreground">
                    Dinero protegido hasta recibir
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    Cada orden cuenta con garantía de entrega: la tienda prepara y despacha sabiendo que el pago está asegurado, y tú tienes respaldo total.
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-background/60 p-5">
                  <CreditCard className="h-5 w-5 text-accent" />
                  <h3 className="mt-3 font-serif text-lg text-foreground">
                    Checkout ágil con PayBox
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    Paga sin fricciones desde tu cuenta o mediante enlaces de pago rápidos compatibles con PayBox para compras individuales o grupales.
                  </p>
                </div>

                <div className="rounded-2xl border border-border/70 bg-background/60 p-5">
                  <Lock className="h-5 w-5 text-accent" />
                  <h3 className="mt-3 font-serif text-lg text-foreground">
                    Datos de envío privados
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                    Tu dirección y teléfono se usan exclusivamente para coordinar la entrega de tu pedido a domicilio y nunca quedan expuestos públicamente.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-accent/30 bg-accent/5 p-5">
                <div className="flex flex-col gap-1">
                  <span className="font-serif text-xl text-foreground">
                    ¿Prefieres que nuestro asistente busque por ti?
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Dile qué necesitas, compara opciones entre tiendas y arma tu pedido desde el Chat.
                  </span>
                </div>
                <Button asChild size="default" className="rounded-xl">
                  <Link href="/app">
                    <span>Ir al Chat de Compras</span>
                    <ArrowUpRight className="ml-1.5 h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. Clean Editorial Footer */}
      <footer className="border-t border-border/60 bg-background">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-4 py-10 text-xs text-muted-foreground sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border/70 bg-card text-foreground">
              <LanarkLogo size={16} className="text-foreground" />
            </div>
            <div>
              <span className="font-mono uppercase tracking-widest text-foreground">
                LANARK · Marketplace &amp; Comercio Directo
              </span>
              <p className="text-[11px] text-muted-foreground">
                Compra directa, ofertas en vivo y pago protegido en cada pedido.
              </p>
            </div>
          </div>

          <nav aria-label="Enlaces del marketplace" className="flex flex-wrap items-center gap-5 font-mono text-[11px] uppercase tracking-wider">
            <Link href="/#catalog" className="transition-colors hover:text-accent">
              Catálogo
            </Link>
            <Link href="/app" className="transition-colors hover:text-accent">
              Chat
            </Link>
            <Link href="/cart" className="transition-colors hover:text-accent">
              Carrito
            </Link>
            <Link href="/favorites" className="transition-colors hover:text-accent">
              Favoritos
            </Link>
            <Link href="/dashboard" className="transition-colors hover:text-accent">
              Mis Pedidos
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}

function hrefWith(
  current: Search,
  patch: Partial<Record<keyof Search, string | undefined>>,
): string {
  const next: Search = { ...current, ...patch }
  const sp = new URLSearchParams()
  if (next.category) sp.set("category", next.category)
  if (next.store) sp.set("store", next.store)
  if (next.q) sp.set("q", next.q)
  const qs = sp.toString()
  return qs ? `/?${qs}` : "/"
}

function StoreChip({
  label,
  href,
  active,
}: {
  label: string
  href: string
  active: boolean
}) {
  return (
    <Link
      href={href}
      className={
        "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition " +
        (active
          ? "border-accent bg-accent/10 font-medium text-accent"
          : "border-border/60 bg-card/40 text-muted-foreground hover:border-accent/40 hover:text-foreground")
      }
    >
      <span className="max-w-[12rem] truncate">{label}</span>
    </Link>
  )
}

function CategoryChip({
  label,
  href,
  active,
  count,
}: {
  label: string
  href: string
  active: boolean
  count: number
}) {
  return (
    <Link
      href={href}
      className={
        "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition " +
        (active
          ? "border-accent bg-accent/10 font-medium text-accent"
          : "border-border/60 bg-card/40 text-muted-foreground hover:border-accent/40 hover:text-foreground")
      }
    >
      <span className="capitalize">{label}</span>
      <span className="font-mono text-[10px] tabular-nums opacity-70">
        {count}
      </span>
    </Link>
  )
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
