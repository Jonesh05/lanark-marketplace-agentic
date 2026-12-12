"use client"

import * as React from "react"
import "maplibre-gl/dist/maplibre-gl.css"
import {
  AttributionControl,
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type LngLatBoundsLike,
  type MapLayerMouseEvent,
  type MapMouseEvent,
  type MapStyleImageMissingEvent,
  type StyleSpecification,
} from "maplibre-gl"
import type { ActiveMunicipalityCoverage } from "@/domain/ports/territory.port"
import { stripUnavailableSpritePatterns } from "@/lib/map/style"

const OPENFREEMAP_DARK_STYLE = "https://tiles.openfreemap.org/styles/dark"
const COLOMBIA_CENTER: [number, number] = [-74.1, 4.6]
const COLOMBIA_DEFAULT_ZOOM = 4.8
const FOCUS_ZOOM = 9.5
const COLOMBIA_MAX_BOUNDS: LngLatBoundsLike = [
  [-84.5, -5.5],
  [-65.0, 15.5],
]

const SOURCE_ID = "lanark-active-municipalities"
const HALO_LAYER_ID = "lanark-municipality-halo"
const PIN_LAYER_ID = "lanark-municipality-pin"
const LABEL_LAYER_ID = "lanark-municipality-label"
const SELECTED_LABEL_LAYER_ID = "lanark-municipality-label-selected"

const FALLBACK_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    "carto-dark": {
      type: "raster",
      tiles: [
        "https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
        "https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png",
      ],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors © CARTO",
    },
  },
  layers: [
    {
      id: "carto-dark-base",
      type: "raster",
      source: "carto-dark",
      minzoom: 0,
      maxzoom: 19,
    },
  ],
}

interface MunicipalityFeatureProperties {
  municipalityCode: string
  municipalityName: string
  departmentName: string
  activeStoresCount: number
  activeProductsCount: number
  storeNamesLabel: string
  selected: boolean
}

interface MunicipalityPointFeature {
  type: "Feature"
  id: string
  geometry: {
    type: "Point"
    coordinates: [number, number]
  }
  properties: MunicipalityFeatureProperties
}

interface MunicipalityFeatureCollection {
  type: "FeatureCollection"
  features: MunicipalityPointFeature[]
}

interface HoveredMunicipalityInfo {
  readonly municipalityCode: string
  readonly municipalityName: string
  readonly departmentName: string
  readonly activeStoresCount: number
  readonly activeProductsCount: number
  readonly storeNamesLabel: string
}

export interface ColombiaMapLibreCanvasProps {
  readonly activeMunicipalities: readonly ActiveMunicipalityCoverage[]
  readonly selectedMunicipalityCode?: string | null
  readonly onSelectMunicipality?: (municipality: ActiveMunicipalityCoverage) => void
  readonly onInspectInactiveZone?: () => void
}

function hasValidCoordinates(
  item: ActiveMunicipalityCoverage,
): item is ActiveMunicipalityCoverage & { readonly latitude: number; readonly longitude: number } {
  return (
    typeof item.latitude === "number" &&
    Number.isFinite(item.latitude) &&
    typeof item.longitude === "number" &&
    Number.isFinite(item.longitude)
  )
}

function buildMunicipalitiesGeoJson(
  activeMunicipalities: readonly ActiveMunicipalityCoverage[],
  selectedMunicipalityCode: string | null,
): MunicipalityFeatureCollection {
  const features: MunicipalityPointFeature[] = []

  for (const item of activeMunicipalities) {
    if (item.activeStoresCount <= 0 || !hasValidCoordinates(item)) continue
    features.push({
      type: "Feature",
      id: item.municipalityCode,
      geometry: {
        type: "Point",
        coordinates: [item.longitude, item.latitude],
      },
      properties: {
        municipalityCode: item.municipalityCode,
        municipalityName: item.municipalityName,
        departmentName: item.departmentName,
        activeStoresCount: item.activeStoresCount,
        activeProductsCount: item.activeProductsCount,
        storeNamesLabel: (item.storeNames ?? []).slice(0, 3).join(", "),
        selected: item.municipalityCode === selectedMunicipalityCode,
      },
    })
  }

  return {
    type: "FeatureCollection",
    features,
  }
}

function isGeoJsonSource(source: unknown): source is GeoJSONSource {
  return (
    typeof source === "object" &&
    source !== null &&
    "setData" in source &&
    typeof (source as { setData?: unknown }).setData === "function"
  )
}

function registerTransparentFallbackImage(map: MapLibreMap, id: string): void {
  if (!id || map.hasImage(id)) return
  map.addImage(id, {
    width: 1,
    height: 1,
    data: new Uint8Array([0, 0, 0, 0]),
  })
}

function resolveStyleFontStack(map: MapLibreMap): string[] {
  const style = map.getStyle()
  if (!style || !Array.isArray(style.layers)) {
    return ["Noto Sans Regular"]
  }
  for (const layer of style.layers) {
    if (layer.type !== "symbol" || !layer.layout) continue
    const layout = layer.layout as Record<string, unknown>
    const font = layout["text-font"]
    if (Array.isArray(font) && font.length > 0 && font.every((entry) => typeof entry === "string")) {
      return font
    }
  }
  return ["Noto Sans Regular"]
}

function ensureCoverageLayers(map: MapLibreMap, data: MunicipalityFeatureCollection): void {
  const existingSource = map.getSource(SOURCE_ID)
  if (isGeoJsonSource(existingSource)) {
    existingSource.setData(data)
  } else {
    map.addSource(SOURCE_ID, {
      type: "geojson",
      data,
    })
  }

  if (!map.getLayer(HALO_LAYER_ID)) {
    map.addLayer({
      id: HALO_LAYER_ID,
      type: "circle",
      source: SOURCE_ID,
      paint: {
        "circle-radius": [
          "+",
          ["case", ["boolean", ["get", "selected"], false], 18, 13],
          ["min", ["*", ["get", "activeStoresCount"], 2.5], 14],
        ],
        "circle-color": "#22c55e",
        "circle-opacity": ["case", ["boolean", ["get", "selected"], false], 0.34, 0.22],
        "circle-blur": 0.6,
      },
    })
  }

  if (!map.getLayer(PIN_LAYER_ID)) {
    map.addLayer({
      id: PIN_LAYER_ID,
      type: "circle",
      source: SOURCE_ID,
      paint: {
        "circle-radius": ["case", ["boolean", ["get", "selected"], false], 10, 7],
        "circle-color": ["case", ["boolean", ["get", "selected"], false], "#4ade80", "#10b981"],
        "circle-stroke-width": 2,
        "circle-stroke-color": "#09090b",
      },
    })
  }

  const hasGlyphs = Boolean(map.getStyle()?.glyphs)
  if (!hasGlyphs) return

  const fontStack = resolveStyleFontStack(map)

  if (!map.getLayer(LABEL_LAYER_ID)) {
    map.addLayer({
      id: LABEL_LAYER_ID,
      type: "symbol",
      source: SOURCE_ID,
      minzoom: 5.8,
      filter: ["!=", ["get", "selected"], true],
      layout: {
        "text-field": ["get", "municipalityName"],
        "text-font": fontStack,
        "text-size": 11.5,
        "text-offset": [0, 1.35],
        "text-anchor": "top",
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": "#e4e4e7",
        "text-halo-color": "#09090b",
        "text-halo-width": 1.4,
      },
    })
  }

  if (!map.getLayer(SELECTED_LABEL_LAYER_ID)) {
    map.addLayer({
      id: SELECTED_LABEL_LAYER_ID,
      type: "symbol",
      source: SOURCE_ID,
      filter: ["==", ["get", "selected"], true],
      layout: {
        "text-field": ["get", "municipalityName"],
        "text-font": fontStack,
        "text-size": 13,
        "text-offset": [0, 1.45],
        "text-anchor": "top",
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": "#f4f4f5",
        "text-halo-color": "#09090b",
        "text-halo-width": 1.6,
      },
    })
  }
}

function readHoveredInfo(event: MapLayerMouseEvent): HoveredMunicipalityInfo | null {
  const feature = event.features?.[0]
  const props = feature?.properties
  if (!props) return null

  const municipalityCode = typeof props.municipalityCode === "string" ? props.municipalityCode : null
  const municipalityName = typeof props.municipalityName === "string" ? props.municipalityName : null
  const departmentName = typeof props.departmentName === "string" ? props.departmentName : ""
  const activeStoresCount =
    typeof props.activeStoresCount === "number"
      ? props.activeStoresCount
      : Number(props.activeStoresCount ?? 0)
  const activeProductsCount =
    typeof props.activeProductsCount === "number"
      ? props.activeProductsCount
      : Number(props.activeProductsCount ?? 0)
  const storeNamesLabel = typeof props.storeNamesLabel === "string" ? props.storeNamesLabel : ""

  if (!municipalityCode || !municipalityName) return null
  return {
    municipalityCode,
    municipalityName,
    departmentName,
    activeStoresCount,
    activeProductsCount,
    storeNamesLabel,
  }
}

export function ColombiaMapLibreCanvas({
  activeMunicipalities,
  selectedMunicipalityCode = null,
  onSelectMunicipality,
  onInspectInactiveZone,
}: ColombiaMapLibreCanvasProps): React.JSX.Element {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const mapRef = React.useRef<MapLibreMap | null>(null)
  const [hovered, setHovered] = React.useState<HoveredMunicipalityInfo | null>(null)
  const [webglUnavailable, setWebglUnavailable] = React.useState(false)

  const geoJson = React.useMemo(
    () => buildMunicipalitiesGeoJson(activeMunicipalities, selectedMunicipalityCode),
    [activeMunicipalities, selectedMunicipalityCode],
  )

  const geoJsonRef = React.useRef<MunicipalityFeatureCollection>(geoJson)
  geoJsonRef.current = geoJson

  const activeMunicipalitiesRef = React.useRef(activeMunicipalities)
  activeMunicipalitiesRef.current = activeMunicipalities

  const onSelectMunicipalityRef = React.useRef(onSelectMunicipality)
  onSelectMunicipalityRef.current = onSelectMunicipality

  const onInspectInactiveZoneRef = React.useRef(onInspectInactiveZone)
  onInspectInactiveZoneRef.current = onInspectInactiveZone

  const hasMountedSelectionRef = React.useRef(false)
  const lastFlownCodeRef = React.useRef<string | null>(null)

  React.useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let isUnmounted = false
    let styleLoaded = false
    let usedFallback = false
    let map: MapLibreMap

    try {
      setWorkerUrl("/maplibre-gl-worker.mjs")
      map = new MapLibreMap({
        container,
        style: OPENFREEMAP_DARK_STYLE,
        transformStyle: (_previousStyle, nextStyle) =>
          stripUnavailableSpritePatterns(nextStyle),
        center: COLOMBIA_CENTER,
        zoom: COLOMBIA_DEFAULT_ZOOM,
        minZoom: 4,
        maxZoom: 13,
        maxBounds: COLOMBIA_MAX_BOUNDS,
        attributionControl: false,
      })
    } catch (error: unknown) {
      void error
      setWebglUnavailable(true)
      return
    }

    mapRef.current = map
    if (typeof map.setMissingStyleImageResolver === "function") {
      map.setMissingStyleImageResolver((id: string) => {
        if (!isUnmounted) {
          registerTransparentFallbackImage(map, id)
        }
      })
    }
    map.addControl(new AttributionControl({ compact: true }), "bottom-right")
    map.addControl(new NavigationControl({ showCompass: false }), "top-right")

    const handleStyleImageMissing = (event: MapStyleImageMissingEvent): void => {
      if (isUnmounted) return
      registerTransparentFallbackImage(map, event.id)
    }

    const handleStyleLoad = (): void => {
      if (isUnmounted) return
      styleLoaded = true
      ensureCoverageLayers(map, geoJsonRef.current)
    }

    const handleError = (): void => {
      if (isUnmounted || styleLoaded || usedFallback) return
      usedFallback = true
      map.setStyle(FALLBACK_RASTER_STYLE)
    }

    const handleHoverMove = (event: MapLayerMouseEvent): void => {
      if (isUnmounted) return
      map.getCanvas().style.cursor = "pointer"
      const info = readHoveredInfo(event)
      if (info) setHovered(info)
    }

    const handleHoverLeave = (): void => {
      if (isUnmounted) return
      map.getCanvas().style.cursor = ""
      setHovered(null)
    }

    const handleMapClick = (event: MapMouseEvent): void => {
      if (isUnmounted) return
      const interactiveLayers = [PIN_LAYER_ID, HALO_LAYER_ID].filter((layerId) =>
        Boolean(map.getLayer(layerId)),
      )

      if (interactiveLayers.length > 0) {
        const hitFeatures = map.queryRenderedFeatures(event.point, {
          layers: interactiveLayers,
        })
        const firstFeature = hitFeatures[0]
        const code =
          firstFeature && typeof firstFeature.properties?.municipalityCode === "string"
            ? firstFeature.properties.municipalityCode
            : null

        if (code) {
          const matched = activeMunicipalitiesRef.current.find(
            (item) => item.municipalityCode === code,
          )
          if (matched) {
            lastFlownCodeRef.current = matched.municipalityCode
            onSelectMunicipalityRef.current?.(matched)
            if (hasValidCoordinates(matched)) {
              map.flyTo({
                center: [matched.longitude, matched.latitude],
                zoom: FOCUS_ZOOM,
                duration: 750,
              })
            }
            return
          }
        }
      }

      onInspectInactiveZoneRef.current?.()
    }

    map.on("styleimagemissing", handleStyleImageMissing)
    map.on("style.load", handleStyleLoad)
    map.on("error", handleError)
    map.on("mouseenter", HALO_LAYER_ID, handleHoverMove)
    map.on("mousemove", HALO_LAYER_ID, handleHoverMove)
    map.on("mouseleave", HALO_LAYER_ID, handleHoverLeave)
    map.on("mouseenter", PIN_LAYER_ID, handleHoverMove)
    map.on("click", handleMapClick)

    return () => {
      isUnmounted = true
      mapRef.current = null
      if (typeof map.setMissingStyleImageResolver === "function") {
        map.setMissingStyleImageResolver(null)
      }
      map.off("styleimagemissing", handleStyleImageMissing)
      map.off("style.load", handleStyleLoad)
      map.off("error", handleError)
      map.off("mouseenter", HALO_LAYER_ID, handleHoverMove)
      map.off("mousemove", HALO_LAYER_ID, handleHoverMove)
      map.off("mouseleave", HALO_LAYER_ID, handleHoverLeave)
      map.off("mouseenter", PIN_LAYER_ID, handleHoverMove)
      map.off("click", handleMapClick)
      map.remove()
    }
  }, [])

  React.useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const source = map.getSource(SOURCE_ID)
    if (isGeoJsonSource(source)) {
      source.setData(geoJson)
    } else if (map.isStyleLoaded()) {
      ensureCoverageLayers(map, geoJson)
    }
  }, [geoJson])

  React.useEffect(() => {
    const map = mapRef.current
    if (!map) return

    if (!hasMountedSelectionRef.current) {
      hasMountedSelectionRef.current = true
      if (!selectedMunicipalityCode) return
    }

    if (selectedMunicipalityCode === lastFlownCodeRef.current) {
      return
    }

    if (!selectedMunicipalityCode) {
      lastFlownCodeRef.current = null
      map.flyTo({
        center: COLOMBIA_CENTER,
        zoom: COLOMBIA_DEFAULT_ZOOM,
        duration: 750,
      })
      return
    }

    const selected = activeMunicipalities.find(
      (item) => item.municipalityCode === selectedMunicipalityCode,
    )
    if (selected && hasValidCoordinates(selected)) {
      lastFlownCodeRef.current = selected.municipalityCode
      map.flyTo({
        center: [selected.longitude, selected.latitude],
        zoom: FOCUS_ZOOM,
        duration: 750,
      })
    }
  }, [activeMunicipalities, selectedMunicipalityCode])

  if (webglUnavailable) {
    return (
      <div
        role="status"
        className="flex h-full w-full items-center justify-center bg-background px-4 text-center text-xs text-muted-foreground"
      >
        El mapa interactivo requiere WebGL. Usa los municipios activos debajo para explorar la cobertura.
      </div>
    )
  }

  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        aria-label="Mapa interactivo de cobertura de LANARK en Colombia"
        className="h-full w-full [&_.maplibregl-ctrl-attrib]:bg-background/80 [&_.maplibregl-ctrl-attrib]:text-[10px] [&_.maplibregl-ctrl-attrib]:text-muted-foreground [&_.maplibregl-ctrl-attrib_a]:text-muted-foreground [&_.maplibregl-ctrl-group]:border [&_.maplibregl-ctrl-group]:border-border [&_.maplibregl-ctrl-group]:bg-card/90 [&_.maplibregl-ctrl-group_button]:border-border [&_.maplibregl-ctrl-group_button]:invert"
      />
      {hovered && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute bottom-3 left-3 z-10 max-w-[calc(100%-5rem)] rounded-lg border border-border/80 bg-background/90 px-3 py-2 text-xs backdrop-blur-sm"
        >
          <p className="font-medium text-foreground">
            {hovered.municipalityName}
            {hovered.departmentName && hovered.departmentName !== hovered.municipalityName
              ? ` · ${hovered.departmentName}`
              : ""}
          </p>
          <p className="mt-0.5 tabular-nums text-muted-foreground">
            {hovered.activeStoresCount}{" "}
            {hovered.activeStoresCount === 1 ? "comercio" : "comercios"} ·{" "}
            {hovered.activeProductsCount}{" "}
            {hovered.activeProductsCount === 1 ? "producto" : "productos"}
            {hovered.storeNamesLabel ? ` · ${hovered.storeNamesLabel}` : ""}
          </p>
        </div>
      )}
    </div>
  )
}
