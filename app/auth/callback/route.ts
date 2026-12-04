import { NextResponse, type NextRequest } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { resolveCanonicalOrigin, sanitizeRedirectPath } from "@/lib/security/http-hardening.mjs"

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl
  const code = searchParams.get("code")
  const safeNext = sanitizeRedirectPath(searchParams.get("next"), "/dashboard")
  const canonicalOrigin = resolveCanonicalOrigin(request.url)

  if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      return NextResponse.redirect(new URL(safeNext, canonicalOrigin))
    }
  }
  return NextResponse.redirect(new URL("/auth/error", canonicalOrigin))
}
