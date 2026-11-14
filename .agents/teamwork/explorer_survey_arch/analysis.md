# Architectural Survey: Hexagonal Boundaries, Security Guardrails & Strict TypeScript

**Document**: `analysis.md`  
**Date**: 2026-10-16  
**Author**: Subagent Explorer (`explorer_survey_arch`)  
**Workspace**: `/home/jonesh/project-web/lanark-marketplace`  
**Requirement Focus**: Requirement R1 & Acceptance Criteria (Hexagonal Architecture, SIWE Role-Lock, Deterministic Pricing Math, Strict TypeScript)

---

## 1. Executive Summary

LANARK currently operates on Next.js 16 App Router where domain entities, SQL mutations, Celo EVM contract calls, and UI state are deeply coupled across `app/actions/`, `lib/agent/tools.ts`, and `lib/settlement/`. Transitioning to a strict Hexagonal Architecture (`domain` -> `application` -> `infrastructure` -> `presentation`) requires establishing explicit domain value objects (`WeiAmount`, `NegotiationBand`, `UserRole`, `EncryptedPayload`), domain ports (`OrderRepositoryPort`, `EscrowPort`, `VaultPort`, `NotificationPort`, `X402Port`), refactoring 15 existing files that contain `any` references, unifying the negotiation band to the required 82%–100% floor, and adding strict Zod input validation schemas across all Server Actions.

---

## 2. Current Architecture vs. Target Hexagonal Architecture

### 2.1 Current Layer Topology & Architectural Boundaries

```
Current Coupled Topology:
┌────────────────────────────────────────────────────────────────────────┐
│ Presentation & Route Handlers                                          │
│  - app/actions/*.ts (Direct Supabase mutations + Viem calls)          │
│  - app/api/chat/route.ts & lib/agent/tools.ts (1085 lines SQL + AI)    │
│  - components/**/*.tsx (Embedded rate conversions and status switches) │
├────────────────────────────────────────────────────────────────────────┤
│ Fragmented Utilities & Adapters                                        │
│  - lib/settlement/* (Worker signer + EIP-1167 contract calls + ABI)    │
│  - lib/notify/index.ts (Hardcoded Twilio/WhatsApp HTTP fetches)        │
│  - lib/celo.ts, lib/pricing.ts, lib/currency.ts (Mixed math & Viem)    │
│  - lib/supabase/* (Server / Admin / Route Supabase clients)            │
└────────────────────────────────────────────────────────────────────────┘
```

```
Target Hexagonal Architecture (DDD / Clean Architecture):
┌────────────────────────────────────────────────────────────────────────┐
│ Presentation Layer                                                     │
│  - Next.js App Router (RSC, Client Components)                        │
│  - Server Actions (Thin input parse -> Use Case dispatch -> Response) │
│  - Route Handlers (HTTP 402 x402 endpoint, SIWE Auth, AI Chat, PEF)   │
├────────────────────────────────────────────────────────────────────────┤
│ Application Layer (Use Cases & DTOs)                                   │
│  - CheckoutCartUseCase, AuthorizeOrderUseCase, PrepareEscrowUseCase    │
│  - RecordDepositUseCase, ReleaseEscrowUseCase, AdvanceFulfillUseCase   │
│  - DeliveryVaultUseCase, BusinessIntelligenceUseCase, SettleX402UseCase│
│  - Zod Schemas on every input boundary                                 │
├────────────────────────────────────────────────────────────────────────┤
│ Domain Layer (Pure TypeScript, Zero I/O, Invariants Enforced)          │
│  - Aggregates & Entities: Order, Offer, Product, Store, DeliveryVault  │
│  - Value Objects: WeiAmount (18 dec), NegotiationBand (82%-100%), Role │
│  - Domain Events: OrderFunded, OrderSettled, DeliveryVaultEncrypted    │
│  - Ports (Abstract Interfaces): Repository, Escrow, Vault, Notify, x402│
├────────────────────────────────────────────────────────────────────────┤
│ Infrastructure Layer (Adapters implementing Domain Ports)              │
│  - Supabase Adapters (OrderRepo, CatalogRepo, ProfileRepo)             │
│  - Celo Web3 Adapter (LanarkEscrow EIP-1167 Clones, Viem PublicClient) │
│  - AES-256-GCM Vault Adapter (Keccak-256 Salted Hashing + Zero-PII)   │
│  - Open-Source ARC Webhook & Event Attestation Adapter                 │
│  - MoonPay PayBox x402 Adapter (HTTP 402, X-PAYMENT verification)      │
└────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Boundary Violations Cataloged

1. **Direct Database Mutation in Server Actions**:
   - `app/actions/orders.ts:156-164`: Direct update of `orders` table bypassing domain state machine validations.
   - `app/actions/settlement.ts:111-115, 208-212`: Directly invokes `createAdminClient().from("orders").update(...)`.
2. **Infrastructure Logic Embedded in AI Agent Tools**:
   - `lib/agent/tools.ts:89-97, 680-710, 995-1010`: Direct SQL strings, PostgREST filtering, and raw `deps.supabase.rpc(...)` calls inside tool execution callbacks.
3. **Hardcoded External Vendors in Infrastructure**:
   - `lib/notify/index.ts:64-111`: Hardcoded external requests to `api.twilio.com` and `graph.facebook.com` without port abstraction or open-source ARC Webhook fallback.
4. **Presentation Layer Performing Currency / Domain Math**:
   - `components/offer-form.tsx:16`: `const usdRate = product.currency === "COP" ? 4000 : 1` hardcodes rate calculation in UI instead of consuming domain pricing services.
   - `components/state-board.tsx:47-64` and `components/dashboard/shopkeeper.tsx:36-47`: Ad-hoc duplicated status mapping dictionaries with missing cases (`escrowed`, `settled`).

---

## 3. Domain Ports & Interface Contracts

To achieve inversion of control, all infrastructure dependencies must implement pure TypeScript port interfaces defined in the domain/application boundary.

### 3.1 `OrderRepositoryPort`
```typescript
// lib/domain/ports/order-repository.port.ts
import type { Order, OrderItem, OrderStatus, FulfillmentStatus } from "@/lib/domain/entities/order";
import type { Address } from "viem";

export interface CreateOrderParams {
  clientId: string;
  shopkeeperId: string;
  storeId?: string;
  source: "direct" | "offer" | "agent";
  amountWei: bigint;
  totalWei: bigint;
  shippingAddress?: string;
  deliveryAddressHash?: string;
  purchaseRef: string;
  items: Array<{
    productId: string;
    quantity: number;
    unitPriceCents: number;
    currency: string;
    unitPriceWei: bigint;
    titleSnapshot: string;
  }>;
}

export interface OrderRepositoryPort {
  findById(orderId: string): Promise<Order | null>;
  findByOrderRef(orderRef: string): Promise<Order | null>;
  findActiveByShopkeeper(shopkeeperId: string): Promise<Order[]>;
  findActiveByClient(clientId: string): Promise<Order[]>;
  createOrder(params: CreateOrderParams): Promise<Order>;
  updateStatus(
    orderId: string,
    status: OrderStatus,
    metadata?: { txHash?: string; depositTxHash?: string; releaseTxHash?: string; escrowAddress?: Address }
  ): Promise<void>;
  updateFulfillmentStatus(
    orderId: string,
    fulfillmentStatus: FulfillmentStatus,
    actorId: string
  ): Promise<void>;
}
```

### 3.2 `EscrowPort`
```typescript
// lib/domain/ports/escrow.port.ts
import type { Address, Hex } from "viem";

export enum EscrowOnChainState {
  Created = 0,
  Funded = 1,
  Released = 2,
  Refunded = 3,
  Disputed = 4,
  Resolved = 5,
}

export interface EscrowDeploymentResult {
  escrowAddress: Address;
  txHash: Hex | null;
  orderRef: Hex;
  isExisting: boolean;
}

export interface EscrowReleaseResult {
  txHash: Hex;
  escrowAddress: Address;
  releasedAmountWei: bigint;
  feeAmountWei: bigint;
}

export interface EscrowPort {
  predictEscrowAddress(orderId: string): Promise<Address>;
  getEscrowForOrder(orderId: string): Promise<Address | null>;
  createEscrow(params: {
    orderId: string;
    buyer: Address;
    seller: Address;
    amountWei: bigint;
    deadlineSeconds?: number;
  }): Promise<EscrowDeploymentResult>;
  readEscrowState(escrowAddress: Address): Promise<{
    state: EscrowOnChainState;
    balanceWei: bigint;
    buyer: Address;
    seller: Address;
    amountWei: bigint;
    token: Address;
  }>;
  releaseEscrow(orderId: string): Promise<EscrowReleaseResult>;
}
```

### 3.3 `VaultPort` (Zero-PII Encrypted Delivery Vault)
```typescript
// lib/domain/ports/vault.port.ts
export interface RawDeliveryProfile {
  recipientName: string;
  streetAddress: string;
  city: string;
  departmentState: string;
  postalCode?: string;
  e164Phone: string;
  deliveryNotes?: string;
}

export interface EncryptedVaultRecord {
  vaultId: string;
  userSalt: string;
  addressHash: string; // keccak256(userSalt || normalizedAddress)
  contactHash: string; // keccak256(userSalt || normalizedPhone)
  ciphertext: string;  // AES-256-GCM hex/base64
  iv: string;          // 12-byte IV
  authTag: string;     // 16-byte auth tag
  createdAt: string;
}

export interface MaskedDeliveryProfile {
  addressSummary: string; // "Dirección guardada ✓"
  maskedPhone: string;    // "+57 *** ** 40"
  hasInstructions: boolean;
}

export interface VaultPort {
  hashIdentifier(userSalt: string, rawValue: string): string;
  encryptProfile(userId: string, profile: RawDeliveryProfile): Promise<EncryptedVaultRecord>;
  decryptProfile(record: EncryptedVaultRecord, requestingUserId: string, requestingRole: string): Promise<RawDeliveryProfile>;
  getMaskedProfile(record: EncryptedVaultRecord): MaskedDeliveryProfile;
}
```

### 3.4 `NotificationPort` (Configurable ARC Webhook & Event Attestation)
```typescript
// lib/domain/ports/notification.port.ts
export type NotificationEventType =
  | "order_accepted"
  | "order_preparing"
  | "order_dispatched"
  | "order_delivered"
  | "order_funded"
  | "order_settled";

export interface NotificationPayload {
  orderId: string;
  purchaseRef: string;
  eventType: NotificationEventType;
  recipientUserId: string;
  destinationPhoneMasked?: string;
  metadata?: Record<string, unknown>;
}

export interface NotificationResult {
  ok: boolean;
  channel: "arc_webhook" | "sse_webpush" | "onchain_attestation" | "skipped";
  providerRef?: string;
  error?: "provider_not_configured" | string;
}

export interface NotificationPort {
  dispatchNotification(payload: NotificationPayload): Promise<NotificationResult>;
}
```

### 3.5 `X402Port` (MoonPay PayBox Compatible x402 Plugin)
```typescript
// lib/domain/ports/x402.port.ts
import type { Address } from "viem";

export interface X402PaymentChallenge {
  x402Version: "1.0";
  tokenAddress: Address;
  symbol: "USDm";
  chainId: 42220;
  amountWei: string; // 18-decimal numeric string
  payeeAddress: Address;
  escrowAddress?: Address;
  orderId: string;
  memo: string;
  expiresAt: number;
}

export interface X402PaymentProof {
  txHash: `0x${string}`;
  orderId: string;
  payerAddress: Address;
}

export interface X402Port {
  buildChallenge(orderId: string): Promise<X402PaymentChallenge>;
  verifyPaymentProof(challenge: X402PaymentChallenge, proof: X402PaymentProof): Promise<{
    verified: boolean;
    onChainState: number;
    error?: string;
  }>;
}
```

---

## 4. SIWE Auth, Role Enforcement & Session Handling

### 4.1 Current SIWE Implementation
- **Nonce Store (`lib/auth/nonce-store.ts`)**: Server-issued 48-hex single-use nonces backed by `public.auth_nonces` table with in-memory fallback. Nonces have a 5-minute TTL (`NONCE_TTL_MS = 300_000`) and are atomically consumed via conditional update `WHERE used_at IS NULL AND expires_at > now()`.
- **Signature Verification (`app/api/auth/wallet/route.ts:98-118`)**: Dual-mode verification using Viem `verifyMessage`:
  1. ECDSA EOA verification.
  2. Fallback to `publicClient().verifyMessage` for EIP-1271 (Smart Contract Accounts) and ERC-6492 counterfactual signatures.
- **Session Minting (`app/api/auth/wallet/route.ts:227-251`)**: Generates Supabase magic link via `admin.auth.admin.generateLink` and verifies with `supabase.auth.verifyOtp` to establish secure session cookies.

### 4.2 Role Enforcement & Role-Locking Analysis
- **Role Model**: `lib/types.ts:1` defines:
  ```typescript
  export type Role = "client" | "shopkeeper";
  ```
  **Gap**: `SystemWorker` and `Admin` are required by `.agents/rules/01-lanark-pef-domain.md` and R1, but are not represented in the `Role` union type or database constraints.
- **Vendor-Lock / Role Immutability**:
  - In `app/api/auth/wallet/route.ts:211-220`, if an existing profile has `role !== requestedRole`, sign-in rejects with `{ ok: false, error: 'Role change forbidden' }` (HTTP 403).
  - In `sql/disable_role_update.sql:11-26`, PostgreSQL trigger `trg_profiles_prevent_role_update` forbids any update to `profiles.role` once `role_locked = true`.
  - In `app/actions/auth.ts:25-33`, `setRole` checks `existing?.role && existing.role !== role` and forbids alterations.
- **Server Actions Role Gating**:
  - Shopkeeper routes check `profile?.role === "shopkeeper"` (e.g. `app/actions/products.ts:43`).
  - Client actions check `order.client_id === user.id` (e.g. `app/actions/orders.ts:33`).
  - **Self-Trading Prevention**: `app/actions/offers.ts:50` validates `product.shopkeeper_id !== user.id`. However, cart checkout (`sql/2026_06_20_checkout_cart_authoritative.sql`) relies on shopkeeper grouping and lacks an explicit assert preventing a merchant from checking out their own product lines.

---

## 5. Pricing Math, Decimals & Negotiation Band Guardrails

### 5.1 Single Source of Truth & 18-Decimal Wei Invariant
- **Settlement Asset**: Canonical Mento Dollar on Celo Mainnet (`0x765DE816845861e75A25fCA122bb6898B8B1282a`), returning `symbol() == "USDm"` and `decimals() == 18` (verified in `docs/CHAIN_FACTS.md:14`).
- **Precision Functions**:
  - `USDMToWei(amount)` in `lib/celo.ts:139-142` uses Viem `parseUnits(typeof amount === "number" ? amount.toFixed(18) : amount, 18)`.
  - `productUnitPriceWei` in `lib/pricing.ts:69-85` derives 18-decimal wei authoritatively.
- **COPm Conversion**:
  - `COP_PER_USD = 4000` (`lib/pricing.ts:17-20`), user-overridable via `NEXT_PUBLIC_COP_PER_USD`.
  - Display projection handled in `lib/currency.ts` (`USDMWeiToCop`, `formatCopm`).

### 5.2 Negotiation Band Inconsistency (Critical Finding)
A key architectural discrepancy exists in negotiation logic:
- In `lib/agent/tools.ts:575`:
  ```typescript
  const floorWei = (listWei * BigInt(82)) / BigInt(100);
  ```
  The AI Agent enforces the required **82% to 100%** band, refusing offers below 82% or above 100%.
- In `app/actions/offers.ts:60`:
  ```typescript
  if (amountWei < (floorWei * BigInt(90)) / BigInt(100)) {
  ```
  The Server Action enforces a **90%** floor, rejecting valid 82% offers placed by users!
- In `app/api/chat/route.ts:71`:
  System prompt informs the LLM: `"An offer must be between 82% and 100% of the listed USDM price"`.
- **Target Fix**: Unify all offer evaluation logic into a pure domain Value Object `NegotiationBand` with invariant:
  $$\text{floorWei} = \lfloor \text{listWei} \times 82 / 100 \rfloor \le \text{offerWei} \le \text{listWei}$$

---

## 6. TypeScript Health, Type Suppressions & Zod Audit

### 6.1 Compilation Status (`npx tsc --noEmit`)
- **Result**: Exited with code `0`, 0 errors.
- **Root Orphan File**: `/home/jonesh/project-web/lanark-marketplace/pricing.ts` is an accidental duplicate of `lib/pricing.ts`. It was patched with `import { USDMToWei } from "./lib/celo"` to satisfy compilation, but must be scheduled for removal to prevent dual-maintenance drift.

### 6.2 Suppressions (`@ts-ignore`, `@ts-expect-error`)
- Exhaustive grep search across all `.ts` and `.tsx` files returned **0** occurrences of `@ts-ignore` or `@ts-expect-error`.

### 6.3 `any` Inventory Across Existing Files
Grep search identified **47 occurrences of `any`** across 15 files:

| File Path | Line Numbers | Pattern Observed | Remediation Strategy |
|---|---|---|---|
| `app/actions/offers.ts` | L101, L115, L126 | `(offer as any).products`, `(ierr as any).code` | Type Supabase join response with explicit relational DTO |
| `app/api/shopping-list/route.ts` | L25 | `supabase: any` | Replace with `SupabaseClient` from `@supabase/supabase-js` |
| `app/cart/page.tsx` | L65, L80 | `as any[]` | Define `CartItemWithProduct` and `StoreSummary` types |
| `app/favorites/page.tsx` | L24 | `(favs ?? []) as any[]` | Define `FavoriteWithProduct` type |
| `components/auth/wallet-sign-in.tsx` | L25 | `let appKit: any = null` | Type with `ReturnType<typeof useAppKit>` or AppKit instance |
| `components/chat-ui.tsx` | L64, L248, L252, L253, L257, L264, L282 | `message: any`, `(p: any) =>` | Use Vercel AI SDK `UIMessage` / `ToolInvocation` types |
| `components/dashboard/client.tsx` | L84, L129, L130, L132 | `(o as any).products`, `(o as any).purchase_ref` | Type `ClientOrderView` including relations |
| `components/dashboard/shopkeeper.tsx` | L290 | `(o as any).products?.title` | Type `ShopkeeperOrderView` |
| `components/providers/reown-provider.tsx` | L43, L50 | `(window as any).__reownAppKitInitialized` | Extend `Window` interface in global declaration file |
| `components/state-board.tsx` | L41, L83, L159, L173 | `pickTitle(rel: any)`, `catch (e: any)` | Type `ProductRelation` and use `catch (e: unknown)` |
| `components/ui/auto-rail.tsx` | L25 | `let carousel: any = null` | Type with Embla carousel instance type |
| `components/wallet/manage.tsx` | L90 | `let appKit: any = null` | Type with AppKit instance |
| `hooks/use-voice-input.ts` | L35, L38, L39, L100, L109, L181 | `SpeechRecognition: any`, `(event: any)` | Extend `Window` with Web Speech API definitions |
| `lib/agent/tools.ts` | L129, L174, L573, L665, L692, L702, L744, L745, L881, L978, L982 | `(p: any) =>`, `(order as any)`, `(err: any)` | Strong type bindings on Supabase query results and errors |
| `lib/x402.ts` | L49, L76 | `let body: any = null`, `normalizePaymentSpec(spec: any)` | Use `unknown` and Zod schema parsing |

### 6.4 Zod Schema Coverage Audit
- **Compliant**: `app/api/auth/wallet/route.ts` (`Body`), `app/api/pef/route.ts` (`Body`), `app/actions/products.ts` (`ProductInput`), `app/actions/profile.ts` (`ProfileInput`, `PhoneInput`), `lib/agent/tools.ts` (`inputSchema` on tools).
- **Missing Zod Validation**:
  - `app/actions/checkout.ts`: `checkoutCart(shippingAddress: string)` and `authorizeOrder(orderId: string)`.
  - `app/actions/orders.ts`: `confirmOrder(orderId: string)` and `advanceFulfillment(orderId, action)`.
  - `app/actions/settlement.ts`: `prepareSettlement(orderId)`, `recordDeposit(orderId, txHash)`, `stageDepositTx(orderId, txHash)`, `releaseOrder(orderId)`.
  - `app/actions/offers.ts`: `decideOffer(offerId, decision)`.
  - `app/actions/products.ts`: `toggleProductActive(productId, active)`, `deleteProduct(productId)`.

---

## 7. Concrete File Architecture & Migration Plan

### 7.1 Proposed Directory Structure (`lib/domain/`, `lib/application/`, `lib/infrastructure/`)

```
lib/
├── domain/                         # Pure business logic, zero external deps
│   ├── entities/
│   │   ├── order.ts                # Order aggregate & status state machine
│   │   ├── offer.ts                # Offer entity
│   │   ├── product.ts              # Product catalog entity
│   │   └── delivery-vault.ts       # Zero-PII delivery vault entity
│   ├── value-objects/
│   │   ├── wei-amount.ts           # 18-decimal bigint math & conversions
│   │   ├── negotiation-band.ts     # 82%-100% floor/ceiling invariants
│   │   ├── user-role.ts            # Client | Shopkeeper | SystemWorker | Admin
│   │   └── evm-address.ts          # Checksummed address validation
│   └── ports/
│       ├── order-repository.port.ts
│       ├── escrow.port.ts
│       ├── vault.port.ts
│       ├── notification.port.ts
│       └── x402.port.ts
│
├── application/                    # Use Cases, Orchestration, DTOs
│   ├── use-cases/
│   │   ├── checkout-order.use-case.ts
│   │   ├── prepare-escrow.use-case.ts
│   │   ├── record-deposit.use-case.ts
│   │   ├── release-escrow.use-case.ts
│   │   ├── advance-fulfillment.use-case.ts
│   │   ├── place-offer.use-case.ts
│   │   ├── delivery-vault.use-case.ts
│   │   └── business-intelligence.use-case.ts
│   └── dtos/
│       └── validation.schemas.ts   # Unified Zod schemas for all actions/APIs
│
├── infrastructure/                 # Adapters implementing Ports
│   ├── persistence/
│   │   ├── supabase-order.repository.ts
│   │   └── supabase-vault.repository.ts
│   ├── blockchain/
│   │   ├── viem-celo-escrow.adapter.ts
│   │   └── escrow-event-watcher.ts
│   ├── security/
│   │   └── aes-gcm-vault.adapter.ts
│   ├── notifications/
│   │   └── arc-webhook.adapter.ts
│   └── payment/
│       └── x402-moonpay.adapter.ts
```

### 7.2 File Operations Summary

| Operation | Source File | Destination / Action | Rationale |
|---|---|---|---|
| **Delete** | `pricing.ts` | `rm pricing.ts` | Eliminates root orphan duplicate of `lib/pricing.ts` |
| **Preserve** | `lib/format.ts` | Keep untouched | Rule 6 mandatory constraint |
| **Refactor** | `app/actions/offers.ts` | Add Zod schema, align to 82%–100% band, remove `any` | Comply with R1 pricing guardrail and strict typing |
| **Refactor** | `app/actions/settlement.ts` | Delegate to `PrepareEscrowUseCase` & `ReleaseEscrowUseCase` | Decouple Server Action from direct DB/worker mutation |
| **Refactor** | `app/actions/checkout.ts` | Add Zod validation, integrate `delivery_vault` | Zero-PII compliance |
| **Refactor** | `lib/notify/index.ts` | Implement `NotificationPort`, add ARC webhook fallback | Comply with R5 zero Twilio SMS requirement |
| **Refactor** | `lib/x402.ts` | Add MoonPay PayBox format, 18-dec wei, remove `any` | Comply with R2 |
| **Create** | `sql/2026_10_17_delivery_vault.sql` | New idempotent migration | Supports AES-256-GCM Zero-PII `delivery_vault` table |
| **Create** | `lib/domain/**/*` | New core domain files | Enforces Hexagonal Architecture boundaries |

### 7.3 Risk Matrix & Mitigation

| Risk | Severity | Mitigation Strategy |
|---|---|---|
| **Breaking existing UI imports** | High | Retain backward-compatible wrapper exports in `app/actions/*` while delegating implementation to use cases. |
| **Dual Pricing Drift** | High | All conversions routed through `WeiAmount` and `NegotiationBand` value objects; remove orphan root `pricing.ts`. |
| **On-Chain Escrow Desynchronization** | Critical | Enforce that order status transitions to `escrowed` or `settled` strictly when verified by `readEscrowState` on-chain (`state >= 1` or `state == 2`). |
| **Secret Leaks / PII Disclosure** | Critical | Use `AES-256-GCM` in `delivery_vault` with salted `keccak256(userSalt \|\| normalized)` digests; never log or serialize decrypted delivery profiles. |
