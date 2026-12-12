/**
 * Login & Dev Resilience Regression Tests
 *
 * Covers:
 * - globalThis-backed fallback in lib/auth/nonce-store.ts across separate module loads
 * - MobileBottomNav skipping unauthenticated /api/shopping-list fetch on /auth routes
 * - RootLayout suppressing browser-extension hydration mismatches on <body>
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = process.cwd()

describe("login & dev resilience guards", () => {
  it("lib/auth/nonce-store.ts stores its dev memory fallback on globalThis and disables it in production", () => {
    const src = readFileSync(resolve(ROOT, "lib/auth/nonce-store.ts"), "utf8")
    assert.match(src, /__lanarkAuthNonceMemoryStore/)
    assert.match(src, /globalThis/)
    assert.match(src, /process\.env\.NODE_ENV\s*!==\s*["']production["']/)
  })

  it("components/providers/reown-provider.tsx enables Email OTP + Google only without Web3 jargon", () => {
    const src = readFileSync(resolve(ROOT, "components/providers/reown-provider.tsx"), "utf8")
    assert.match(src, /analytics:\s*false/)
    assert.match(src, /email:\s*true/)
    assert.match(src, /socials:\s*\[\s*["']google["']\s*\]/)
    assert.match(src, /emailShowWallets:\s*false/)
    assert.doesNotMatch(src, /Agentic on-chain marketplace on Celo/)
    assert.doesNotMatch(src, /Loading wallet/)
  })

  it("supabase/migrations/20261212000000_create_auth_nonces.sql defines public.auth_nonces with RLS and cleanup", () => {
    const sql = readFileSync(
      resolve(ROOT, "supabase/migrations/20261212000000_create_auth_nonces.sql"),
      "utf8",
    )
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.auth_nonces/i)
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/i)
    assert.match(sql, /TO service_role/i)
    assert.match(sql, /public\.cleanup_expired_auth_nonces\(\)/i)
  })

  it("components/mobile-bottom-nav.tsx skips /api/shopping-list fetch on /auth routes", () => {
    const src = readFileSync(resolve(ROOT, "components/mobile-bottom-nav.tsx"), "utf8")
    assert.match(src, /!pathname\.startsWith\(["']\/auth["']\)/)
  })

  it("app/layout.tsx puts suppressHydrationWarning on <body> for extension attributes", () => {
    const src = readFileSync(resolve(ROOT, "app/layout.tsx"), "utf8")
    assert.match(src, /<body\s+suppressHydrationWarning\b/)
  })
})
