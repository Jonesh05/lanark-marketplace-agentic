import {
  CATALOG_FIELDS,
  CATALOG_IMPORT_MAX_ROWS,
  CATEGORY_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  SKU_MAX_LENGTH,
  type CatalogField,
} from "./constants"

export const CATALOG_TEMPLATE_XLSX_NAME = "productos-lanark.xlsx"
export const CATALOG_TEMPLATE_CSV_NAME = "productos-lanark.csv"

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
  precio: 12,
  stock: 10,
  estado: 13,
  categoria: 20,
  descripcion: 44,
}

// What a corner shop in Colombia sells; the last row shows what blank cells do.
const EXAMPLE_ROWS: ReadonlyArray<Record<CatalogField, string | number | null>> = [
  {
    nombre: "Arroz blanco 500 g",
    sku: "ARROZ-500",
    precio: 2800,
    stock: 40,
    estado: "publicado",
    categoria: "Granos",
    descripcion: "Bolsa de 500 gramos.",
  },
  {
    nombre: "Panela por 2 unidades",
    sku: "PANELA-2U",
    precio: 6500,
    stock: 25,
    estado: "publicado",
    categoria: "Despensa",
    descripcion: "Dos panelas de 500 gramos cada una.",
  },
  {
    nombre: "Huevos AA por 30",
    sku: null,
    precio: 18500,
    stock: 12,
    estado: null,
    categoria: "Huevos y lácteos",
    descripcion: null,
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
    help: `Opcional. Tu código para ese producto: letras sin tilde, números, punto, guion o guion bajo, sin espacios (máximo ${SKU_MAX_LENGTH}). No lo repitas. Si lo dejas vacío, creamos uno con el nombre. Si más adelante subes otro archivo con el mismo SKU, el producto se actualiza y no se repite.`,
    example: "ARROZ-500",
  },
  {
    field: "precio",
    help: "Obligatorio. Precio en pesos colombianos. Puedes escribir 12500 o 12.500. Si necesitas centavos, usa coma: 12.500,50. El mínimo es $50.",
    example: "12500",
  },
  {
    field: "stock",
    help: "Obligatorio. Cuántas unidades tienes para vender. Número entero; si no tienes, escribe 0.",
    example: "40",
  },
  {
    field: "estado",
    help: "Opcional. Escribe publicado para que salga a la venta de una vez, o borrador para guardarlo sin mostrarlo todavía. Si lo dejas vacío: un producto nuevo queda como borrador y uno que ya tenías no cambia.",
    example: "borrador",
  },
  {
    field: "categoria",
    help: `Opcional. Sirve para agrupar tus productos. Máximo ${CATEGORY_MAX_LENGTH} caracteres.`,
    example: "Granos",
  },
  {
    field: "descripcion",
    help: `Opcional. Detalles que ayuden a vender. Máximo ${DESCRIPTION_MAX_LENGTH} caracteres.`,
    example: "Bolsa de 500 gramos.",
  },
]

const GENERAL_NOTES: readonly string[] = [
  "Escribe tus productos en la hoja Productos, uno por fila, debajo de los títulos.",
  "No cambies los títulos de la primera fila.",
  "La hoja Ejemplo es solo para que veas cómo se llena; no se sube.",
  `Puedes subir hasta ${CATALOG_IMPORT_MAX_ROWS} productos por archivo.`,
  "Antes de guardar te mostramos un resumen. Nada se guarda hasta que lo confirmes.",
  "Todos los productos se venden al precio fijo que escribas. Solo tú defines ese precio.",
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
      columns: [{ width: 14 }, { width: 90 }, { width: 22 }],
      stickyRowsCount: 1,
    },
  ]
}

/** Header-only CSV: UTF-8 with BOM and ";" so Excel in Spanish opens it in columns. */
export function buildCatalogTemplateCsv(): string {
  return `\ufeff${CATALOG_TEMPLATE_HEADERS.join(";")}\r\n`
}
