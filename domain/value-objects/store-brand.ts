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

const PRESET_THEMES: Record<StoreBrandPreset, Omit<StoreBrandTheme, "monogram">> = {
  tech: {
    preset: "tech",
    label: "Tecnología y hardware",
    bg: "#071815",
    border: "#10B981",
    primary: "#34D399",
    secondary: "#A7F3D0",
  },
  coffee: {
    preset: "coffee",
    label: "Alimentos y bebidas",
    bg: "#1B140A",
    border: "#D97706",
    primary: "#FBBF24",
    secondary: "#FDE68A",
  },
  books: {
    preset: "books",
    label: "Libros y editorial",
    bg: "#0A1526",
    border: "#3B82F6",
    primary: "#60A5FA",
    secondary: "#BFDBFE",
  },
  fashion: {
    preset: "fashion",
    label: "Moda y diseño",
    bg: "#1E0C18",
    border: "#EC4899",
    primary: "#F472B6",
    secondary: "#FBCFE8",
  },
  health: {
    preset: "health",
    label: "Salud y cuidado",
    bg: "#071C1C",
    border: "#14B8A6",
    primary: "#2DD4BF",
    secondary: "#99F6E4",
  },
  lanark: {
    preset: "lanark",
    label: "Comercio LANARK",
    bg: "#081710",
    border: "#22C55E",
    primary: "#4ADE80",
    secondary: "#BBF7D0",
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
