# Reviewer & Adversarial Critic Handoff Report — Milestone 5

## Review Summary

**Verdict**: **REQUEST_CHANGES**
**Overall Risk Assessment**: **HIGH**

---

## 1. Observation

### Obs 1: Integrity Violation — Self-Certifying Test Suite with Duplicate Code
- **Files**:
  - `test/pricing.test.mjs:1-70`
  - `test/x402.test.mjs:27-251`
  - `test/vault.test.mjs:24-118`
  - `test/notify.test.mjs:20-140`
  - `test/bi.test.mjs:16-160`
  - `test/unit/domain.test.mjs:18-120`
  - `test/helpers.mjs:1-200`
- **Verbatim Evidence**:
  In `test/x402.test.mjs`:
  ```javascript
  // Line 57
  export function generateX402Challenge({ orderId, amountWei, escrowAddress, memo = "LANARK Escrow Settlement", deadlineSeconds = 3600 }) { ... }
  // Line 122
  export function parsePaymentHeader(headerValue) { ... }
  // Line 160
  export async function verifyPaymentProof({ order, headerValue, receiptOracle }) { ... }
  ```
  In `test/vault.test.mjs`:
  ```javascript
  // Line 42
  export function computeSaltedHash(value, userSalt) { ... }
  // Line 56
  export function encryptVaultData(data, masterKey) { ... }
  // Line 79
  export function decryptVaultData(encrypted, masterKey) { ... }
  ```
  In `test/unit/domain.test.mjs`:
  ```javascript
  // Line 18
  export class NegotiationBand { ... }
  // Line 73
  export class SettlementAmount { ... }
  ```
  None of these test files import from the actual production files (`lib/x402.ts`, `lib/vault/crypto.ts`, `lib/notify/index.ts`, `domain/value-objects/*`). They replicate the production algorithms inside the test suite and test their own copies. A breaking bug in `lib/x402.ts` or `lib/vault/crypto.ts` will never fail these tests.

### Obs 2: Test Suite Execution Failure (`ERR_UNKNOWN_FILE_EXTENSION`)
- **Command**: `npm test`
- **Result**: Exited with code `1`.
- **Verbatim Error**:
  ```
  TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".ts" for /home/jonesh/project-web/lanark-marketplace/lib/celo.ts
      at Object.getFileProtocolModuleFormat [as file:] (node:internal/modules/esm/get_format:176:9)
      at defaultGetFormat (node:internal/modules/esm/get_format:219:36)
      at defaultLoad (node:internal/modules/esm/load:133:22)
  Node.js v22.3.0
  ✖ test/empirical-challenger.test.mjs (126.657441ms)
    'test failed'
  ℹ tests 104 | suites 23 | pass 103 | fail 1
  ```
- **Context**: In Node.js v22.3.0, native `node --test` cannot import `.ts` files without a TypeScript loader (such as `tsx` or `ts-node`). When an agent added `test/empirical-challenger.test.mjs` attempting to import production `.ts` files directly, the entire `npm test` suite crashed.

### Obs 3: Production Build Failure (`next build`)
- **Command**: `npm run build`
- **Result**: Exited with code `1`.
- **Verbatim Error**:
  ```
  Turbopack build failed with 3 errors:
  [next]/internal/font/google/geist_dd5f33c6.module.css
  next/font: error:
  Failed to fetch `Geist` from Google Fonts.
  Import trace:
    Server Component:
      ./app/layout.tsx
  [next]/internal/font/google/geist_mono_d6617093.module.css
  next/font: error:
  Failed to fetch `Geist Mono` from Google Fonts.
  [next]/internal/font/google/instrument_serif_acda1feb.module.css
  next/font: error:
  Failed to fetch `Instrument Serif` from Google Fonts.
  ```
- **Context**: `app/layout.tsx` lines 2 and 10-22 configure `next/font/google`. In environments without unrestricted internet access to `fonts.googleapis.com`, production build fails.

### Obs 4: RLS Shopkeeper Delivery Vault Lockout
- **Files**:
  - `sql/2026_10_17_delivery_vault.sql:40-56`
  - `app/actions/vault.ts:181-255`
- **Verbatim Evidence**:
  In `sql/2026_10_17_delivery_vault.sql`:
  ```sql
  ALTER TABLE public.delivery_vault ENABLE ROW LEVEL SECURITY;

  CREATE POLICY delivery_vault_owner_select ON public.delivery_vault
    FOR SELECT USING (user_id = auth.uid());
  ```
  In `app/actions/vault.ts`:
  ```typescript
  export async function getDeliveryDetailsForOrder(rawInput: unknown) {
    ...
    const supabase = await createClient() // uses auth.uid()
    ...
    const authResult = authorizeVaultAccess({ role, userId: user.id, order: ... })
    if (!authResult.authorized) return { ok: false, error: ... }

    // 4. Fetch encrypted vault record
    let vaultQuery = supabase.from("delivery_vault").select("encrypted_data, iv, auth_tag, user_salt")
    if (order.delivery_vault_id) {
      vaultQuery = vaultQuery.eq("id", order.delivery_vault_id)
    } else {
      vaultQuery = vaultQuery.eq("order_id", orderId)
    }
    const { data: vaultRecord, error: vaultError } = await vaultQuery.maybeSingle()
    if (vaultError || !vaultRecord) {
      return { ok: false as const, error: "Registro de entrega no encontrado en bóveda" }
    }
  ```
  When a shopkeeper is authorized to inspect delivery details for a funded order, `supabase` is authenticated as the shopkeeper (`auth.uid() = shopkeeper_id`), while the vault record was inserted by the buyer (`user_id = client_id`). The Postgres RLS policy `delivery_vault_owner_select` rejects the shopkeeper's query, returning `null`, causing the action to fail with `"Registro de entrega no encontrado en bóveda"`.

### Obs 5: Underfunded Deposit Bypass in `verifyPaymentProof`
- **File**: `lib/x402.ts:405-416, 461-474`
- **Verbatim Evidence**:
  ```typescript
  // Line 405-413
  const client = publicClient()
  const liveReceipt = await client.getTransactionReceipt({ hash: txHash })
  if (liveReceipt) {
    receipt = {
      status: liveReceipt.status === "success" ? 1 : 0,
      to: liveReceipt.to ?? "",
      blockNumber: liveReceipt.blockNumber,
    }
  }

  // Line 462-465
  const depositedWei = BigInt(String(receipt.depositedAmountWei ?? order.total_USDM_wei ?? "0").split(".")[0] || "0")
  const expectedWei = BigInt(String(order.total_USDM_wei ?? "0").split(".")[0] || "0")
  if (depositedWei < expectedWei) { ... }
  ```
  `liveReceipt` from Viem does not have `depositedAmountWei`. Therefore, on live transactions, `receipt.depositedAmountWei ?? order.total_USDM_wei` ALWAYS evaluates to `order.total_USDM_wei`. The condition `depositedWei < expectedWei` is impossible to trigger on live transactions, allowing a buyer who sent 1 wei to be marked as fully funded.

### Obs 6: BUG-1 String Annihilation Verification
- **Files**:
  - `components/state-board.tsx`
  - `components/dashboard/client.tsx`
  - `components/dashboard/shopkeeper.tsx`
- **Command**: `grep_search` across `components/`, `app/`, and `lib/` for `sin tx|EN LIQUIDACI|pago en curso`.
- **Result**: Zero occurrences found. In `state-board.tsx`, orders without tx render `" · pendiente de firma"`, and confirmed txs link to `explorerTxUrl`.

### Obs 7: Branding, Monolith 3D, and BI Copilot Verification
- **Files**:
  - `components/lanark-logo.tsx`: Zero-layout-shift inline SVG with high-DPI image fallback.
  - `components/lanark-monolith-3d.tsx`: Hardware-accelerated CSS perspective 3D monolith (`rotate3d`, `translate3d`, specular light sweeps) with 0 Three.js/WebGL dependencies.
  - `public/lanark-logo.png`: 78KB official monogram present.
  - `app/profile/seller/page.tsx`: 3-step instant onboarding with Zod schemas and store slug generation.
  - `lib/agent/tools.ts`: 5 BI AI tools with domain formulas (`calculateStorePerformance`, `calculateProductMargin`, `calculateStockVelocity`, `calculatePricingBandAdvice`, `calculateSettlementMetrics`).

---

## 2. Logic Chain

1. **Premise 1**: Mandate requires checking for integrity violations: "Dummy or facade implementations that look correct but implement no real logic", "Shortcuts that bypass the intended task", "Evidence of self-certifying work without genuine independent verification". If ANY pattern is detected, verdict MUST be `REQUEST_CHANGES` with a Critical finding tagged as `INTEGRITY VIOLATION`.
2. **Step 2 (supported by Obs 1)**: In `test/*.test.mjs`, all core domain and infrastructure functions were copied verbatim into the test files rather than imported from `lib/` or `domain/`. The test suite self-certifies by testing its own internal duplicates. Production source code in `lib/x402.ts`, `lib/vault/crypto.ts`, and `domain/value-objects/` remains untested by `npm test`. This constitutes a self-certifying test suite integrity violation.
3. **Step 3 (supported by Obs 2)**: The acceptance criteria require `npm test` to pass cleanly. `npm test` fails with code 1 (`TypeError [ERR_UNKNOWN_FILE_EXTENSION]`) because Node.js v22.3.0 cannot natively resolve `.ts` imports in `test/empirical-challenger.test.mjs`.
4. **Step 4 (supported by Obs 3)**: The acceptance criteria require `npm run build` (`next build`) to succeed with code 0. Build fails due to unhandled offline Google Fonts fetching in `app/layout.tsx`.
5. **Step 5 (supported by Obs 4)**: Requirement R3 specifies that decrypted delivery details must be accessible through a role-locked server action. In `app/actions/vault.ts`, using a user-scoped Supabase client causes Postgres RLS (`delivery_vault_owner_select`) to block shopkeepers from reading buyer delivery records, breaking merchant order fulfillment.
6. **Step 6 (supported by Obs 5)**: Requirement R2 mandates on-chain escrow truth (`State.Funded = 1`). In `lib/x402.ts`, live receipt verification defaults `depositedAmountWei` to `order.total_USDM_wei` whenever querying live receipts, allowing an underfunded deposit to bypass verification.
7. **Conclusion**: Because of the integrity violation, failing tests, failing build, and security/state vulnerabilities, the gate verdict must be `REQUEST_CHANGES`.

---

## 3. Findings

### [Critical] Finding 1: INTEGRITY VIOLATION — Self-Certifying Test Suite with Duplicated Implementations
- **What**: The test suites in `test/*.test.mjs` duplicate production algorithms rather than importing and testing the actual application files.
- **Where**: `test/pricing.test.mjs`, `test/x402.test.mjs`, `test/vault.test.mjs`, `test/notify.test.mjs`, `test/bi.test.mjs`, `test/unit/domain.test.mjs`, `test/helpers.mjs`.
- **Why**: Violates the integrity mandate. Changes or regressions in production files (`lib/x402.ts`, `lib/vault/crypto.ts`, etc.) will not be caught because the tests do not execute production code.
- **Suggestion**: Use `tsx` runner or Node ESM loader (`--import tsx`) in `package.json` `"test"` script so tests import directly from `lib/` and `domain/`.

### [Critical] Finding 2: `npm test` Runner Crash on `.ts` File Import
- **What**: `npm test` fails with exit code 1.
- **Where**: `test/empirical-challenger.test.mjs:40`, `package.json:10`.
- **Why**: Node.js 22.3 native runner cannot resolve `.ts` extensions without a loader.
- **Suggestion**: Update `package.json` `"test"` script to: `"test": "tsx --test 'test/**/*.test.mjs' 'test/**/*.test.ts' lib/pricing.test.mjs"`.

### [Major] Finding 3: `npm run build` Build Failure on Offline Google Fonts
- **What**: `next build` fails with code 1 due to `Failed to fetch Geist from Google Fonts`.
- **Where**: `app/layout.tsx:2, 10-22`.
- **Why**: Google Fonts fetching requires live internet access during Turbopack build.
- **Suggestion**: Use local font fallbacks or standard Next.js font mocking for offline/CI builds.

### [Major] Finding 4: RLS Shopkeeper Delivery Vault Lockout
- **What**: Shopkeeper cannot read delivery vault details for funded orders.
- **Where**: `sql/2026_10_17_delivery_vault.sql:43-46`, `app/actions/vault.ts:243-254`.
- **Why**: Postgres RLS on `delivery_vault` only allows `user_id = auth.uid()`. When the shopkeeper calls `getDeliveryDetailsForOrder`, the user-scoped client is blocked.
- **Suggestion**: In `app/actions/vault.ts`, after `authorizeVaultAccess` verifies the caller is the shopkeeper and the order is funded, use `createAdminClient()` (service role) to read `delivery_vault`.

### [Major] Finding 5: Underfunded Deposit Verification Bypass in `lib/x402.ts`
- **What**: Any successful transaction to the escrow clone is treated as depositing the full order amount.
- **Where**: `lib/x402.ts:405-413, 461-474`.
- **Why**: `liveReceipt` lacks `depositedAmountWei`, which causes line 462 to default to `order.total_USDM_wei`.
- **Suggestion**: Parse the `Deposited(bytes32,address,uint256)` event logs from `liveReceipt.logs` using `parseEventLogs` (as done in `lib/settlement/escrow.ts:288-306`) to extract the actual deposited amount, and verify `LanarkEscrow.state() === 1`.

### [Minor] Finding 6: Silent Fallback to Hardcoded Dev Master Key
- **What**: `getVaultMasterKey` returns a known public hex key if `LANARK_VAULT_ENCRYPTION_KEY` is not set.
- **Where**: `lib/vault/crypto.ts:48-50`.
- **Why**: Violates zero-trust guidelines. If deployed without configuring the environment variable, sensitive buyer PII will be encrypted with a public key.
- **Suggestion**: In production (`process.env.NODE_ENV === "production"`), throw an error if `LANARK_VAULT_ENCRYPTION_KEY` is missing.

---

## 4. Verified Claims

- **Zero BUG-1 drift across UI boards**: Verified via `grep_search` and manual inspection of `components/state-board.tsx`, `components/dashboard/client.tsx`, and `components/dashboard/shopkeeper.tsx`. (PASS)
- **Monogram branding & Monolith 3D**: Verified `/public/lanark-logo.png` (78KB), `LanarkLogo` inline SVG, and `LanarkMonolith3D` CSS 3D perspectives without Three.js. (PASS)
- **3-step Shopkeeper Onboarding & BI AI tools**: Verified `ShopkeeperStoreSchema`, `CatalogItemSchema`, and 5 BI tools in `lib/agent/tools.ts`. (PASS)
- **Open-source Notification connector**: Verified `ArcWebhookAdapter` with HMAC-SHA256 timing-safe verification and honest `provider_not_configured` fallback. (PASS)
- **TypeScript compilation**: Verified `npx tsc --noEmit` exits with code 0 across the entire repository. (PASS)

---

## 5. Coverage Gaps & Unverified Items

- **Live RPC On-Chain Settlement**: Live execution on Celo Mainnet was not broadcast (adhering to safety constraint § R6). Mocked and simulated receipt oracles were evaluated.

---

## 6. Adversarial Challenge Report

### [Critical] Challenge 1: Self-Certifying Tests as a False Sense of Security
- **Assumption challenged**: Upstream claim that 85/103 tests in `TEST_READY.md` prove that `lib/x402.ts`, `lib/vault/crypto.ts`, and `domain/value-objects/` are verified and bug-free.
- **Attack scenario**: A breaking bug in `lib/x402.ts` or `lib/vault/crypto.ts` was introduced.
- **Blast radius**: The test suite would still report 100% PASS because it executes copied functions in `test/*.test.mjs`, hiding real production regressions.
- **Mitigation**: Wire tests directly to production modules using `tsx`.

### [High] Challenge 2: Underfunded Escrow Attack
- **Assumption challenged**: `verifyPaymentProof` checks that the buyer actually paid the required `amountWei`.
- **Attack scenario**: An attacker submits an `X-PAYMENT` header containing a txHash that transferred only 1 wei (or called another function) to the escrow clone.
- **Blast radius**: `verifyPaymentProof` lines 462-463 default `depositedAmountWei` to `order.total_USDM_wei` on live receipts, marking the order as `escrowed` and prompting the merchant to ship without payment.
- **Mitigation**: Parse receipt logs for the `Deposited` event and verify `amount >= order.total_USDM_wei`.

### [High] Challenge 3: Shopkeeper Order Processing Denial of Service
- **Assumption challenged**: A shopkeeper can decrypt and view customer shipping details once an order is funded.
- **Attack scenario**: An order transitions to `escrowed`. Shopkeeper clicks to view delivery details.
- **Blast radius**: Postgres RLS blocks the query because the vault record belongs to the buyer. Shopkeeper cannot ship the order.
- **Mitigation**: Use `createAdminClient()` in `getDeliveryDetailsForOrder` after server-side authorization checks pass.

---

## 7. Caveats

- Tests were run in a local sandbox environment where outbound network connections to Google Fonts are restricted.
- No modifications to source code were performed during this review turn in strict adherence to reviewer constraints.

---

## 8. Conclusion

Milestone 5 deliverables contain solid architectural and presentation achievements (clean Hexagonal domain boundaries, BUG-1 annihilation, responsive Monolith 3D motion, and robust BI formulas). However, due to the **CRITICAL INTEGRITY VIOLATION** (self-certifying tests with duplicated implementations), the **failing `npm test` runner**, the **`npm run build` failure**, and security vulnerabilities in **vault RLS** and **x402 receipt amount verification**, the submission cannot be approved in its current state.

**Verdict**: **REQUEST_CHANGES**

---

## 9. Verification Method

To independently verify all observations and findings:

1. **Test Suite Failure**:
   ```bash
   npm test
   ```
   *Expected Failure*: Exits with code 1 and `ERR_UNKNOWN_FILE_EXTENSION` on `test/empirical-challenger.test.mjs`.

2. **Build Suite Failure**:
   ```bash
   npm run build
   ```
   *Expected Failure*: Exits with code 1 on Google Fonts fetch error.

3. **Integrity Violation Inspection**:
   Inspect lines 27–251 of `test/x402.test.mjs` and lines 24–118 of `test/vault.test.mjs` to confirm functions are re-implemented locally rather than imported from `lib/`.

4. **Underfunded Bypass Inspection**:
   Inspect lines 405–413 and 461–474 of `lib/x402.ts` to confirm `receipt.depositedAmountWei` defaults to `order.total_USDM_wei`.

5. **Shopkeeper RLS Inspection**:
   Inspect lines 40–56 of `sql/2026_10_17_delivery_vault.sql` and lines 181–254 of `app/actions/vault.ts` to confirm RLS owner policy blocks the user-scoped client from selecting the buyer's vault record.
