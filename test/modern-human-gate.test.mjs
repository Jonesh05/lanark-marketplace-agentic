import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import createJiti from "jiti"

const jiti = createJiti(fileURLToPath(import.meta.url), {
  alias: { "@": process.cwd() },
})

const {
  ColombianHumanVerificationAdapter,
  issuePowChallenge,
  verifyPowChallenge,
  signHumanGateCookie,
  isHumanGateCookieValid,
} = jiti("../infrastructure/adapters/human-verification/index.ts")

function solvePowForTest(challenge) {
  const prefix = `${challenge.salt}:${challenge.nonce}:`
  const target = "0".repeat(challenge.difficulty)
  for (let solution = 0; solution <= 2_000_000; solution++) {
    const hash = createHash("sha256")
      .update(`${prefix}${solution}`)
      .digest("hex")
    if (hash.startsWith(target)) {
      return solution
    }
  }
  throw new Error("Could not find PoW solution within limit")
}

describe("Modern SHA-256 Proof-of-Work Anti-Bot Shield", () => {
  it("issues a signed PoW challenge, verifies a real SHA-256 solution, and blocks replay", () => {
    const adapter = new ColombianHumanVerificationAdapter("pow-unit-test-secret")
    const challenge = adapter.issuePowChallenge(3)

    assert.equal(challenge.difficulty, 3)
    assert.equal(challenge.nonce.length, 24)
    assert.equal(challenge.salt.length, 24)
    assert.equal(challenge.signature.length, 64)
    assert.ok(challenge.expiresAt > challenge.issuedAt)
    assert.equal(challenge.expiresAt - challenge.issuedAt, 5 * 60 * 1000)

    const solution = solvePowForTest(challenge)

    const valid = adapter.verifyPowChallenge({ ...challenge, solution })
    assert.equal(valid, true)

    // Replay of the exact same nonce must fail
    const replay = adapter.verifyPowChallenge({ ...challenge, solution })
    assert.equal(replay, false)
  })

  it("supports standalone exported issuePowChallenge and verifyPowChallenge helpers", () => {
    const secret = "standalone-pow-secret"
    const challenge = issuePowChallenge(2, secret)
    const solution = solvePowForTest(challenge)

    assert.equal(verifyPowChallenge({ ...challenge, solution }, secret), true)
    assert.equal(verifyPowChallenge({ ...challenge, solution }, secret), false)
  })

  it("rejects wrong solution, tampered signature, expired expiresAt, and tampered difficulty", () => {
    const adapter = new ColombianHumanVerificationAdapter("pow-tamper-test-secret")
    const challenge = adapter.issuePowChallenge(3)
    const validSolution = solvePowForTest(challenge)

    // Find a guaranteed-wrong solution
    let wrongSolution = validSolution + 1
    while (
      createHash("sha256")
        .update(`${challenge.salt}:${challenge.nonce}:${wrongSolution}`)
        .digest("hex")
        .startsWith("0".repeat(challenge.difficulty))
    ) {
      wrongSolution++
    }

    assert.equal(
      adapter.verifyPowChallenge({ ...challenge, solution: wrongSolution }),
      false,
    )

    // Negative / non-integer / out-of-range solution
    assert.equal(
      adapter.verifyPowChallenge({ ...challenge, solution: -1 }),
      false,
    )
    assert.equal(
      adapter.verifyPowChallenge({ ...challenge, solution: 2_000_001 }),
      false,
    )
    assert.equal(
      adapter.verifyPowChallenge({ ...challenge, solution: validSolution + 0.5 }),
      false,
    )

    // Tampered signature (same length, 1 char changed)
    const flippedLastChar = challenge.signature.endsWith("0") ? "1" : "0"
    const tamperedSig = `${challenge.signature.slice(0, -1)}${flippedLastChar}`
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        signature: tamperedSig,
        solution: validSolution,
      }),
      false,
    )

    // Tampered signature (different length)
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        signature: `${challenge.signature}ff`,
        solution: validSolution,
      }),
      false,
    )

    // Expired expiresAt
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        expiresAt: Date.now() - 1_000,
        solution: validSolution,
      }),
      false,
    )

    // Tampered difficulty (signature no longer matches)
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        difficulty: 2,
        solution: validSolution,
      }),
      false,
    )

    // Out-of-bounds difficulty
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        difficulty: 1,
        solution: validSolution,
      }),
      false,
    )
    assert.equal(
      adapter.verifyPowChallenge({
        ...challenge,
        difficulty: 6,
        solution: validSolution,
      }),
      false,
    )

    // Because all failed attempts did not consume the nonce, the genuine solution still passes once
    assert.equal(
      adapter.verifyPowChallenge({ ...challenge, solution: validSolution }),
      true,
    )
  })
})

describe("HumanGate signed cookie constant-time verification", () => {
  it("accepts valid signed cookies and rejects same-length and different-length tampering", () => {
    const prevKey = process.env.HUMAN_CHALLENGE_SECRET
    process.env.HUMAN_CHALLENGE_SECRET = "cookie-constant-time-secret"

    try {
      const validCookie = signHumanGateCookie("pow-nonce-123", Date.now() + 60_000)
      assert.equal(isHumanGateCookieValid(validCookie), true)

      // Same-length 1-character tamper in signature
      const flipped = validCookie.endsWith("a") ? "b" : "a"
      const sameLengthTampered = `${validCookie.slice(0, -1)}${flipped}`
      assert.equal(sameLengthTampered.length, validCookie.length)
      assert.equal(isHumanGateCookieValid(sameLengthTampered), false)

      // Different-length tamper (longer and shorter)
      assert.equal(isHumanGateCookieValid(`${validCookie}extra`), false)
      assert.equal(isHumanGateCookieValid(validCookie.slice(0, -4)), false)

      // Expired cookie
      const expiredCookie = signHumanGateCookie("pow-nonce-expired", Date.now() - 1_000)
      assert.equal(isHumanGateCookieValid(expiredCookie), false)

      // Malformed / missing cookies
      assert.equal(isHumanGateCookieValid(undefined), false)
      assert.equal(isHumanGateCookieValid(""), false)
      assert.equal(isHumanGateCookieValid("only:two"), false)
    } finally {
      if (prevKey === undefined) delete process.env.HUMAN_CHALLENGE_SECRET
      else process.env.HUMAN_CHALLENGE_SECRET = prevKey
    }
  })

  it("derives a stateless domain-separated secret in production when HUMAN_CHALLENGE_SECRET is unset", () => {
    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      HUMAN_CHALLENGE_SECRET: process.env.HUMAN_CHALLENGE_SECRET,
      VAULT_SERVER_SECRET: process.env.VAULT_SERVER_SECRET,
      LANARK_VAULT_ENCRYPTION_KEY: process.env.LANARK_VAULT_ENCRYPTION_KEY,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
      AUTH_SECRET: process.env.AUTH_SECRET,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    }

    try {
      process.env.NODE_ENV = "production"
      delete process.env.HUMAN_CHALLENGE_SECRET
      delete process.env.VAULT_SERVER_SECRET
      delete process.env.LANARK_VAULT_ENCRYPTION_KEY
      delete process.env.NEXTAUTH_SECRET
      delete process.env.AUTH_SECRET
      process.env.SUPABASE_SERVICE_ROLE_KEY = "prod-supabase-service-role-fallback-key"

      const adapter = new ColombianHumanVerificationAdapter()
      const challenge = adapter.issuePowChallenge(2)
      assert.ok(challenge.signature.length === 64)

      const solution = solvePowForTest(challenge)
      assert.equal(
        adapter.verifyPowChallenge({ ...challenge, solution }),
        true,
      )

      const cookie = signHumanGateCookie("prod-fallback-nonce", Date.now() + 60_000)
      assert.equal(isHumanGateCookieValid(cookie), true)
    } finally {
      for (const [key, val] of Object.entries(prevEnv)) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  })
})
