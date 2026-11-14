# Empirical Challenger Handoff Report (`handoff.md`)

**Agent**: `challenger_m5_2` (Empirical Challenger: critic, specialist)  
**Parent**: `cb393fc7-1e92-4b86-841c-a5761a3d39a6`  
**Milestone**: Milestone 5 — Integrated Verification & Adversarial Stress Testing  
**Verdict**: **`REQUEST_CHANGES`**

---

## 1. Observation

### Obs 1: BUG-1 Annihilation Verification
- **Files Inspected**:
  - `components/state-board.tsx:45-72, 178-208`
  - `components/dashboard/client.tsx:130-178, 240-255`
  - `components/dashboard/shopkeeper.tsx:41-52, 178-228`
  - `app/api/state/route.ts:58-65`
  - `app/actions/settlement.ts:77-170, 177-268, 321-389`
- **Grep Pattern**: `grep_search` for `sin tx`, `EN LIQUIDACIÓN`, and `pago en curso` (case-insensitive) across `components/`, `app/`, `lib/`.
- **Direct Finding**: 0 occurrences found in user-facing components.
- **State Projection Verification**:
  - `components/state-board.tsx:179`: `const activeTx = o.deposit_tx_hash ?? o.tx_hash ?? o.release_tx_hash`. If `activeTx` is null, renders `" · pendiente de firma"`. If present, renders `explorerTxUrl(activeTx)` (`tx 0x... ↗`).
  - `components/state-board.tsx:51-72`: `orderStatusLabel` accurately maps states (`preinscribed` -> `"Por autorizar"`, `pending` -> `"Autorizada"`, `awaiting_settlement` -> `"Por pagar"`, `escrowed` -> `"En garantía"`, `settled` -> `"Pagada"`).
  - `components/dashboard/client.tsx:240-247`: `StatusPill` maps states (`preinscribed` -> `"por autorizar"`, `pending` -> `"por pagar"`, `awaiting_settlement` -> `"por pagar"`, `escrowed` -> `"en garantía"`, `settled` -> `"pagada"`).
  - `components/dashboard/shopkeeper.tsx:41-52`: `PAYMENT_LABEL` maps states (`preinscribed` -> `"por autorizar"`, `pending` -> `"pago pendiente"`, `awaiting_settlement` -> `"por pagar"`, `escrowed` -> `"pagada (garantía)"`, `settled` -> `"pagada"`).
  - `app/api/state/route.ts:60-62`: Queries `select("id,qty,amount_USDM_wei,total_USDM_wei,status,tx_hash,deposit_tx_hash,release_tx_hash,escrow_address,created_at,products(title)")`.
  - `app/actions/settlement.ts:106-112, 211-227`: Blocks unconfigured workers with typed failure (`escrow_service_unavailable`); requires `verifyDepositOnChain` (`receipt.status === "success"` and `State.Funded = 1`) before setting order status to `escrowed`.

### Obs 2: Open-Source Notification Connector Probing
- **Files Inspected**:
  - `infrastructure/adapters/notification/arc-webhook.adapter.ts:51-113, 162-292`
  - `lib/notify/index.ts:58-97`
  - `test/empirical-challenger.test.mjs:178-298`
- **Execution Results**:
  - Valid HMAC-SHA256 signature generated and verified using `crypto.timingSafeEqual` with length check.
  - Modifying payload by 1 byte or appending whitespace fails `verifyArcSignature`.
  - Missing secret in `signArcPayload` throws `"missing_webhook_secret"`.
  - Missing secret/signature in `verifyArcSignature` returns `false` safely without unhandled exception.
  - Unsupported events return `false` in `isSupportedLifecycleEvent`.
  - Unconfigured fallback: `ArcWebhookAdapter` with `webhookUrl: null` returns `{ ok: false, status: "skipped", channel: "skipped", error: "provider_not_configured" }`, surfaced in UI as `"Aviso pendiente (sin proveedor configurado)"`.
  - Remote HTTP 500 and network crashes (`ECONNREFUSED`) are safely caught and return `{ ok: false, status: "failed", error: ... }` without uncaught process crash.

### Obs 3: Senior BI Copilot & Shopkeeper Onboarding Probing
- **Files Inspected**:
  - `lib/agent/tools.ts:12-34, 55-88, 97-122, 130-157, 166-194, 211-252`
  - `app/profile/seller/page.tsx:25-75`
  - `test/empirical-challenger.test.mjs:300-580`
- **Execution Results**:
  - `calculateStorePerformance`: Zero orders returns `gmvUSDM: 0, aovUSDM: 0, conversionRatePct: 0` (no division by zero or `NaN`). 100% pending orders returns `0` GMV and `0` conversion.
  - `calculateProductMargin`: Computes normal margins; handles negative margins (cost 15 USDm, selling 10 USDm -> `grossProfit: -5.0, grossMarginPct: -50.0, isHealthy: false`); cost equals selling price (`0` profit); throws `invalid_price` for non-positive selling prices.
  - `calculateStockVelocity`: Handled 0 current stock safely (`reorderUrgency: "critical_out_of_stock"`, `runoutDays: 0` without `NaN`). Warns high urgency when `runoutDays <= thresholdDays`, medium when `runoutDays <= thresholdDays * 2`, and low when stock is abundant.
  - `calculatePricingBandAdvice`: Preserves 82% floor and calculates optimal target price; even when competitor price drops below floor (e.g. 7.0 USDm), suggested price remains `>= 8.2` (suggests `8.61`).
  - `calculateSettlementMetrics`: Zero orders returns `0` across all metrics. Correctly calculates settlement conversion rate, dispute rate, and average release latency in minutes.
  - `ShopkeeperStoreSchema`: Strictly validates Colombian mobile phones (`+573...` or `3...` 10 digits); rejects landlines (`2...`), 9-digit or 11-digit numbers, and non-numeric strings. Validates EVM payout address and rejects invalid addresses. Rejects invalid category enums and store names `< 3` or `> 60` chars.
  - `CatalogItemSchema`: Rejects price `<= 0`, negotiation floor `< 82%`, floor `> 100%`, and negative stock.

### Obs 4: Critical Vulnerability in `lib/x402.ts:461-474` (Underfunded Deposit Bypass)
- **File**: `lib/x402.ts:461-474`
```typescript
461:   // Check deposited amount
462:   const depositedWei = BigInt(String(receipt.depositedAmountWei ?? order.total_USDM_wei ?? "0").split(".")[0] || "0")
463:   const expectedWei = BigInt(String(order.total_USDM_wei ?? "0").split(".")[0] || "0")
464:   if (depositedWei < expectedWei) {
465:     return {
466:       status: 422,
467:       body: {
468:         ok: false,
469:         error: "insufficient_deposit_amount",
470:         expectedWei: expectedWei.toString(),
471:         depositedWei: depositedWei.toString(),
472:       },
473:     }
474:   }
```
- **Direct Finding**: `receipt` from Viem's `getTransactionReceipt` does not have a `depositedAmountWei` field. Because of the nullish coalescing operator `?? order.total_USDM_wei`, any transaction sent to the clone escrow (even a deposit of 1 wei) will evaluate `depositedWei = order.total_USDM_wei`, bypassing the check `if (depositedWei < expectedWei)` and allowing orders to be marked `escrowed` while underfunded!

### Obs 5: Major Finding in `app/actions/vault.ts:243-254` (Postgres RLS Lockout for Merchants)
- **File**: `sql/2026_10_17_delivery_vault.sql:43-46`, `app/actions/vault.ts:243-254`
```sql
44: CREATE POLICY delivery_vault_owner_select ON public.delivery_vault
45:   FOR SELECT USING (user_id = auth.uid());
```
```typescript
243:     let vaultQuery = supabase.from("delivery_vault").select("encrypted_data, iv, auth_tag, user_salt")
```
- **Direct Finding**: The SQL RLS policy restricts `SELECT` to `user_id = auth.uid()` (the buyer). In `app/actions/vault.ts`, `supabase` is the user-scoped client. When a shopkeeper attempts to retrieve the delivery address for a funded order via `getDeliveryDetailsForOrder`, RLS blocks the query and returns `null` (`"Registro de entrega no encontrado en bóveda"`), preventing the shopkeeper from fulfilling the order.

### Obs 6: Build Failure in `next build` (`task-138`)
- **Command**: `npm run build`
- **Output**:
```
> my-project@0.1.0 build
> next build

▲ Next.js 16.2.4 (Turbopack)
- Environments: .env
- Experiments (use with caution):
  · clientTraceMetadata

  Creating an optimized production build ...
Turbopack build encountered 3 warnings:
[next]/internal/font/google/geist_dd5f33c6.module.css
Error while requesting resource
There was an issue establishing a connection while requesting https://fonts.googleapis.com/css2?family=Geist:wght@100..900&display=swap
...
Error: Turbopack build failed with 3 errors:
[next]/internal/font/google/geist_dd5f33c6.module.css
next/font: error:
Failed to fetch `Geist` from Google Fonts.
```
- **Exit Code**: 1

### Obs 7: Test Suite & Type Check Status
- **Commands**:
  - `npm test`: Exits code 0 (141 tests passed across 32 test suites in 2.46s).
  - `node --test test/empirical-challenger.test.mjs`: Exits code 0 (38 tests passed in 989ms).
  - `npx tsc --noEmit`: Exits code 0 with 0 errors.

---

## 2. Logic Chain

1. **Step 1 (supported by Obs 1)**: The prompt requested verifying BUG-1 annihilation in `components/state-board.tsx`, `components/dashboard/client.tsx`, `components/dashboard/shopkeeper.tsx`, `app/api/state/route.ts`, and settlement actions. Static and dynamic analysis confirms zero instances of `"sin tx"`, `"EN LIQUIDACIÓN"`, or `"pago en curso"`. Fallbacks correctly project `"pendiente de firma"` when unlinked and genuine explorer URLs when linked. BUG-1 is completely eliminated.
2. **Step 2 (supported by Obs 2)**: Probing the Open-source Notification Connector confirmed robust HMAC-SHA256 signature verification, timing-safe equality, rejection of modified payloads/signatures, rejection of unsupported events, safe handling of network crashes and HTTP 500s, and honest fallback `{ ok: false, status: "skipped", channel: "skipped", error: "provider_not_configured" }`.
3. **Step 3 (supported by Obs 3)**: Probing the Senior BI Copilot and Shopkeeper Onboarding confirmed that BI analytics functions (`calculateStorePerformance`, `calculateProductMargin`, `calculateStockVelocity`, `calculatePricingBandAdvice`, `calculateSettlementMetrics`) handle zero orders without division-by-zero or `NaN`, correctly handle negative margins, and correctly detect out-of-stock items. Onboarding schemas enforce Colombian phone formatting and EVM address rules.
4. **Step 4 (supported by Obs 4)**: In `lib/x402.ts:462`, `depositedWei` defaults to `order.total_USDM_wei` when `receipt.depositedAmountWei` is nullish. Because raw Viem transaction receipts omit this field, an underfunded transaction (e.g. 1 wei) will bypass the deposit check and transition the order to `escrowed`. This violates requirement R2 (orders must transition to funded only from verified on-chain truth).
5. **Step 5 (supported by Obs 5)**: In `app/actions/vault.ts:243`, the query for `delivery_vault` uses the caller's session client. Under `delivery_vault_owner_select` RLS, only the buyer can select from `delivery_vault`. When an authorized merchant whose order is funded calls `getDeliveryDetailsForOrder`, RLS returns empty data, breaking the delivery fulfillment workflow.
6. **Step 6 (supported by Obs 6)**: Acceptance criteria state: "`npm run build` (`next build`) succeeds with code 0". The build command fails with code 1 due to offline Google Fonts fetching in `app/layout.tsx`.
7. **Synthesis**: While the three primary prompt items (BUG-1, Notification Connector, and BI Copilot/Onboarding) pass empirical tests with distinction, the underfunded deposit bypass in `lib/x402.ts`, the delivery vault merchant lockout in `app/actions/vault.ts`, and the failing `next build` constitute critical blocking defects that must be resolved prior to milestone victory approval.

---

## 3. Caveats

- Mainnet transactions were not broadcast (as mandated by safety rules). All on-chain receipts were tested through deterministic verification harnesses and unit/integration mock oracles.
- The font download failure during `npm run build` is an environment constraint (offline sandbox without internet access to `fonts.googleapis.com`), but remains a build blocker until local font fallbacks or Next.js font mocking are configured.

---

## 4. Conclusion & Explicit Verdict

### **Verdict**: `REQUEST_CHANGES`

### Required Actions Before Approval:
1. **Fix Underfunded Deposit Bypass in `lib/x402.ts`**:
   - In `lib/x402.ts:461-474`, parse `Deposited(bytes32,address,uint256)` event logs using `parseEventLogs` with `ESCROW_ABI` (identically to `lib/settlement/escrow.ts:288-306`) to extract the actual deposited amount, and verify `LanarkEscrow.state() === 1`. Do not default `depositedWei` to `order.total_USDM_wei`.
2. **Fix Shopkeeper Delivery Vault RLS Lockout in `app/actions/vault.ts`**:
   - In `app/actions/vault.ts:243`, after `authorizeVaultAccess` verifies that the caller is the shopkeeper and the order is `escrowed` or `settled`, execute the `delivery_vault` query using `createAdminClient()` (service role client) to bypass buyer-only RLS.
3. **Fix Offline Google Fonts in `app/layout.tsx`**:
   - In `app/layout.tsx`, provide offline/local font fallbacks or configure Next.js font mocking so `npm run build` compiles cleanly with exit code 0 in sandbox/CI environments.

---

## 5. Verification Method

1. **Verify All Empirical Challenger Stress Tests**:
   ```bash
   node --test test/empirical-challenger.test.mjs
   ```
   *Expected Output*: 38 tests pass, 0 fail.

2. **Verify Complete Test Suite**:
   ```bash
   npm test
   ```
   *Expected Output*: 141 tests pass across 32 suites, 0 fail.

3. **Verify TypeScript Compilation**:
   ```bash
   npx tsc --noEmit
   ```
   *Expected Output*: Exit code 0, 0 errors.

4. **Verify Zero BUG-1 Prohibited Strings**:
   ```bash
   grep -rnE "(sin tx|EN LIQUIDACIÓN|pago en curso)" components/ app/ lib/
   ```
   *Expected Output*: 0 matches in UI presentation surfaces.

5. **Verify Build**:
   ```bash
   npm run build
   ```
   *Expected Output*: Exit code 0 with all static/dynamic routes compiled.
