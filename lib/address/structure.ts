/** Structure guidance only: never geocoding, coverage or deliverability validation.
 * Raw input stays in the caller's memory and is never echoed in the result. */
export const ROAD_TYPES = ["Calle", "Carrera", "Avenida", "Diagonal", "Transversal", "Rural / otra"] as const

export interface DeliveryStructureInput {
  addressLine: string
  municipality?: string | null
  roadType?: typeof ROAD_TYPES[number] | null
}

export function reviewDeliveryStructure(input: DeliveryStructureInput) {
  const line = input.addressLine.trim()
  const missing: Array<"municipality" | "road_type" | "street" | "number" | "rural_reference"> = []
  if (!input.municipality?.trim()) missing.push("municipality")
  const urbanPrefix = /^(calle|cl|carrera|cra|cr|kr|avenida|av|diagonal|dg|transversal|tv|tr)\.?\s*/i
  const rural = input.roadType === "Rural / otra" || /^(vereda|finca|kil[oó]metro|km|corregimiento)\b/i.test(line)
  if (rural) {
    if (line.length < 12) missing.push("rural_reference")
  } else {
    if (!input.roadType && !urbanPrefix.test(line)) missing.push("road_type")
    const remainder = line.replace(urbanPrefix, "").trim()
    if (!remainder || remainder.length < 2) missing.push("street")
    if ((remainder.match(/\d+/g) ?? []).length < 2 || !/[#-]/.test(remainder)) missing.push("number")
  }
  const prompts = {
    municipality: "¿En qué ciudad o municipio es la entrega?",
    road_type: "Indica si es Calle, Carrera, Avenida, Diagonal o Transversal. Si es rural u otra dirección, dilo y agrega una referencia.",
    street: "Falta el nombre o número de la vía.",
    number: "Falta completar la numeración de la dirección, incluyendo el número de la entrada.",
    rural_reference: "Agrega una referencia para ubicar la entrada en la zona rural.",
  }
  return {
    readyForReview: missing.length === 0,
    missing,
    prompts: missing.map((field) => prompts[field]),
    note: "Esta revisión solo orienta sobre la estructura. No confirma que la dirección exista ni que tenga cobertura de entrega.",
  }
}
