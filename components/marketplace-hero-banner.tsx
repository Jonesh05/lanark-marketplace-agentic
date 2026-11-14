"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, MapPin, Search } from "lucide-react"
import {
  parseRegionCookie,
  REGION_CITIES,
  REGION_COUNTRY_NAMES,
  type RequestRegion,
} from "@/lib/geo"

export interface HeroStore {
  name: string
  slug: string
  category?: string | null
  country?: string | null
  city?: string | null
}

export interface MarketplaceHeroBannerProps {
  region: RequestRegion
  stores: HeroStore[]
  categories: Array<{ name: string; count: number }>
  totalProducts: number
  initialQuery?: string
}

function monogram(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
  return letters.toUpperCase() || "?"
}

function resolveCountryFromTimezone(tz: string): string | null {
  const normalized = tz.trim()
  if (normalized === "America/Bogota") return "CO"
  if (
    normalized === "America/Mexico_City" ||
    normalized === "America/Monterrey" ||
    normalized === "America/Guadalajara" ||
    normalized === "America/Cancun" ||
    normalized === "America/Tijuana" ||
    normalized === "America/Merida"
  ) {
    return "MX"
  }
  if (normalized === "America/Lima") return "PE"
  return null
}

export function MarketplaceHeroBanner({
  region,
  stores,
  categories,
  totalProducts,
  initialQuery = "",
}: MarketplaceHeroBannerProps): React.JSX.Element {
  const router = useRouter()
  const hasQuery = initialQuery.trim().length > 0

  const [activeCountry, setActiveCountry] = React.useState<string>(
    region.country || "CO",
  )
  const [activeCity, setActiveCity] = React.useState<string>(
    region.city || "Seleccionar ciudad",
  )
  const [isPickerOpen, setIsPickerOpen] = React.useState<boolean>(false)
  const pickerRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    setActiveCountry(region.country || "CO")
    setActiveCity(region.city || "Seleccionar ciudad")
  }, [region.country, region.city])

  React.useEffect(() => {
    const saved = parseRegionCookie(document.cookie)
    if (saved) {
      setActiveCountry(saved.country)
      setActiveCity(saved.city)
      return
    }

    if (region.isDefaultFallback || region.city === "Seleccionar ciudad") {
      try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
        if (tz) {
          const detectedCountry = resolveCountryFromTimezone(tz)
          if (detectedCountry) {
            setActiveCountry(detectedCountry)
          }
        }
      } catch (err) {
        if (err instanceof Error) {
          // Keep server fallback when Intl timezone resolution is unavailable
        }
      }
    }
  }, [region.isDefaultFallback, region.city])

  React.useEffect(() => {
    if (!isPickerOpen) return

    function handlePointerDown(event: MouseEvent) {
      if (
        pickerRef.current &&
        event.target instanceof Node &&
        !pickerRef.current.contains(event.target)
      ) {
        setIsPickerOpen(false)
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsPickerOpen(false)
      }
    }

    document.addEventListener("mousedown", handlePointerDown)
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("mousedown", handlePointerDown)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [isPickerOpen])

  function handleSelectCity(country: string, city: string) {
    document.cookie = `lanark_region=${encodeURIComponent(JSON.stringify({ country, city }))}; path=/; max-age=31536000; SameSite=Lax`
    setActiveCountry(country)
    setActiveCity(city)
    setIsPickerOpen(false)
    router.refresh()
  }

  const countryEntries = Object.entries(REGION_CITIES)

  return (
    <section className="border-b border-border/60 bg-background">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-12 sm:py-16">
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <div ref={pickerRef} className="relative">
              <button
                type="button"
                onClick={() => setIsPickerOpen((prev) => !prev)}
                aria-expanded={isPickerOpen}
                aria-haspopup="dialog"
                className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card px-3.5 py-1.5 font-mono text-[11px] text-foreground transition-colors hover:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/40"
              >
                <span>
                  📍 Enviar a: {activeCity}, {activeCountry} ▾
                </span>
              </button>

              {isPickerOpen && (
                <div
                  role="dialog"
                  aria-label="Seleccionar ciudad y país de entrega"
                  className="absolute left-0 top-full z-50 mt-2 w-72 rounded-2xl border border-border/80 bg-card p-3 shadow-2xl shadow-black/40 sm:w-80"
                >
                  <div className="mb-2 flex items-center justify-between border-b border-border/60 pb-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                      <MapPin className="h-3 w-3 text-accent" />
                      Selecciona tu ciudad
                    </span>
                    <span className="font-mono text-[10px] text-accent">
                      {REGION_COUNTRY_NAMES[activeCountry] ?? activeCountry}
                    </span>
                  </div>

                  <div className="flex max-h-72 flex-col gap-3 overflow-y-auto pr-1">
                    {countryEntries.map(([countryCode, cities]) => {
                      const countryLabel =
                        REGION_COUNTRY_NAMES[countryCode] ?? countryCode
                      return (
                        <div key={countryCode} className="flex flex-col gap-1.5">
                          <span className="px-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                            {countryLabel} ({countryCode})
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            {cities.map((city) => {
                              const isSelected =
                                activeCountry === countryCode &&
                                activeCity === city
                              return (
                                <button
                                  key={`${countryCode}:${city}`}
                                  type="button"
                                  onClick={() =>
                                    handleSelectCity(countryCode, city)
                                  }
                                  className={
                                    "flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-1.5 text-left text-xs transition-colors " +
                                    (isSelected
                                      ? "border-accent bg-accent/15 font-medium text-accent"
                                      : "border-border/50 bg-background/60 text-foreground hover:border-accent/50 hover:bg-background")
                                  }
                                >
                                  <span className="truncate">{city}</span>
                                  {isSelected && (
                                    <Check className="h-3 w-3 shrink-0 text-accent" />
                                  )}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>

            {totalProducts > 0 && (
              <span className="font-mono text-[11px] text-muted-foreground">
                {totalProducts}{" "}
                {totalProducts === 1 ? "producto disponible" : "productos disponibles"}
              </span>
            )}
          </div>

          <h1 className="max-w-3xl font-serif text-4xl leading-[1.02] tracking-tight text-balance text-foreground sm:text-6xl">
            Lo que buscas, directo de las tiendas de tu ciudad.
          </h1>

          <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
            Explora comercios verificados en{" "}
            {activeCity === "Seleccionar ciudad"
              ? REGION_COUNTRY_NAMES[activeCountry] ?? activeCountry
              : `${activeCity}, ${REGION_COUNTRY_NAMES[activeCountry] ?? activeCountry}`}{" "}
            y compra con entrega protegida.
          </p>

          <form
            action="/"
            method="GET"
            className="flex w-full max-w-2xl items-center gap-2 rounded-2xl border border-border/80 bg-card p-2 transition-colors focus-within:border-accent/60"
          >
            <Search
              aria-hidden
              className="ml-3 h-4 w-4 shrink-0 text-muted-foreground"
            />
            <input
              type="search"
              name="q"
              defaultValue={initialQuery}
              placeholder="Busca productos, tiendas o categorías en tu ciudad..."
              aria-label="Busca productos, tiendas o categorías en tu ciudad"
              className="h-11 w-full bg-transparent px-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex h-11 shrink-0 items-center justify-center rounded-xl bg-accent px-5 text-sm font-medium text-accent-foreground transition hover:brightness-110"
            >
              Buscar
            </button>
          </form>

          {categories.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {categories.slice(0, 5).map((c) => (
                <Link
                  key={c.name}
                  href={`/?category=${encodeURIComponent(c.name)}`}
                  className="rounded-full border border-border/70 px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-accent/50 hover:text-foreground"
                >
                  {c.name}
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Section A: Matching Verified Stores */}
        <div className="flex flex-col gap-3">
          <h2 className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted-foreground">
            {hasQuery
              ? "TIENDAS VERIFICADAS QUE VENDEN ESTO"
              : "TIENDAS VERIFICADAS EN TU REGIÓN"}
          </h2>

          {stores.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {hasQuery
                ? "Ninguna tienda verificada de tu región vende esto todavía."
                : "Aún no hay tiendas activas en esta región."}
            </p>
          ) : (
            <ul className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2">
              {stores.map((store) => (
                <li key={store.slug} className="snap-start">
                  <Link
                    href={`/store/${store.slug}`}
                    className="flex w-64 flex-col justify-between gap-3 rounded-2xl border border-border/70 bg-card p-4 transition-colors hover:border-accent/50"
                  >
                    <div className="flex items-center gap-3">
                      <span
                        aria-hidden
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 font-serif text-base text-accent"
                      >
                        {monogram(store.name)}
                      </span>
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="truncate text-sm font-medium text-foreground">
                          {store.name}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {store.category && (
                            <span className="inline-flex w-fit items-center truncate rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                              {store.category}
                            </span>
                          )}
                          {store.city && (
                            <span className="inline-flex w-fit items-center truncate rounded-md border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                              {store.city}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <span className="truncate text-xs text-accent">
                      Ver {store.name} ↗
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}
