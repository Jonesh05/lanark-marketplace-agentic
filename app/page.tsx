import Link from "next/link"
import { Suspense } from "react"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { getRequestRegion, resolveColombiaHomeRegion, type RequestRegion } from "@/lib/geo"
import { SiteHeader } from "@/components/site-header"
import { MarketplaceHome } from "@/components/marketplace/marketplace-home"
import { fetchMarketplaceData } from "@/components/marketplace/data"
import type { DiscoveryFilter } from "@/components/marketplace/discovery"
import { parseCatalogFilterSlots, type CatalogFilterSlots } from "@/domain/value-objects/catalog-filter-slots"

export const dynamic = "force-dynamic"

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // Identity stays server-verified. Never render the buyer catalog to a known seller.
  let isShopkeeper = false
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle()
      isShopkeeper = profile?.role === "shopkeeper"
    }
  } catch {
    // Public browsing remains available when authentication is unreachable.
    isShopkeeper = false
  }
  if (isShopkeeper) redirect("/dashboard")

  const params = await searchParams
  const initialSlots = parseCatalogFilterSlots(params)
  const filter: DiscoveryFilter = {
    q: initialSlots.q,
    category: initialSlots.category,
    store: initialSlots.store,
  }
  const region = getRequestRegion(await headers())
  return (
    <div className="min-h-svh bg-background text-foreground">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-accent focus:p-3 focus:text-accent-foreground">Ir al catálogo</a>
      <SiteHeader />
      <Suspense key={JSON.stringify(filter)} fallback={
        <main id="main-content" aria-busy="true" className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
          <p role="status" className="mb-6 text-sm text-muted-foreground">Cargando tiendas y productos…</p>
          <div aria-hidden className="space-y-5 motion-safe:animate-pulse">
            <div className="h-12 max-w-3xl rounded-xl bg-muted" />
            <div className="grid grid-cols-2 gap-4 pt-4 sm:grid-cols-4 lg:grid-cols-6">{[1, 2, 3, 4, 5, 6].map((item) => <div key={item} className="h-44 rounded-xl bg-muted" />)}</div>
          </div>
        </main>
      }>
        <MarketplaceContent filter={filter} initialSlots={initialSlots} region={region} />
      </Suspense>
      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-8 gap-y-3 px-4 py-6 sm:px-6 lg:px-8">
          <p className="text-sm text-muted-foreground"><span className="mr-3 font-serif text-xl text-foreground">LANARK</span>Comercio directo.</p>
          <nav aria-label="Enlaces del marketplace" className="flex flex-wrap gap-x-5 text-sm text-muted-foreground">
            <Link href="/app" className="inline-flex min-h-11 items-center hover:text-foreground">Agente de compras</Link>
            <Link href="/cart" className="inline-flex min-h-11 items-center hover:text-foreground">Carrito</Link>
            <Link href="/dashboard" className="inline-flex min-h-11 items-center hover:text-foreground">Mis pedidos</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}

async function MarketplaceContent({
  filter,
  initialSlots,
  region,
}: {
  filter: DiscoveryFilter
  initialSlots: CatalogFilterSlots
  region: RequestRegion
}) {
  const data = await fetchMarketplaceData(filter)
  const activeCities = [
    ...(data.coverage?.activeMunicipalities.map((municipality) => municipality.municipalityName) ?? []),
    ...data.stores
      .map((store) => store.city)
      .filter((city): city is string => typeof city === "string" && city.trim().length > 0),
  ]
  const homeRegion = resolveColombiaHomeRegion(region, activeCities)
  return (
    <MarketplaceHome
      data={data}
      filter={filter}
      initialSlots={initialSlots}
      initialRegion={homeRegion}
    />
  )
}
