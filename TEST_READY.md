# LANARK Phase 1+ Evolution — Test Readiness Report (`TEST_READY.md`)

## 1. Executive Summary
The comprehensive opaque-box, requirement-driven E2E test suite (Tiers 1–4) for LANARK Phase 1+ Evolution is complete, verified, and operational.
The test suite executes via Node.js native test runner (`node:test`) and passes 100% cleanly without external network or database dependencies.

- **Test Command**: `npm test`
- **Runner**: Node.js v22 native runner (`node --test 'test/**/*.test.mjs' lib/pricing.test.mjs`)
- **Total Tests**: 85
- **Suites**: 19
- **Passed**: 85 (100%)
- **Failed**: 0
- **Duration**: ~1.88 seconds

---

## 2. Test Execution Summary Table

| Test Suite File | Tiers Covered | Feature Scope | Tests Count | Status | Execution Time |
|---|---|---|---|---|---|
| `test/pricing.test.mjs` | Tier 1, Tier 2 | 18-decimal USDm pricing wei math (`USDMToWei`, `USDMWeiToHuman`, sub-cent wei, COP rate conversion, micro bridge) & Negotiation Band validation (82%–100% floor/ceiling, rejection bounds, zero/negative guards, precision boundaries) | 18 | **PASS** | ~12ms |
| `test/x402.test.mjs` | Tier 1, Tier 2 | MoonPay PayBox compatible HTTP 402 challenge generation (`accepts` specification with Celo `42220`, canonical USDm `0x765DE816845861e75A25fCA122bb6898B8B1282a`, wei amount, escrow clone payee) & X-PAYMENT proof verification (hex txHash, receipt oracle, reverted/underfunded/target checks, idempotent replay) | 15 | **PASS** | ~24ms |
| `test/vault.test.mjs` | Tier 1, Tier 2 | Zero-PII `delivery_vault` AES-256-GCM authenticated encryption & decryption round-trip, tamper resistance (bit-flipped ciphertext, corrupted auth tag, wrong key rejection), salted `keccak256(userSalt \|\| normalized)` hashing, UI masking defaults, role-locked access | 14 | **PASS** | ~28ms |
| `test/notify.test.mjs` | Tier 1, Tier 2 | Hexagonal `NotificationPort` dispatch & fallback handling (`provider_not_configured`, honest delivery status `"Aviso pendiente"` vs `"Aviso enviado"`), ARC Webhook HMAC-SHA256 payload signing, timing-safe verification, safe error containment | 10 | **PASS** | ~15ms |
| `test/bi.test.mjs` | Tier 1, Tier 2 | Shopkeeper store & catalog onboarding schemas (Zod validation, Colombian phone regex, EVM payout address, >= 82% negotiation floor) & 5 Senior BI Copilot AI tools (`getStorePerformance`, `analyzeMargins`, `getStockVelocity`, `getPricingBandAdvice`, `getSettlementConversionMetrics`) | 13 | **PASS** | ~17ms |
| `test/e2e.test.mjs` | Tier 3, Tier 4 | Cross-feature integrations (Pricing + x402 challenge, Vault profile + order binding, Order lifecycle + notifications) & Real-World Application Scenario (Full simulated flow from shopkeeper store creation -> buyer cart checkout -> HTTP 402 challenge -> on-chain escrow funding -> notification dispatch -> zero BUG-1 drift) | 4 | **PASS** | ~14ms |
| `lib/pricing.test.mjs` | Legacy Baseline | Baseline unit tests for `productUnitPriceWei` sub-cent purchases and `orderAmountWei` gates | 11 | **PASS** | ~2ms |
| **TOTAL** | **Tiers 1–4** | **Complete LANARK Phase 1+ Functional Surface** | **85** | **100% PASS** | **1.88s** |

---

## 3. Four-Tier Methodology Verification Breakdown

### Tier 1 — Feature Coverage (Unit & Happy Path)
- **18-Decimal USDm Math**: Validated `USDMToWei` for integer USDm (1.00 USDm = `10^18` wei), sub-cent micro purchases (0.001 USDm = `10^15` wei), and 1 wei (`10^-18` USDm). Validated COP conversion via 4000 rate and legacy 6-decimal micro bridge (`10^12`).
- **Negotiation Band**: Validated exact 82% floor acceptance, 100% list ceiling acceptance, and mid-band (90%) acceptance.
- **x402 PayBox Challenge**: Validated HTTP 402 response format, `x402Version: "1.0"`, `accepts` array with Celo 42220, canonical USDm (`0x765DE816845861e75A25fCA122bb6898B8B1282a`), 18-decimal wei amount, and escrow payee.
- **x402 Proof Verification**: Validated parsing of raw hex txHash, JSON payload, and Base64 encoded payload. Validated receipt verification and status transition to `escrowed` (`State.Funded = 1`).
- **Zero-PII Delivery Vault**: Validated AES-256-GCM encryption/decryption round-trip with random 96-bit IV and 128-bit authentication tag. Validated salted `keccak256(userSalt || normalized)` hashing with salt isolation.
- **NotificationPort & ARC Webhook**: Validated fallback handling when provider is unconfigured (`provider_not_configured`), honest UI badge resolution, and HMAC-SHA256 payload signing across all 6 lifecycle events (`accepted`, `preparing`, `packed`, `dispatched`, `delivered`, `settled`).
- **Shopkeeper Onboarding & BI AI Tools**: Validated store profile and catalog schemas, plus 5 deterministic BI analytics tools (GMV, AOV, gross margin %, stock velocity runout days, 82% floor pricing advice, escrow settlement velocity).

### Tier 2 — Boundary, Corner & Adversarial Edge Cases
- **Pricing & Negotiation**: Zero/negative amounts, non-numeric strings, unpriced items, large amounts (1,000,000 USDm = `10^24` wei), precision boundaries (81.999% vs 82.000%).
- **x402 Security**: Missing header (returns 402 challenge), malformed txHash (400 Bad Request), reverted transaction (422 `transaction_reverted`), underfunded deposit (422 `insufficient_deposit_amount`), invalid target contract (422 `invalid_escrow_target`), idempotent replay of already escrowed/settled orders (200 OK).
- **Vault Tamper Resistance**: 1-bit flipped in ciphertext (authentication failure), corrupted auth tag (authentication failure), wrong 32-byte key (authentication failure), weak/empty salt rejection (< 16 chars), normalized address/phone whitespace handling, role-locked access blocking unfunded order merchant decryption.
- **Notification Error Containment**: Webhook payload tampering (HMAC signature mismatch), corrupted signature header, missing webhook secret, unsupported event types, remote HTTP 500 error containment, network socket crash containment.
- **Onboarding & BI Rejections**: Invalid Colombian mobile numbers, non-EVM payout addresses, catalog floor below 82%, invalid BI timeRange arguments, zero-order division by zero safety, critical zero-stock handling.

### Tier 3 — Cross-Feature Integration Flows
- **Flow A (Pricing + x402)**: Product catalog prices in COP converted through wei math and used to construct exact `accepts[0].amountWei` in MoonPay PayBox challenge.
- **Flow B (Delivery Vault + Order Binding)**: Buyer raw PII encrypted with AES-256-GCM, salted keccak256 hashes bound to public order record; confirmed 0 raw PII leakage; confirmed role-locked decryption by merchant on funded order.
- **Flow C (Order Lifecycle + Notifications)**: Order progression (`accepted` -> `packed` -> `dispatched` -> `delivered` -> `settled`) automatically dispatches signed ARC webhook payloads with verified HMAC-SHA256 signatures.

### Tier 4 — Real-World Application Scenarios (End-to-End Simulation)
- **Rappi Descentralizado Full Lifecycle**:
  1. Merchant registers "Arepas & Café del Carmen Chapinero" and lists products with 18-decimal USDm pricing and 82% floor.
  2. Buyer adds items to cart (total 6.00 USDm), enters delivery details into Zero-PII vault (AES-256-GCM + salted keccak256).
  3. Autonomous agent requests payment endpoint, receives MoonPay PayBox compatible HTTP 402 challenge.
  4. Buyer deposits 6.00 USDm to clone `LanarkEscrow`; agent submits `X-PAYMENT` header; backend verifies receipt, binds `deposit_tx_hash`, and transitions order to `escrowed`.
  5. Shopkeeper decrypts delivery details, packs order, and dispatches; ARC webhook receives signed events with `"Aviso enviado ✓"`.
  6. Buyer confirms delivery; escrow releases funds to merchant and fee to `LanarkFeeCollector`; backend binds `release_tx_hash` and transitions order to `settled`.
  7. **Forensic Integrity Verification**: Confirmed zero `BUG-1` drift across the entire flow: both `deposit_tx_hash` and `release_tx_hash` are present and linked to Celo explorer; zero unlinked `sin tx`, zero `EN LIQUIDACIÓN`, zero `PAGO EN CURSO`.
  8. BI Copilot calculates store performance metrics reflecting 100% settlement conversion rate.

---

## 4. Implementation Bugs Discovered & Escalated

During test execution and repository verification, the following implementation bug was identified for escalation to the implementing agent (`worker_m1_hex_vault`) and orchestrator:

- **Issue**: `tsconfig.json` Compiler Target Mismatch for BigInt Literals
  - **Location**: `tsconfig.json:9`, `domain/value-objects/negotiation-band.ts:16-72`, `domain/value-objects/settlement-amount.ts:13-105`
  - **Error Output**: `error TS2737: BigInt literals are not available when targeting lower than ES2020.`
  - **Root Cause**: `tsconfig.json` specifies `"target": "ES6"`, while newly implemented domain value objects use BigInt literals (e.g. `82n`, `100n`, `10n ** 18n`).
  - **Recommended Fix**: Update `tsconfig.json` compiler target to `"ES2020"` or `"ESNext"`, or replace BigInt literals with `BigInt(...)` constructors.

---

## 5. Instructions for Running Tests

To run the complete test suite:
```bash
npm test
```

To run any individual test suite:
```bash
node --test test/pricing.test.mjs
node --test test/x402.test.mjs
node --test test/vault.test.mjs
node --test test/notify.test.mjs
node --test test/bi.test.mjs
node --test test/e2e.test.mjs
```
