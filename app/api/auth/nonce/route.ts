import { NextResponse, type NextRequest } from "next/server"
import { isAddress, getAddress } from "viem"
import { issueNonce, NONCE_TTL_MS } from "@/lib/auth/nonce-store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Issues a single-use server-stored nonce for wallet sign-in.
 * The nonce is bound to the requesting address, lives 5 minutes, and is burned
 * by the matching POST to /api/auth/wallet — preventing replay (SEC-02).
 *
 * Stored in public.auth_nonces (service role only) so it survives across
 * serverless instances. An address is required: unbound nonces are refused.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const raw = req.nextUrl.searchParams.get("address")
  if (!raw || !isAddress(raw)) {
    return NextResponse.json(
      { ok: false, error: "A valid wallet address is required" },
      { status: 400 },
    )
  }

  try {
    const nonce = await issueNonce(getAddress(raw))
    return NextResponse.json(
      { ok: true, nonce, ttlSeconds: NONCE_TTL_MS / 1000 },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (err) {
    console.error("[nonce] issue error:", err)
    return NextResponse.json(
      { ok: false, error: "Sign-in temporarily unavailable" },
      { status: 503 },
    )
  }
}
