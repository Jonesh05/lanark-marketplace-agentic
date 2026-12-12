import { redirect } from "next/navigation"
import Link from "next/link"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { StoreLogoField } from "@/components/store/store-logo-field"
import { isBrandPresetUri } from "@/domain/value-objects/store-brand"
import {
  SELLER_INTERNAL_TAX_CODES,
  SELLER_PREP_TIME_OPTIONS,
  SELLER_RUBRO_OPTIONS,
  SellerStoreStepSchema,
  buildSellerStoreSlug,
  resolveSellerRubro,
  resolveStoreVisibilityStatus,
  type SellerInternalTaxCode,
  type StoreOnboardingStage,
  type StoreVisibilityTone,
} from "@/domain/value-objects/seller-onboarding"
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  MapPin,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react"
import { StoreLocationFields } from "@/components/location/store-location-fields"
import { SellerOnboardingWizard } from "@/components/seller/seller-onboarding-wizard"
import {
  getLocationAdapter,
  toMunicipalitySummaries,
} from "@/infrastructure/adapters/location"
import type { MunicipalitySummary } from "@/lib/location/types"

export const dynamic = "force-dynamic"

// Countries WITHOUT an official dataset wired yet keep a static short list.
// Colombia is not here on purpose: its municipalities come from the DANE
// DIVIPOLA snapshot through the department/municipality picker.
const MAIN_CITIES = [
  { country: "MX", city: "Ciudad de México" },
  { country: "MX", city: "Guadalajara" },
  { country: "MX", city: "Monterrey" },
  { country: "PE", city: "Lima" },
  { country: "PE", city: "Arequipa" },
  { country: "PE", city: "Cusco" },
] as const

function visibilityBadgeClass(tone: StoreVisibilityTone): string {
  switch (tone) {
    case "verified":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
    case "review":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300"
    case "rejected":
      return "border-destructive/50 bg-destructive/10 text-destructive"
    case "pending":
    default:
      return "border-amber-500/35 bg-amber-500/10 text-amber-200"
  }
}

function isCountryCodeColumnMissing(error: {
  code?: string | null
  message?: string | null
}): boolean {
  return (
    Boolean(error.code && UNDEFINED_COLUMN_CODES.has(error.code)) &&
    typeof error.message === "string" &&
    error.message.includes("country_code")
  )
}

function formatPrepTimeBadge(minutes: number | null | undefined): string {
  if (minutes === 45) return "Estándar 45-60 min"
  if (minutes === 180) return "Mismo día"
  return "Express 20-35 min"
}

type StoreLocationResolution =
  | {
      ok: true
      city: string
      departmentCode: string | null
      municipalityCode: string | null
    }
  | { ok: false; error: string }

/**
 * Server-side validation of the submitted store location.
 * Colombia: the municipality code must exist in the official snapshot and
 * belong to the submitted department; `city` becomes the official display
 * name (whatever text the client sent is ignored).
 * Other countries (no official dataset yet): the merchant's text is kept.
 */
async function resolveStoreLocation(input: {
  country: string
  city: string
  departmentCode: string
  municipalityCode: string
}): Promise<StoreLocationResolution> {
  const locations = getLocationAdapter()
  if (input.country !== locations.country) {
    return { ok: true, city: input.city, departmentCode: null, municipalityCode: null }
  }
  if (
    !/^[0-9]{2}$/.test(input.departmentCode) ||
    !/^[0-9]{5}$/.test(input.municipalityCode)
  ) {
    return {
      ok: false,
      error: "Selecciona el departamento y el municipio de tu comercio.",
    }
  }
  const municipality = await locations.getMunicipality(input.municipalityCode)
  if (!municipality) {
    return {
      ok: false,
      error: "El municipio seleccionado no está en la lista oficial. Elígelo de nuevo.",
    }
  }
  if (municipality.departmentCode !== input.departmentCode) {
    return {
      ok: false,
      error: "El municipio seleccionado no pertenece a ese departamento. Elígelo de nuevo.",
    }
  }
  return {
    ok: true,
    city: municipality.name,
    departmentCode: municipality.departmentCode,
    municipalityCode: municipality.code,
  }
}

// Postgres "undefined_column" and PostgREST "column not in schema cache".
const UNDEFINED_COLUMN_CODES = new Set(["42703", "PGRST204"])

interface SellerKycResumeInfo {
  readonly actionRequiredFields: readonly string[]
  readonly personType: string | null
  readonly documentType: string | null
  readonly documentMasked: string | null
  readonly splitEntityCode: string | null
  readonly splitAccountType: string | null
  readonly splitAccountMasked: string | null
  readonly rutStoragePath: string | null
}

function formatCompletedRailStatus(
  status: string,
  rail: "fiat" | "celo",
  hasCeloAddress: boolean,
): { label: string; toneClass: string } {
  const normalized = status.trim().toLowerCase()
  if (normalized === "active") {
    return { label: "Activo", toneClass: "text-emerald-400" }
  }
  if (normalized === "pending_activation") {
    return { label: "Activación en curso", toneClass: "text-amber-300" }
  }
  if (normalized === "action_required") {
    return { label: "Requiere ajuste", toneClass: "text-amber-300" }
  }
  if (rail === "celo") {
    return hasCeloAddress
      ? { label: "Billetera vinculada", toneClass: "text-emerald-400" }
      : { label: "Opcional · sin configurar", toneClass: "text-muted-foreground" }
  }
  return { label: "Pendiente", toneClass: "text-muted-foreground" }
}

function readStoreTextColumn(
  storeRow: Record<string, unknown> | null | undefined,
  column: string,
): string | null {
  if (!storeRow) return null
  const value = storeRow[column]
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null
}

async function readStoreKycResumeInfo(
  supabase: Awaited<ReturnType<typeof createClient>>,
  storeId: string,
  ownerId: string,
): Promise<SellerKycResumeInfo> {
  const empty: SellerKycResumeInfo = {
    actionRequiredFields: [],
    personType: null,
    documentType: null,
    documentMasked: null,
    splitEntityCode: null,
    splitAccountType: null,
    splitAccountMasked: null,
    rutStoragePath: null,
  }

  const { data, error } = await supabase
    .from("store_kyc_records")
    .select(
      "action_required_fields, person_type, document_type, document_masked, split_entity_code, split_account_type, split_account_masked, rut_storage_path",
    )
    .eq("store_id", storeId)
    .eq("owner_id", ownerId)
    .maybeSingle()

  if (error) {
    if (error.code && UNDEFINED_COLUMN_CODES.has(error.code)) {
      const { data: legacyData, error: legacyError } = await supabase
        .from("store_kyc_records")
        .select("document_type, document_masked, rut_storage_path")
        .eq("store_id", storeId)
        .eq("owner_id", ownerId)
        .maybeSingle()

      if (!legacyError && legacyData) {
        return {
          ...empty,
          documentType:
            typeof legacyData.document_type === "string"
              ? legacyData.document_type
              : null,
          documentMasked:
            typeof legacyData.document_masked === "string"
              ? legacyData.document_masked
              : null,
          rutStoragePath:
            typeof legacyData.rut_storage_path === "string"
              ? legacyData.rut_storage_path
              : null,
        }
      }

      const { data: minimalData } = await supabase
        .from("store_kyc_records")
        .select("rut_storage_path")
        .eq("store_id", storeId)
        .eq("owner_id", ownerId)
        .maybeSingle()
      return {
        ...empty,
        rutStoragePath:
          typeof minimalData?.rut_storage_path === "string"
            ? minimalData.rut_storage_path
            : null,
      }
    }
    return empty
  }

  if (!data) return empty

  const rawFields: unknown = data.action_required_fields
  const actionRequiredFields = Array.isArray(rawFields)
    ? rawFields.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      )
    : []

  return {
    actionRequiredFields,
    personType: typeof data.person_type === "string" ? data.person_type : null,
    documentType:
      typeof data.document_type === "string" ? data.document_type : null,
    documentMasked:
      typeof data.document_masked === "string" ? data.document_masked : null,
    splitEntityCode:
      typeof data.split_entity_code === "string"
        ? data.split_entity_code
        : null,
    splitAccountType:
      typeof data.split_account_type === "string"
        ? data.split_account_type
        : null,
    splitAccountMasked:
      typeof data.split_account_masked === "string"
        ? data.split_account_masked
        : null,
    rutStoragePath:
      typeof data.rut_storage_path === "string" ? data.rut_storage_path : null,
  }
}

/**
 * Writes the DIVIPOLA codes in a SEPARATE update, after the main store write
 * succeeded. The columns exist only once sql/2026_11_13_store_location.sql is
 * applied, and saving a store must never fail because of that: a missing
 * column (or any other failure here) is recorded as a warning and ignored.
 * The warning carries the database error code only, no merchant data.
 */
async function writeStoreLocationCodes(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ownerId: string,
  codes: { departmentCode: string | null; municipalityCode: string | null },
): Promise<void> {
  const { error } = await supabase
    .from("stores")
    .update({
      department_code: codes.departmentCode,
      municipality_code: codes.municipalityCode,
    })
    .eq("owner_id", ownerId)
  if (!error) return
  if (UNDEFINED_COLUMN_CODES.has(error.code)) {
    console.warn(
      "[stores] department_code/municipality_code not saved: columns missing. Apply sql/2026_11_13_store_location.sql.",
      { code: error.code },
    )
    return
  }
  console.warn("[stores] department_code/municipality_code not saved.", {
    code: error.code,
  })
}

/**
 * Municipality to preselect in the picker: the stored code when it exists,
 * otherwise the legacy city text when it names exactly one municipality.
 */
async function resolveStoredMunicipality(
  country: string,
  store: {
    city?: string | null
    municipality_code?: string | null
    department_code?: string | null
  } | null,
): Promise<MunicipalitySummary | null> {
  const locations = getLocationAdapter()
  if (!store || country !== locations.country) return null
  let municipality = store.municipality_code
    ? await locations.getMunicipality(store.municipality_code)
    : null
  if (!municipality && store.city) {
    const match = await locations.resolveMunicipality({
      name: store.city,
      departmentCode: store.department_code,
    })
    if (match.status === "matched") municipality = match.municipality
  }
  if (!municipality) return null
  const [summary] = await toMunicipalitySummaries(locations, [municipality])
  return summary ?? null
}

const StoreProfileFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, "El nombre del comercio debe tener entre 3 y 60 caracteres")
    .max(60, "El nombre del comercio debe tener máximo 60 caracteres"),
  logo_url: z
    .string()
    .trim()
    .max(500, "La URL del logo es demasiado larga")
    .refine(
      (val) => val === "" || /^https?:\/\/.+/i.test(val) || isBrandPresetUri(val),
      {
        message: "El logo debe ser una URL válida (https://...) o una imagen subida",
      },
    ),
  banner_url: z
    .string()
    .trim()
    .max(500, "La URL de portada es demasiado larga")
    .refine((val) => val === "" || /^https?:\/\/.+/i.test(val), {
      message: "La portada debe ser una URL válida (https://...) o una imagen subida",
    }),
  description: z
    .string()
    .trim()
    .max(400, "La descripción del comercio no debe superar 400 caracteres"),
  internal_tax_code: z.enum(SELLER_INTERNAL_TAX_CODES),
  country: z.enum(["CO", "MX", "PE"]),
  city: z
    .string()
    .trim()
    .min(2, "Debes indicar la ciudad o municipio")
    .max(80, "El nombre de la ciudad es demasiado largo"),
  neighborhood: z
    .string()
    .trim()
    .max(80, "El nombre del barrio o sector es demasiado largo"),
  prep_time_minutes: z.union([z.literal(30), z.literal(45), z.literal(180)]),
})

function parsePrepTimeMinutes(raw: FormDataEntryValue | null): 30 | 45 | 180 {
  const n = Number(String(raw ?? "30").trim())
  if (n === 45) return 45
  if (n === 180) return 180
  return 30
}

function extractStoreFormFields(formData: FormData) {
  const rawName = String(
    formData.get("name") ?? formData.get("storeName") ?? "",
  ).trim()
  const rawLogoUrl = String(formData.get("logo_url") ?? "").trim()
  const rawBannerUrl = String(formData.get("banner_url") ?? "").trim()
  const rawDescription = String(formData.get("description") ?? "").trim()
  const rawRubroOrCode = String(
    formData.get("business_rubro") ??
      formData.get("rubro") ??
      formData.get("internal_tax_code") ??
      formData.get("ciiu_code") ??
      "4711",
  ).trim()
  const resolvedRubro = resolveSellerRubro(rawRubroOrCode)

  const rawCountry = String(formData.get("country") ?? "CO")
    .trim()
    .toUpperCase()
  const rawCustomCity = String(formData.get("custom_city") ?? "").trim()
  const rawSelectedCity = String(formData.get("city") ?? "").trim()
  // No default city: an empty value is rejected by validation instead.
  const resolvedCity = rawCustomCity.length > 0 ? rawCustomCity : rawSelectedCity
  const rawDepartmentCode = String(formData.get("department_code") ?? "").trim()
  const rawMunicipalityCode = String(formData.get("municipality_code") ?? "").trim()
  const rawNeighborhood = String(formData.get("neighborhood") ?? "").trim()
  const prepTimeMinutes = parsePrepTimeMinutes(
    formData.get("prep_time_minutes"),
  )

  return {
    rawName,
    rawLogoUrl,
    rawBannerUrl,
    rawDescription,
    resolvedRubro,
    rawCountry,
    resolvedCity,
    rawDepartmentCode,
    rawMunicipalityCode,
    rawNeighborhood,
    prepTimeMinutes,
  }
}

export async function saveStoreProfile(formData: FormData) {
  "use server"

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    redirect("/auth/login?next=/profile/seller")
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single()

  if (profile?.role !== "shopkeeper") {
    redirect("/profile")
  }

  const {
    rawName,
    rawLogoUrl,
    rawBannerUrl,
    rawDescription,
    resolvedRubro,
    rawCountry,
    resolvedCity,
    rawDepartmentCode,
    rawMunicipalityCode,
    rawNeighborhood,
    prepTimeMinutes,
  } = extractStoreFormFields(formData)

  // Location is validated on the server: for Colombia the municipality code
  // must exist in the official snapshot and belong to the department.
  const storeLocation = await resolveStoreLocation({
    country: rawCountry,
    city: resolvedCity,
    departmentCode: rawDepartmentCode,
    municipalityCode: rawMunicipalityCode,
  })
  if (!storeLocation.ok) {
    redirect(`/profile/seller?error=${encodeURIComponent(storeLocation.error)}`)
  }

  const parsed = StoreProfileFormSchema.safeParse({
    name: rawName,
    logo_url: rawLogoUrl,
    banner_url: rawBannerUrl,
    description: rawDescription,
    internal_tax_code: resolvedRubro.code,
    country: rawCountry,
    city: storeLocation.city,
    neighborhood: rawNeighborhood,
    prep_time_minutes: prepTimeMinutes,
  })

  if (!parsed.success) {
    const issue =
      parsed.error.issues[0]?.message ?? "Datos del comercio inválidos"
    redirect(`/profile/seller?error=${encodeURIComponent(issue)}`)
  }

  const {
    name,
    logo_url,
    banner_url,
    description,
    internal_tax_code,
    country,
    city,
    neighborhood,
    prep_time_minutes,
  } = parsed.data
  const logoValue = logo_url.length > 0 ? logo_url : null
  const bannerValue = banner_url.length > 0 ? banner_url : null
  const descriptionValue = description.length > 0 ? description : null
  const neighborhoodValue = neighborhood.length > 0 ? neighborhood : null

  const { data: existingStore } = await supabase
    .from("stores")
    .select("id, slug")
    .eq("owner_id", user.id)
    .maybeSingle()

  const preservedSlug =
    existingStore?.slug && existingStore.slug.trim().length > 0
      ? existingStore.slug.trim()
      : buildSellerStoreSlug(name, user.id)

  const baseProfileFields = {
    name,
    logo_url: logoValue,
    banner_url: bannerValue,
    description: descriptionValue,
    business_rubro: resolvedRubro.label,
    internal_tax_code,
    business_category: resolvedRubro.label,
    ciiu_code: internal_tax_code,
    country,
    city,
    neighborhood: neighborhoodValue,
    prep_time_minutes,
  }

  if (!existingStore?.id) {
    const { error: insertErr } = await supabase.from("stores").insert({
      owner_id: user.id,
      slug: preservedSlug,
      ...baseProfileFields,
      country_code: country,
      active: true,
    })

    if (insertErr) {
      if (isCountryCodeColumnMissing(insertErr)) {
        const { error: retryErr } = await supabase.from("stores").insert({
          owner_id: user.id,
          slug: preservedSlug,
          ...baseProfileFields,
          active: true,
        })
        if (retryErr) {
          redirect(
            `/profile/seller?error=${encodeURIComponent(retryErr.message)}`,
          )
        }
      } else {
        redirect(
          `/profile/seller?error=${encodeURIComponent(insertErr.message)}`,
        )
      }
    }
  } else {
    const updatePayload = {
      ...baseProfileFields,
      ...(existingStore.slug && existingStore.slug.trim().length > 0
        ? {}
        : { slug: preservedSlug }),
      updated_at: new Date().toISOString(),
    }

    const { error: updateErr } = await supabase
      .from("stores")
      .update({
        ...updatePayload,
        country_code: country,
      })
      .eq("id", existingStore.id)
      .eq("owner_id", user.id)

    if (updateErr) {
      if (isCountryCodeColumnMissing(updateErr)) {
        const { error: retryErr } = await supabase
          .from("stores")
          .update(updatePayload)
          .eq("id", existingStore.id)
          .eq("owner_id", user.id)
        if (retryErr) {
          redirect(
            `/profile/seller?error=${encodeURIComponent(retryErr.message)}`,
          )
        }
      } else {
        redirect(
          `/profile/seller?error=${encodeURIComponent(updateErr.message)}`,
        )
      }
    }
  }

  // DIVIPOLA codes: separate write that can never fail the save.
  await writeStoreLocationCodes(supabase, user.id, storeLocation)

  revalidatePath("/dashboard")
  revalidatePath("/profile/seller")
  revalidatePath("/")
  revalidatePath(`/store/${preservedSlug}`)
  redirect("/profile/seller?saved=1")
}

export default async function SellerProfilePage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string; saved?: string; onboarding?: string }>
}) {
  const params = searchParams ? await searchParams : {}
  const errorMessage = params.error
  const savedSuccess = params.saved === "1"

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login?next=/profile/seller")

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single()

  if (!profile) redirect("/auth/login")

  // Strict role separation: client role cannot access seller onboarding
  if (profile.role === "client") {
    redirect("/profile")
  }

  const { data: store } = await supabase
    .from("stores")
    .select("*")
    .eq("owner_id", user.id)
    .maybeSingle()

  const { data: myProducts } = await supabase
    .from("products")
    .select("id, title, stock, price_cents, active")
    .eq("shopkeeper_id", user.id)

  const activeProducts = (myProducts ?? []).flatMap((product) => {
    if (!product.active) return []
    return [
      {
        id: String(product.id),
        title: String(product.title ?? ""),
        priceCents: Number(product.price_cents ?? 0),
        stock: Number(product.stock ?? 0),
        active: true,
      },
    ]
  })
  const catalogProducts = (myProducts ?? []).map((product) => ({
    id: String(product.id),
    title: String(product.title ?? ""),
    priceCents: Number(product.price_cents ?? 0),
    stock: Number(product.stock ?? 0),
    active: Boolean(product.active),
  }))

  const storedTaxOrRubro =
    store?.internal_tax_code ??
    store?.ciiu_code ??
    store?.business_rubro ??
    store?.business_category ??
    "4711"
  const currentRubroOption = resolveSellerRubro(storedTaxOrRubro)
  const defaultRubroCode: SellerInternalTaxCode = currentRubroOption.code

  const rawStoreCountry = (store?.country_code ?? store?.country ?? "CO").toUpperCase()
  const defaultCountry = ["CO", "MX", "PE"].includes(rawStoreCountry)
    ? rawStoreCountry
    : "CO"

  // No default city: the inputs show a placeholder until the merchant chooses.
  const defaultCity: string = store?.city?.trim() ?? ""
  const defaultMunicipality = await resolveStoredMunicipality(defaultCountry, store)
  const displayCity = defaultMunicipality?.name ?? defaultCity
  const defaultNeighborhood = store?.neighborhood?.trim() ?? ""
  const defaultPrepMinutes: 30 | 45 | 180 =
    store?.prep_time_minutes === 45
      ? 45
      : store?.prep_time_minutes === 180
        ? 180
        : 30

  const displayRubroBadge =
    store?.business_rubro ??
    store?.business_category ??
    currentRubroOption.label

  // One onboarding shell for every shopkeeper. Only completed registrations
  // leave the flow; KYC/catalog state never switches to a different KYC modal.
  const storeResumeCheck = SellerStoreStepSchema.safeParse({
    storeName: store?.name ?? "",
    internalTaxCode: defaultRubroCode,
    countryCode: "CO",
    departmentCode: store?.department_code ?? "",
    municipalityCode: store?.municipality_code ?? "",
    city: store?.city ?? "",
    neighborhood: store?.neighborhood ?? "",
    storeAddress: store?.store_address ?? "",
    prepTimeMinutes: defaultPrepMinutes,
    logoUrl: store?.logo_url ?? "",
    bannerUrl: store?.banner_url ?? "",
    description: store?.description ?? "",
  })
  const storeRecord = (store ?? null) as Record<string, unknown> | null
  const kycStatus = store?.kyc_status ?? null
  const normalizedKycStatus = kycStatus?.trim().toLowerCase() ?? ""
  const kycVerified = normalizedKycStatus === "verified"
  const rawOnboardingStage = readStoreTextColumn(storeRecord, "onboarding_stage")
  const onboardingStage: StoreOnboardingStage =
    rawOnboardingStage === "live" || kycVerified ? "live" : "staging"
  const fiatSplitStatus =
    readStoreTextColumn(storeRecord, "fiat_split_status") ?? "inactive"
  const celoRailStatus =
    readStoreTextColumn(storeRecord, "celo_rail_status") ?? "inactive"
  const isLiveLite =
    normalizedKycStatus === "pending_review" && onboardingStage === "live"

  const flowComplete = Boolean(
    store &&
      (kycVerified ||
        (storeResumeCheck.success && isLiveLite && activeProducts.length > 0)),
  )
  const autoOpenOnboarding =
    (params.onboarding === "1" || Boolean(errorMessage)) && !flowComplete
  const wizardMunicipality = await resolveStoredMunicipality("CO", store)
  const kycResumeInfo: SellerKycResumeInfo =
    store?.id && !flowComplete
      ? await readStoreKycResumeInfo(supabase, String(store.id), user.id)
      : {
          actionRequiredFields: [],
          personType: null,
          documentType: null,
          documentMasked: null,
          splitEntityCode: null,
          splitAccountType: null,
          splitAccountMasked: null,
          rutStoragePath: null,
        }

  // Completed registrations keep the profile editor. Every other state uses
  // the exact same onboarding shell.
  if (flowComplete && store) {
    const visibilityStatus = resolveStoreVisibilityStatus(store.kyc_status, {
      precheckApproved: onboardingStage === "live",
    })
    const isKycVerified = visibilityStatus.tone === "verified"
    const hasCeloAddress = Boolean(
      typeof profile.primary_address === "string" &&
        profile.primary_address.trim().length > 0,
    )
    const fiatRailBadge = formatCompletedRailStatus(
      fiatSplitStatus,
      "fiat",
      hasCeloAddress,
    )
    const celoRailBadge = formatCompletedRailStatus(
      celoRailStatus,
      "celo",
      hasCeloAddress,
    )

    return (
      <div className="min-h-svh bg-background">
        <SiteHeader />
        <main className="mx-auto flex max-w-4xl flex-col gap-8 px-4 py-12">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-6">
            <div className="flex items-center gap-3">
              <StoreBrandLogo
                name={store.name}
                logoUrl={store.logo_url}
                rubric={displayRubroBadge}
                size="sm"
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${visibilityBadgeClass(visibilityStatus.tone)}`}
                  >
                    {isKycVerified ? (
                      <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : visibilityStatus.tone === "review" ? (
                      <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    {visibilityStatus.badgeLabel}
                  </span>
                  {displayRubroBadge && (
                    <span className="inline-flex items-center rounded-full border border-accent/35 bg-accent/10 px-2.5 py-0.5 text-xs font-medium text-accent">
                      {displayRubroBadge}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground">
                    <MapPin className="h-3 w-3 text-accent" aria-hidden="true" />
                    {displayCity ? `${displayCity} · ${defaultCountry}` : defaultCountry}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-2.5 py-0.5 text-xs text-foreground">
                    <Clock className="h-3 w-3 text-accent" aria-hidden="true" />
                    {formatPrepTimeBadge(store.prep_time_minutes)}
                  </span>
                </div>
                <h1 className="mt-1.5 font-serif text-3xl font-medium tracking-tight text-foreground">
                  {store.name}
                </h1>
                <p className="text-xs text-accent">
                  /store/{store.slug}
                </p>
              </div>
            </div>

            <div className="flex gap-2">
              {store.slug && (
                <Button asChild variant="outline">
                  <Link href={`/store/${store.slug}`}>
                    Ver {store.name} ↗
                  </Link>
                </Button>
              )}
              <Button asChild>
                <Link href="/dashboard">Ir al Panel del Comercio →</Link>
              </Button>
            </div>
          </div>

          {errorMessage && (
            <div className="rounded-xl border border-destructive/60 bg-destructive/10 p-4 font-mono text-xs text-destructive">
              ⚠️ {errorMessage}
            </div>
          )}

          {savedSuccess && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 font-mono text-xs text-emerald-400">
              ✓ Perfil comercial actualizado correctamente.
            </div>
          )}

          {isLiveLite && (
            <div
              role="status"
              className="flex flex-col gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-3.5 text-sm"
            >
              <p className="font-medium text-amber-200">
                Catálogo activo · activación de cobros Split en curso
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Tu tienda ya es visible en LANARK mientras terminamos de activar
                la dispersión automática en Colombia (
                {fiatSplitStatus === "active"
                  ? "Riel Fiat activo"
                  : "activación pendiente"}
                {celoRailStatus === "active"
                  ? " · Riel Celo USDm activo"
                  : ""}
                ).
              </p>
            </div>
          )}

          {/* Human-Centric Store Profile & Location Form */}
          <form
            action={saveStoreProfile}
            className="flex flex-col gap-5 rounded-2xl border border-border/80 bg-card/60 p-6 backdrop-blur-md"
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-4">
              <div>
                <h2 className="font-serif text-xl font-medium tracking-tight text-foreground">
                  Perfil Comercial, Rubro & Ubicación
                </h2>
                <p className="text-xs text-muted-foreground">
                  Actualiza el nombre real de tu comercio, foto o logo, rubro comercial, ubicación y tiempo estimado de preparación.
                </p>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Nombre del Comercio *
                </label>
                <input
                  type="text"
                  name="name"
                  required
                  minLength={3}
                  maxLength={60}
                  defaultValue={store.name}
                  placeholder="Ej: Café San Alberto, Papelería Central"
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Rubro Comercial (¿A qué se dedica tu negocio?) *
                </label>
                <select
                  name="business_rubro"
                  required
                  defaultValue={defaultRubroCode}
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {SELLER_RUBRO_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <StoreLocationFields
                defaultCountry={defaultCountry}
                defaultMunicipality={defaultMunicipality}
                defaultCity={defaultCity}
                staticCities={MAIN_CITIES}
              />

              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Barrio / Sector
                </label>
                <input
                  type="text"
                  name="neighborhood"
                  maxLength={80}
                  defaultValue={defaultNeighborhood}
                  placeholder="Ej: Chapinero, El Poblado, Usaquén"
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Tiempo estimado de preparación/entrega *
                </label>
                <select
                  name="prep_time_minutes"
                  required
                  defaultValue={String(defaultPrepMinutes)}
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {SELLER_PREP_TIME_OPTIONS.map((opt) => (
                    <option key={opt.minutes} value={String(opt.minutes)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <StoreLogoField
                kind="logo"
                fieldName="logo_url"
                storeName={store.name}
                initialValue={store.logo_url}
                label="Logo real del comercio (sube PNG/JPG/WebP o pega URL https://)"
              />

              <StoreLogoField
                kind="banner"
                fieldName="banner_url"
                storeName={store.name}
                initialValue={store.banner_url ?? ""}
                label="Portada de tienda (opcional, PNG/JPG/WebP)"
                placeholder="https://tu-cdn.com/portada.jpg o sube una imagen"
              />

              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <label className="font-mono text-xs text-foreground">
                  Descripción breve del comercio (opcional)
                </label>
                <textarea
                  name="description"
                  rows={2}
                  maxLength={400}
                  defaultValue={store.description ?? ""}
                  placeholder="Cuéntale a tus clientes qué vendes, horarios de despacho o cobertura."
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="submit" size="sm" className="gap-2 font-mono text-xs">
                Guardar Perfil Comercial →
              </Button>
            </div>
          </form>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-4">
              <span className="text-xs font-medium text-muted-foreground">
                Estado del comercio
              </span>
              {visibilityStatus.isPubliclyVisible ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-base font-semibold text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Activo y visible
                  </span>
                  <span className="text-xs text-muted-foreground">
                    1% tarifa de plataforma LANARK
                  </span>
                </>
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 text-base font-semibold ${
                      visibilityStatus.tone === "rejected"
                        ? "text-destructive"
                        : "text-amber-300"
                    }`}
                  >
                    <ShieldAlert className="h-4 w-4" aria-hidden="true" /> {visibilityStatus.badgeLabel}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Visibilidad pública pendiente de validación KYC
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-4">
              <span className="text-xs font-medium text-muted-foreground">
                Catálogo publicado
              </span>
              <span className="text-2xl font-semibold tabular-nums text-foreground">
                {activeProducts.length}
              </span>
              <span className="text-xs text-muted-foreground">
                Productos activos en catálogo
              </span>
            </div>

            <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card/40 p-4">
              <span className="text-xs font-medium text-muted-foreground">
                Rieles de cobro
              </span>
              <div className="flex flex-col gap-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Riel Fiat Split (COP)</span>
                  <span className={`font-medium ${fiatRailBadge.toneClass}`}>
                    {fiatRailBadge.label}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Celo USDm</span>
                  <span className={`font-medium ${celoRailBadge.toneClass}`}>
                    {celoRailBadge.label}
                  </span>
                </div>
                {hasCeloAddress && (
                  <span className="truncate text-[11px] text-muted-foreground">
                    {profile.primary_address}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-border/60 bg-card/30 p-6">
            <h2 className="font-serif text-xl font-medium tracking-tight text-foreground">
              Acciones de Gestión Rápida
            </h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Link
                href="/dashboard"
                className="flex items-center justify-between rounded-xl border border-border/60 bg-card/60 p-4 transition-colors hover:border-accent"
              >
                <div>
                  <span className="text-sm font-medium text-foreground">
                    Dashboard & Despachos
                  </span>
                  <p className="text-xs text-muted-foreground">
                    Aprobar pedidos, gestionar entregas y liberar pagos en garantía
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
              </Link>

              <Link
                href="/app"
                className="flex items-center justify-between rounded-xl border border-border/60 bg-card/60 p-4 transition-colors hover:border-accent"
              >
                <div>
                  <span className="text-sm font-medium text-foreground">
                    Copiloto Financiero BI
                  </span>
                  <p className="text-xs text-muted-foreground">
                    Analizar márgenes, velocidad de rotación e impuestos según tu rubro comercial
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
              </Link>
            </div>
          </div>
        </main>
      </div>
    )
  }

  // One shell for new, incomplete, and KYC-pending shopkeepers.
  return (
    <div className="min-h-svh bg-background">
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:py-10">
        {savedSuccess && (
          <p role="status" className="mb-6 text-sm text-emerald-400">
            ✓ Perfil comercial guardado correctamente.
          </p>
        )}

        <SellerOnboardingWizard
          initialPayoutAddress={profile.primary_address ?? ""}
          initialLegalFullName={profile.display_name ?? ""}
          initialContactPhone={store?.contact_phone ?? profile.phone ?? ""}
          initialPersonType={kycResumeInfo.personType}
          initialDocumentType={kycResumeInfo.documentType}
          initialSplitEntityCode={kycResumeInfo.splitEntityCode}
          initialSplitAccountType={kycResumeInfo.splitAccountType}
          initialRutStoragePath={kycResumeInfo.rutStoragePath}
          existingDocumentMasked={kycResumeInfo.documentMasked}
          existingSplitAccountMasked={kycResumeInfo.splitAccountMasked}
          initialStore={
            store
              ? {
                  storeName: store.name ?? "",
                  internalTaxCode:
                    store.internal_tax_code ??
                    store.ciiu_code ??
                    store.business_rubro ??
                    store.business_category ??
                    null,
                  departmentCode: store.department_code ?? "",
                  municipalityCode: store.municipality_code ?? "",
                  city: store.city ?? "",
                  neighborhood: store.neighborhood ?? "",
                  storeAddress: store.store_address ?? "",
                  prepTimeMinutes: store.prep_time_minutes ?? 30,
                  logoUrl: store.logo_url ?? "",
                  bannerUrl: store.banner_url ?? "",
                  description: store.description ?? "",
                }
              : null
          }
          initialMunicipality={wizardMunicipality}
          initialError={errorMessage ?? null}
          autoOpen={autoOpenOnboarding}
          currentKycStatus={kycStatus}
          onboardingStage={onboardingStage}
          actionRequiredFields={kycResumeInfo.actionRequiredFields}
          existingProducts={catalogProducts}
          storeId={store?.id ?? undefined}
        />
      </main>
    </div>
  )
}
