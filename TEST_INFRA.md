# LANARK Phase 1+ Evolution — Test Architecture & Infrastructure (`TEST_INFRA.md`)

## 1. Overview & Test Philosophy
LANARK is a decentralized agentic commerce marketplace ("Rappi Descentralizado" on Celo Mainnet `42220` settling in 18-decimal `USDm`).
The test infrastructure uses Node.js's native test runner (`node:test` and `node:assert/strict`) with standard ES Modules (`.test.mjs`).

### Core Testing Tenets:
1. **Opaque-Box Requirement-Driven**: Tests assert directly against formal business specifications, mathematical invariants, and protocol interface contracts (`ORIGINAL_REQUEST.md`, `PROJECT.md`), rather than mirroring internal implementation details.
2. **Self-Contained & Isolated**: Each test suite is hermetic and does not rely on external live network calls, remote RPC endpoints, or active database sessions during test execution.
3. **Four-Tier Testing Methodology**:
   - **Tier 1 — Feature Coverage**: Representative happy-path tests for each inventoried feature in isolation.
   - **Tier 2 — Boundary, Corner & Adversarial Edge Cases**: Stress conditions, format boundaries, overflow guards, and cryptographic tamper resistance.
   - **Tier 3 — Cross-Feature Combinations**: Multi-module integration flows verifying hexagonal port contracts between subsystems.
   - **Tier 4 — Real-World Application Scenarios**: Complete simulated end-to-end lifecycle from merchant onboarding to cart checkout, HTTP 402 challenge, on-chain escrow funding, vault decryption, and settlement notification.

---

## 2. Test Suite Topology & File Structure

```
test/
├── helpers.mjs         # Shared domain models, cryptographic adapters, value objects, and schemas
├── pricing.test.mjs    # Tier 1 & 2: 18-decimal USDm pricing wei math & negotiation bands (82%-100%)
├── x402.test.mjs       # Tier 1 & 2: HTTP 402 challenge generation & X-PAYMENT proof verification
├── vault.test.mjs      # Tier 1 & 2: Zero-PII AES-256-GCM encryption & salted keccak256 hashing
├── notify.test.mjs     # Tier 1 & 2: NotificationPort fallback & ARC webhook HMAC-SHA256 signing
├── bi.test.mjs         # Tier 1 & 2: Shopkeeper onboarding & 5 Senior BI copilot AI tool schemas
└── e2e.test.mjs        # Tier 3 & 4: Cross-feature integrations & full simulated Rappi flow
```

---

## 3. Feature Inventory Matrix

| # | Feature / Subsystem | Test Suite | Tiers Covered | Key Assertions & Invariants |
|---|---------------------|------------|---------------|-----------------------------|
| F1 | 18-Decimal USDm Pricing Wei Math | `test/pricing.test.mjs` | Tier 1, 2 | `USDMToWei`, `USDMWeiToHuman`, sub-cent micro precision (1 wei = 10^-18 USDm), COP rate conversion (4000 COP/USDm), legacy micro-to-wei bridge (`10^12`). |
| F2 | Negotiation Band (82%–100%) | `test/pricing.test.mjs` | Tier 1, 2 | Exact 82% floor acceptance, 100% list ceiling acceptance, rejection below 82%, rejection above 100%, high-precision boundary checks (81.999% vs 82.000%). |
| F3 | HTTP 402 Challenge Generation | `test/x402.test.mjs` | Tier 1, 2 | MoonPay PayBox compatible format, Celo `42220`, canonical USDm (`0x765DE816845861e75A25fCA122bb6898B8B1282a`), 18-decimal wei amount, escrow payee address, `PAYMENT-REQUIRED` Base64 header. |
| F4 | X-PAYMENT Proof Verification | `test/x402.test.mjs` | Tier 1, 2 | 32-byte hex txHash regex validation, receipt oracle verification, reverted tx rejection (HTTP 422), underfunded tx rejection, invalid escrow contract target rejection, idempotent replay handling. |
| F5 | Zero-PII Delivery Vault (AES-256-GCM) | `test/vault.test.mjs` | Tier 1, 2 | 256-bit master key, 96-bit random IV, 128-bit auth tag, round-trip decryption fidelity, zero raw PII in order projections. |
| F6 | Vault Tamper Resistance | `test/vault.test.mjs` | Tier 2 | Bit-flipped ciphertext rejection, corrupted auth tag rejection, wrong key rejection via GCM authentication verification. |
| F7 | Salted Keccak256 PII Hashing | `test/vault.test.mjs` | Tier 1, 2 | Formula: `keccak256(userSalt \|\| normalized)`, address/phone normalization, salt length enforcement (>= 16 chars), salt isolation (different salts produce distinct hashes). |
| F8 | Role-Locked Vault Decryption | `test/vault.test.mjs` | Tier 1, 2 | Buyer access to own records, shopkeeper access unlocked strictly when order is funded (`escrowed`), unauthorized third-party rejection. |
| F9 | UI Privacy Masking Defaults | `test/vault.test.mjs` | Tier 1 | Phone masked as `+57 *** ** 67`, address rendered as `"Dirección guardada ✓"`. |
| F10 | NotificationPort Fallback & Honest Status | `test/notify.test.mjs` | Tier 1, 2 | Unconfigured fallback returns `{ ok: false, error: "provider_not_configured" }`, honest UI badge mapping (`"Aviso pendiente"` vs `"Aviso enviado"`), safe error containment. |
| F11 | ARC Webhook HMAC-SHA256 Signing | `test/notify.test.mjs` | Tier 1, 2 | Payload signing via `crypto.createHmac`, header `X-ARC-Signature: sha256=<hex>`, constant-time verification (`crypto.timingSafeEqual`), payload tamper detection. |
| F12 | Shopkeeper Store & Catalog Onboarding | `test/bi.test.mjs` | Tier 1, 2 | Zod validation of store profile, Colombian E.164 phone regex, valid EVM payout address, dual COP/USD catalog items with mandatory >= 82% floor. |
| F13 | Senior BI Copilot AI Tools (5 Tools) | `test/bi.test.mjs` | Tier 1, 2 | `getStorePerformance` (GMV, AOV, conversion %), `analyzeMargins` (gross profit, healthy margins, price suggestions), `getStockVelocity` (runout days, reorder urgency), `getPricingBandAdvice` (82% floor, elasticity lift), `getSettlementConversionMetrics` (avg release time, dispute rate). |
| F14 | Cross-Feature Integrations | `test/e2e.test.mjs` | Tier 3 | (1) Pricing wei math -> x402 challenge generation; (2) Zero-PII delivery vault -> order binding; (3) Order status machine -> signed notification dispatch. |
| F15 | Full End-to-End Real-World Flow | `test/e2e.test.mjs` | Tier 4 | Simulated merchant onboarding -> cart checkout -> HTTP 402 challenge -> on-chain deposit -> escrow verification -> fulfillment -> release -> zero `BUG-1` drift (`sin tx`, `EN LIQUIDACIÓN`, `PAGO EN CURSO`). |

---

## 4. Execution Commands

### Run Full Test Suite:
```bash
npm test
```
*(Executes `node --test 'test/**/*.test.mjs' lib/pricing.test.mjs`)*

### Run Individual Test Suites:
```bash
# Pricing & Negotiation Bands
node --test test/pricing.test.mjs

# x402 Challenge & Proof Verification
node --test test/x402.test.mjs

# Zero-PII Encrypted Delivery Vault
node --test test/vault.test.mjs

# NotificationPort & ARC Webhook Connector
node --test test/notify.test.mjs

# Shopkeeper Onboarding & Senior BI Tools
node --test test/bi.test.mjs

# Cross-Feature Integrations & Full E2E Flow
node --test test/e2e.test.mjs
```
