// Limits and column names for the shopkeeper bulk catalog import.
// Framework-free: shared by the browser parser, the server actions and tests.

export const CATALOG_IMPORT_MAX_ROWS = 500
export const CATALOG_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024
// Server Actions reject bodies over 1 MB; keep the serialized rows below it.
export const CATALOG_IMPORT_MAX_PAYLOAD_BYTES = 900_000

export const CATALOG_FIELDS = [
  "nombre",
  "sku",
  "precio",
  "descuento_porcentaje",
  "stock",
  "estado",
  "categoria",
  "subcategoria",
  "temporada",
  "descripcion",
  "imagen_url",
] as const

export type CatalogField = (typeof CATALOG_FIELDS)[number]

export const CATALOG_REQUIRED_FIELDS: readonly CatalogField[] = ["nombre", "precio", "stock"]

export const NAME_MIN_LENGTH = 2
export const NAME_MAX_LENGTH = 120
export const SKU_MAX_LENGTH = 40
export const CATEGORY_MAX_LENGTH = 60
export const SUBCATEGORY_MAX_LENGTH = 60
export const SEASON_TAG_MAX_LENGTH = 60
export const DESCRIPTION_MAX_LENGTH = 800
export const IMAGE_URL_MAX_LENGTH = 1000

export const SKU_PATTERN = /^[A-Za-z0-9._-]{1,40}$/

// Smallest Colombian coin in circulation.
export const MIN_PRICE_CENTS = 50 * 100
// cart_items/order_items store unit_price_cents as a 32-bit integer
// (sql/2026_06_18_commerce_model.sql), so 20.000.000 COP is the safe ceiling.
export const MAX_PRICE_CENTS = 20_000_000 * 100

export const MAX_STOCK = 999_999

// Excel sheets cannot have more rows than this.
export const MAX_SHEET_ROW_NUMBER = 1_048_576
