import {
  CATALOG_FIELDS,
  CATALOG_IMPORT_MAX_ROWS,
  CATEGORY_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  SEASON_TAG_MAX_LENGTH,
  SKU_MAX_LENGTH,
  SUBCATEGORY_MAX_LENGTH,
  type CatalogField,
} from "./constants"

export const CATALOG_TEMPLATE_XLSX_NAME = "plantilla-catalogo-lanark.xlsx"
export const CATALOG_TEMPLATE_CSV_NAME = "plantilla-catalogo-lanark.csv"

export const CATALOG_TEMPLATE_HEADERS: readonly CatalogField[] = CATALOG_FIELDS

export const CATALOG_TEMPLATE_SHEET_NAMES = {
  products: "Productos",
  example: "Ejemplo",
  instructions: "Instrucciones",
} as const

type TemplateHeaderCell = { value: string; fontWeight: "bold" }
type TemplateTextCell = { value: string; wrap: true; alignVertical: "top" }
export type CatalogTemplateCell = string | number | null | TemplateHeaderCell | TemplateTextCell

/** Structurally a write-excel-file sheet: `{ data, sheet, columns, stickyRowsCount }`. */
export interface CatalogTemplateSheet {
  sheet: string
  data: CatalogTemplateCell[][]
  columns: Array<{ width: number }>
  stickyRowsCount: number
}

const bold = (value: string): TemplateHeaderCell => ({ value, fontWeight: "bold" })
const text = (value: string): TemplateTextCell => ({ value, wrap: true, alignVertical: "top" })

const COLUMN_WIDTHS: Record<CatalogField, number> = {
  nombre: 34,
  sku: 18,
  precio: 14,
  descuento_porcentaje: 20,
  stock: 10,
  estado: 13,
  categoria: 20,
  subcategoria: 20,
  temporada: 18,
  descripcion: 42,
  imagen_url: 46,
}

// Reference rows live ONLY in the separate "Ejemplo" tab; "Productos" stays 100% blank.
const EXAMPLE_ROWS: ReadonlyArray<Record<CatalogField, string | number | null>> = [
  {
    nombre: "Arroz blanco 500 g",
    sku: "ARROZ-500",
    precio: 2800,
    descuento_porcentaje: null,
    stock: 40,
    estado: "publicado",
    categoria: "Despensa",
    subcategoria: "Granos",
    temporada: null,
    descripcion: "Bolsa de 500 gramos.",
    imagen_url: "https://ejemplo-catalogo.com/arroz-500g.jpg",
  },
  {
    nombre: "Panela por 2 unidades",
    sku: "PANELA-2U",
    precio: 6500,
    descuento_porcentaje: 15,
    stock: 25,
    estado: "publicado",
    categoria: "Despensa",
    subcategoria: "Endulzantes",
    temporada: "Ofertas del mes",
    descripcion: "Dos panelas de 500 gramos cada una.",
    imagen_url: null,
  },
  {
    nombre: "Huevos AA por 30",
    sku: null,
    precio: 18500,
    descuento_porcentaje: null,
    stock: 12,
    estado: null,
    categoria: "Lácteos y huevos",
    subcategoria: "Huevos",
    temporada: null,
    descripcion: null,
    imagen_url: null,
  },
]

const COLUMN_HELP: ReadonlyArray<{ field: CatalogField; help: string; example: string }> = [
  {
    field: "nombre",
    help: `Obligatorio. El nombre del producto como lo va a ver el cliente. Entre ${NAME_MIN_LENGTH} y ${NAME_MAX_LENGTH} caracteres.`,
    example: "Arroz blanco 500 g",
  },
  {
    field: "sku",
    help: `Opcional. Tu código o EAN para ese producto: letras sin tilde, números, punto, guion o guion bajo, sin espacios (máximo ${SKU_MAX_LENGTH}). Si lo dejas vacío, creamos uno con el nombre. Si luego subes otro archivo con el mismo SKU, el producto se actualiza y no se repite.`,
    example: "ARROZ-500",
  },
  {
    field: "precio",
    help: "Obligatorio. Precio normal en pesos colombianos (COP). Puedes escribir 12500 o 12.500. El mínimo es $50.",
    example: "12500",
  },
  {
    field: "descuento_porcentaje",
    help: "Opcional. Porcentaje de descuento entero entre 5 y 70 (o 0 / vacío sin descuento). Mostramos el precio normal tachado y la insignia -XX% automáticamente.",
    example: "15",
  },
  {
    field: "stock",
    help: "Obligatorio. Cuántas unidades tienes para vender. Número entero; si no tienes, escribe 0.",
    example: "40",
  },
  {
    field: "estado",
    help: "Opcional. Escribe publicado para que salga a la venta de una vez, o borrador para guardarlo sin mostrarlo todavía. Si lo dejas vacío: un producto nuevo queda como borrador y uno existente conserva su estado.",
    example: "publicado",
  },
  {
    field: "categoria",
    help: `Opcional. Categoría principal en tu tienda. Máximo ${CATEGORY_MAX_LENGTH} caracteres.`,
    example: "Despensa",
  },
  {
    field: "subcategoria",
    help: `Opcional. Subcategoría para el menú lateral de tu comercio. Máximo ${SUBCATEGORY_MAX_LENGTH} caracteres.`,
    example: "Granos",
  },
  {
    field: "temporada",
    help: `Opcional. Etiqueta de temporada o campaña (ej. Navidad, Escolar). Crea una sección temporal en tu tienda. Máximo ${SEASON_TAG_MAX_LENGTH} caracteres.`,
    example: "Navidad",
  },
  {
    field: "descripcion",
    help: `Opcional. Detalles clave que ayuden al comprador. Máximo ${DESCRIPTION_MAX_LENGTH} caracteres.`,
    example: "Bolsa de 500 gramos.",
  },
  {
    field: "imagen_url",
    help: "Opcional. Enlace público https:// de la foto del producto. Al guardar, LANARK descarga y optimiza la imagen a WebP automáticamente en nuestro almacenamiento. Si lo dejas vacío, puedes elegir una foto sugerida en la vista previa.",
    example: "https://…/producto.jpg",
  },
]

const GENERAL_NOTES: readonly string[] = [
  "La hoja Productos viene en blanco: escribe ahí tus productos, uno por fila, debajo de los títulos.",
  "No cambies los títulos de la primera fila.",
  "La hoja Ejemplo es solo de referencia; no se importa.",
  `Puedes subir hasta ${CATALOG_IMPORT_MAX_ROWS} productos por archivo (.xlsx o .csv).`,
  "Antes de guardar te mostramos una vista previa con sugerencias de imagen. Nada se guarda hasta que lo confirmes.",
  "Todos los productos se venden al precio fijo o promocional que escribas. Solo tu comercio define precios y descuentos.",
]

const dataColumns = () => CATALOG_TEMPLATE_HEADERS.map((field) => ({ width: COLUMN_WIDTHS[field] }))
const headerRow = () => CATALOG_TEMPLATE_HEADERS.map((field) => bold(field))

/** The three sheets of the downloadable .xlsx, as plain data for write-excel-file. */
export function buildCatalogTemplateSheets(): CatalogTemplateSheet[] {
  return [
    {
      sheet: CATALOG_TEMPLATE_SHEET_NAMES.products,
      data: [headerRow()],
      columns: dataColumns(),
      stickyRowsCount: 1,
    },
    {
      sheet: CATALOG_TEMPLATE_SHEET_NAMES.example,
      data: [headerRow(), ...EXAMPLE_ROWS.map((row) => CATALOG_TEMPLATE_HEADERS.map((field) => row[field]))],
      columns: dataColumns(),
      stickyRowsCount: 1,
    },
    {
      sheet: CATALOG_TEMPLATE_SHEET_NAMES.instructions,
      data: [
        [bold("Columna"), bold("Qué escribir"), bold("Ejemplo")],
        ...COLUMN_HELP.map((item) => [text(item.field), text(item.help), text(item.example)]),
        [null, null, null],
        ...GENERAL_NOTES.map((note) => [null, text(note), null]),
      ],
      columns: [{ width: 22 }, { width: 90 }, { width: 28 }],
      stickyRowsCount: 1,
    },
  ]
}

/** Header-only CSV: UTF-8 with BOM and ";" so Excel in Spanish opens it in columns. */
export function buildCatalogTemplateCsv(): string {
  return `\ufeff${CATALOG_TEMPLATE_HEADERS.join(";")}\r\n`
}
