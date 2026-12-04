import Link from "next/link"
import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import {
  formatLocalCatalogPrice,
  hasCatalogPrice,
  LOCAL_DISPLAY_CURRENCY,
} from "@/lib/catalog-price"
import AddToListButton from "@/components/ui/add-to-list"
import FavoriteButton from "@/components/ui/favorite-button"
import { StoreImage } from "@/components/store/store-image"
import { formatCategory } from "@/components/store/aisles"
import type { Product } from "@/lib/types"

export const dynamic = "force-dynamic"

function ProductReadError({ id }: { id: string }) {
  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-5 py-16">
        <h1 className="font-serif text-4xl">No pudimos cargar este producto.</h1>
        <p className="mt-4 text-base text-muted-foreground">No pudimos consultar la información de la tienda. Intenta de nuevo antes de comprar.</p>
        <div className="mt-6 flex gap-5">
          <a href={`/marketplace/${id}`} className="inline-flex min-h-12 items-center rounded-lg bg-accent px-5 text-base text-accent-foreground">Intentar de nuevo</a>
          <Link href="/" className="inline-flex min-h-12 items-center text-sm underline underline-offset-4">Volver al mercado</Link>
        </div>
      </main>
    </div>
  )
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  // Use the same public read surface as the tile that linked here. Never
  // require a second base-table read to display an already-public listing.
  const { data: catalog, error: catalogError } = await supabase.from("public_catalog")
    .select("*").eq("id", id).maybeSingle()
  if (catalogError) return <ProductReadError id={id} />
  let p: Product
  if (catalog) {
    // The SQL projection omits active, but WHERE p.active = true guarantees it.
    p = { ...catalog, active: true } as Product
  } else {
    // Preserve caller-authorized access to paused/owned listings. This uses
    // the same session/RLS client, never a service-role or permission bypass.
    const { data: product, error } = await supabase.from("products").select("*").eq("id", id).maybeSingle()
    if (error) return <ProductReadError id={id} />
    if (!product) notFound()
    p = product as Product
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser()
  const { data: profile, error: profileError } = user
    ? await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle()
    : { data: null, error: null }
  const ownProduct = Boolean(user && user.id === p.shopkeeper_id)
  const roleBlocked = Boolean(user && (profileError || profile?.role !== "client"))
  const sessionUnavailable = Boolean(authError && authError.name !== "AuthSessionMissingError")
  const unavailable = !p.active || !(p.stock > 0)
  const priceAvailable = hasCatalogPrice(p.price_cents, p.currency)
  const storeHref = catalog?.store_slug ? `/store/${catalog.store_slug}` : null
  const storeName = catalog?.store_name || null
  const imageSrc = p.image_url || p.thumbnail_url

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <nav aria-label="Ruta de navegación" className="flex min-h-16 items-center gap-3 overflow-hidden text-sm text-muted-foreground">
          <Link href="/" className="inline-flex min-h-11 shrink-0 items-center hover:text-foreground">Mercado</Link>
          <span aria-hidden>/</span>
          {storeHref && storeName ? <Link href={storeHref} className="inline-flex min-h-11 min-w-0 items-center hover:text-foreground"><span className="truncate">{storeName}</span></Link> : <span>Producto</span>}
        </nav>
        <div className="grid items-start gap-7 lg:grid-cols-[1.15fr_1fr] lg:gap-12">
          <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-xl bg-secondary sm:aspect-[4/3]">
            <StoreImage src={imageSrc} alt={p.title} className="h-full w-full object-contain p-5 sm:p-8"
              fallback={<div className="px-8 text-center"><p className="text-base font-medium">Imagen no disponible</p><p className="mt-2 text-sm text-muted-foreground">Consulta la descripción del producto.</p></div>} />
            <div className="absolute right-3 top-3 rounded-full bg-background/85"><FavoriteButton productId={p.id} /></div>
          </div>
          <div className="min-w-0 lg:py-2">
            {p.category && <p className="mb-3 text-sm text-muted-foreground">{formatCategory(p.category)}</p>}
            <h1 className="text-balance font-sans text-3xl font-medium leading-tight tracking-tight sm:text-4xl">{p.title}</h1>
            {storeHref && storeName && <Link href={storeHref} className="mt-2 inline-flex min-h-11 items-center text-sm text-muted-foreground underline underline-offset-4 hover:text-accent">Vendido por {storeName} →</Link>}
            <div className="mt-5 flex min-w-0 flex-wrap items-baseline gap-3">
              {priceAvailable ? (
                <><p className="min-w-0 max-w-full break-words font-sans text-4xl font-semibold tracking-tight tabular-nums">{formatLocalCatalogPrice(p.price_cents, p.currency, p.price_cop)}</p><span className="text-sm text-muted-foreground">{LOCAL_DISPLAY_CURRENCY}</span></>
              ) : <p className="text-2xl font-medium text-muted-foreground">Precio no disponible</p>}
            </div>
            <p className={`mt-3 text-sm ${unavailable ? "text-muted-foreground" : "text-accent"}`}>
              {!p.active ? "Publicación pausada" : p.stock > 0 ? `${p.stock} ${p.stock === 1 ? "unidad disponible" : "unidades disponibles"}` : "Agotado"}
            </p>
            <div className="mt-6 border-y border-border py-6">
              {ownProduct ? (
                <><p className="text-base text-muted-foreground">Este producto es de tu tienda. No puedes comprar tu propia publicación.</p><Link href="/dashboard" className="mt-3 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">Administrar mi tienda</Link></>
              ) : roleBlocked ? (
                <p className="text-base text-muted-foreground">La compra está disponible para cuentas de comprador. No se pudo habilitar esta acción para tu cuenta.</p>
              ) : sessionUnavailable ? (
                <p className="text-base text-muted-foreground">No pudimos comprobar tu sesión. Recarga la página antes de agregar productos.</p>
              ) : !priceAvailable ? (
                <><button type="button" disabled className="min-h-12 w-full rounded-lg bg-secondary px-5 text-base text-muted-foreground">Precio no disponible</button><p className="mt-3 text-sm leading-relaxed text-muted-foreground">La tienda debe publicar un precio válido antes de que puedas comprar este producto. Por ahora, puedes explorar otros productos.</p></>
              ) : unavailable ? (
                <><button type="button" disabled className="min-h-12 w-full rounded-lg bg-secondary px-5 text-base text-muted-foreground">{p.active ? "Producto agotado" : "Producto no disponible"}</button><p className="mt-3 text-sm text-muted-foreground">Explora otros productos del mercado para continuar.</p></>
              ) : (
                <>
                  <AddToListButton productId={p.id} productTitle={p.title} storeSlug={catalog?.store_slug}
                    label="Agregar al carrito" className="min-h-13 w-full rounded-lg! border-accent! bg-accent! px-6! text-base! font-semibold! text-accent-foreground! hover:bg-accent/90!" />
                  <Link href="/cart" className="mt-2 inline-flex min-h-11 w-full items-center justify-center text-sm underline underline-offset-4">Ver mi carrito →</Link>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Revisa cantidades y el total en tu carrito antes de confirmar la compra.</p>
                </>
              )}
            </div>
            <section className="mt-6">
              <h2 className="font-serif text-2xl">Acerca de este producto</h2>
              <p className="mt-3 whitespace-pre-line text-base leading-relaxed text-muted-foreground">{p.description?.trim() || "La tienda aún no ha agregado una descripción."}</p>
              {p.brand && <p className="mt-4 text-sm text-muted-foreground">Marca: <span className="text-foreground">{p.brand}</span></p>}
            </section>
          </div>
        </div>
        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-border py-5">
          <p className="text-base text-muted-foreground">Sigue explorando.</p>
          <Link href={storeHref || "/"} className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">{storeName ? `Ver más de ${storeName}` : "Ver productos del mercado"} →</Link>
        </footer>
      </main>
    </div>
  )
}
