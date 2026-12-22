import Link from "next/link"
import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import {
  formatLocalCatalogPrice,
  hasCatalogPrice,
  LOCAL_DISPLAY_CURRENCY,
} from "@/lib/catalog-price"
import { resolveProductDiscountDisplay } from "@/domain/value-objects/promotional-pricing"
import { CardQuantityControl } from "@/components/ui/card-quantity-control"
import { ProductGallery } from "@/components/catalog/product-gallery"
import { formatCategory } from "@/components/store/aisles"
import type { Product } from "@/lib/types"

export const dynamic = "force-dynamic"

function ProductReadError({ id }: { id: string }) {
  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-5 py-16">
        <h1 className="font-serif text-3xl">No pudimos cargar este producto.</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          No pudimos consultar la información de la tienda. Intenta de nuevo antes de comprar.
        </p>
        <div className="mt-6 flex gap-5">
          <a
            href={`/marketplace/${id}`}
            className="inline-flex min-h-11 items-center rounded-lg bg-accent px-5 text-sm font-medium text-accent-foreground"
          >
            Intentar de nuevo
          </a>
          <Link href="/" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
            Volver al mercado
          </Link>
        </div>
      </main>
    </div>
  )
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: catalog, error: catalogError } = await supabase
    .from("public_catalog")
    .select("*")
    .eq("id", id)
    .maybeSingle()
  if (catalogError) return <ProductReadError id={id} />

  const { data: { user }, error: authError } = await supabase.auth.getUser()

  let p: Product
  if (catalog) {
    p = { ...catalog, active: true } as Product
  } else {
    // Only the owning shopkeeper may inspect a non-public/paused/unverified listing.
    if (!user) notFound()
    const { data: product, error } = await supabase
      .from("products")
      .select("*")
      .eq("id", id)
      .maybeSingle()
    if (error) return <ProductReadError id={id} />
    if (!product || product.shopkeeper_id !== user.id) notFound()
    p = product as Product
  }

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

  const discount = priceAvailable
    ? resolveProductDiscountDisplay({
        priceCents: p.price_cents,
        compareAtPriceCents: p.compare_at_price_cents,
        promoEndsAt: p.promo_ends_at,
      })
    : { hasDiscount: false, discountPct: 0, compareAtPriceCents: null }

  const compareAtFormatted =
    discount.hasDiscount && discount.compareAtPriceCents
      ? formatLocalCatalogPrice(discount.compareAtPriceCents, p.currency, null)
      : null

  const galleryImages = [p.image_url, p.thumbnail_url].filter(
    (src): src is string => typeof src === "string" && src.trim().length > 0,
  )

  const specs: Array<{ label: string; value: string }> = []
  if (storeName) specs.push({ label: "Comercio", value: storeName })
  if (p.category) specs.push({ label: "Categoría", value: formatCategory(p.category) })
  if (p.brand) specs.push({ label: "Marca", value: p.brand })
  if (p.variant) specs.push({ label: "Presentación", value: p.variant })
  if (p.sku) specs.push({ label: "SKU", value: p.sku })
  if (!unavailable) specs.push({ label: "Inventario", value: `${p.stock} ${p.stock === 1 ? "unidad" : "unidades"}` })

  return (
    <div className="min-h-svh">
      <SiteHeader />
      <main className="mx-auto max-w-[1280px] px-4 pb-16 sm:px-6 lg:px-8">
        <nav
          aria-label="Ruta de navegación"
          className="flex min-h-14 items-center gap-2 overflow-hidden text-xs text-muted-foreground"
        >
          <Link href="/" className="inline-flex min-h-10 shrink-0 items-center hover:text-foreground">
            Mercado
          </Link>
          <span aria-hidden>/</span>
          {storeHref && storeName ? (
            <Link href={storeHref} className="inline-flex min-h-10 min-w-0 items-center hover:text-foreground">
              <span className="truncate">{storeName}</span>
            </Link>
          ) : (
            <span>Producto</span>
          )}
          {p.category && (
            <>
              <span aria-hidden>/</span>
              {storeHref ? (
                <Link
                  href={`${storeHref}?pasillo=${encodeURIComponent(p.category)}`}
                  className="inline-flex min-h-10 min-w-0 items-center text-foreground/80 hover:text-foreground"
                >
                  <span className="truncate">{formatCategory(p.category)}</span>
                </Link>
              ) : (
                <span className="truncate text-foreground/80">{formatCategory(p.category)}</span>
              )}
            </>
          )}
        </nav>

        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,440px)] lg:gap-12">
          <ProductGallery productId={p.id} title={p.title} images={galleryImages} />

          <div className="min-w-0">
            <h1 className="text-balance font-sans text-2xl font-semibold leading-tight tracking-tight text-foreground sm:text-3xl">
              {p.title}
            </h1>

            {storeHref && storeName && (
              <Link
                href={storeHref}
                className="mt-2 inline-flex items-center text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Vendido por {storeName} →
              </Link>
            )}

            <div className="mt-5 flex flex-col">
              {discount.hasDiscount && compareAtFormatted && (
                <s className="text-sm font-normal text-muted-foreground/75 tabular-nums decoration-muted-foreground/60">
                  <span className="sr-only">Antes </span>
                  {compareAtFormatted}
                </s>
              )}
              <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                {priceAvailable ? (
                  <>
                    <p className="font-sans text-3xl font-semibold tracking-tight tabular-nums text-foreground sm:text-4xl">
                      {formatLocalCatalogPrice(p.price_cents, p.currency, p.price_cop)}
                    </p>
                    {discount.hasDiscount && (
                      <span className="inline-flex items-center rounded-md bg-[var(--discount-bg)] px-2 py-1 text-sm font-semibold leading-none tabular-nums text-[var(--discount-fg)]">
                        -{discount.discountPct}%
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">{LOCAL_DISPLAY_CURRENCY}</span>
                  </>
                ) : (
                  <p className="text-xl font-medium text-muted-foreground">Precio no disponible</p>
                )}
              </div>
            </div>

            {unavailable && (
              <p className="mt-3 text-xs font-medium text-muted-foreground">
                {!p.active ? "Publicación pausada" : "Agotado"}
              </p>
            )}

            <div className="mt-6 border-y border-border/60 py-5">
              {ownProduct ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Este producto pertenece a tu tienda.
                  </p>
                  <Link
                    href="/dashboard"
                    className="mt-3 inline-flex min-h-10 items-center text-sm text-accent underline underline-offset-4"
                  >
                    Administrar inventario
                  </Link>
                </>
              ) : roleBlocked ? (
                <p className="text-sm text-muted-foreground">
                  La compra está habilitada para cuentas de comprador.
                </p>
              ) : sessionUnavailable ? (
                <p className="text-sm text-muted-foreground">
                  Recarga la página para validar tu sesión antes de agregar al carrito.
                </p>
              ) : !priceAvailable ? (
                <button
                  type="button"
                  disabled
                  className="min-h-11 w-full rounded-lg bg-secondary px-5 text-sm text-muted-foreground"
                >
                  Precio no disponible
                </button>
              ) : (
                <>
                  <CardQuantityControl
                    productId={p.id}
                    productTitle={p.title}
                    storeSlug={catalog?.store_slug}
                    stock={p.stock}
                    unavailable={unavailable}
                    unavailableLabel={p.active ? "Agotado" : "No disponible"}
                    variant="pdp"
                  />
                  {!unavailable && (
                    <div className="mt-3 flex items-center justify-between gap-3 text-xs">
                      <Link
                        href="/cart"
                        className="inline-flex min-h-9 items-center text-muted-foreground underline underline-offset-4 hover:text-foreground"
                      >
                        Ir a mi carrito →
                      </Link>
                      <Link
                        href={
                          catalog?.store_slug
                            ? `/app?store=${encodeURIComponent(catalog.store_slug)}&productId=${encodeURIComponent(p.id)}&q=${encodeURIComponent(p.title)}`
                            : `/app?productId=${encodeURIComponent(p.id)}&q=${encodeURIComponent(p.title)}`
                        }
                        className="inline-flex min-h-9 items-center text-muted-foreground underline underline-offset-4 hover:text-foreground"
                      >
                        Consultar con el asistente
                      </Link>
                    </div>
                  )}
                </>
              )}
            </div>

            {specs.length > 0 && (
              <section aria-label="Especificaciones" className="mt-6">
                <h2 className="text-xs font-medium text-muted-foreground">Especificaciones</h2>
                <dl className="mt-2.5 divide-y divide-border/50 border-y border-border/50 text-xs">
                  {specs.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-4 py-2">
                      <dt className="text-muted-foreground">{row.label}</dt>
                      <dd className="text-right font-medium text-foreground">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {p.description?.trim() && (
              <section className="mt-6">
                <h2 className="text-xs font-medium text-muted-foreground">Descripción</h2>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
                  {p.description.trim()}
                </p>
              </section>
            )}
          </div>
        </div>

        {storeHref && storeName && (
          <footer className="mt-10 flex items-center justify-end border-t border-border/60 py-5">
            <Link
              href={storeHref}
              className="inline-flex min-h-10 items-center text-sm text-accent underline underline-offset-4"
            >
              Ver más de {storeName} →
            </Link>
          </footer>
        )}
      </main>
    </div>
  )
}
