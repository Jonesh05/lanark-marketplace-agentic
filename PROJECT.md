# Project: LANARK Phase 1+ Evolution

## Architecture
LANARK is a decentralized agentic commerce marketplace ("Rappi Descentralizado" on Celo Mainnet `42220` settling in 18-decimal `USDm`).
The architecture follows strict Hexagonal Architecture boundaries:
- **Domain Layer (`domain/`)**: Pure business logic, Value Objects (`NegotiationBand`, `SettlementAmount`, `LanarkRole`, `VaultHash`), and Entities independent of frameworks or databases.
- **Application Layer (`application/` or Domain Ports `domain/ports/`)**: Input/Output port interfaces (`OrderRepositoryPort`, `EscrowPort`, `VaultPort`, `NotificationPort`, `X402Port`) and use-cases.
- **Infrastructure Layer (`infrastructure/` & `lib/`)**: Concrete adapters:
  - Celo Web3 & LanarkEscrow (`lib/celo.ts`, `lib/settlement/escrow.ts`, `contracts/`)
  - Zero-PII AES-256-GCM Vault (`lib/vault/`)
  - PayBox compatible `x402` plugin (`lib/x402.ts`, `app/api/x402/`)
  - Open-source Notification connector (`lib/notify/`, `infrastructure/adapters/notification/`)
  - Supabase Database adapters
- **Presentation Layer (`presentation/`, `app/`, `components/`)**: Next.js App Router surfaces, role-locked Server Actions with Zod schemas, UI components with dark editorial design system, Monogram 3D motion, and Senior BI Copilot.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | Hexagonal Ports & Value Objects | Strict domain boundaries (`NegotiationBand` 82%-100%, `SettlementAmount`, `Role` expansion, Port interfaces) | M1 | ORIGINAL_REQUEST §R1 |
| F2 | Strict TypeScript & Suppressions Cleanse | Remove duplicate `/pricing.ts`, cleanse all 47 occurrences of `: any`/`as any`, enforce 0 type errors | M1 | ORIGINAL_REQUEST §R1 |
| F3 | Zod Validated Server Actions | Wrap Server Actions (`checkout.ts`, `orders.ts`, `settlement.ts`, `vault.ts`) with Zod schemas | M1 | ORIGINAL_REQUEST §R1 |
| F4 | Zero-PII Encrypted Delivery Vault | AES-256-GCM encryption, salted `keccak256` hashing, idempotent SQL migration, role-locked server actions | M1 | ORIGINAL_REQUEST §R3 |
| F5 | MoonPay PayBox Compatible x402 Plugin | Dual-mode HTTP 402 challenge with standard `accepts` schema (Celo 42220, canonical USDm, wei), `X-PAYMENT` verification | M2 | ORIGINAL_REQUEST §R2 |
| F6 | On-Chain LanarkEscrow & PEF State Truth | Bind orders to on-chain escrow, verify `State.Funded` and `State.Released`, eliminate fake optimistic states | M2 | ORIGINAL_REQUEST §R2 |
| F7 | BUG-1 Annihilation | Eliminate `sin tx`, `EN LIQUIDACIÓN`, and `PAGO EN CURSO` from state queries, boards, and client/merchant dashboards | M2 | ORIGINAL_REQUEST §R2 |
| F8 | Hexagonal NotificationPort & ARC Webhook | Open-source ARC Webhook connector with HMAC-SHA256, SSE/WebPush, remove hardcoded Twilio/WhatsApp URLs | M3 | ORIGINAL_REQUEST §R5 |
| F9 | Honest Delivery Status & Configurable Env | Transparent UI status badges (`Aviso enviado` vs `Aviso pendiente`), update `.env.example` with 0 SMS fees | M3 | ORIGINAL_REQUEST §R5 |
| F10 | Official LANARK Monogram & 3D Tactile Motion | Architectural monogram logo (`/lanark-logo.png`, `LanarkLogo` SVG, `LanarkMonolith3D` CSS 3D perspective, no Three.js) | M4 | ORIGINAL_REQUEST Follow-up |
| F11 | "Rappi Descentralizado" UI & Instant Onboarding | High-conversion landing (`/`), workspace (`/app`), header (`site-header.tsx`), 3-step merchant onboarding (`/profile/seller`) | M4 | ORIGINAL_REQUEST §R4 |
| F12 | Senior Business Intelligence AI Agent | 5 Zod-validated BI tools (store performance, margins, stock velocity, pricing band, settlement conversion) & dashboard UI | M4 | ORIGINAL_REQUEST §R4 |
| F13 | Comprehensive E2E & Unit Test Suite | Opaque-box requirement-driven test suite (Tiers 1-4) covering pricing, x402, vault, notifications, and onboarding | Testing Track & M5 | ORIGINAL_REQUEST Acceptance Criteria |
| F14 | Adversarial Hardening & Forensic Integrity Audit | Tier 5 white-box stress testing, zero-mock forensic integrity audit, final gate validation (tsc, build, test) | M5 | ORIGINAL_REQUEST Acceptance Criteria |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| T-E2E | E2E Testing Track | Design & implement opaque-box test suite (Tiers 1-4) in `test/`, create `TEST_INFRA.md` & `TEST_READY.md` | none | IN_PROGRESS |
| M1 | Hexagonal Core, Type Safety & Zero-PII Vault | `domain/`, `lib/vault/`, `sql/2026_10_17_delivery_vault.sql`, type cleanse, Zod actions | none | IN_PROGRESS |
| M2 | Payment Processing, x402 Plugin & Escrow Truth | `lib/x402.ts`, `app/api/x402/*`, `lib/settlement/*`, BUG-1 elimination in state routes | M1 | PLANNED |
| M3 | Open-Source Notification Connector | `lib/notify/*`, `infrastructure/adapters/notification/*`, `NotificationPort`, `.env.example` | M1 | PLANNED |
| M4 | Rappi Descentralizado UI, Onboarding & BI Agent | Monogram 3D, `/`, `/app`, `/profile/seller`, `components/dashboard/*`, BI tools in `lib/agent/tools.ts` | M1, M2 | PLANNED |
| M5 | Final E2E Test Pass & Forensic Integrity Audit | Pass 100% E2E tests (Tiers 1-4), Tier 5 adversarial hardening, Forensic Integrity Audit, `tsc` & `build` | T-E2E, M1-M4 | PLANNED |

## Code Layout & Write Boundaries
- **Track T-E2E**: Exclusively owns `test/e2e/`, `test/unit/`, `TEST_INFRA.md`, `TEST_READY.md`.
- **Milestone M1**: Exclusively owns `domain/`, `lib/vault/`, `sql/2026_10_17_delivery_vault.sql`, `app/actions/vault.ts`, `pricing.ts` (removal), and type cleansing in `lib/types.ts`, `app/cart/page.tsx`, `app/favorites/page.tsx`, `components/auth/wallet-sign-in.tsx`, `components/wallet/manage.tsx`, `components/ui/auto-rail.tsx`, `hooks/use-voice-input.ts`, `components/providers/reown-provider.tsx`.
- **Milestone M2**: Exclusively owns `lib/x402.ts`, `app/api/x402/`, `lib/settlement/`, `app/actions/settlement.ts`, `app/actions/checkout.ts`, `app/actions/orders.ts`, `app/actions/offers.ts`, `app/api/state/route.ts`.
- **Milestone M3**: Exclusively owns `lib/notify/`, `infrastructure/adapters/notification/`, `.env.example`.
- **Milestone M4**: Exclusively owns `components/lanark-logo.tsx`, `components/lanark-monolith-3d.tsx`, `components/site-header.tsx`, `app/page.tsx`, `app/app/page.tsx`, `app/profile/seller/page.tsx`, `components/state-board.tsx`, `components/dashboard/client.tsx`, `components/dashboard/shopkeeper.tsx`, `components/dashboard/bi-copilot.tsx`, `lib/agent/tools.ts` (BI tools), `app/api/chat/route.ts`.
- **Milestone M5**: Final verification across the full integrated codebase.

## Interface Contracts
### Hexagonal Domain Ports (`domain/ports/`)
```typescript
export interface OrderRepositoryPort {
  findById(orderId: string): Promise<Order | null>;
  save(order: Order): Promise<void>;
  updateStatus(orderId: string, status: OrderStatus, metadata?: Record<string, unknown>): Promise<void>;
}

export interface EscrowPort {
  createEscrow(orderId: string, buyer: `0x${string}`, seller: `0x${string}`, amountWei: bigint): Promise<{ escrowAddress: `0x${string}`; txHash: `0x${string}` }>;
  readEscrowState(escrowAddress: `0x${string}`): Promise<{ state: number; amountWei: bigint; buyer: `0x${string}`; seller: `0x${string}` }>;
  releaseEscrow(escrowAddress: `0x${string}`): Promise<{ txHash: `0x${string}` }>;
}

export interface VaultPort {
  encryptAndStore(userId: string, data: { address: string; phone: string; notes?: string }): Promise<{ addressHash: string; contactHash: string }>;
  retrieveDecrypted(userId: string): Promise<{ address: string; phone: string; notes?: string } | null>;
  computeSaltedHash(value: string, userSalt: string): string;
}

export interface NotificationPort {
  dispatch(event: OrderLifecycleEvent): Promise<{ ok: boolean; status: "dispatched" | "skipped" | "failed"; error?: string }>;
}

export interface X402Port {
  generateChallenge(orderId: string, amountWei: bigint, escrowAddress: `0x${string}`): X402PaymentSpec;
  verifyPaymentProof(orderId: string, paymentHeader: string): Promise<{ valid: boolean; txHash?: `0x${string}`; error?: string }>;
}
```
