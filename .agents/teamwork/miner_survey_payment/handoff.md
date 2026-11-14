# Handoff Report: Payment Processing, On-Chain Escrow/PEF, and Zero-PII Vault

**Document**: `handoff.md`  
**Date**: 2026-10-16  
**From**: Specification Miner (`miner_survey_payment`)  
**To**: Orchestrator (`cb393fc7-1e92-4b86-841c-a5761a3d39a6`)  
**Workspace**: `/home/jonesh/project-web/lanark-marketplace`  
**Handoff Type**: Hard (Task Complete)

---

## 1. Observation

1. **On-Chain Escrow & Factory Topology**:
   - `contracts/LanarkEscrowFactory.sol:13-19` and `contracts/deployed-mainnet.json:1-18` confirm the deployment on Celo Mainnet (`chainId = 42220`):
     - Settlement token: Canonical Mento Dollar (`0x765DE816845861e75A25fCA122bb6898B8B1282a`, `"USDm"`, `18 decimals`).
     - `LanarkFeeCollector`: `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563`.
     - `LanarkEscrowFactory`: `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`.
     - `LanarkEscrow` Implementation: `0x5c132fa52d2938d33cc8c49b736696267112bb23`.
   - `contracts/LanarkEscrow.sol:26-33`: Defines strict state machine enum:
     `State { Created (0), Funded (1), Released (2), Refunded (3), Disputed (4), Resolved (5) }`.
   - `contracts/LanarkEscrow.sol:142-154`: `release()` is restricted to `msg.sender == seller || msg.sender == buyer || msg.sender == arbiter` and requires `state == State.Funded (1)`. It computes `feeAmount = (amount * feeBps) / 10000` (100 bps / 1%) and sends `amount - feeAmount` to `seller`.
   - `docs/CHAIN_FACTS.md:15-30`: Deployed clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` was verified via `cast` with runtime bytecode `0x363d3d373d3d3d363d735c132fa52d2938d33cc8c49b736696267112bb235af43d82803e903d91602b57fd5bf3` and was in `state() == 1` (`State.Funded`).

2. **Root Cause Analysis of `BUG-1` (`"sin tx"`, `"EN LIQUIDACIÓN"`, `"PAGO EN CURSO"`):**
   - **Database Mutation without Escrow**: In `app/actions/settlement.ts:160-168`, when `isWorkerConfigured()` is false, `prepareSettlement` executes:
     `await admin.from("orders").update({ status: "awaiting_settlement" }).eq("id", order.id)` and returns `{ ok: true, mode: "offchain", status: "awaiting_settlement" }` with `tx_hash = null`.
   - **Premature Agent Chat Mutation**: In `lib/agent/tools.ts:1074-1078`, `confirmOrder` directly updates `orders.status = "awaiting_settlement"` without creating an on-chain escrow clone, returning `summary: "La orden quedó en liquidación. Aún no se ha movido dinero; te avisaremos al confirmarse."`.
   - **Client Auto-Exit**: In `hooks/use-settle-order.ts:74-79`, when `prep.mode === "offchain"`, the hook toasts `"Tu orden quedó en cola de liquidación. Te avisaremos al confirmarse."` and returns early without invoking Wagmi wallet deposit.
   - **UI Discrepancy & Missing State Cases**:
     - `components/state-board.tsx:54` renders `"En liquidación"` (transformed by CSS to `EN LIQUIDACIÓN`) and line 190 renders `" · sin tx"` because `o.tx_hash` is null.
     - `components/dashboard/client.tsx:152` renders `"sin tx"` (transformed by CSS to `SIN TX`) and line 232 renders `"por pagar"`.
     - `components/dashboard/shopkeeper.tsx:39` renders `"pago en curso"` (transformed by CSS to `PAGO EN CURSO`).
     - Furthermore, `components/state-board.tsx:47-64` completely lacks switch cases for `"escrowed"` and `"settled"`, falling back to raw uppercase strings.

3. **Current State of `x402` Implementation**:
   - `lib/x402.ts:49,76` contains `let body: any = null` and `normalizePaymentSpec(spec: any)`, violating Rule 2 and strict TypeScript rules.
   - `app/api/x402/` directory does not currently exist. No live endpoint serves HTTP 402 or verifies `X-PAYMENT` proofs.

4. **Current State of PII in Delivery Records**:
   - `app/actions/checkout.ts:51-54` executes `await supabase.from("profiles").update({ delivery_address: address }).eq("id", user.id)` storing raw plaintext shipping addresses.
   - `sql/2026_06_20_checkout_cart_authoritative.sql:106-110` writes `p_shipping_address` directly into `orders.shipping_address`.
   - `sql/2026_06_18_add_phone.sql` adds `profiles.phone text` without encryption or salted hashing.
   - No `delivery_vault` table currently exists in `sql/`.

5. **Test & Compilation Baseline**:
   - `npx tsc --noEmit` exits with code `0` (clean compilation, 0 errors).
   - `npm test` runs `node --test lib/pricing.test.mjs` and passes (11 passing tests in 732ms).
   - Foundry test `test/LanarkEscrow.t.sol` is fully defined and exercises all states (`State.Created` through `State.Resolved`).

---

## 2. Logic Chain

1. **Step 1 (Settlement Truth)**: Per `.agents/rules/lanark-core.md:23-27`, on-chain state is the highest order of truth (`on-chain state > Supabase > external APIs > derived UI state`). No status may move to `escrowed` without an on-chain receipt verifying `State.Funded (1)`, and no status may move to `settled` without verifying `State.Released (2)`.
2. **Step 2 (BUG-1 Elimination)**: From Observation 2, `BUG-1` is created because the system allowed `awaiting_settlement` to be written to Supabase without an on-chain escrow clone, while UI components checked only `tx_hash` rather than `deposit_tx_hash`. Therefore:
   - `prepareSettlement` must require on-chain escrow deployment via `createEscrowForOrder`.
   - Premature `confirmOrder` mutations in agent tools must be removed.
   - Orders may only transition to `escrowed` after `readEscrowState(escrow) >= 1` is observed.
   - Orders may only transition to `settled` after `readEscrowState(escrow) == 2` or a confirmed `release()` receipt is observed.
   - All UI boards (`StateBoard`, `ClientDashboard`, `ShopkeeperDashboard`) must check `o.deposit_tx_hash ?? o.tx_hash` and unify their status dictionaries.
3. **Step 3 (Dual-Mode x402 Architecture)**: Since both in-app browser wallets and autonomous external AI agents must purchase goods, LANARK requires a dual-mode entry point:
   - In-app shoppers use `useSettleOrder` with interactive Wagmi signing.
   - Machine agents use `app/api/x402/settle`, which emits standard HTTP `402 Payment Required` with an `accepts` specification containing Celo `42220`, canonical `USDm`, 18-decimal wei, and the deterministic escrow clone address. When called with `X-PAYMENT`, the server verifies the receipt and transitions the order to `escrowed`.
4. **Step 4 (Zero-PII Delivery Vault)**: Per `.agents/rules/lanark-core.md:11-16` and Ley 1581 / GDPR, storing raw addresses in `profiles` or `orders` is a critical compliance violation. Salted `keccak256(userSalt || normalized)` hashes must be stored on `orders` and `PEF`, while raw details are symmetrically encrypted with `AES-256-GCM` in `delivery_vault` using a 32-byte server key, accessible only via a role-locked server action that verifies caller identity and order ownership.

---

## 3. Caveats

1. **Foundry CLI in Current Container**: The `forge` and `cast` CLI binaries were not found in standard `$PATH` in the execution subshell, though all contract source files (`contracts/*.sol`), tests (`test/*.sol`), and compiled output artifacts (`out/**/*.json`) are present. Verification of contract logic relies on the existing compiled artifacts, `CHAIN_FACTS.md` cast logs, and the JavaScript/TypeScript test runner (`node --test`).
2. **Mainnet Arbiter Key Dependency**: On-chain escrow clone creation (`createEscrow`) and release (`release`) require `LANARK_WORKER_PRIVATE_KEY` and `LANARK_ESCROW_FACTORY` configured in the server environment. In development environments without these keys, the system must return typed errors (`escrow_service_unavailable`) rather than faking settlement.
3. **Multi-Item Direct Checkout Title Projection**: For cart checkout orders, `orders.product_id` is null (individual lines are stored in `order_items`). Views projecting `orders` must query `order_items` to avoid displaying `"—"` or `"Order"` in the UI.

---

## 4. Conclusion

The authoritative specification requirements for Payment Processing, On-Chain LanarkEscrow/PEF, and the Zero-PII Encrypted Delivery Vault have been mined and fully detailed in:
`/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/miner_survey_payment/analysis.md`

### Key Implementable Blueprints Produced:
1. **PayBox Compatible x402 Plugin (`app/api/x402/*` & `lib/x402.ts`)**:
   - HTTP 402 challenge schema with `accepts` requirements matching MoonPay PayBox format (18-decimal `USDm` `0x765DE816845861e75A25fCA122bb6898B8B1282a`, Celo `42220`).
   - Server-side `X-PAYMENT` header/payload parsing and cryptographic on-chain verification.
   - Refactored `lib/x402.ts` with strict TypeScript and Zod validation, eliminating all `any` usages.
2. **On-Chain Escrow & Bug Elimination Protocol**:
   - Complete state machine (`State.Created=0`, `State.Funded=1`, `State.Released=2`, `State.Refunded=3`, `State.Disputed=4`, `State.Resolved=5`).
   - 10 topic0 event hashes for indexing.
   - Elimination plan for `BUG-1` across `prepareSettlement`, `confirmOrder`, `recordDeposit`, and UI boards (`StateBoard`, `ClientDashboard`, `ShopkeeperDashboard`).
3. **Zero-PII Encrypted Delivery Vault (`delivery_vault`)**:
   - AES-256-GCM encryption specification with 32-byte key, 12-byte IV, and 16-byte auth tag.
   - Salted `keccak256(userSalt || normalized)` hashing for `address_hash` and `contact_hash`.
   - Additive idempotent SQL migration script (`sql/2026_10_17_delivery_vault.sql`).
   - Role-locked server actions for profile storage and selective decryption with UI masking defaults (`+57 *** ** 40`, `"Dirección guardada ✓"`).

---

## 5. Verification Method

To verify the findings and subsequent implementation independently:

1. **Verify Baseline TypeScript Compilation**:
   ```bash
   npx tsc --noEmit
   ```
   *Expected outcome*: Exits with code `0` and 0 errors.

2. **Verify Baseline Unit Tests**:
   ```bash
   npm test
   ```
   *Expected outcome*: `node --test lib/pricing.test.mjs` executes and all 11 tests pass.

3. **Verify Zero Suppressions**:
   ```bash
   grep -rnE "(@ts-ignore|@ts-expect-error)" lib/ app/ contracts/
   ```
   *Expected outcome*: 0 matches.

4. **Verify Escrow Contract Artifacts & Deployed Addresses**:
   Inspect `contracts/deployed-mainnet.json` and `out/LanarkEscrow.sol/LanarkEscrow.json` to verify function selectors:
   - `deposit()`: `0xd0e30db0`
   - `release()`: `0x86d1a69f`
   - `refund()`: `0x590e1ae3`
   - `raiseDispute()`: `0x6daa2d44`
   - `resolveDispute(uint256,uint256)`: `0xbdc84ac3`
   - `state()`: `0xc19d93fb`

5. **Verify Specification Document Completeness**:
   Review `/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/miner_survey_payment/analysis.md` for exact data models, Zod schemas, SQL DDL, and error mapping tables.
