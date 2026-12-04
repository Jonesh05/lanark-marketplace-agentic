"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { CloseIcon, LocationIcon } from "@/components/brand/icons"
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
        Cargando mapa interactivo de Colombia…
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
  // Strictly ephemeral UI state for inspecting inactive zones; never persisted.
  const [inspectedInactiveZone, setInspectedInactiveZone] = React.useState(false)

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

  function handleChipClick(item: ActiveMunicipalityCoverage): void {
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

  const selectedStoreNames = selectedMunicipality?.storeNames ?? []

  return (
    <section
      aria-labelledby="colombia-coverage-title"
      className="mb-7 rounded-2xl border border-border bg-card/60 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id="colombia-coverage-title"
              className="inline-flex items-center gap-1.5 font-serif text-xl leading-snug text-foreground sm:text-2xl"
            >
              <LocationIcon className="size-4 text-accent" />
              Cobertura en Colombia
            </h3>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-wider ${
                isColombiaActive
                  ? "border-accent/35 bg-accent/10 text-accent"
                  : "border-border bg-muted text-muted-foreground"
              }`}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${
                  isColombiaActive ? "bg-accent" : "bg-muted-foreground"
                }`}
              />
              {isColombiaActive ? "CO · Activo" : "Bloqueado"}
            </span>
          </div>

          <p className="mt-1 text-xs tabular-nums text-muted-foreground sm:text-sm">
            {activeMunicipalities.length > 0
              ? `${activeMunicipalities.length} ${
                  activeMunicipalities.length === 1 ? "municipio activo" : "municipios activos"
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
                  } en Colombia · ${coverage.countryActiveProductsCount ?? 0} ${
                    coverage.countryActiveProductsCount === 1 ? "producto" : "productos"
                  } · pendiente asignar municipio DANE`
                : "Próximamente nuevas zonas en Colombia"}
          </p>
        </div>

        {selectedMunicipality && onSelectMunicipality && (
          <button
            type="button"
            onClick={handleResetSelection}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:border-accent hover:text-foreground"
          >
            <span>Ver todo</span>
            <CloseIcon className="size-3.5" />
          </button>
        )}
      </div>

      <div className="relative h-[300px] w-full overflow-hidden rounded-xl border border-border/70 bg-background sm:h-[360px]">
        <ColombiaMapLibreCanvas
          activeMunicipalities={isColombiaActive ? activeMunicipalities : []}
          selectedMunicipalityCode={selectedMunicipalityCode}
          onSelectMunicipality={handleSelectFromMap}
          onInspectInactiveZone={handleInspectInactiveZone}
        />

        {selectedMunicipality ? (
          <div className="pointer-events-auto absolute left-3 top-3 z-10 max-w-[min(20rem,calc(100%-4.5rem))] rounded-xl border border-border/80 bg-background/90 px-3.5 py-2.5 shadow-sm backdrop-blur-md">
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {selectedMunicipality.municipalityName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {selectedMunicipality.departmentName}
                </p>
              </div>
              {onSelectMunicipality && (
                <button
                  type="button"
                  onClick={handleResetSelection}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card/80 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-accent hover:text-foreground"
                >
                  <span>Ver todo</span>
                  <CloseIcon className="size-3" />
                </button>
              )}
            </div>

            {selectedStoreNames.length > 0 && (
              <p className="mt-1.5 line-clamp-2 text-xs text-foreground/90">
                {selectedStoreNames.join(" · ")}
              </p>
            )}

            <p className="mt-1 text-xs tabular-nums text-muted-foreground">
              {selectedMunicipality.activeStoresCount}{" "}
              {selectedMunicipality.activeStoresCount === 1
                ? "comercio verificado"
                : "comercios verificados"}{" "}
              · {selectedMunicipality.activeProductsCount}{" "}
              {selectedMunicipality.activeProductsCount === 1
                ? "producto activo"
                : "productos activos"}
            </p>
          </div>
        ) : inspectedInactiveZone ? (
          <div
            role="status"
            className="pointer-events-auto absolute left-3 top-3 z-10 flex max-w-[min(24rem,calc(100%-4.5rem))] items-center gap-2 rounded-full border border-border/80 bg-background/90 px-3.5 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-md"
          >
            <span className="truncate">
              Próximamente en tu zona — aún no hay comercios verificados aquí
            </span>
            <button
              type="button"
              aria-label="Cerrar aviso"
              onClick={() => setInspectedInactiveZone(false)}
              className="inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground transition-colors hover:text-foreground"
            >
              <CloseIcon className="size-3.5" />
            </button>
          </div>
        ) : null}
      </div>

      {activeMunicipalities.length > 0 && (
        <div
          role="list"
          aria-label="Municipios activos en Colombia"
          className="no-scrollbar mt-3.5 flex items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible"
        >
          {activeMunicipalities.map((item) => {
            const isSelected = selectedMunicipalityCode === item.municipalityCode
            return (
              <button
                key={item.municipalityCode}
                type="button"
                role="listitem"
                aria-pressed={isSelected}
                onClick={() => handleChipClick(item)}
                className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
                  isSelected
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-border bg-background text-foreground hover:border-accent/60"
                }`}
              >
                <span className="font-medium">{item.municipalityName}</span>
                <span
                  className={`text-xs ${
                    isSelected ? "text-accent-foreground/85" : "text-muted-foreground"
                  }`}
                >
                  {item.departmentName}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
                    isSelected
                      ? "bg-accent-foreground/15 text-accent-foreground"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {item.activeStoresCount}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
