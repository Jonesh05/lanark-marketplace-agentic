## 2026-10-16T23:18:05Z
Your working directory is: /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m2_payment_escrow

Authoritative User Request:
Read and strictly adhere to:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/ORIGINAL_REQUEST.md

Project Specification:
Read:
/home/jonesh/project-web/lanark-marketplace/PROJECT.md
Survey analysis:
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/miner_survey_payment/analysis.md
/home/jonesh/project-web/lanark-marketplace/.agents/teamwork/explorer_survey_arch/analysis.md

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Your write boundaries (Exclusively owned files):
- lib/x402.ts
- app/api/x402/settle/route.ts
- app/api/x402/verify/route.ts
- lib/settlement/escrow.ts
- lib/settlement/pef.ts
- app/actions/settlement.ts
- app/actions/checkout.ts
- app/actions/orders.ts
- app/actions/offers.ts
- app/api/state/route.ts

Core Tasks:
1. Refactor lib/x402.ts to implement MoonPay PayBox compatible HTTP 402 challenge (accepts array containing chain 42220, canonical USDm 0x765DE816845861e75A25fCA122bb6898B8B1282a, 18-decimal wei, and deterministic escrow clone payee) and X-PAYMENT proof verification. Strict TypeScript, zero any.
2. Create app/api/x402/settle/route.ts and app/api/x402/verify/route.ts for dual-mode agent and PayBox settlement.
3. In lib/settlement/escrow.ts and lib/settlement/pef.ts: enforce on-chain receipts and event checks (State.Funded = 1, State.Released = 2).
4. Annihilate BUG-1 root causes:
   - In app/actions/settlement.ts, remove fake/optimistic DB transitions to awaiting_settlement with null tx_hash. Orders must only transition to escrowed upon verified on-chain deposit receipt and to settled upon verified release receipt.
   - In app/actions/offers.ts, align negotiation band from 90% to 82%–100% using NegotiationBand from @/domain/value-objects/negotiation-band.
   - In app/api/state/route.ts, update .select(...) to include deposit_tx_hash,release_tx_hash,escrow_address.
   - Wrap Server Actions with Zod schemas.
   - Cleanse all any usages in owned files.
5. Verification:
   - Run npx tsc --noEmit -> ensure 0 errors.
   - Run npm test -> ensure all tests pass.
6. Write full handoff report to /home/jonesh/project-web/lanark-marketplace/.agents/teamwork/worker_m2_payment_escrow/handoff.md.
