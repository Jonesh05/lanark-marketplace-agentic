import { redirect } from "next/navigation"
import Link from "next/link"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { LanarkLogo } from "@/components/lanark-logo"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { StoreLogoField } from "@/components/store/store-logo-field"
import { isBrandPresetUri } from "@/domain/value-objects/store-brand"
import { ShopkeeperStoreSchema, CatalogItemSchema } from "@/lib/agent/tools"
import { ShieldCheck, ArrowRight, CheckCircle2, Zap, Clock, MapPin } from "lucide-react"
import { StoreLocationFields } from "@/components/location/store-location-fields"
import {
  getLocationAdapter,
  toMunicipalitySummaries,
} from "@/infrastructure/adapters/location"
import type { MunicipalitySummary } from "@/lib/location/types"

export const dynamic = "force-dynamic"

const RUBRO_OPTIONS = [
  {
    code: "5611",
    rubro: "Restaurante, Cafetería o Comidas Preparadas",
    businessCategory: "Restaurante",
    legacyCategory: "restaurante",
  },
  {
    code: "4711",
    rubro: "Tienda de Barrio, Minimercado o Supermercado",
    businessCategory: "Minimercado / Supermercado",
    legacyCategory: "bodega",
  },
  {
    code: "4719",
    rubro: "Variedades, Miscelánea y Comercio al por Menor",
    businessCategory: "Variedades & Miscelánea",
    legacyCategory: "otro",
  },
  {
    code: "4761",
    rubro: "Papelería, Librería o Miscelánea",
    businessCategory: "Papelería",
    legacyCategory: "otro",
  },
  {
    code: "5630",
    rubro: "Gastrobar, Cervecería o Licores",
    businessCategory: "Gastrobar",
    legacyCategory: "restaurante",
  },
  {
    code: "9602",
    rubro: "Peluquería, Barbería o Cuidado Personal",
    businessCategory: "Barbería & Cuidado Personal",
    legacyCategory: "otro",
  },
  {
    code: "4741",
    rubro: "Tecnología, Audio y Computación",
    businessCategory: "Tecnología",
    legacyCategory: "tecnologia",
  },
  {
    code: "4771",
    rubro: "Moda, Ropa y Calzado",
    businessCategory: "Moda & Calzado",
    legacyCategory: "moda",
  },
] as const

type InternalTaxCode = (typeof RUBRO_OPTIONS)[number]["code"]

const PREP_TIME_OPTIONS = [
  { minutes: 30, label: "Express 20-35 min" },
  { minutes: 45, label: "Estándar 45-60 min" },
  { minutes: 180, label: "Mismo día" },
] as const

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

const RUBRO_CODE_ALIASES: Readonly<Record<string, InternalTaxCode>> = {
  "8219": "4761",
}

function resolveRubroSelection(rawInput: string): (typeof RUBRO_OPTIONS)[number] {
  const cleaned = rawInput.trim()
  const canonicalCode = RUBRO_CODE_ALIASES[cleaned] ?? cleaned
  const byCode = RUBRO_OPTIONS.find((opt) => opt.code === canonicalCode)
  if (byCode) return byCode

  const lower = cleaned.toLowerCase()
  const byRubro = RUBRO_OPTIONS.find(
    (opt) =>
      opt.rubro.toLowerCase() === lower ||
      opt.businessCategory.toLowerCase() === lower,
  )
  if (byRubro) return byRubro

  return RUBRO_OPTIONS[1]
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
  internal_tax_code: z.enum([
    "5611",
    "4711",
    "4761",
    "5630",
    "9602",
    "4741",
    "4771",
  ]),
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

function buildStoreSlug(storeName: string, userId: string): string {
  const baseSlug = storeName
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return `${baseSlug || "comercio"}-${userId.slice(0, 6)}`
}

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
  const resolvedRubro = resolveRubroSelection(rawRubroOrCode)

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
  const uniqueSlug = buildStoreSlug(name, user.id)

  const { data: existingStore } = await supabase
    .from("stores")
    .select("id")
    .eq("owner_id", user.id)
    .maybeSingle()

  if (!existingStore?.id) {
    const { error: insertErr } = await supabase.from("stores").insert({
      owner_id: user.id,
      name,
      slug: uniqueSlug,
      logo_url: logoValue,
      banner_url: bannerValue,
      description: descriptionValue,
      business_rubro: resolvedRubro.rubro,
      internal_tax_code,
      business_category: resolvedRubro.rubro,
      ciiu_code: internal_tax_code,
      country,
      city,
      neighborhood: neighborhoodValue,
      prep_time_minutes,
      active: true,
    })

    if (insertErr) {
      const { error: fallbackErr } = await supabase.from("stores").insert({
        owner_id: user.id,
        name,
        slug: uniqueSlug,
        logo_url: logoValue,
        description: descriptionValue,
        country,
        active: true,
      })
      if (fallbackErr) {
        redirect(
          `/profile/seller?error=${encodeURIComponent(fallbackErr.message)}`,
        )
      }
    }
  } else {
    const { error: updateErr } = await supabase
      .from("stores")
      .update({
        name,
        slug: uniqueSlug,
        logo_url: logoValue,
        banner_url: bannerValue,
        description: descriptionValue,
        business_rubro: resolvedRubro.rubro,
        internal_tax_code,
        business_category: resolvedRubro.rubro,
        ciiu_code: internal_tax_code,
        country,
        city,
        neighborhood: neighborhoodValue,
        prep_time_minutes,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existingStore.id)
      .eq("owner_id", user.id)

    if (updateErr) {
      const { error: fallbackErr } = await supabase
        .from("stores")
        .update({
          name,
          slug: uniqueSlug,
          logo_url: logoValue,
          description: descriptionValue,
          country,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingStore.id)
        .eq("owner_id", user.id)
      if (fallbackErr) {
        redirect(
          `/profile/seller?error=${encodeURIComponent(fallbackErr.message)}`,
        )
      }
    }
  }

  // DIVIPOLA codes: separate write that can never fail the save.
  await writeStoreLocationCodes(supabase, user.id, storeLocation)

  revalidatePath("/dashboard")
  revalidatePath("/profile/seller")
  revalidatePath("/")
  redirect("/profile/seller?saved=1")
}

export async function submitShopkeeperOnboarding(formData: FormData) {
  "use server"

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    redirect("/auth/login?next=/profile/seller")
  }

  const {
    rawName: storeName,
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

  const address = String(formData.get("address") ?? "").trim()
  const phone = String(formData.get("phone") ?? "").trim()
  const payoutAddress = String(formData.get("payoutAddress") ?? "").trim()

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

  const profileFieldsParsed = StoreProfileFormSchema.safeParse({
    name: storeName,
    logo_url: rawLogoUrl,
    banner_url: rawBannerUrl,
    description: rawDescription,
    internal_tax_code: resolvedRubro.code,
    country: rawCountry,
    city: storeLocation.city,
    neighborhood: rawNeighborhood,
    prep_time_minutes: prepTimeMinutes,
  })

  if (!profileFieldsParsed.success) {
    const issue =
      profileFieldsParsed.error.issues[0]?.message ??
      "Datos de perfil comercial inválidos"
    redirect(`/profile/seller?error=${encodeURIComponent(issue)}`)
  }

  const {
    internal_tax_code,
    country,
    logo_url,
    banner_url,
    description,
    city,
    neighborhood,
    prep_time_minutes,
  } = profileFieldsParsed.data
  const category = String(
    formData.get("category") ?? resolvedRubro.legacyCategory,
  ).trim()

  // 1. Validate Store Details
  const storeParsed = ShopkeeperStoreSchema.safeParse({
    storeName,
    category,
    address,
    phone,
    payoutAddress,
  })

  if (!storeParsed.success) {
    const issue =
      storeParsed.error.issues[0]?.message ?? "Datos del comercio inválidos"
    redirect(`/profile/seller?error=${encodeURIComponent(issue)}`)
  }

  // 2. Extract and Validate Catalog Items (up to 3 items)
  const items: Array<{
    title: string
    priceCents: number
    currency: "COP"
    priceUSDM: string
    stock: number
  }> = []

  for (let i = 1; i <= 3; i++) {
    const title = String(formData.get(`item_${i}_title`) ?? "").trim()
    const priceCopRaw = parseFloat(
      String(formData.get(`item_${i}_price_cop`) ?? "0"),
    )
    const priceUSDM = String(
      formData.get(`item_${i}_price_USDM`) ?? "0.00",
    ).trim()
    const stock = parseInt(String(formData.get(`item_${i}_stock`) ?? "10"), 10)

    if (title && priceCopRaw > 0) {
      const itemParsed = CatalogItemSchema.safeParse({
        title,
        priceCents: Math.round(priceCopRaw * 100),
        currency: "COP",
        priceUSDM,
        stock: Math.max(0, stock),
      })

      if (!itemParsed.success) {
        const issue =
          itemParsed.error.issues[0]?.message ?? "Error en producto"
        redirect(
          `/profile/seller?error=${encodeURIComponent(`Producto ${title}: ${issue}`)}`,
        )
      }

      items.push({
        title,
        priceCents: Math.round(priceCopRaw * 100),
        currency: "COP",
        priceUSDM,
        stock: Math.max(0, stock),
      })
    }
  }

  if (items.length === 0) {
    redirect(
      `/profile/seller?error=${encodeURIComponent("Debes registrar al menos 1 producto en el catálogo inicial.")}`,
    )
  }

  // 3. Enforce strict role lock: only shopkeeper role may register a store
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single()

  if (profile?.role !== "shopkeeper") {
    redirect("/profile")
  }

  await supabase
    .from("profiles")
    .update({ primary_address: payoutAddress })
    .eq("id", user.id)

  // 4. Create or update store with unique slug (strictly scoped to owner_id = user.id)
  const uniqueSlug = buildStoreSlug(storeName, user.id)
  const logoValue = logo_url.length > 0 ? logo_url : null
  const bannerValue = banner_url.length > 0 ? banner_url : null
  const neighborhoodValue = neighborhood.length > 0 ? neighborhood : null
  const descriptionText =
    description.length > 0
      ? description
      : `${resolvedRubro.rubro} en ${neighborhoodValue ? `${neighborhoodValue}, ` : ""}${city}`

  const { data: existingStore } = await supabase
    .from("stores")
    .select("id")
    .eq("owner_id", user.id)
    .maybeSingle()

  let storeId = existingStore?.id

  if (!storeId) {
    const { data: newStore, error: storeErr } = await supabase
      .from("stores")
      .insert({
        owner_id: user.id,
        name: storeName,
        slug: uniqueSlug,
        logo_url: logoValue,
        banner_url: bannerValue,
        business_rubro: resolvedRubro.rubro,
        internal_tax_code,
        business_category: resolvedRubro.rubro,
        ciiu_code: internal_tax_code,
        country,
        city,
        neighborhood: neighborhoodValue,
        prep_time_minutes,
        description: descriptionText,
        active: true,
      })
      .select("id")
      .single()

    if (storeErr || !newStore) {
      const { data: fallbackStore, error: fallbackErr } = await supabase
        .from("stores")
        .insert({
          owner_id: user.id,
          name: storeName,
          slug: uniqueSlug,
          logo_url: logoValue,
          country,
          description: descriptionText,
          active: true,
        })
        .select("id")
        .single()

      if (fallbackErr || !fallbackStore) {
        redirect(
          `/profile/seller?error=${encodeURIComponent(fallbackErr?.message ?? storeErr?.message ?? "Error al registrar el comercio")}`,
        )
      }
      storeId = fallbackStore.id
    } else {
      storeId = newStore.id
    }
  } else {
    const { error: updateErr } = await supabase
      .from("stores")
      .update({
        name: storeName,
        slug: uniqueSlug,
        logo_url: logoValue,
        banner_url: bannerValue,
        business_rubro: resolvedRubro.rubro,
        internal_tax_code,
        business_category: resolvedRubro.rubro,
        ciiu_code: internal_tax_code,
        country,
        city,
        neighborhood: neighborhoodValue,
        prep_time_minutes,
        description: descriptionText,
        active: true,
      })
      .eq("id", storeId)
      .eq("owner_id", user.id)

    if (updateErr) {
      await supabase
        .from("stores")
        .update({
          name: storeName,
          slug: uniqueSlug,
          logo_url: logoValue,
          country,
          description: descriptionText,
          active: true,
        })
        .eq("id", storeId)
        .eq("owner_id", user.id)
    }
  }

  // 4b. DIVIPOLA codes: separate write that can never fail onboarding.
  await writeStoreLocationCodes(supabase, user.id, storeLocation)

  // 5. Batch insert initial catalog
  const productRows = items.map((it) => ({
    shopkeeper_id: user.id,
    store_id: storeId,
    title: it.title,
    description: `Producto registrado en ${storeName}`,
    price_cents: it.priceCents,
    currency: "COP",
    price_USDM: parseFloat(it.priceUSDM),
    settle_token: "USDM",
    stock: it.stock,
    category,
    active: true,
    source: "native",
  }))

  const { error: prodErr } = await supabase.from("products").insert(productRows)
  if (prodErr) {
    redirect(`/profile/seller?error=${encodeURIComponent(prodErr.message)}`)
  }

  revalidatePath("/dashboard")
  revalidatePath("/profile/seller")
  revalidatePath("/")
  redirect("/dashboard?onboarded=1")
}

export default async function SellerProfilePage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string; saved?: string }>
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

  const productCount = (myProducts ?? []).length

  const storedTaxOrRubro =
    store?.internal_tax_code ??
    store?.ciiu_code ??
    store?.business_rubro ??
    store?.business_category ??
    "4711"
  const currentRubroOption = resolveRubroSelection(storedTaxOrRubro)
  const defaultRubroCode: InternalTaxCode = currentRubroOption.code

  const defaultCountry =
    store?.country && ["CO", "MX", "PE"].includes(store.country.toUpperCase())
      ? store.country.toUpperCase()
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
    currentRubroOption.rubro

  // If user already has an active store with products, show live store overview + profile editor
  if (store && productCount > 0) {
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
                  <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                    Comercio Verificado · Celo 42220
                  </span>
                  {displayRubroBadge && (
                    <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-accent">
                      {displayRubroBadge}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
                    <MapPin className="h-2.5 w-2.5 text-accent" />
                    {displayCity ? `${displayCity} · ${defaultCountry}` : defaultCountry}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-card px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-foreground">
                    <Clock className="h-2.5 w-2.5 text-accent" />
                    {formatPrepTimeBadge(store.prep_time_minutes)}
                  </span>
                </div>
                <h1 className="font-serif text-3xl font-medium tracking-tight text-foreground">
                  {store.name}
                </h1>
                <p className="font-mono text-xs text-accent">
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
                  {RUBRO_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.rubro}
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
                  {PREP_TIME_OPTIONS.map((opt) => (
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
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Estado del Comercio
              </span>
              <span className="inline-flex items-center gap-1 font-mono text-base font-bold text-emerald-400">
                <CheckCircle2 className="h-4 w-4" /> Activo & Liquidando
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                1% tarifa de protocolo (LanarkEscrow)
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-4">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Catálogo Publicado
              </span>
              <span className="font-mono text-2xl font-bold text-foreground">
                {productCount}
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                Productos activos en catálogo
              </span>
            </div>

            <div className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/40 p-4">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Billetera de Pago USDm
              </span>
              <span className="truncate font-mono text-xs font-bold text-foreground">
                {profile.primary_address ?? "No configurada"}
              </span>
              <span className="font-mono text-[10px] text-muted-foreground">
                Celo Mainnet 42220
              </span>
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

  const defaultPayout = profile.primary_address ?? ""

  // 3-Step Merchant Onboarding Form
  return (
    <div className="min-h-svh bg-background">
      <SiteHeader />
      <main className="mx-auto max-w-4xl px-4 py-12">
        {/* Onboarding Hero Banner */}
        <div className="mb-10 flex flex-col items-center justify-between gap-6 rounded-3xl border border-border/80 bg-gradient-to-b from-card via-[#0F0F13] to-[#0A0A0C] p-8 text-center sm:flex-row sm:text-left">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-accent sm:justify-start">
              <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
              Merchant Onboarding · Celo 42220
            </div>
            <h1 className="font-serif text-3xl font-medium tracking-tight text-foreground sm:text-4xl">
              Registro de Comercio & Catálogo
            </h1>
            <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
              Registra la identidad real de tu comercio, tu rubro comercial, ubicación y tiempos de entrega con liquidación garantizada en dólares digitales USDm.
            </p>
          </div>
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border border-border/80 bg-card p-3 text-[#F5F5F5]">
            <LanarkLogo size={40} className="text-[#F5F5F5]" />
          </div>
        </div>

        {errorMessage && (
          <div className="mb-6 rounded-xl border border-destructive/60 bg-destructive/10 p-4 font-mono text-xs text-destructive">
            ⚠️ {errorMessage}
          </div>
        )}

        {savedSuccess && (
          <div className="mb-6 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 font-mono text-xs text-emerald-400">
            ✓ Perfil comercial guardado correctamente.
          </div>
        )}

        <form action={submitShopkeeperOnboarding} className="flex flex-col gap-8">
          {/* STEP 1: Store Brand, Human Rubro & Location */}
          <section className="rounded-2xl border border-border/80 bg-card/60 p-6 backdrop-blur-md">
            <div className="flex items-center gap-3 border-b border-border/60 pb-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/10 font-mono text-xs font-bold text-accent">
                1
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Identidad del Comercio, Rubro Comercial & Ubicación
                </h2>
                <p className="text-xs text-muted-foreground">
                  Nombre visible para compradores locales, actividad de tu negocio, ciudad, barrio y tiempos de entrega
                </p>
              </div>
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Nombre del Comercio *
                </label>
                <input
                  type="text"
                  name="storeName"
                  required
                  minLength={3}
                  maxLength={60}
                  defaultValue={store?.name ?? "Panadería Don Pedro Chapinero"}
                  placeholder="Ej: Panadería Don Pedro, Café San Alberto"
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
                  {RUBRO_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.rubro}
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
                  {PREP_TIME_OPTIONS.map((opt) => (
                    <option key={opt.minutes} value={String(opt.minutes)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <StoreLogoField
                kind="logo"
                fieldName="logo_url"
                storeName={store?.name ?? "Tu Comercio"}
                initialValue={store?.logo_url ?? ""}
                label="Logo real del comercio (opcional, PNG/JPG/WebP)"
              />

              <StoreLogoField
                kind="banner"
                fieldName="banner_url"
                storeName={store?.name ?? "Tu Comercio"}
                initialValue={store?.banner_url ?? ""}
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
                  defaultValue={store?.description ?? ""}
                  placeholder="Ej: Hardware, accesorios y soporte técnico con despacho el mismo día."
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Dirección Física de Despacho *
                </label>
                <input
                  type="text"
                  name="address"
                  required
                  minLength={5}
                  maxLength={150}
                  placeholder="Dirección para mensajería y entrega local"
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <label className="font-mono text-xs text-foreground">
                  Teléfono Móvil (+57 Colombia) *
                </label>
                <input
                  type="tel"
                  name="phone"
                  required
                  placeholder="+573108889900 o 3108889900"
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
            </div>
          </section>

          {/* STEP 2: Store Catalog & Dual COP / USDm Pricing */}
          <section className="rounded-2xl border border-border/80 bg-card/60 p-6 backdrop-blur-md">
            <div className="flex items-center gap-3 border-b border-border/60 pb-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/10 font-mono text-xs font-bold text-accent">
                2
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Catálogo Inicial & Precios en COP y USDm
                </h2>
                <p className="text-xs text-muted-foreground">
                  Tú defines el precio publicado de cada producto.
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-4">
              {/* Product 1 */}
              <div className="rounded-xl border border-border/60 bg-muted/20 p-4">
                <div className="grid gap-4 sm:grid-cols-4">
                  <div className="flex flex-col gap-1 sm:col-span-2">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Producto 1: Título
                    </label>
                    <input
                      type="text"
                      name="item_1_title"
                      required
                      defaultValue="Café de Origen Huila 500g"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Precio COP ($)
                    </label>
                    <input
                      type="number"
                      name="item_1_price_cop"
                      required
                      defaultValue={18000}
                      step={500}
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Equivalente USDm (Celo)
                    </label>
                    <input
                      type="text"
                      name="item_1_price_USDM"
                      required
                      defaultValue="4.50"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-accent"
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                  <span>Stock inicial: 25 unidades</span>
                  <input type="hidden" name="item_1_stock" value="25" />
                </div>
              </div>

              {/* Product 2 */}
              <div className="rounded-xl border border-border/60 bg-muted/20 p-4">
                <div className="grid gap-4 sm:grid-cols-4">
                  <div className="flex flex-col gap-1 sm:col-span-2">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Producto 2: Título
                    </label>
                    <input
                      type="text"
                      name="item_2_title"
                      required
                      defaultValue="Arepas de Choclo Tradicionales x5"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Precio COP ($)
                    </label>
                    <input
                      type="number"
                      name="item_2_price_cop"
                      required
                      defaultValue={12000}
                      step={500}
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Equivalente USDm (Celo)
                    </label>
                    <input
                      type="text"
                      name="item_2_price_USDM"
                      required
                      defaultValue="3.00"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-accent"
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                  <span>Stock inicial: 40 unidades</span>
                  <input type="hidden" name="item_2_stock" value="40" />
                </div>
              </div>

              {/* Product 3 */}
              <div className="rounded-xl border border-border/60 bg-muted/20 p-4">
                <div className="grid gap-4 sm:grid-cols-4">
                  <div className="flex flex-col gap-1 sm:col-span-2">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Producto 3: Título
                    </label>
                    <input
                      type="text"
                      name="item_3_title"
                      required
                      defaultValue="Panela Pulverizada Orgánica 1kg"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Precio COP ($)
                    </label>
                    <input
                      type="number"
                      name="item_3_price_cop"
                      required
                      defaultValue={8000}
                      step={500}
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-foreground"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-mono text-[11px] text-muted-foreground">
                      Equivalente USDm (Celo)
                    </label>
                    <input
                      type="text"
                      name="item_3_price_USDM"
                      required
                      defaultValue="2.00"
                      className="rounded-md border border-border/80 bg-background px-3 py-1.5 font-mono text-xs text-accent"
                    />
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                  <span>Stock inicial: 30 unidades</span>
                  <input type="hidden" name="item_3_stock" value="30" />
                </div>
              </div>
            </div>
          </section>

          {/* STEP 3: Celo Payout Address */}
          <section className="rounded-2xl border border-border/80 bg-card/60 p-6 backdrop-blur-md">
            <div className="flex items-center gap-3 border-b border-border/60 pb-4">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/10 font-mono text-xs font-bold text-accent">
                3
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Billetera de Pago Celo USDm
                </h2>
                <p className="text-xs text-muted-foreground">
                  Dirección EVM en Celo Mainnet donde recibirás las liquidaciones de tus ventas
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="font-mono text-xs text-foreground">
                  Dirección EVM Celo (0x... 40 caracteres) *
                </label>
                <input
                  type="text"
                  name="payoutAddress"
                  required
                  defaultValue={defaultPayout}
                  placeholder="0x..."
                  className="rounded-lg border border-border/80 bg-background px-3 py-2 font-mono text-xs text-accent focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-accent/30 bg-accent/5 p-3 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 shrink-0 text-accent mt-0.5" />
                <p>
                  <strong className="text-foreground">Liquidación On-Chain Sin Custodia:</strong> Cada compra se deposita en el contrato inteligente LanarkEscrow y se libera automáticamente a tu billetera al completarse la entrega. Cero retenciones bancarias.
                </p>
              </div>
            </div>
          </section>

          <Button type="submit" size="lg" className="h-12 w-full gap-2 text-sm font-semibold">
            <Zap className="h-4 w-4" />
            Activar Comercio & Publicar Catálogo →
          </Button>
        </form>
      </main>
    </div>
  )
}
