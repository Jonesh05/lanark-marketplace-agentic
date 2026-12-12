"use server"

import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getLocationAdapter } from "@/infrastructure/adapters/location"
import { MERCHANT_KYC_BUCKET } from "@/infrastructure/adapters/merchant-kyc"
import {
  completeSellerOnboardingUseCase,
  type CompleteSellerOnboardingActionResult,
  type OnboardingAdminSupabaseClient,
  type OnboardingSupabaseClient,
  type SellerOnboardingErrorCode,
} from "@/application/seller/complete-onboarding"

export type {
  CompleteSellerOnboardingActionResult,
  SellerOnboardingErrorCode,
}

type AdminSupabaseClient = ReturnType<typeof createAdminClient>

/** Service-role client is optional: without it the use case reports KYC honestly as under review. */
function tryAdminClient(): AdminSupabaseClient | null {
  try {
    return createAdminClient()
  } catch (error: unknown) {
    console.warn("[seller-onboarding] admin client unavailable", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    return null
  }
}

function createRutObjectVerifier(
  admin: AdminSupabaseClient,
): (storagePath: string) => Promise<boolean> {
  return async (storagePath: string): Promise<boolean> => {
    try {
      const normalized = storagePath.trim()
      const slashIndex = normalized.lastIndexOf("/")
      if (
        slashIndex <= 0 ||
        slashIndex >= normalized.length - 1 ||
        normalized.indexOf("/") !== slashIndex
      ) {
        return false
      }
      const folder = normalized.slice(0, slashIndex)
      const fileName = normalized.slice(slashIndex + 1)

      const { data, error } = await admin.storage
        .from(MERCHANT_KYC_BUCKET)
        .list(folder, { limit: 10, search: fileName })

      if (error || !Array.isArray(data)) {
        console.warn("[seller-onboarding] RUT storage lookup failed", {
          reason: error?.message ?? "invalid_storage_response",
        })
        return false
      }

      return data.some((item) => item.name === fileName)
    } catch (error: unknown) {
      console.warn("[seller-onboarding] RUT storage verification threw", {
        reason: error instanceof Error ? error.message : "unknown_error",
      })
      return false
    }
  }
}

async function resolveRequestIp(): Promise<string | null> {
  try {
    const headerStore = await headers()
    const forwardedFor = headerStore.get("x-forwarded-for")
    if (forwardedFor) {
      const firstHop = forwardedFor.split(",")[0]?.trim()
      if (firstHop) return firstHop
    }
    const realIp = headerStore.get("x-real-ip")?.trim()
    return realIp || null
  } catch (error: unknown) {
    console.warn("[seller-onboarding] request headers unavailable", {
      reason: error instanceof Error ? error.name : "unknown",
    })
    return null
  }
}

function revalidateSellerSurfaces(storeSlug?: string): void {
  revalidatePath("/")
  revalidatePath("/dashboard")
  revalidatePath("/profile/seller")
  if (storeSlug) revalidatePath(`/store/${storeSlug}`)
}

export async function completeSellerOnboardingAction(
  payload: unknown,
): Promise<CompleteSellerOnboardingActionResult> {
  const [supabase, requestIp] = await Promise.all([
    createClient(),
    resolveRequestIp(),
  ])
  const adminClient = tryAdminClient()
  const result = await completeSellerOnboardingUseCase(payload, {
    userSupabase: supabase as unknown as OnboardingSupabaseClient,
    adminSupabase: adminClient as unknown as OnboardingAdminSupabaseClient | null,
    verifyRutObjectExists: adminClient
      ? createRutObjectVerifier(adminClient)
      : undefined,
    locationPort: getLocationAdapter(),
    requestIp,
  })
  if (result.ok) revalidateSellerSurfaces(result.storeSlug)
  return result
}