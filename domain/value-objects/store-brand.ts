export type StoreBrandPreset =
  | "tech"
  | "coffee"
  | "books"
  | "fashion"
  | "health"
  | "lanark"

export interface StoreBrandTheme {
  preset: StoreBrandPreset
  label: string
  bg: string
  border: string
  primary: string
  secondary: string
  monogram: string
}

// Calm, dark-mode institutional fallback palettes (no neon rainbow borders).
const PRESET_THEMES: Record<StoreBrandPreset, Omit<StoreBrandTheme, "monogram">> = {
  tech: {
    preset: "tech",
    label: "Tecnología y hardware",
    bg: "#16191D",
    border: "#2A3038",
    primary: "#D6DDE6",
    secondary: "#9AA5B4",
  },
  coffee: {
    preset: "coffee",
    label: "Alimentos y bebidas",
    bg: "#181715",
    border: "#2F2B26",
    primary: "#DFD9CE",
    secondary: "#A69E92",
  },
  books: {
    preset: "books",
    label: "Libros y editorial",
    bg: "#16181E",
    border: "#2B303C",
    primary: "#D8DEE9",
    secondary: "#9BA3B5",
  },
  fashion: {
    preset: "fashion",
    label: "Moda y diseño",
    bg: "#19171A",
    border: "#302B33",
    primary: "#E0DCE3",
    secondary: "#A59DA9",
  },
  health: {
    preset: "health",
    label: "Salud y cuidado",
    bg: "#151A19",
    border: "#283331",
    primary: "#D4E0DE",
    secondary: "#94A8A4",
  },
  lanark: {
    preset: "lanark",
    label: "Comercio LANARK",
    bg: "#161918",
    border: "#2B322E",
    primary: "#DCE2DF",
    secondary: "#9AA59F",
  },
}

export const STORE_BRAND_URI_PREFIX = "lanark-brand://"

export const STORE_BRAND_PRESET_OPTIONS: Array<{
  preset: StoreBrandPreset
  uri: string
  label: string
}> = [
  { preset: "tech", uri: `${STORE_BRAND_URI_PREFIX}tech`, label: "Emblema Tech / Hardware" },
  { preset: "coffee", uri: `${STORE_BRAND_URI_PREFIX}coffee`, label: "Emblema Gastronomía / Café" },
  { preset: "books", uri: `${STORE_BRAND_URI_PREFIX}books`, label: "Emblema Libros / Cultura" },
  { preset: "fashion", uri: `${STORE_BRAND_URI_PREFIX}fashion`, label: "Emblema Moda / Estudio" },
  { preset: "health", uri: `${STORE_BRAND_URI_PREFIX}health`, label: "Emblema Salud / Bienestar" },
  { preset: "lanark", uri: `${STORE_BRAND_URI_PREFIX}lanark`, label: "Emblema Sello LANARK" },
]

export function isBrandPresetUri(url?: string | null): boolean {
  return Boolean(url && url.trim().toLowerCase().startsWith(STORE_BRAND_URI_PREFIX))
}

export function extractStoreMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
  if (words.length === 0) return "LN"
  if (words.length === 1) {
    return words[0].slice(0, 2).toLocaleUpperCase("es-CO")
  }
  return words
    .map((w) => w[0] ?? "")
    .join("")
    .toLocaleUpperCase("es-CO")
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
}

export function resolveStoreBrandTheme(params: {
  name: string
  rubric?: string | null
  category?: string | null
  logoUrl?: string | null
}): StoreBrandTheme {
  const monogram = extractStoreMonogram(params.name)
  const rawUri = params.logoUrl?.trim() ?? ""
  if (isBrandPresetUri(rawUri)) {
    const requested = rawUri
      .slice(STORE_BRAND_URI_PREFIX.length)
      .toLowerCase() as StoreBrandPreset
    if (requested in PRESET_THEMES) {
      return { ...PRESET_THEMES[requested], monogram }
    }
  }

  const combined = normalizeText(
    [params.rubric ?? "", params.category ?? "", params.name].join(" "),
  )

  let preset: StoreBrandPreset = "lanark"
  if (
    /tech|tecnolog|comput|electr|laptop|mac|celu|hardw|softw|gadg|gamer|audio|bros/.test(
      combined,
    )
  ) {
    preset = "tech"
  } else if (
    /cafe|coffe|food|comid|restaur|panad|cocin|bebid|gastron|fruver|mercado|snack/.test(
      combined,
    )
  ) {
    preset = "coffee"
  } else if (/libr|book|papeler|educ|ebook|editorial|lectur/.test(combined)) {
    preset = "books"
  } else if (/moda|ropa|fashion|calzad|zapato|boutique|accesor|tenis/.test(combined)) {
    preset = "fashion"
  } else if (/salud|farmac|medic|bienestar|bellez|cosmet|cuidado/.test(combined)) {
    preset = "health"
  }

  return { ...PRESET_THEMES[preset], monogram }
}

export function buildStoreFacts(params: {
  city?: string | null
  neighborhood?: string | null
  countryLabel?: string | null
  rubric?: string | null
  productCount: number
  aisleCount: number
  prepTimeMinutes?: number | null
}): string[] {
  const facts: string[] = []
  const place = [params.neighborhood, params.city, params.countryLabel]
    .map((v) => v?.trim())
    .filter(Boolean)
    .join(", ")
  if (place) {
    facts.push(place)
  }
  if (params.rubric?.trim()) {
    facts.push(params.rubric.trim())
  }
  if (params.productCount > 0) {
    const prodLabel = `${params.productCount} ${params.productCount === 1 ? "producto" : "productos"}`
    const aisleLabel =
      params.aisleCount > 0
        ? ` · ${params.aisleCount} ${params.aisleCount === 1 ? "pasillo" : "pasillos"}`
        : ""
    facts.push(`${prodLabel}${aisleLabel}`)
  }
  if (
    typeof params.prepTimeMinutes === "number" &&
    Number.isFinite(params.prepTimeMinutes) &&
    params.prepTimeMinutes > 0
  ) {
    facts.push(`Alistamiento ~${Math.round(params.prepTimeMinutes)} min`)
  }
  return facts
}
