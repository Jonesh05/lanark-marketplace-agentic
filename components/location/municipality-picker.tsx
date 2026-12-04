"use client"

import * as React from "react"
import { ArrowLeft, Check, ChevronRight, LoaderCircle, LocateFixed } from "lucide-react"
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { endSentence } from "@/lib/location/copy"
import { roundCoordinate } from "@/lib/location/geo-math"
import type { DepartmentSummary, MunicipalitySummary } from "@/lib/location/types"

/**
 * Shared municipality picker (buyer region + merchant store location).
 *
 * Department -> municipality, plus text search across every municipality.
 * Data comes from /api/geo/* so the ~1,100-row official snapshot is never
 * part of the client bundle.
 *
 * "Usar mi ubicación" (optional): the position is rounded to 2 decimals
 * (about 1 km) in this component before it is sent anywhere, it is used only
 * to look up the nearest municipality, and it is never stored or logged. The
 * result is shown as a guess the person confirms.
 */

export interface MunicipalityPickerProps {
  /** DANE code of the current selection, to mark it in the lists. */
  selectedCode?: string | null
  onSelect: (municipality: MunicipalitySummary) => void
  /** Show the "Usar mi ubicación" block. Off by default. */
  enableGeolocation?: boolean
  /** Text search placeholder. */
  searchPlaceholder?: string
}

const SEARCH_MIN_LENGTH = 2
const SEARCH_DEBOUNCE_MS = 200

const LOCATION_NOTICE =
  "Usamos tu ubicación solo para encontrar tu municipio. No la guardamos."

type GeoState =
  | { status: "idle" }
  | { status: "locating" }
  | { status: "suggested"; municipality: MunicipalitySummary }
  | { status: "error"; message: string }

// Public reference data: cached for the page lifetime (the HTTP cache also
// applies across page loads).
let departmentsCache: DepartmentSummary[] | null = null
const municipalitiesCache = new Map<string, MunicipalitySummary[]>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isMunicipalitySummary(value: unknown): value is MunicipalitySummary {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    typeof value.name === "string" &&
    typeof value.departmentCode === "string" &&
    typeof value.departmentName === "string"
  )
}

function isDepartmentSummary(value: unknown): value is DepartmentSummary {
  return isRecord(value) && typeof value.code === "string" && typeof value.name === "string"
}

/** An error whose message was written for people by our own API (Spanish). */
class ApiMessageError extends Error {}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init)
  const body: unknown = await response.json()
  if (!response.ok) {
    const message = isRecord(body) && typeof body.message === "string" ? body.message : ""
    throw new ApiMessageError(message)
  }
  return body
}

async function loadDepartments(signal: AbortSignal): Promise<DepartmentSummary[]> {
  if (departmentsCache) return departmentsCache
  const body = await fetchJson("/api/geo/departments", { signal })
  const rows = isRecord(body) && Array.isArray(body.departments) ? body.departments : []
  const departments = rows.filter(isDepartmentSummary)
  departmentsCache = departments
  return departments
}

async function loadMunicipalities(
  query: { department: string } | { q: string },
  signal: AbortSignal,
): Promise<MunicipalitySummary[]> {
  const params = new URLSearchParams(query)
  const cacheKey = params.toString()
  const cached = municipalitiesCache.get(cacheKey)
  if (cached) return cached
  const body = await fetchJson(`/api/geo/municipalities?${cacheKey}`, { signal })
  const rows = isRecord(body) && Array.isArray(body.municipalities) ? body.municipalities : []
  const municipalities = rows.filter(isMunicipalitySummary)
  municipalitiesCache.set(cacheKey, municipalities)
  return municipalities
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

const LOAD_ERROR = "No pudimos cargar la lista. Revisa tu conexión e inténtalo de nuevo."
const GEO_LOOKUP_ERROR =
  "No pudimos encontrar tu municipio con la ubicación. Elígelo en la lista."

function Status({ children }: { children: React.ReactNode }) {
  return <p className="px-3 py-5 text-center text-xs text-muted-foreground">{children}</p>
}

function MunicipalityOption({
  municipality,
  selected,
  showDepartment,
  onSelect,
}: {
  municipality: MunicipalitySummary
  selected: boolean
  showDepartment: boolean
  onSelect: (municipality: MunicipalitySummary) => void
}) {
  return (
    <CommandItem
      value={`municipio-${municipality.code}`}
      onSelect={() => onSelect(municipality)}
      className="cursor-pointer"
    >
      <span className="min-w-0 flex-1 truncate">
        {municipality.name}
        {showDepartment && municipality.departmentName !== municipality.name && (
          <span className="opacity-70"> · {municipality.departmentName}</span>
        )}
      </span>
      {selected && <Check aria-label="Seleccionado" className="size-3.5 shrink-0" />}
    </CommandItem>
  )
}

export function MunicipalityPicker({
  selectedCode = null,
  onSelect,
  enableGeolocation = false,
  searchPlaceholder = "Busca tu municipio",
}: MunicipalityPickerProps): React.JSX.Element {
  const [query, setQuery] = React.useState("")
  const [departments, setDepartments] = React.useState<DepartmentSummary[] | null>(
    departmentsCache,
  )
  const [department, setDepartment] = React.useState<DepartmentSummary | null>(null)
  const [municipalities, setMunicipalities] = React.useState<MunicipalitySummary[] | null>(null)
  const [results, setResults] = React.useState<MunicipalitySummary[] | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [geo, setGeo] = React.useState<GeoState>({ status: "idle" })
  const mounted = React.useRef(true)

  const trimmedQuery = query.trim()
  const isSearching = trimmedQuery.length >= SEARCH_MIN_LENGTH

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  React.useEffect(() => {
    if (departments) return
    const controller = new AbortController()
    loadDepartments(controller.signal)
      .then(setDepartments)
      .catch((error: unknown) => {
        if (!isAbort(error)) setLoadError(LOAD_ERROR)
      })
    return () => controller.abort()
  }, [departments])

  React.useEffect(() => {
    setMunicipalities(null)
    if (!department) return
    const controller = new AbortController()
    setLoadError(null)
    loadMunicipalities({ department: department.code }, controller.signal)
      .then(setMunicipalities)
      .catch((error: unknown) => {
        if (!isAbort(error)) setLoadError(LOAD_ERROR)
      })
    return () => controller.abort()
  }, [department])

  React.useEffect(() => {
    setResults(null)
    if (!isSearching) return
    const controller = new AbortController()
    setLoadError(null)
    const timer = window.setTimeout(() => {
      loadMunicipalities({ q: trimmedQuery }, controller.signal)
        .then(setResults)
        .catch((error: unknown) => {
          if (!isAbort(error)) setLoadError(LOAD_ERROR)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [isSearching, trimmedQuery])

  function handleUseMyLocation() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGeo({
        status: "error",
        message:
          "Tu navegador no permite compartir la ubicación. Elige tu municipio en la lista.",
      })
      return
    }
    setGeo({ status: "locating" })
    navigator.geolocation.getCurrentPosition(
      (position) => {
        // Round FIRST (2 decimals, about 1 km). The exact position never
        // leaves this callback: it is not sent, stored or logged.
        const latitude = roundCoordinate(position.coords.latitude)
        const longitude = roundCoordinate(position.coords.longitude)
        fetchJson("/api/geo/nearest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ latitude, longitude }),
        })
          .then((body) => {
            if (!mounted.current) return
            const municipality = isRecord(body) ? body.municipality : null
            setGeo(
              isMunicipalitySummary(municipality)
                ? { status: "suggested", municipality }
                : { status: "error", message: GEO_LOOKUP_ERROR },
            )
          })
          .catch((error: unknown) => {
            if (!mounted.current) return
            // Our API explains itself (e.g. "fuera de Colombia"); anything
            // else (offline, timeouts) gets the generic sentence.
            const message =
              error instanceof ApiMessageError && error.message.length > 0
                ? error.message
                : GEO_LOOKUP_ERROR
            setGeo({ status: "error", message })
          })
      },
      (positionError) => {
        if (!mounted.current) return
        const message =
          positionError.code === positionError.PERMISSION_DENIED
            ? "No diste permiso para usar tu ubicación. Puedes elegir tu municipio en la lista."
            : positionError.code === positionError.TIMEOUT
              ? "La ubicación tardó demasiado. Inténtalo de nuevo o elige tu municipio en la lista."
              : "No pudimos obtener tu ubicación. Elige tu municipio en la lista."
        setGeo({ status: "error", message })
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    )
  }

  const showLoadError = loadError !== null

  return (
    <div className="flex flex-col">
      {enableGeolocation && (
        <div className="flex flex-col gap-2 border-b border-border/60 p-3">
          {geo.status === "suggested" ? (
            <>
              <p className="text-xs leading-relaxed text-foreground" role="status">
                {endSentence(
                  geo.municipality.departmentName !== geo.municipality.name
                    ? `Parece que estás en ${geo.municipality.name}, ${geo.municipality.departmentName}`
                    : `Parece que estás en ${geo.municipality.name}`,
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onSelect(geo.municipality)}
                  className="inline-flex min-h-9 items-center justify-center rounded-xl bg-accent px-3 text-xs font-medium text-accent-foreground transition hover:brightness-110"
                >
                  Sí, usar {geo.municipality.name}
                </button>
                <button
                  type="button"
                  onClick={() => setGeo({ status: "idle" })}
                  className="inline-flex min-h-9 items-center justify-center rounded-xl border border-border/70 px-3 text-xs text-foreground transition-colors hover:border-accent/50"
                >
                  Elegir otro
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleUseMyLocation}
                disabled={geo.status === "locating"}
                className="inline-flex min-h-9 w-full items-center justify-center gap-2 rounded-xl border border-border/70 bg-background/60 px-3 text-xs font-medium text-foreground transition-colors hover:border-accent/50 disabled:opacity-60"
              >
                {geo.status === "locating" ? (
                  <LoaderCircle aria-hidden className="size-3.5 animate-spin text-accent" />
                ) : (
                  <LocateFixed aria-hidden className="size-3.5 text-accent" />
                )}
                {geo.status === "locating" ? "Buscando tu municipio…" : "Usar mi ubicación"}
              </button>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {LOCATION_NOTICE}
              </p>
              {geo.status === "error" && (
                <p role="alert" className="text-[11px] leading-relaxed text-destructive">
                  {geo.message}
                </p>
              )}
            </>
          )}
        </div>
      )}

      <Command
        shouldFilter={false}
        label="Elegir municipio"
        className="h-auto rounded-none bg-transparent"
      >
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
        />
        <CommandList label="Departamentos y municipios" className="max-h-[38svh] sm:max-h-64">
          {showLoadError && (
            <p role="alert" className="px-3 py-5 text-center text-xs text-destructive">
              {loadError}
            </p>
          )}
          {isSearching ? (
            results === null ? (
              !showLoadError && <Status>Buscando…</Status>
            ) : results.length === 0 ? (
              <Status>No encontramos un municipio con ese nombre.</Status>
            ) : (
              <CommandGroup heading="Municipios">
                {results.map((municipality) => (
                  <MunicipalityOption
                    key={municipality.code}
                    municipality={municipality}
                    selected={municipality.code === selectedCode}
                    showDepartment
                    onSelect={onSelect}
                  />
                ))}
              </CommandGroup>
            )
          ) : department ? (
            <CommandGroup heading={department.name}>
              <CommandItem
                value="volver-a-departamentos"
                onSelect={() => setDepartment(null)}
                className="cursor-pointer"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                <span>Todos los departamentos</span>
              </CommandItem>
              {municipalities === null
                ? !showLoadError && <Status>Cargando municipios…</Status>
                : municipalities.map((municipality) => (
                    <MunicipalityOption
                      key={municipality.code}
                      municipality={municipality}
                      selected={municipality.code === selectedCode}
                      showDepartment={false}
                      onSelect={onSelect}
                    />
                  ))}
            </CommandGroup>
          ) : departments === null ? (
            !showLoadError && <Status>Cargando departamentos…</Status>
          ) : (
            <CommandGroup heading="Departamentos">
              {departments.map((item) => (
                <CommandItem
                  key={item.code}
                  value={`departamento-${item.code}`}
                  onSelect={() => setDepartment(item)}
                  className="cursor-pointer"
                >
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <ChevronRight aria-hidden className="size-3.5 shrink-0 opacity-60" />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </div>
  )
}
