# Progress

Last visited: 2026-10-17T00:30:30Z
Status: All 8 remediation fixes implemented, TypeScript check (0 errors), stress tests (29/29 pass, 0 findings), and unit/e2e test suite (141/141 pass) verified.

## Completed Tasks
- [x] Initialized DISPATCH.md and BRIEFING.md
- [x] Investigated Challenger 1 and Reviewer 2 findings and code locations
- [x] Fix 1: Settlement Math Inversion — Updated `domain/value-objects/settlement-amount.ts:fromUSDM` to preserve negative sign and throw `Error("Settlement amount cannot be negative")` on negative amounts with 0 integer parts
- [x] Fix 2: Live Underfunded Deposit Bypass — Updated `lib/x402.ts:verifyPaymentProof` with `parseEventLogs` using `ESCROW_DEPOSITED_EVENT_ABI` to decode `Deposited` event amount from live receipt, rejecting missing or insufficient deposits with HTTP 422 `{ ok: false, error: "insufficient_deposit_amount" }`
- [x] Fix 3: Delivery Vault Authorization Leak — Updated `lib/vault/crypto.ts:authorizeVaultAccess` to strictly require truthy string `userId` (returns `{ authorized: false, reason: "unauthenticated" }`), eliminating `undefined === undefined` auth leaks
- [x] Fix 4: 0-Wei Offer Acceptance — Updated `domain/value-objects/negotiation-band.ts` with explicit `if (offerWei <= 0n) return false` and safe 1-wei floor integer truncation
- [x] Fix 5: Salted Keccak256 Boundary — Added `stringToBytes(":")` delimiter in `computeSaltedHash` across `lib/vault/crypto.ts` and `domain/value-objects/vault-hash.ts`
- [x] Fix 6: Domain Role Policy — Updated `domain/value-objects/lanark-role.ts:canAccessDeliveryData` to restrict shopkeeper delivery access strictly to funded/escrowed states (`escrowed`, `preparing`, `packed`, `dispatched`, `delivered`, `settled`, `confirmed`)
- [x] Fix 7: RLS for Shopkeeper Vault Retrieval — Updated `app/actions/vault.ts:getDeliveryDetailsForOrder` to use `createAdminClient()` for querying `delivery_vault` after authorization checks, bypassing buyer-only RLS
- [x] Fix 8: Offline Google Fonts in app/layout.tsx — Configured safe local/system font fallbacks in `app/layout.tsx` and `--font-geist-sans`, `--font-geist-mono`, `--font-instrument-serif` CSS variables in `app/globals.css`, resolving offline Turbopack build failure
- [x] Fixed sub-wei precision in `lib/pricing.ts` and added `"buyer"` alias to `domain/value-objects/lanark-role.ts`
- [x] Updated test files (`test/unit/domain.test.mjs`, `test/vault.test.mjs`, `test/x402.test.mjs`) to import directly from real production modules via `jiti`
- [x] Ran `npx tsc --noEmit` -> 0 errors
- [x] Ran `node test/stress_challenger.mjs` -> 29/29 tests passed, 0 findings
- [x] Ran `npm test` -> 141/141 tests passed

## In Progress
- [ ] Next build completion confirmation
- [ ] Final handoff.md generation
