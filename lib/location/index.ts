/**
 * lib/location — official Colombian municipalities (DANE DIVIPOLA), pure
 * helpers and the fallback ladder.
 *
 * This barrel is DATA-FREE on purpose: it never imports the snapshot, so
 * client components may import from it. Server code that needs the data
 * imports `getSnapshotDirectory` from "@/lib/location/snapshot" directly.
 */

export type {
  Department,
  DepartmentSummary,
  GeoBoundingBox,
  LocationSnapshot,
  Municipality,
  MunicipalityKind,
  MunicipalityMatch,
  MunicipalityMatchScope,
  MunicipalitySummary,
  NearestMunicipality,
} from "./types"

export {
  normalizeCountryCode,
  normalizeDepartmentName,
  normalizePlaceName,
  significantTokens,
  splitPlaceSegments,
  squashKey,
  stripDiacritics,
  toDisplayName,
  tokenize,
} from "./normalize"

export {
  COLOMBIA_BOUNDING_BOX,
  hasAtMostDecimals,
  haversineKm,
  isValidCoordinate,
  isWithinBoundingBox,
  roundCoordinate,
} from "./geo-math"

export {
  createLocationDirectory,
  MUNICIPALITY_SEARCH_DEFAULT_LIMIT,
  MUNICIPALITY_SEARCH_MAX_LIMIT,
  type LocationDirectory,
} from "./directory"

export {
  createStoreLocator,
  isUnlocated,
  LADDER_RUNGS,
  rankByLadder,
  rankStoresByLadder,
  rungFor,
  type LadderEntry,
  type LadderOptions,
  type LadderPlace,
  type LadderResult,
  type LadderRung,
  type LadderVisitor,
  type StoreLocationInput,
  type StoreLocatorOptions,
} from "./ladder"

export {
  parseRegionCookie,
  REGION_COOKIE_NAME,
  REGION_DEFAULT_COUNTRY,
  REGION_FALLBACK_CITY,
  resolveRequestRegion,
  serializeRegionCookie,
  type RegionConfidence,
  type RegionCookie,
  type RegionHeaderReader,
  type RegionLocationResolver,
  type RegionSource,
  type ResolvedRegion,
} from "./region"

export {
  describeProductsRung,
  describeRungScope,
  describeStoresRung,
  endSentence,
  type LadderCopyContext,
} from "./copy"
