export type TerritoryCountryStatus = "ACTIVE" | "BLOCKED_COMPLIANCE"

export interface TerritoryComplianceConfig {
  readonly countryCode: string
  readonly status: TerritoryCountryStatus
  readonly fiatCurrency: string
  readonly settlementToken: string
  readonly complianceAnnexVersion: string
}

export interface ActiveMunicipalityCoverage {
  readonly countryCode: string
  readonly departmentCode: string
  readonly municipalityCode: string
  readonly departmentName: string
  readonly municipalityName: string
  readonly activeStoresCount: number
  readonly activeProductsCount: number
  readonly latitude?: number | null
  readonly longitude?: number | null
  readonly storeNames?: readonly string[]
  readonly storeSlugs?: readonly string[]
}

export interface TerritoryCoverageSnapshot {
  readonly country: TerritoryComplianceConfig
  readonly activeDepartments: readonly string[]
  readonly activeMunicipalities: readonly ActiveMunicipalityCoverage[]
  readonly totalActiveStores: number
  readonly totalActiveProducts: number
  readonly countryActiveStoresCount?: number
  readonly countryActiveProductsCount?: number
}

export interface TerritoryCheckoutDecision {
  readonly allowed: boolean
  readonly reason:
    | "ok"
    | "country_blocked_compliance"
    | "municipality_coming_soon"
    | "store_unverified"
  readonly message: string
}

export interface TerritoryCoveragePort {
  getCountryConfig(countryCode: string): Promise<TerritoryComplianceConfig>
  getActiveCoverage(countryCode?: string): Promise<TerritoryCoverageSnapshot>
  canCheckoutInTerritory(params: {
    countryCode: string
    municipalityCode?: string | null
  }): Promise<TerritoryCheckoutDecision>
}
