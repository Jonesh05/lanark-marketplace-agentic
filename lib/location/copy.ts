/**
 * Honest location copy (Colombian Spanish) for each ladder rung.
 * Framework-free and data-free: callers pass the names.
 *
 * Wording rule: a sentence may only claim what the data proves.
 *  - "Estas están en Antioquia" is said only about stores matched at the
 *    department rung.
 *  - "Todavía no hay tiendas en X" is said only when every store was looked
 *    at (`exhaustive`) AND every store declares where it is. If some stores
 *    have no location on file we say "registradas en X" (true of our records,
 *    silent about where those stores physically are). If the list was cut by
 *    a query limit we deny nothing.
 */

import type { LadderRung } from "./ladder"

export interface LadderCopyContext {
  /** Rung being shown; null when there is nothing to show at all. */
  rung: LadderRung | null
  /** Visitor's municipality display name, when resolved. */
  municipalityName?: string | null
  /** Visitor's department display name, when known. */
  departmentName?: string | null
  /** Visitor's free-text city (countries without a dataset), when known. */
  cityName?: string | null
  /** Visitor's country display name ("Colombia"). */
  countryName: string
  /**
   * False when the list the ladder ran on was cut by a query limit, so
   * "there are none in X" cannot be proven. Defaults to true.
   */
  exhaustive?: boolean
  /**
   * True when at least one store in the visitor's country has no location on
   * file (no municipality code and no city text). Defaults to false.
   */
  hasUnlocatedStores?: boolean
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/**
 * Ends a sentence with a period unless it already has closing punctuation,
 * so names like "Bogotá, D.C." do not produce "D.C..".
 */
export function endSentence(text: string): string {
  const trimmed = text.trim()
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/** Sentence that introduces the list of stores. */
export function describeStoresRung(context: LadderCopyContext): string {
  const municipality = clean(context.municipalityName)
  const department = clean(context.departmentName)
  const city = clean(context.cityName)
  const country = context.countryName
  const here = municipality ?? city ?? department
  const canDeny = context.exhaustive !== false
  const none = context.hasUnlocatedStores
    ? "Todavía no hay tiendas registradas en"
    : "Todavía no hay tiendas en"

  switch (context.rung) {
    case null:
      return "Todavía no hay tiendas activas."
    case "municipality":
      return `Tiendas en ${municipality ?? city ?? country}`
    case "metro":
      return municipality && canDeny
        ? `${endSentence(`${none} ${municipality}`)} Estas están en su área metropolitana.`
        : "Tiendas en tu área metropolitana"
    case "department":
      if (!department) return `Tiendas disponibles en ${country}`
      return municipality && canDeny
        ? `${endSentence(`${none} ${municipality}`)} ${endSentence(`Estas están en ${department}`)}`
        : `Tiendas en ${department}`
    case "country":
      return here && canDeny
        ? `${endSentence(`${none} ${here}`)} Estas son las tiendas disponibles en ${country}.`
        : `Tiendas disponibles en ${country}`
    case "everything":
      return canDeny
        ? `${endSentence(`${none} ${country}`)} Estas son todas las tiendas disponibles.`
        : "Tiendas disponibles"
  }
}

/** Short heading for the product catalog; says only where the products are. */
export function describeProductsRung(context: LadderCopyContext): string {
  const municipality = clean(context.municipalityName)
  const department = clean(context.departmentName)
  const city = clean(context.cityName)
  const country = context.countryName

  switch (context.rung) {
    case null:
      return "Todavía no hay productos publicados"
    case "municipality":
      return `Productos disponibles en ${municipality ?? city ?? country}`
    case "metro":
      return municipality
        ? `Productos disponibles cerca de ${municipality}`
        : "Productos disponibles en tu área metropolitana"
    case "department":
      return `Productos disponibles en ${department ?? country}`
    case "country":
      return `Productos disponibles en ${country}`
    case "everything":
      return "Productos disponibles"
  }
}

/**
 * Name of the place every listed item is known to be in, for copy such as
 * "Explora comercios en {lugar}". Null when the rung proves no single place
 * (mixed countries, a metropolitan grouping, or nothing to show).
 */
export function describeRungScope(context: LadderCopyContext): string | null {
  switch (context.rung) {
    case "municipality":
      return clean(context.municipalityName) ?? clean(context.cityName)
    case "department":
      return clean(context.departmentName)
    case "country":
      return context.countryName
    case "metro":
    case "everything":
    case null:
      return null
  }
}
