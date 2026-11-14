# Handoff Report: Codebase Architecture Survey (R1 Hexagonal Boundaries & Security Guardrails)

**Agent**: Explorer Subagent (`explorer_survey_arch`)  
**Recipient**: Principal Orchestrator (`cb393fc7-1e92-4b86-841c-a5761a3d39a6`)  
**Workspace**: `/home/jonesh/project-web/lanark-marketplace`  
**Handoff Type**: Hard (Task Complete)  
**Deliverables**:
- Analysis: `/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_arch/analysis.md`
- Handoff: `/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_arch/handoff.md`

---

## 1. Observation

1. **Compilation Baseline & Duplicate File**:
   - Running `npx tsc --noEmit` exited with code `0` and `0` errors.
   - Identified duplicate root file `/home/jonesh/project-web/lanark-marketplace/pricing.ts:12` importing from `./lib/celo`, which mirrors `/home/jonesh/project-web/lanark-marketplace/lib/pricing.ts`.
2. **Type Suppressions & `any` Audit**:
   - `grep -rnE "@ts-(ignore|expect-error)" .` returned 0 matches across all TypeScript files.
   - `grep -rnE "(: any\b|as any\b)" .` identified 47 occurrences across 15 files:
     - `app/actions/offers.ts:101, 115, 126` (`(offer as any).products`, `o as any`, `(ierr as any).code`)
     - `app/api/shopping-list/route.ts:25` (`supabase: any`)
     - `app/cart/page.tsx:65, 80` (`(items ?? []) as any[]`, `(stores ?? []) as any[]`)
     - `app/favorites/page.tsx:24` (`((favs ?? []) as any[])`)
     - `components/auth/wallet-sign-in.tsx:25` (`let appKit: any = null`)
     - `components/chat-ui.tsx:64, 248, 252, 253, 257, 264, 282` (`message: any`, `(p: any) =>`)
     - `components/dashboard/client.tsx:84, 129, 130, 132` (`(o as any).products`, `(o as any).purchase_ref`)
     - `components/dashboard/shopkeeper.tsx:290` (`(o as any).products?.title`)
     - `components/providers/reown-provider.tsx:43, 50` (`(window as any).__reownAppKitInitialized`)
     - `components/state-board.tsx:41, 83, 159, 173` (`pickTitle(rel: any)`, `catch (e: any)`)
     - `components/ui/auto-rail.tsx:25` (`let carousel: any = null`)
     - `components/wallet/manage.tsx:90` (`let appKit: any = null`)
     - `hooks/use-voice-input.ts:35, 38, 39, 100, 109, 181` (`SpeechRecognition: any`, `(event: any) =>`)
     - `lib/agent/tools.ts:129, 174, 573, 665, 692, 702, 744, 745, 881, 978, 982` (`(p: any) =>`, `(order as any)`)
     - `lib/x402.ts:49, 76` (`let body: any = null`, `normalizePaymentSpec(spec: any)`)
3. **Negotiation Band Discrepancy**:
   - `lib/agent/tools.ts:575`: `const floorWei = (listWei * BigInt(82)) / BigInt(100)` enforces an **82% to 100%** band.
   - `app/api/chat/route.ts:71`: Prompt specifies `"An offer must be between 82% and 100% of the listed USDM price"`.
   - `app/actions/offers.ts:60`: `if (amountWei < (floorWei * BigInt(90)) / BigInt(100))` enforces a **90%** floor, rejecting valid 82% offers placed through UI actions.
4. **SIWE Authentication & Role Model**:
   - `app/api/auth/wallet/route.ts:17, 218-219`: Validates role as `z.enum(["client", "shopkeeper"])` and locks role against modification via `HTTP 403` (`Role change forbidden`).
   - `sql/disable_role_update.sql:11-26`: Trigger `trg_profiles_prevent_role_update` forbids updating `profiles.role` when `role_locked = true`.
   - `lib/types.ts:1`: `export type Role = "client" | "shopkeeper"` omits `SystemWorker` and `Admin`.
5. **Input Validation via Zod in Server Actions**:
   - Server Actions in `app/actions/checkout.ts`, `app/actions/orders.ts`, and `app/actions/settlement.ts` accept raw primitive parameters (`orderId: string`, `txHash: string`, `shippingAddress: string`) without Zod schema validation.

---

## 2. Logic Chain

1. **Premise 1**: Requirement R1 mandates strict Hexagonal boundaries (`domain` -> `application` -> `infrastructure` -> `presentation`), deterministic spend/price guardrails (82%–100% negotiation band, 18-decimal `bigint` wei math via `USDMToWei` / `settlementToken()`), Zod schemas on all server actions/routes/tools, and zero `any` or `@ts-ignore`.
2. **From Observation 2**: 15 existing files contain 47 occurrences of `any`, primarily in Supabase query result castings and component props. These must be replaced with explicit TypeScript interfaces and relational DTOs during the architecture refactoring.
3. **From Observation 3**: The negotiation floor in `app/actions/offers.ts:60` (90%) directly contradicts the 82% floor defined in `lib/agent/tools.ts:575`, `app/api/chat/route.ts:71`, and Requirement R1. Establishing a domain Value Object `NegotiationBand` will centralize this rule and eliminate drift.
4. **From Observation 4**: While role locking is strictly enforced at database and SIWE sign-in levels, the TypeScript type system (`Role` union) does not yet recognize `SystemWorker` or `Admin`, leaving worker orchestration and admin operations loosely typed.
5. **From Observation 5**: Server Actions in `app/actions/checkout.ts`, `orders.ts`, and `settlement.ts` lack Zod schema wrappers, exposing internal handlers to unvalidated inputs.

---

## 3. Caveats

1. **Foundry Scripts & Testnet Contracts**:
   - Mainnet deployment artifacts (`contracts/deployed-mainnet.json`, `broadcast/Deploy.s.sol/42220/run-latest.json`) were verified via `docs/CHAIN_FACTS.md`. No live contract calls or test deployments were broadcast during this investigation, adhering to `lanark-core.md` §4.
2. **Database Migrations Execution**:
   - The proposed `delivery_vault` migration (`sql/2026_10_17_delivery_vault.sql`) is designed as additive and idempotent, but was not applied to a live remote database instance in this read-only survey.
3. **Unmodified Files**:
   - In accordance with Core Rule 6, `lib/format.ts` was not modified and was designed to be preserved intact in all migration steps.

---

## 4. Conclusion

The codebase is ready for a modular, phased migration to Hexagonal Architecture:
1. **Clean Baseline**: `npx tsc --noEmit` is green with zero `@ts-ignore` or `@ts-expect-error` suppressions.
2. **Target Domain Ports Defined**: Concrete interface contracts have been established for `OrderRepositoryPort`, `EscrowPort`, `VaultPort`, `NotificationPort`, and `X402Port` in `analysis.md`.
3. **Actionable Fixes Identified**:
   - Remove orphan root `pricing.ts`.
   - Align `app/actions/offers.ts` from 90% to the 82%–100% negotiation band via a shared `NegotiationBand` value object.
   - Refactor 47 `any` occurrences across the 15 identified files.
   - Add Zod schemas to all Server Actions in `app/actions/{checkout,orders,settlement}.ts`.
   - Expand `Role` type to include `SystemWorker` and `Admin`.

---

## 5. Verification Method

To independently verify the survey findings:

1. **Verify Compilation**:
   ```bash
   npx tsc --noEmit
   ```
   *Expected*: Code 0, 0 errors.

2. **Verify Suppression Count**:
   ```bash
   grep -rnE "@ts-(ignore|expect-error)" .
   ```
   *Expected*: 0 matches.

3. **Verify `any` Usages**:
   ```bash
   grep -rnE "(: any\b|as any\b)" app/ lib/ components/ hooks/
   ```
   *Expected*: 47 matches matching the inventory in `analysis.md` §6.3.

4. **Verify Pricing Tests**:
   ```bash
   npm test
   ```
   *Expected*: 11 passing tests in `lib/pricing.test.mjs`.

5. **Verify Negotiation Band Mismatch**:
   ```bash
   grep -n "floorWei" app/actions/offers.ts lib/agent/tools.ts
   ```
   *Expected*: Line 60 in `app/actions/offers.ts` (`BigInt(90)`) vs Line 575 in `lib/agent/tools.ts` (`BigInt(82)`).
