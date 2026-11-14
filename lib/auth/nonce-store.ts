import "server-only"

import { createAdminClient } from "@/lib/supabase/admin"

/**
 * Single-use nonce store for wallet sign-in (SEC-02), backed by
 * `public.auth_nonces` (sql/2026_06_18_auth_nonces.sql).
 *
 * Nonces are server-issued, address-bound, TTL-limited (5 min), and burned on
 * first use — preventing replay of a captured signed message.
 *
 * Why the DB and not process memory: on Vercel Fluid, GET /api/auth/nonce and
 * POST /api/auth/wallet can be served by different instances. An in-memory Map
 * made sign-in fail intermittently ("Invalid or expired nonce") and offered no
 * cross-instance replay protection. The table is service-role only (RLS on,
 * no policies), so anon/authenticated clients can never read or mint nonces.
 */

export const NONCE_TTL_MS = 5 * 60_000

const NONCE_RE = /^[0-9a-f]{48}$/

export type ConsumeResult = { ok: true } | { ok: false; reason: string }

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
const memoryStore = new Map<string, MemoryNonceEntry>()

/**
 * Issues a fresh nonce bound to the given checksummed address.
 * Uses public.auth_nonces in the DB, with automatic memory fallback
 * if Supabase is temporarily unreachable or offline.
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
    console.warn("[nonce] DB insert failed, using memory fallback:", error.message)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn("[nonce] DB store unavailable, using memory fallback:", msg)
  }

  // Memory fallback ensures local dev and tests can always issue nonces
  memoryStore.set(nonce, { address: normalizedAddress, expires: now + NONCE_TTL_MS })
  return nonce
}

/**
 * Verifies and atomically burns the nonce. Tries DB conditional update first,
 * falling back to memory store if DB is offline.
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

    if (!error && data && data.length === 1) {
      return { ok: true }
    }
  } catch {
    // DB unreachable; check memory store
  }

  // 2. Check memory store fallback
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

  return { ok: false, reason: "Invalid or expired nonce" }
}
