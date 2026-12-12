import type { StyleSpecification } from "maplibre-gl"

/**
 * OpenFreeMap's dark style paints `landcover_wood` with `wood-pattern`, but its
 * public sprite does not contain that image. Remove only that dangling
 * reference before MapLibre commits the style; the layer keeps its fill color.
 */
export function stripUnavailableSpritePatterns(
  style: StyleSpecification,
): StyleSpecification {
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (layer.type !== "fill" || !layer.paint) return layer
      if (layer.paint["fill-pattern"] !== "wood-pattern") return layer
      const paint = { ...layer.paint }
      delete paint["fill-pattern"]
      return { ...layer, paint }
    }),
  }
}
