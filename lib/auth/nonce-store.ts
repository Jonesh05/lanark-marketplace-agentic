import "server-only"

import { createAdminClient } from "@/lib/supabase/admin"

/**
 * Single-use nonce store for wallet sign-in (SEC-02), backed by
 * `public.auth_nonces` (supabase/migrations/20261212000000_create_auth_nonces.sql).
 *
 * Nonces are server-issued, address-bound, TTL-limited (5 min), and burned on
 * first use — preventing replay of a captured signed message.
 *
 * Why the DB and not process memory: on Vercel serverless, GET /api/auth/nonce
 * and POST /api/auth/wallet can be served by different instances. In production
 * (`NODE_ENV === "production"`), we NEVER fall back to process memory and fail
 * deterministically if `public.auth_nonces` is unavailable. The process-memory
 * fallback is strictly gated to non-production local dev/test environments.
 */

export const NONCE_TTL_MS = 5 * 60_000

const NONCE_RE = /^[0-9a-f]{48}$/

export type ConsumeResult =
  | { ok: true }
  | { ok: false; reason: string; unavailable?: boolean }

function allowMemoryFallback(): boolean {
  return process.env.NODE_ENV !== "production"
}

function randomNonce(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

interface MemoryNonceEntry {
  address: string
  expires: number
}

// Keep the dev/offline fallback map on globalThis so separate Next.js route
// bundles (/api/auth/nonce vs /api/auth/wallet) and HMR reloads share nonces.
const GLOBAL_NONCE_STORE_KEY = "__lanarkAuthNonceMemoryStore"
const globalNonceScope = globalThis as typeof globalThis & {
  [GLOBAL_NONCE_STORE_KEY]?: Map<string, MemoryNonceEntry>
}
const memoryStore: Map<string, MemoryNonceEntry> =
  globalNonceScope[GLOBAL_NONCE_STORE_KEY] ??
  (globalNonceScope[GLOBAL_NONCE_STORE_KEY] = new Map<string, MemoryNonceEntry>())

/**
 * Issues a fresh nonce bound to the given checksummed address.
 * Persists to public.auth_nonces in Supabase. In production, fails
 * deterministically if the DB store is unavailable; in non-production dev/test,
 * falls back to globalThis process memory.
 */
export async function issueNonce(address: string): Promise<string> {
  const nonce = randomNonce()
  const now = Date.now()
  const normalizedAddress = address.toLowerCase()

  try {
    const admin = createAdminClient()
    const { error } = await admin.from("auth_nonces").insert({
      nonce,
      address: normalizedAddress,
      expires_at: new Date(now + NONCE_TTL_MS).toISOString(),
    })
    if (!error) {
      // Opportunistic housekeeping: drop rows expired > 1 hour ago
      void admin
        .from("auth_nonces")
        .delete()
        .lt("expires_at", new Date(now - 60 * 60_000).toISOString())
        .then(({ error: purgeErr }) => {
          if (purgeErr) console.warn("[nonce] purge skipped:", purgeErr.message)
        })
      return nonce
    }
    if (!allowMemoryFallback()) {
      console.error("[nonce] DB insert failed in production:", error.message)
      throw new Error(`Auth nonce store unavailable: ${error.message}`)
    }
    console.warn("[nonce] DB insert failed, using dev memory fallback:", error.message)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!allowMemoryFallback()) {
      console.error("[nonce] DB store unavailable in production:", msg)
      throw err instanceof Error ? err : new Error(`Auth nonce store unavailable: ${msg}`)
    }
    console.warn("[nonce] DB store unavailable, using dev memory fallback:", msg)
  }

  // Strictly non-production fallback for local dev/test without Supabase admin
  memoryStore.set(nonce, { address: normalizedAddress, expires: now + NONCE_TTL_MS })
  return nonce
}

/**
 * Verifies and atomically burns the nonce via conditional UPDATE in
 * public.auth_nonces. In production, never falls back to process memory and
 * returns a deterministic error if the DB store is unavailable.
 */
export async function consumeNonce(
  nonce: string,
  address: string,
): Promise<ConsumeResult> {
  if (!NONCE_RE.test(nonce)) {
    return { ok: false, reason: "Invalid or expired nonce" }
  }

  const normalizedAddress = address.toLowerCase()
  const now = Date.now()
  const useMemoryFallback = allowMemoryFallback()

  // 1. Try DB first
  try {
    const admin = createAdminClient()
    const { data, error } = await admin
      .from("auth_nonces")
      .update({ used_at: new Date().toISOString() })
      .eq("nonce", nonce)
      .eq("address", normalizedAddress)
      .is("used_at", null)
      .gt("expires_at", new Date().toISOString())
      .select("nonce")

    if (!error) {
      if (data && data.length === 1) {
        return { ok: true }
      }
      if (!useMemoryFallback) {
        return { ok: false, reason: "Invalid or expired nonce" }
      }
    } else {
      console.error("[nonce] DB consume error:", error.message)
      if (!useMemoryFallback) {
        return {
          ok: false,
          reason: "Auth nonce store unavailable",
          unavailable: true,
        }
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error("[nonce] DB consume exception:", msg)
    if (!useMemoryFallback) {
      return {
        ok: false,
        reason: "Auth nonce store unavailable",
        unavailable: true,
      }
    }
  }

  // 2. Non-production local dev/test memory store fallback
  if (useMemoryFallback) {
    const memEntry = memoryStore.get(nonce)
    if (memEntry) {
      memoryStore.delete(nonce) // single use
      if (memEntry.expires < now) {
        return { ok: false, reason: "Nonce expired" }
      }
      if (memEntry.address !== normalizedAddress) {
        return { ok: false, reason: "Nonce does not match address" }
      }
      return { ok: true }
    }
  }

  return { ok: false, reason: "Invalid or expired nonce" }
}
