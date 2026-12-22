/**
 * SupabaseTerritoryAdapter — Hexagonal TerritoryCoveragePort Adapter.
 *
 * Enforces LANARK's Colombia-first progressive territory engine:
 * - Only countries with status === "ACTIVE" (Colombia 'CO' by default) allow checkout.
 * - Unlisted countries default to "BLOCKED_COMPLIANCE".
 * - Active coverage highlights ONLY municipalities with verified active stores
 *   and active in-stock products, enriched via DIVIPOLA DANE 5-digit codes.
 * - Gracefully falls back to active `stores` + `products` queries when the
 *   `active_territory_municipalities` view is not yet migrated in a dev DB.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore, 0 empty catch blocks.
 */

import type { LocationPort } from "@/domain/ports/location.port"
import type {
  ActiveMunicipalityCoverage,
  TerritoryCheckoutDecision,
  TerritoryComplianceConfig,
  TerritoryCountryStatus,
  TerritoryCoveragePort,
  TerritoryCoverageSnapshot,
} from "@/domain/ports/territory.port"
import { getLocationAdapter } from "@/infrastructure/adapters/location"
import { isStorePubliclyActive } from "@/domain/value-objects/store-visibility"
import { createClient } from "@/lib/supabase/server"

const DANE_MUNICIPALITY_REGEX = /^\d{5}$/
const DANE_DEPARTMENT_REGEX = /^\d{2}$/
const ISO_COUNTRY_REGEX = /^[A-Z]{2}$/

const SCHEMA_FALLBACK_CODES = new Set(["42P01", "42703", "PGRST204", "PGRST205"])

const DEFAULT_CURRENCY_BY_COUNTRY: Readonly<Record<string, string>> = {
  CO: "COP",
  US: "USD",
  MX: "MXN",
  PE: "PEN",
  CN: "CNY",
  BR: "BRL",
  AR: "ARS",
  CL: "CLP",
  EC: "USD",
}

const DEFAULT_COMPLIANCE_ANNEX_BY_COUNTRY: Readonly<Record<string, string>> = {
  CO: "CO-DIAN-LEY1581-V1",
}

export const TERRITORY_MESSAGES = {
  OK: "Territorio activo para checkout en Colombia.",
  COUNTRY_BLOCKED_COMPLIANCE:
    "LANARK solo opera actualmente en Colombia (CO). Otros países permanecen bloqueados por cumplimiento regulatorio.",
  MUNICIPALITY_COMING_SOON:
    "Próximamente en tu zona. Aún no hay comercios verificados activos en este municipio.",
  STORE_UNVERIFIED:
    "Este comercio aún está en proceso de verificación KYC y no puede recibir pedidos todavía.",
} as const

export interface RawTerritoryMunicipalityRow {
  readonly country_code?: string | null
  readonly department_code?: string | null
  readonly municipality_code?: string | null
  readonly active_stores_count?: number | string | null
  readonly active_products_count?: number | string | null
  readonly store_names?: readonly string[] | null
  readonly store_slugs?: readonly string[] | null
}

interface TerritoryConfigRow {
  readonly country_code: string
  readonly status: string
  readonly fiat_currency: string
  readonly settlement_token: string
  readonly compliance_annex_version: string
}

interface FallbackStoreRow {
  readonly id: string
  readonly owner_id?: string | null
  readonly name?: string | null
  readonly slug?: string | null
  readonly country?: string | null
  readonly country_code?: string | null
  readonly city?: string | null
  readonly department_code?: string | null
  readonly municipality_code?: string | null
  readonly kyc_status?: string | null
  readonly onboarding_stage?: string | null
}

interface FallbackProductRow {
  readonly id: string
  readonly store_id: string | null
  readonly shopkeeper_id?: string | null
  readonly stock?: number | null
}

interface PostgrestErrorLike {
  readonly code?: string | null
  readonly message?: string | null
}

interface QueryResponseLike<T> {
  readonly data: T | null
  readonly error: PostgrestErrorLike | null
}

export interface TerritoryFilterBuilderLike {
  eq(column: string, value: string | boolean | number): TerritoryFilterBuilderLike
  gt(column: string, value: number): TerritoryFilterBuilderLike
  maybeSingle(): PromiseLike<QueryResponseLike<unknown>>
  then<TResult1 = QueryResponseLike<unknown[]>, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResponseLike<unknown[]>) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>
}

export interface TerritoryTableQueryLike {
  select(columns: string): TerritoryFilterBuilderLike
}

export interface TerritorySupabaseClientLike {
  from(table: string): TerritoryTableQueryLike
}

export function normalizeCountryCode(countryCode: string | null | undefined): string {
  const cleaned = (countryCode ?? "").trim().toUpperCase()
  if (ISO_COUNTRY_REGEX.test(cleaned)) return cleaned
  return "UNKNOWN"
}

export function defaultCountryConfig(countryCode: string | null | undefined): TerritoryComplianceConfig {
  const normalized = normalizeCountryCode(countryCode)
  const isColombia = normalized === "CO"
  return {
    countryCode: normalized,
    status: isColombia ? "ACTIVE" : "BLOCKED_COMPLIANCE",
    fiatCurrency: DEFAULT_CURRENCY_BY_COUNTRY[normalized] ?? "USD",
    settlementToken: "USDm",
    complianceAnnexVersion: DEFAULT_COMPLIANCE_ANNEX_BY_COUNTRY[normalized] ?? "UNASSIGNED",
  }
}

function isTerritoryStatus(value: string): value is TerritoryCountryStatus {
  return value === "ACTIVE" || value === "BLOCKED_COMPLIANCE"
}

function isSchemaFallbackError(error: PostgrestErrorLike | null | undefined): boolean {
  if (!error) return false
  if (error.code && SCHEMA_FALLBACK_CODES.has(error.code)) return true
  const msg = (error.message ?? "").toLowerCase()
  return (
    msg.includes("does not exist") ||
    msg.includes("could not find the table") ||
    msg.includes("schema cache")
  )
}

function toPositiveInt(value: number | string | null | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }
  return 0
}

export interface EvaluateTerritoryCheckoutInput {
  readonly countryCode: string
  readonly municipalityCode?: string | null
  readonly activeMunicipalities: readonly ActiveMunicipalityCoverage[]
  readonly countryConfig?: TerritoryComplianceConfig | null
}

/**
 * Pure territory checkout evaluator shared by server checkout and unit tests.
 * - Blocks any country whose config status is not "ACTIVE".
 * - For Colombia ("CO"), when a 5-digit DANE municipality code is provided,
 *   blocks checkout if no active verified stores exist in that municipality.
 */
export function evaluateTerritoryCheckout(
  input: EvaluateTerritoryCheckoutInput,
): TerritoryCheckoutDecision {
  const normalizedCountry = normalizeCountryCode(input.countryCode)
  const config = input.countryConfig ?? defaultCountryConfig(normalizedCountry)

  if (config.status !== "ACTIVE") {
    return {
      allowed: false,
      reason: "country_blocked_compliance",
      message: TERRITORY_MESSAGES.COUNTRY_BLOCKED_COMPLIANCE,
    }
  }

  const municipalityCode = input.municipalityCode?.trim() || null
  if (normalizedCountry === "CO" && municipalityCode !== null) {
    const match = input.activeMunicipalities.find(
      (item) => item.municipalityCode === municipalityCode && item.activeStoresCount > 0,
    )
    if (!match) {
      return {
        allowed: false,
        reason: "municipality_coming_soon",
        message: TERRITORY_MESSAGES.MUNICIPALITY_COMING_SOON,
      }
    }
  }

  return {
    allowed: true,
    reason: "ok",
    message: TERRITORY_MESSAGES.OK,
  }
}

/**
 * Pure builder that turns raw coverage rows into a normalized TerritoryCoverageSnapshot
 * enriched with DIVIPOLA DANE display names. Only rows with active stores AND active
 * products are included.
 */
export async function buildTerritoryCoverageSnapshot(params: {
  country: TerritoryComplianceConfig
  rows: readonly RawTerritoryMunicipalityRow[]
  locationPort?: LocationPort
}): Promise<TerritoryCoverageSnapshot> {
  const { country, rows } = params
  if (country.status !== "ACTIVE") {
    return {
      country,
      activeDepartments: [],
      activeMunicipalities: [],
      totalActiveStores: 0,
      totalActiveProducts: 0,
    }
  }

  const locationPort = params.locationPort ?? getLocationAdapter()
  const merged = new Map<
    string,
    {
      countryCode: string
      departmentCode: string
      municipalityCode: string
      activeStoresCount: number
      activeProductsCount: number
      storeNames: Set<string>
      storeSlugs: Set<string>
    }
  >()

  for (const row of rows) {
    const rowCountry = normalizeCountryCode(row.country_code ?? country.countryCode)
    if (rowCountry !== country.countryCode) continue

    const municipalityCode = (row.municipality_code ?? "").trim()
    if (!DANE_MUNICIPALITY_REGEX.test(municipalityCode)) continue

    const rawDepartment = (row.department_code ?? "").trim()
    const departmentCode = DANE_DEPARTMENT_REGEX.test(rawDepartment)
      ? rawDepartment
      : municipalityCode.slice(0, 2)

    const storesCount = toPositiveInt(row.active_stores_count)
    const productsCount = toPositiveInt(row.active_products_count)
    if (storesCount <= 0 || productsCount <= 0) continue

    let entry = merged.get(municipalityCode)
    if (entry) {
      entry.activeStoresCount += storesCount
      entry.activeProductsCount += productsCount
    } else {
      entry = {
        countryCode: rowCountry,
        departmentCode,
        municipalityCode,
        activeStoresCount: storesCount,
        activeProductsCount: productsCount,
        storeNames: new Set<string>(),
        storeSlugs: new Set<string>(),
      }
      merged.set(municipalityCode, entry)
    }

    for (const rawName of row.store_names ?? []) {
      const cleanedName = rawName.trim()
      if (cleanedName) entry.storeNames.add(cleanedName)
    }
    for (const rawSlug of row.store_slugs ?? []) {
      const cleanedSlug = rawSlug.trim()
      if (cleanedSlug) entry.storeSlugs.add(cleanedSlug)
    }
  }

  const collator = new Intl.Collator("es", { sensitivity: "base" })
  const activeMunicipalities: ActiveMunicipalityCoverage[] = []
  const departmentSet = new Set<string>()
  let totalActiveStores = 0
  let totalActiveProducts = 0

  for (const entry of merged.values()) {
    const municipality =
      country.countryCode === locationPort.country
        ? await locationPort.getMunicipality(entry.municipalityCode)
        : null
    const departmentCode = municipality?.departmentCode ?? entry.departmentCode
    const department =
      country.countryCode === locationPort.country
        ? await locationPort.getDepartment(departmentCode)
        : null

    departmentSet.add(departmentCode)
    totalActiveStores += entry.activeStoresCount
    totalActiveProducts += entry.activeProductsCount

    const latitude =
      typeof municipality?.latitude === "number" && Number.isFinite(municipality.latitude)
        ? municipality.latitude
        : null
    const longitude =
      typeof municipality?.longitude === "number" && Number.isFinite(municipality.longitude)
        ? municipality.longitude
        : null

    activeMunicipalities.push({
      countryCode: entry.countryCode,
      departmentCode,
      municipalityCode: entry.municipalityCode,
      departmentName: department?.name ?? departmentCode,
      municipalityName: municipality?.name ?? entry.municipalityCode,
      activeStoresCount: entry.activeStoresCount,
      activeProductsCount: entry.activeProductsCount,
      latitude,
      longitude,
      storeNames: Array.from(entry.storeNames),
      storeSlugs: Array.from(entry.storeSlugs),
    })
  }

  activeMunicipalities.sort((a, b) => {
    if (b.activeStoresCount !== a.activeStoresCount) {
      return b.activeStoresCount - a.activeStoresCount
    }
    if (b.activeProductsCount !== a.activeProductsCount) {
      return b.activeProductsCount - a.activeProductsCount
    }
    return collator.compare(a.municipalityName, b.municipalityName)
  })

  const activeDepartments = Array.from(departmentSet).sort()

  return {
    country,
    activeDepartments,
    activeMunicipalities,
    totalActiveStores,
    totalActiveProducts,
  }
}

type ServerSupabaseClient = Awaited<ReturnType<typeof createClient>>

export class SupabaseTerritoryAdapter implements TerritoryCoveragePort {
  private readonly injectedClient: TerritorySupabaseClientLike | null
  private readonly locationPort: LocationPort

  constructor(
    supabaseClient?: TerritorySupabaseClientLike | ServerSupabaseClient | null,
    locationPort?: LocationPort,
  ) {
    this.injectedClient = (supabaseClient as unknown as TerritorySupabaseClientLike | null) ?? null
    this.locationPort = locationPort ?? getLocationAdapter()
  }

  private async getClient(): Promise<TerritorySupabaseClientLike> {
    if (this.injectedClient) return this.injectedClient
    const client = await createClient()
    return client as unknown as TerritorySupabaseClientLike
  }

  async getCountryConfig(countryCode: string): Promise<TerritoryComplianceConfig> {
    const normalized = normalizeCountryCode(countryCode)
    if (normalized === "UNKNOWN") {
      return defaultCountryConfig(normalized)
    }

    try {
      const supabase = await this.getClient()
      const response = (await supabase
        .from("territory_compliance_configs")
        .select(
          "country_code, status, fiat_currency, settlement_token, compliance_annex_version",
        )
        .eq("country_code", normalized)
        .maybeSingle()) as QueryResponseLike<TerritoryConfigRow>

      if (response.error) {
        if (isSchemaFallbackError(response.error)) {
          return defaultCountryConfig(normalized)
        }
        return defaultCountryConfig(normalized)
      }

      const row = response.data
      if (row && typeof row.country_code === "string" && isTerritoryStatus(row.status)) {
        return {
          countryCode: normalizeCountryCode(row.country_code),
          status: row.status,
          fiatCurrency: row.fiat_currency,
          settlementToken: row.settlement_token,
          complianceAnnexVersion: row.compliance_annex_version,
        }
      }

      return defaultCountryConfig(normalized)
    } catch (error: unknown) {
      // Never leak raw DB errors; fail safe to default Colombia-only policy.
      void error
      return defaultCountryConfig(normalized)
    }
  }

  async getActiveCoverage(countryCode = "CO"): Promise<TerritoryCoverageSnapshot> {
    const country = await this.getCountryConfig(countryCode)
    if (country.status !== "ACTIVE") {
      return {
        country,
        activeDepartments: [],
        activeMunicipalities: [],
        totalActiveStores: 0,
        totalActiveProducts: 0,
      }
    }

    const supabase = await this.getClient()
    let viewResponse = (await supabase
      .from("active_territory_municipalities")
      .select(
        "country_code, department_code, municipality_code, active_stores_count, active_products_count, store_names, store_slugs",
      )
      .eq("country_code", country.countryCode)) as QueryResponseLike<
      RawTerritoryMunicipalityRow[]
    >

    if (viewResponse.error && isSchemaFallbackError(viewResponse.error)) {
      viewResponse = (await supabase
        .from("active_territory_municipalities")
        .select(
          "country_code, department_code, municipality_code, active_stores_count, active_products_count",
        )
        .eq("country_code", country.countryCode)) as QueryResponseLike<
        RawTerritoryMunicipalityRow[]
      >
    }

    if (!viewResponse.error && Array.isArray(viewResponse.data) && viewResponse.data.length > 0) {
      const snapshot = await buildTerritoryCoverageSnapshot({
        country,
        rows: viewResponse.data,
        locationPort: this.locationPort,
      })
      if (snapshot.activeMunicipalities.length > 0) {
        return snapshot
      }
    }

    if (viewResponse.error && !isSchemaFallbackError(viewResponse.error)) {
      return {
        country,
        activeDepartments: [],
        activeMunicipalities: [],
        totalActiveStores: 0,
        totalActiveProducts: 0,
      }
    }

    const fallback = await this.computeFallbackCoverageRows(supabase, country.countryCode)
    const snapshot = await buildTerritoryCoverageSnapshot({
      country,
      rows: fallback.rows,
      locationPort: this.locationPort,
    })
    return {
      ...snapshot,
      countryActiveStoresCount: fallback.countryActiveStoresCount,
      countryActiveProductsCount: fallback.countryActiveProductsCount,
    }
  }

  async canCheckoutInTerritory(params: {
    countryCode: string
    municipalityCode?: string | null
  }): Promise<TerritoryCheckoutDecision> {
    const normalizedCountry = normalizeCountryCode(params.countryCode)
    const countryConfig = await this.getCountryConfig(normalizedCountry)

    if (countryConfig.status !== "ACTIVE") {
      return evaluateTerritoryCheckout({
        countryCode: normalizedCountry,
        municipalityCode: params.municipalityCode,
        activeMunicipalities: [],
        countryConfig,
      })
    }

    const municipalityCode = params.municipalityCode?.trim() || null
    if (normalizedCountry === "CO" && municipalityCode !== null) {
      const snapshot = await this.getActiveCoverage(normalizedCountry)
      return evaluateTerritoryCheckout({
        countryCode: normalizedCountry,
        municipalityCode,
        activeMunicipalities: snapshot.activeMunicipalities,
        countryConfig,
      })
    }

    return evaluateTerritoryCheckout({
      countryCode: normalizedCountry,
      municipalityCode: null,
      activeMunicipalities: [],
      countryConfig,
    })
  }

  private async computeFallbackCoverageRows(
    supabase: TerritorySupabaseClientLike,
    countryCode: string,
  ): Promise<{
    rows: RawTerritoryMunicipalityRow[]
    countryActiveStoresCount: number
    countryActiveProductsCount: number
  }> {
    const stores = await this.readFallbackStores(supabase)
    if (stores.length === 0) {
      return { rows: [], countryActiveStoresCount: 0, countryActiveProductsCount: 0 }
    }

    let productsResponse = (await supabase
      .from("products")
      .select("id, store_id, shopkeeper_id, stock")
      .eq("active", true)
      .gt("stock", 0)) as QueryResponseLike<FallbackProductRow[]>

    if (productsResponse.error && isSchemaFallbackError(productsResponse.error)) {
      productsResponse = (await supabase
        .from("products")
        .select("id, store_id, stock")
        .eq("active", true)
        .gt("stock", 0)) as QueryResponseLike<FallbackProductRow[]>
    }

    if (productsResponse.error || !Array.isArray(productsResponse.data)) {
      return { rows: [], countryActiveStoresCount: 0, countryActiveProductsCount: 0 }
    }

    const productsByStoreId = new Map<string, Set<string>>()
    const unlinkedProductsByOwnerId = new Map<string, Set<string>>()

    for (const product of productsResponse.data) {
      const stock = typeof product.stock === "number" ? product.stock : 1
      if (stock <= 0) continue

      if (product.store_id) {
        let storeIds = productsByStoreId.get(product.store_id)
        if (!storeIds) {
          storeIds = new Set<string>()
          productsByStoreId.set(product.store_id, storeIds)
        }
        storeIds.add(product.id)
      } else if (product.shopkeeper_id) {
        let ownerIds = unlinkedProductsByOwnerId.get(product.shopkeeper_id)
        if (!ownerIds) {
          ownerIds = new Set<string>()
          unlinkedProductsByOwnerId.set(product.shopkeeper_id, ownerIds)
        }
        ownerIds.add(product.id)
      }
    }

    const rows: RawTerritoryMunicipalityRow[] = []
    let countryActiveStoresCount = 0
    let countryActiveProductsCount = 0

    for (const store of stores) {
      const rawStoreCountry = store.country_code ?? store.country ?? "CO"
      const storeCountry =
        rawStoreCountry.trim().toLowerCase() === "colombia"
          ? "CO"
          : normalizeCountryCode(rawStoreCountry)
      if (storeCountry !== countryCode) continue
      if (!isStorePubliclyActive(store)) continue

      const matchedProductIds = new Set<string>()
      const directIds = productsByStoreId.get(store.id)
      if (directIds) {
        for (const productId of directIds) {
          matchedProductIds.add(productId)
        }
      }
      if (store.owner_id) {
        const ownerIds = unlinkedProductsByOwnerId.get(store.owner_id)
        if (ownerIds) {
          for (const productId of ownerIds) {
            matchedProductIds.add(productId)
          }
        }
      }

      const activeProductsCount = matchedProductIds.size
      if (activeProductsCount <= 0) continue

      countryActiveStoresCount += 1
      countryActiveProductsCount += activeProductsCount

      const resolved = await this.resolveStoreDivipola(store)
      if (!resolved) continue

      const storeName = store.name?.trim() || null
      const storeSlug = store.slug?.trim() || null

      rows.push({
        country_code: storeCountry,
        department_code: resolved.departmentCode,
        municipality_code: resolved.municipalityCode,
        active_stores_count: 1,
        active_products_count: activeProductsCount,
        store_names: storeName ? [storeName] : [],
        store_slugs: storeSlug ? [storeSlug] : [],
      })
    }

    return {
      rows,
      countryActiveStoresCount,
      countryActiveProductsCount,
    }
  }

  private async readFallbackStores(
    supabase: TerritorySupabaseClientLike,
  ): Promise<FallbackStoreRow[]> {
    const full = (await supabase
      .from("stores")
      .select(
        "id, owner_id, name, slug, country, country_code, city, department_code, municipality_code, kyc_status, onboarding_stage",
      )
      .eq("active", true)) as QueryResponseLike<FallbackStoreRow[]>

    if (!full.error && Array.isArray(full.data)) return full.data
    if (full.error && !isSchemaFallbackError(full.error)) return []

    const withoutStage = (await supabase
      .from("stores")
      .select(
        "id, owner_id, name, slug, country, country_code, city, department_code, municipality_code, kyc_status",
      )
      .eq("active", true)) as QueryResponseLike<FallbackStoreRow[]>

    if (!withoutStage.error && Array.isArray(withoutStage.data)) return withoutStage.data
    if (withoutStage.error && !isSchemaFallbackError(withoutStage.error)) return []

    const legacy = (await supabase
      .from("stores")
      .select("id, owner_id, name, slug, country, city")
      .eq("active", true)) as QueryResponseLike<FallbackStoreRow[]>

    if (!legacy.error && Array.isArray(legacy.data)) return legacy.data
    return []
  }

  private async resolveStoreDivipola(
    store: FallbackStoreRow,
  ): Promise<{ departmentCode: string; municipalityCode: string } | null> {
    const explicitCode = store.municipality_code?.trim()
    if (explicitCode && DANE_MUNICIPALITY_REGEX.test(explicitCode)) {
      const known = await this.locationPort.getMunicipality(explicitCode)
      if (known) {
        return {
          departmentCode: known.departmentCode,
          municipalityCode: known.code,
        }
      }
    }

    const city = store.city?.trim()
    if (!city) return null

    const match = await this.locationPort.resolveMunicipality({
      name: city,
      departmentCode: store.department_code ?? undefined,
    })

    if (match.status === "matched" && match.municipality) {
      return {
        departmentCode: match.municipality.departmentCode,
        municipalityCode: match.municipality.code,
      }
    }

    return null
  }
}
