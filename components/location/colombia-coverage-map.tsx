"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { ArrowUpRightIcon, CloseIcon, LocationIcon } from "@/components/brand/icons"
import type {
  ActiveMunicipalityCoverage,
  TerritoryCoverageSnapshot,
} from "@/domain/ports/territory.port"

const ColombiaMapLibreCanvas = dynamic(
  () =>
    import("./colombia-maplibre-canvas").then((mod) => ({
      default: mod.ColombiaMapLibreCanvas,
    })),
  {
    ssr: false,
    loading: () => (
      <div
        aria-busy="true"
        className="flex h-full w-full items-center justify-center bg-background text-xs text-muted-foreground"
      >
        Cargando mapa de cobertura…
      </div>
    ),
  },
)

export interface ColombiaCoverageMapProps {
  coverage: TerritoryCoverageSnapshot
  selectedMunicipalityCode?: string | null
  onSelectMunicipality?: (municipality: ActiveMunicipalityCoverage | null) => void
}

export function ColombiaCoverageMap({
  coverage,
  selectedMunicipalityCode = null,
  onSelectMunicipality,
}: ColombiaCoverageMapProps): React.JSX.Element {
  // Strictly ephemeral UI state; never persisted to storage/cookies.
  const [inspectedInactiveZone, setInspectedInactiveZone] = React.useState(false)
  const [shouldMountMap, setShouldMountMap] = React.useState(false)
  const containerRef = React.useRef<HTMLElement>(null)

  React.useEffect(() => {
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === "undefined") {
      setShouldMountMap(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldMountMap(true)
          observer.disconnect()
        }
      },
      { rootMargin: "220px" },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const activeMunicipalities = React.useMemo(
    () => coverage.activeMunicipalities.filter((item) => item.activeStoresCount > 0),
    [coverage.activeMunicipalities],
  )

  const selectedMunicipality = React.useMemo(
    () =>
      activeMunicipalities.find(
        (item) => item.municipalityCode === selectedMunicipalityCode,
      ) ?? null,
    [activeMunicipalities, selectedMunicipalityCode],
  )

  const isColombiaActive = coverage.country.status === "ACTIVE"

  const handleSelectFromMap = React.useCallback(
    (item: ActiveMunicipalityCoverage) => {
      setInspectedInactiveZone(false)
      onSelectMunicipality?.(item)
    },
    [onSelectMunicipality],
  )

  const handleInspectInactiveZone = React.useCallback(() => {
    setInspectedInactiveZone(true)
  }, [])

  function handleZoneClick(item: ActiveMunicipalityCoverage): void {
    setInspectedInactiveZone(false)
    if (selectedMunicipalityCode === item.municipalityCode) {
      onSelectMunicipality?.(null)
    } else {
      onSelectMunicipality?.(item)
    }
  }

  function handleResetSelection(): void {
    setInspectedInactiveZone(false)
    onSelectMunicipality?.(null)
  }

  const selectedStoreLinks = React.useMemo(() => {
    if (!selectedMunicipality) return []
    const names = selectedMunicipality.storeNames ?? []
    const slugs = selectedMunicipality.storeSlugs ?? []
    return names.map((name, idx) => ({
      name,
      slug: slugs[idx] ?? null,
    }))
  }, [selectedMunicipality])

  return (
    <section
      ref={containerRef}
      aria-labelledby="colombia-coverage-title"
      className="rounded-xl border border-border/70 bg-card/50 p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h3
            id="colombia-coverage-title"
            className="inline-flex items-center gap-1.5 font-sans text-base font-semibold tracking-tight text-foreground"
          >
            <LocationIcon className="size-4 text-accent" />
            <span>Zonas activas en Colombia</span>
          </h3>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {activeMunicipalities.length > 0
              ? `${activeMunicipalities.length} ${
                  activeMunicipalities.length === 1 ? "municipio" : "municipios"
                } · ${coverage.totalActiveStores} ${
                  coverage.totalActiveStores === 1 ? "comercio" : "comercios"
                } · ${coverage.totalActiveProducts} ${
                  coverage.totalActiveProducts === 1 ? "producto" : "productos"
                }`
              : (coverage.countryActiveStoresCount ?? 0) > 0
                ? `${coverage.countryActiveStoresCount} ${
                    coverage.countryActiveStoresCount === 1
                      ? "comercio activo"
                      : "comercios activos"
                  } en Colombia`
                : "Próximamente nuevas zonas activas"}
          </p>
        </div>

        {selectedMunicipality && onSelectMunicipality && (
          <button
            type="button"
            onClick={handleResetSelection}
            className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
          >
            <span>Ver todo el país</span>
            <CloseIcon className="size-3" />
          </button>
        )}
      </div>

      {/* 2-column Split layout: interactive map left, scannable active zones/stores right */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="relative h-[260px] w-full overflow-hidden rounded-lg border border-border/60 bg-background lg:h-[280px]">
          {shouldMountMap ? (
            <ColombiaMapLibreCanvas
              activeMunicipalities={isColombiaActive ? activeMunicipalities : []}
              selectedMunicipalityCode={selectedMunicipalityCode}
              onSelectMunicipality={handleSelectFromMap}
              onInspectInactiveZone={handleInspectInactiveZone}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
              Mapa de cobertura en Colombia
            </div>
          )}

          {selectedMunicipality ? (
            <div className="pointer-events-auto absolute left-3 top-3 z-10 max-w-[min(19rem,calc(100%-4rem))] rounded-lg border border-border/80 bg-background/92 px-3 py-2 shadow-sm backdrop-blur-md">
              <p className="truncate text-xs font-semibold text-foreground">
                {selectedMunicipality.municipalityName}
              </p>
              <p className="truncate text-[11px] text-muted-foreground">
                {selectedMunicipality.departmentName} · {selectedMunicipality.activeStoresCount}{" "}
                {selectedMunicipality.activeStoresCount === 1 ? "comercio" : "comercios"}
              </p>
              {selectedStoreLinks.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {selectedStoreLinks.slice(0, 3).map((store) =>
                    store.slug ? (
                      <Link
                        key={store.slug}
                        href={`/store/${store.slug}`}
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent underline underline-offset-2"
                      >
                        <span>{store.name}</span>
                        <ArrowUpRightIcon className="size-3" />
                      </Link>
                    ) : (
                      <span key={store.name} className="text-[11px] text-foreground/85">
                        {store.name}
                      </span>
                    ),
                  )}
                </div>
              )}
            </div>
          ) : inspectedInactiveZone ? (
            <div
              role="status"
              className="pointer-events-auto absolute left-3 top-3 z-10 flex max-w-[min(23rem,calc(100%-4rem))] items-center gap-2 rounded-lg border border-border/80 bg-background/92 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-md"
            >
              <span className="truncate">
                Aún sin comercios aquí.{" "}
                <Link
                  href="/auth/login?role=shopkeeper"
                  className="font-medium text-foreground underline underline-offset-2"
                >
                  Publica tu comercio →
                </Link>
              </span>
              <button
                type="button"
                aria-label="Cerrar aviso"
                onClick={() => setInspectedInactiveZone(false)}
                className="inline-flex shrink-0 items-center justify-center p-0.5 text-muted-foreground hover:text-foreground"
              >
                <CloseIcon className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        <div className="flex max-h-[280px] flex-col rounded-lg border border-border/60 bg-background/60 p-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            Municipios con inventario
          </p>
          {activeMunicipalities.length > 0 ? (
            <ul
              aria-label="Municipios activos en Colombia"
              className="no-scrollbar flex flex-1 flex-col gap-1 overflow-y-auto pr-0.5"
            >
              {activeMunicipalities.map((item) => {
                const isSelected = selectedMunicipalityCode === item.municipalityCode
                return (
                  <li key={item.municipalityCode}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleZoneClick(item)}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                        isSelected
                          ? "bg-secondary font-medium text-foreground"
                          : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                      }`}
                    >
                      <span className="min-w-0 truncate">
                        <span className="block truncate text-foreground">
                          {item.municipalityName}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {item.departmentName}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                        {item.activeStoresCount}{" "}
                        {item.activeStoresCount === 1 ? "tienda" : "tiendas"}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              Selecciona una zona en el mapa para consultar disponibilidad.
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
