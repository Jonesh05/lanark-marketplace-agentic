import { NextResponse, type NextRequest } from "next/server"
import { createServerClient } from "@supabase/ssr"
import {
  buildSecurityHeaders,
  detectDowngradedHttp,
  extractClientIp,
} from "@/lib/security/http-hardening.mjs"

// First-layer rate limiting for sensitive endpoints (SEC-04). In-memory and
// per-instance: it caps abuse cheaply at the edge but is not a distributed
// quota. For multi-instance hardening, back this with a shared store
// (e.g. Upstash Redis) keyed the same way.
const WINDOW_MS = 60_000
const LIMITS: Record<string, number> = {
  "/api/auth": 12,
  "/api/pef": 30,
  "/api/payments": 20,
  "/api/catalog-import": 20,
  "/api/store/upload": 15,
}
const hits = new Map<string, { count: number; reset: number }>()
const IS_PROD = process.env.NODE_ENV === "production"
const SECURITY_HEADERS = buildSecurityHeaders({ isProduction: IS_PROD })

function applySecurityHeaders(res: NextResponse): NextResponse {
  for (const { key, value } of SECURITY_HEADERS) {
    res.headers.set(key, value)
  }
  return res
}

function skipsSessionRefresh(pathname: string): boolean {
  return pathname.startsWith("/api/")
}

function rateLimitBucket(pathname: string): string | null {
  if (pathname.startsWith("/api/auth")) return "/api/auth"
  if (pathname.startsWith("/api/pef")) return "/api/pef"
  if (pathname.startsWith("/api/payments")) return "/api/payments"
  if (pathname.startsWith("/api/catalog-import")) return "/api/catalog-import"
  if (pathname.startsWith("/api/store/upload")) return "/api/store/upload"
  return null
}

function rateLimited(request: NextRequest): NextResponse | null {
  const bucket = rateLimitBucket(request.nextUrl.pathname)
  if (!bucket) return null

  const ip = extractClientIp(request.headers)
  const key = `${bucket}:${ip}`
  const limit = LIMITS[bucket]
  const now = Date.now()

  const rec = hits.get(key)
  if (!rec || rec.reset < now) {
    hits.set(key, { count: 1, reset: now + WINDOW_MS })
    return null
  }

  rec.count += 1
  if (rec.count > limit) {
    return applySecurityHeaders(
      NextResponse.json(
        { ok: false, error: "Too many requests" },
        {
          status: 429,
          headers: { "Retry-After": String(Math.ceil((rec.reset - now) / 1000)) },
        },
      ),
    )
  }
  return null
}

// Next.js 16 looks for a single named `proxy` export (it replaces the legacy
// `middleware` convention). Keep this file dead-simple at the top level so
// Turbopack's static analysis can detect the export across HMR cycles.
export async function proxy(request: NextRequest) {
  // Cloudflare anti-SSL-stripping: redirect downgraded HTTP requests to canonical HTTPS.
  if (IS_PROD && detectDowngradedHttp(request.headers, request.nextUrl.protocol, request.nextUrl.hostname)) {
    const httpsUrl = request.nextUrl.clone()
    httpsUrl.protocol = "https:"
    httpsUrl.port = ""
    return applySecurityHeaders(NextResponse.redirect(httpsUrl, 308))
  }

  // SEC-04: throttle sensitive endpoints before any heavier work.
  const limited = rateLimited(request)
  if (limited) return limited

  // API route handlers call supabase.auth.getUser() themselves; refreshing the
  // session here too doubled the auth roundtrip (and compute) on every API call.
  if (skipsSessionRefresh(request.nextUrl.pathname)) {
    return applySecurityHeaders(NextResponse.next({ request }))
  }

  let response = NextResponse.next({ request })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anon) return response

  const supabase = createServerClient(url, anon, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // Timeout after 2.5s and catch errors: if Supabase is down, paused, or
  // DNS lookup fails (NXDOMAIN), don't block the request for 30s.
  try {
    await Promise.race([
      supabase.auth.getUser(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Supabase auth timeout")), 2500),
      ),
    ])
  } catch {
    // Degrade gracefully as unauthenticated guest when auth service is unreachable.
  }
  return applySecurityHeaders(response)
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
}
