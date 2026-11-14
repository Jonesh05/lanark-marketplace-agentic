# Specification Mining Report: Payment Processing, On-Chain Escrow/PEF Settlement, and Zero-PII Delivery Vault

**Document**: `analysis.md`  
**Date**: 2026-10-16  
**Author**: Specification Miner (`miner_survey_payment`)  
**Workspace**: `/home/jonesh/project-web/lanark-marketplace`  
**Parent Orchestrator**: `cb393fc7-1e92-4b86-841c-a5761a3d39a6`  
**Scope**:  
1. Payment Processing & Dual-Mode x402 Plugin (MoonPay PayBox compatible, HTTP 402 Payment Required, `accepts` specification, `X-PAYMENT` proof verification, `lib/x402.ts`, `app/api/x402/*`).  
2. On-Chain `LanarkEscrow` (EIP-1167 clone) & `PEF` (Proof of Exchange & Fulfillment) settlement (`contracts/LanarkEscrow.sol`, `contracts/LanarkEscrowFactory.sol`, `lib/settlement/escrow.ts`, `lib/celo.ts`, state machine `State.Created=0`, `State.Funded=1`, `State.Released=2`, event signatures, and elimination of `BUG-1`: `sin tx`, `EN LIQUIDACIÓN`, `PAGO EN CURSO`).  
3. Zero-PII Encrypted Delivery Vault (`delivery_vault`): AES-256-GCM symmetric encryption for delivery address, phone number, notes; salted keccak256 hashes (`address_hash`, `contact_hash` via `keccak256(userSalt || normalized)`); additive idempotent SQL migration in `sql/`; role-locked server actions for decrypting data with masked UI defaults.

---

## Features Discovered

| # | Category | Feature | Description | Inputs | Outputs | Error Behavior | Discovered Via |
|---|----------|---------|-------------|--------|---------|----------------|----------------|
| 1 | Payment / x402 | HTTP 402 Payment Challenge | Emits standard HTTP `402 Payment Required` with JSON specifications for unpaid/unverified orders | Request without `X-PAYMENT` header to `/api/x402/settle` or `/api/x402/order/[id]` | HTTP 402 with `{ x402Version: "1.0", accepts: [...] }` | 404 if order does not exist; 400 if order is already settled/invalid | `ORIGINAL_REQUEST.md:21,44`, `lib/x402.ts`, standards audit |
| 2 | Payment / x402 | `accepts` Requirements Format | Specifies required network (Celo `42220`), token (`USDm` `0x765DE816845861e75A25fCA122bb6898B8B1282a`), 18-decimal wei amount, and escrow/payee | Order record (`id`, `total_USDM_wei`, `escrow_address`) | Standard JSON array of payment requirement objects (MoonPay PayBox compatible) | Throws if order total <= 0 or token address invalid | `ORIGINAL_REQUEST.md:21,44`, `lib/celo.ts`, Celo standards |
| 3 | Payment / x402 | `X-PAYMENT` Header Verification | Parses and validates on-chain payment proof transmitted in `X-PAYMENT` header or body | `X-PAYMENT` header containing txHash or signed JSON payload | HTTP 200 with verified payment receipt & fulfillment details | HTTP 402 with payment challenge if missing/invalid; HTTP 422 if tx reverted/underfunded | `ORIGINAL_REQUEST.md:21,44`, `lib/x402.ts`, Viem receipts |
| 4 | Payment / x402 | Dual-Mode Payment Router | Selects between In-App Reown Wagmi flow (`useSettleOrder`) and Autonomous Agent x402 M2M flow | Calling context (browser session vs. API client with HTTP headers) | Dispatches to interactive wallet sign or automated verification | Returns typed failure if session missing and no x402 headers provided | `ORIGINAL_REQUEST.md:21`, `hooks/use-settle-order.ts`, `app/actions/settlement.ts` |
| 5 | Payment / x402 | Strict Typing & Zod Parsing in `lib/x402.ts` | Complete elimination of `any` types; Zod schema validation of external payment specs | Untrusted JSON payloads from external x402 services/webhooks | Strictly validated `X402PaymentSpec` and `X402PaymentChallenge` | Zod parse exception wrapped in typed `{ ok: false, error }` | `lib/x402.ts:49,76`, Constitution § 2 |
| 6 | Escrow / PEF | EIP-1167 Deterministic Clone Deployment | Computes deterministic CREATE2 address and deploys minimal proxy clone per order with `salt = orderRef` | `orderId` (UUID) -> `bytes32 orderRef`, `buyer`, `seller`, `amountWei`, `deadline` | Deployed clone address matching `computeEscrowAddress` | Reverts `EscrowExists()` if clone already deployed for `orderRef` | `contracts/LanarkEscrowFactory.sol:81-118`, `lib/settlement/escrow.ts:83-141` |
| 7 | Escrow / PEF | `LanarkEscrow` Deposit Flow | Buyer deposits exact `amount` of ERC-20 `USDm` into escrow clone; updates state `Created (0) -> Funded (1)` | `deposit()` call by `msg.sender == buyer` | Emits `Deposited` on clone and re-emits on factory sink | Reverts `Unauthorized()`, `InvalidState()`, `DepositExpired()`, or `InvalidDepositAmount()` | `contracts/LanarkEscrow.sol:123-137`, `docs/CHAIN_FACTS.md:276-289` |
| 8 | Escrow / PEF | `LanarkEscrow` Release Flow | Releases 99% of funds to seller and 1% fee (100 bps) to `LanarkFeeCollector`; updates state `Funded (1) -> Released (2)` | `release()` call by `buyer`, `seller`, or `arbiter` | Emits `Released` on clone & factory; transfers token balances | Reverts `Unauthorized()` or `InvalidState(State.Funded, state)` | `contracts/LanarkEscrow.sol:142-154`, `docs/CHAIN_FACTS.md:379` |
| 9 | Escrow / PEF | `LanarkEscrow` Refund Flow | Returns 100% of escrowed funds to buyer | `refund()` call by `arbiter` anytime, or by `buyer` after `deadline` | Emits `Refunded`; transfers `amount` to buyer; sets `State.Refunded (3)` | Reverts `RefundNotAvailable()` if caller unauthorized or before deadline | `contracts/LanarkEscrow.sol:158-170`, `test/LanarkEscrow.t.sol:64-83` |
| 10 | Escrow / PEF | `LanarkEscrow` Dispute & Resolution | Arbiter partitions funds between buyer and seller; protocol fee applies strictly to seller gross | `raiseDispute()` by buyer/seller; `resolveDispute(buyerAmt, sellerGross)` by arbiter | Emits `Disputed` / `Resolved`; splits funds accordingly; sets `State.Resolved (5)` | Reverts `InvalidSplit()` if `buyerAmt + sellerGross != amount` | `contracts/LanarkEscrow.sol:172-197`, `test/LanarkEscrow.t.sol:85-107` |
| 11 | Escrow / PEF | Factory Event Sink Indexing | Centralizes all clone lifecycle events through single factory contract (`0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`) | Clone callback (`emitDeposited`, `emitReleased`, `emitRefunded`, `emitDisputed`, `emitResolved`) | Factory emits indexed events with `(orderRef, escrow, ...)` | Reverts `UnknownEscrow()` if caller is not the registered clone for `orderRef` | `contracts/LanarkEscrowFactory.sol:121-152`, `docs/CHAIN_FACTS.md:284-289` |
| 12 | Escrow / PEF | Elimination of Fake/Optimistic States (`BUG-1`) | Forbids transitioning orders to `awaiting_settlement`, `funded`/`escrowed`, or `settled` without on-chain reality | Database order state transitions in server actions and API routes | Strict state parity between database `orders.status` and on-chain `state()` | Rejects optimistic mutations; returns typed error if escrow not verified | `ORIGINAL_REQUEST.md:21,46`, `docs/DOM_AUDIT_BASELINE.md:303-331` |
| 13 | Delivery Vault | AES-256-GCM Symmetric Encryption | Encrypts raw delivery address, phone, recipient name, notes using authenticated encryption | Plaintext JSON object, 32-byte master key, random 12-byte IV | Hex/base64 ciphertext, IV, and 16-byte authentication tag | Throws on missing encryption key or corrupt ciphertext | `ORIGINAL_REQUEST.md:24,45`, `lib/crypto/vault.ts` (to be specified) |
| 14 | Delivery Vault | Salted Keccak256 PII Hashing | Computes collision-resistant, non-reversible hashes of normalized delivery identifiers | `userSalt` (32 bytes), normalized address string, normalized E.164 phone string | `address_hash`, `contact_hash` via `keccak256(userSalt \|\| normalized)` | Fails if input is empty or salt is under 16 bytes | `ORIGINAL_REQUEST.md:24,45`, `.agents/rules/lanark-core.md:13` |
| 15 | Delivery Vault | Additive Idempotent SQL Schema | Provides table `delivery_vault` with party-scoped RLS and foreign-key bindings to `orders` | PostgreSQL migration script in `sql/` | Creates table, indexes, RLS policies, and additive order columns idempotently | Fails if non-additive destructive commands (`DROP TABLE`, `ALTER COLUMN TYPE`) are run | `ORIGINAL_REQUEST.md:24`, `sql/` conventions |
| 16 | Delivery Vault | Role-Locked Decryption Server Action | Mediates decryption of delivery records strictly for authorized buyers, bound shopkeepers, or arbiter | `orderId`, authenticated session credentials | Decrypted delivery profile for legitimate recipient; masked summary otherwise | Returns `{ ok: false, error: "unauthorized" }` for unauthorized callers | `ORIGINAL_REQUEST.md:24`, `.agents/rules/lanark-core.md:14` |
| 17 | Delivery Vault | UI Masked Defaults | Formats phone and delivery addresses into privacy-preserving display labels by default | E.164 phone string, delivery address string | Phone masked as `+57 *** ** 40`; address rendered as `"Dirección guardada ✓"` | Returns placeholder if input is null or malformed | `ORIGINAL_REQUEST.md:24`, `.agents/rules/lanark-core.md:16` |

---

## Edge Cases

| # | Feature | Input | Observed Behavior |
|---|---------|-------|-------------------|
| 1 | `x402` Challenge | Order total is `0` or negative | Server action / route handler rejects order creation with `El total de la orden no es válido`, preventing zero-amount 402 challenges. |
| 2 | `x402` Challenge | Unsupported token requested | System rejects with 400 Bad Request; LANARK strictly enforces Celo Mainnet `USDm` (`0x765DE816845861e75A25fCA122bb6898B8B1282a`). |
| 3 | `X-PAYMENT` Proof | Malformed txHash (not 32 bytes hex) | Regex validation fails (`/^0x[0-9a-fA-F]{64}$/`); returns HTTP 400 with `Hash de transacción inválido`. |
| 4 | `X-PAYMENT` Proof | Transaction succeeded but target contract was wrong (e.g. transfer to EOA instead of escrow) | Event decoder fails to find `Deposited(orderRef, buyer, amount)` on the expected escrow clone; returns HTTP 422 Unprocessable Entity. |
| 5 | `X-PAYMENT` Proof | Transaction succeeded but deposited amount was less than required `amountWei` | On-chain contract reverts (`InvalidDepositAmount()`); receipt status is `0` (reverted); verification returns `{ verified: false, error: "transaction_reverted" }`. |
| 6 | `X-PAYMENT` Proof | Re-submitting valid `X-PAYMENT` on already `escrowed` or `settled` order | Idempotency handler detects order already `escrowed`/`settled` and returns HTTP 200 with existing order status without re-running mutations. |
| 7 | Escrow `deposit()` | Buyer attempts deposit after `deadline` | Smart contract call reverts with `DepositExpired()`; funds never leave buyer wallet. |
| 8 | Escrow `deposit()` | Non-buyer wallet attempts `deposit()` | Smart contract call reverts with `Unauthorized()`; only configured `buyer` address can fund. |
| 9 | Escrow `release()` | Called when clone is in `State.Created (0)` (unfunded) | Smart contract call reverts with `InvalidState(State.Funded, State.Created)`. |
| 10 | Escrow `release()` | Called by arbitrary third-party wallet | Smart contract call reverts with `Unauthorized()`; `msg.sender` must be `buyer`, `seller`, or `arbiter`. |
| 11 | Escrow `refund()` | Buyer calls `refund()` before `deadline` expires | Smart contract call reverts with `RefundNotAvailable()`. Only `arbiter` can refund before deadline. |
| 12 | Escrow `resolveDispute()` | Arbiter specifies `buyerAmount + sellerGross != amount` | Smart contract call reverts with `InvalidSplit()`. Total payout must exactly equal escrowed principal. |
| 13 | Delivery Vault | Bare keccak256 attempted without user salt | Verification rejects bare hash; enforcing `keccak256(userSalt || normalized)` prevents dictionary recovery of low-entropy addresses/phones. |
| 14 | Delivery Vault | Ciphertext tampered with (single bit flipped in ciphertext or auth tag) | Node.js `crypto.createDecipheriv` throws `Unsupported state or unable to authenticate data`; decrypt server action returns `{ ok: false, error: "decryption_failed" }`. |
| 15 | Delivery Vault | Shopkeeper attempts to decrypt delivery details for order in `preinscribed` or `pending` (unpaid) state | Role-locked server action blocks access (`order must be escrowed or shipped before merchant may access delivery details`). |
| 16 | Multi-Item Cart Checkout | Multi-item direct checkout where `orders.product_id` is null | Projection must join `order_items` and derive human title summary (e.g. `"3 artículos (Trinis)"` or first product title + `+N más`), eliminating `"—"` or generic `"Order"`. |

---

## Detailed Specification: 1. Payment Processing & Dual-Mode x402 Plugin

### 1.1 Architecture & Flow Overview

The payment architecture operates in **Dual Mode**:
1. **In-App Reown Wallet Mode (`useSettleOrder`)**: For interactive human shoppers connecting via MetaMask, MiniPay, Valora, or WalletConnect. The client initiates `prepareSettlement(orderId)`, obtains the on-chain escrow clone address, executes standard ERC-20 `approve` and `LanarkEscrow.deposit()`, and reports the transaction hash to `recordDeposit(orderId, txHash)`.
2. **Autonomous Agent / Machine-to-Machine x402 Mode (`MoonPay PayBox Compatible`)**: For autonomous purchasing agents, external bots, or API clients. The client requests order settlement via HTTP:
   - If no payment proof is presented: returns HTTP `402 Payment Required` with standard `accepts` specification.
   - If valid `X-PAYMENT` header (or payload) is presented: validates on-chain transaction receipt and escrow state, binds the verified transaction hash, transitions order to `escrowed`, and returns HTTP 200 with order receipt.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            Dual-Mode Settlement Flow                        │
└─────────────────────────────────────────────────────────────────────────────┘

       [Client / AI Agent]                               [LANARK API]
                │                                              │
                ├─── 1. POST /api/x402/settle (orderId) ───────┤
                │    (No payment proof)                        │
                │                                              │
                │◄── 2. HTTP 402 Payment Required ─────────────┤
                │    Body: { x402Version, accepts: [...] }     │
                │    Header: PAYMENT-REQUIRED (Base64 spec)    │
                │                                              │
                ├─── 3. Sign & Execute On-Chain Tx ────────────┤
                │    Approve USDm -> LanarkEscrow.deposit()    │
                │    (Celo Mainnet 42220)                      │
                │                                              │
                ├─── 4. POST /api/x402/settle (orderId) ───────┤
                │    Header: X-PAYMENT: { txHash, ... }        │
                │                                              │
                │                                       [PublicClient]
                │                                              │
                │                                 Query receipt & escrow state
                │                                              │
                │◄── 5. HTTP 200 OK ───────────────────────────┤
                │    Body: { ok: true, status: "escrowed", tx }│
```

### 1.2 HTTP 402 Response Specification (`MoonPay PayBox Compatible`)

When an order payment is requested without valid payment proof, the endpoint MUST respond with status `402` and headers/body formatted as follows:

#### HTTP Response Headers:
```http
HTTP/1.1 402 Payment Required
Content-Type: application/json; charset=utf-8
PAYMENT-REQUIRED: <Base64-encoded-JSON-of-challenge>
Cache-Control: no-store, no-cache, must-revalidate
```

#### JSON Response Body Schema:
```json
{
  "x402Version": "1.0",
  "error": "Payment required to fund order escrow",
  "orderId": "6c6f4002-e0ab-4766-aa57-c7e069d5b2a7",
  "purchaseRef": "LNK-261016-ABCDEF",
  "accepts": [
    {
      "scheme": "exact",
      "network": "celo",
      "chainId": 42220,
      "asset": "0x765DE816845861e75A25fCA122bb6898B8B1282a",
      "symbol": "USDm",
      "decimals": 18,
      "amount": "7500000000000000000",
      "maxAmountRequired": "7500000000000000000",
      "amountHuman": "7.50",
      "payTo": "0xF09F1c183dBe05b3333d5a093bB4712F8383c71B",
      "seller": "0x55988316A0cbdb1a9993B67d0Fb88a3fBA070839",
      "escrowAddress": "0xF09F1c183dBe05b3333d5a093bB4712F8383c71B",
      "orderRef": "0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000",
      "maxTimeoutSeconds": 900,
      "expiresAt": 1793236581,
      "memo": "LANARK Order 6c6f4002-e0ab-4766-aa57-c7e069d5b2a7"
    }
  ],
  "facilitator": {
    "name": "LANARK Settlement Worker",
    "factory": "0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45",
    "feeCollector": "0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563"
  }
}
```

### 1.3 `X-PAYMENT` Proof Verification Protocol

Clients submit payment proof via the `X-PAYMENT` request header (or request body `{ paymentProof: ... }`).

#### Acceptable Formats for `X-PAYMENT`:
1. **Raw Transaction Hash**:
   ```http
   X-PAYMENT: 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
   ```
2. **JSON Object**:
   ```http
   X-PAYMENT: {"txHash":"0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e","orderId":"6c6f4002-e0ab-4766-aa57-c7e069d5b2a7"}
   ```
3. **Base64-encoded JSON** (Standard MoonPay PayBox header convention):
   ```http
   X-PAYMENT: eyJ0eEhhc2giOiIweDk2NzNiYzIyNDA5OWVlZDAzNmJmZDU1ZDQ0YTFkZTg3NjEyZjZlNDhmZWZmZGVkZmE1NGY0OTc0ODg5YTU4N2UiLCJvcmRlcklkIjoiNmM2ZjQwMDItZTBhYi00NzY2LWFhNTctYzdlMDY5ZDViMmE3In0=
   ```

#### Server-Side Verification Algorithm (`verifyPaymentProof` in `lib/x402.ts`):
1. **Parse & Format Normalization**:
   - Strip whitespace.
   - If string starts with `{`, parse as JSON; if base64 encoded, decode utf-8 and parse JSON; if starts with `0x` and length 66, treat as `{ txHash }`.
   - Validate `txHash` against `/^0x[0-9a-fA-F]{64}$/`.
2. **On-Chain Receipt Query**:
   - Call `publicClient().waitForTransactionReceipt({ hash: txHash })` (or `getTransactionReceipt`).
   - Assert `receipt.status === "success"` (value 1). If status 0, reject with `transaction_reverted`.
3. **Target Address & Event Inspection**:
   - Extract `escrowAddress` for `orderId`.
   - Parse event logs on `receipt.logs` using `ESCROW_ABI`.
   - Verify log contains event `Deposited(bytes32 indexed orderRef, address indexed buyer, uint256 amount)` where:
     - `log.address.toLowerCase() === escrowAddress.toLowerCase()`
     - `orderRef === orderRefToBytes32(orderId)`
     - `amount === BigInt(order.total_USDM_wei)`
4. **State Machine Confirmation**:
   - Query `readEscrowState(escrowAddress)`.
   - Assert `state >= 1` (`State.Funded`).
5. **Database Atomic Commit**:
   - Update `orders SET status = 'escrowed', deposit_tx_hash = txHash, tx_hash = txHash WHERE id = orderId`.
   - Insert audit row into `order_events` with `event_type = 'deposited'`.
   - Return HTTP 200:
     ```json
     {
       "ok": true,
       "status": "escrowed",
       "orderId": "6c6f4002-e0ab-4766-aa57-c7e069d5b2a7",
       "depositTxHash": "0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e",
       "explorerUrl": "https://celoscan.io/tx/0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e"
     }
     ```

### 1.4 Refactoring `lib/x402.ts` (Eliminating `any` and Enforcing Strict TypeScript)

In `lib/x402.ts:49,76`, `any` must be completely replaced with Zod schemas:

```typescript
import { z } from "zod"
import type { Address, Hex } from "viem"
import { getAddress } from "viem"

export const X402AcceptRequirementSchema = z.object({
  scheme: z.literal("exact"),
  network: z.string(),
  chainId: z.number().int(),
  asset: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  symbol: z.string(),
  decimals: z.number().int(),
  amount: z.string().regex(/^\d+$/),
  maxAmountRequired: z.string().regex(/^\d+$/),
  payTo: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  escrowAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  orderRef: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  memo: z.string().optional(),
  expiresAt: z.number().int().optional(),
})

export const X402ChallengeSchema = z.object({
  x402Version: z.string(),
  error: z.string().optional(),
  orderId: z.string().uuid(),
  purchaseRef: z.string().optional(),
  accepts: z.array(X402AcceptRequirementSchema).min(1),
})

export type X402Challenge = z.infer<typeof X402ChallengeSchema>
export type X402AcceptRequirement = z.infer<typeof X402AcceptRequirementSchema>
```

---

## Detailed Specification: 2. On-Chain LanarkEscrow (EIP-1167) & PEF Settlement

### 2.1 On-Chain Topology & Contract Verified Parameters

From `docs/CHAIN_FACTS.md` and `contracts/`:
- **Network**: Celo Mainnet (`chainId = 42220`).
- **Settlement Token**: Canonical Mento Dollar (`0x765DE816845861e75A25fCA122bb6898B8B1282a`).
  - `symbol()` = `"USDm"`.
  - `decimals()` = `18`.
- **`LanarkFeeCollector`**: `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563`.
- **`LanarkEscrowFactory`**: `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`.
- **`LanarkEscrow` Implementation**: `0x5c132fa52d2938d33cc8c49b736696267112bb23`.
- **Minimal Proxy Runtime Bytecode (45 bytes)**:
  `0x363d3d373d3d3d363d735c132fa52d2938d33cc8c49b736696267112bb235af43d82803e903d91602b57fd5bf3`
- **Protocol Fee**: `100 bps` (1.00%), capped at `MAX_FEE_BPS = 1000` (10.00%).

### 2.2 Complete Escrow State Machine Specification

The state machine in `contracts/LanarkEscrow.sol:26-33` defines 6 states:

```
                  ┌───────────────────────┐
                  │   State.Created (0)   │  (Clone initialized via factory)
                  └──────────┬────────────┘
                             │ deposit() [buyer only, block.timestamp <= deadline]
                             ▼
                  ┌───────────────────────┐
       ┌──────────┤   State.Funded (1)    ├──────────┐
       │          └───────┬───────┬───────┘          │
       │ release()        │       │ refund()         │ raiseDispute()
       │ [buyer, seller,  │       │ [arbiter anytime,│ [buyer or seller]
       │  arbiter]        │       │  buyer if expired]
       ▼                  │       ▼                  ▼
┌──────────────┐          │ ┌───────────────┐ ┌───────────────┐
│ Released (2) │          │ │ Refunded (3)  │ │ Disputed (4)  │
└──────────────┘          │ └───────────────┘ └───────┬───────┘
  (Net to seller,         │                           │ resolveDispute(buyerAmt, sellerGross)
   1% fee to collector)   │                           │ [arbiter only]
                          │                           ▼
                          │                   ┌───────────────┐
                          │                   │ Resolved (5)  │
                          │                   └───────────────┘
```

#### State Definitions & Constraints:
1. **`State.Created (0)`**:
   - Set when `LanarkEscrowFactory.createEscrow` clones the implementation and invokes `initialize(...)`.
   - Invariants: Escrow holds `0` tokens. `buyer`, `seller`, `amount`, `deadline`, and `orderRef` are immutable.
2. **`State.Funded (1)`**:
   - Set when `buyer` calls `deposit()`.
   - Invariants: Exactly `amount` base units of `USDm` are held in the clone contract. Token delta is strictly checked (`token.balanceOf(address(this)) - beforeBalance == amount`).
3. **`State.Released (2)`**:
   - Set when `release()` is invoked.
   - Payout calculation:
     $$\text{feeAmount} = \lfloor (\text{amount} \times \text{feeBps}) / 10000 \rfloor$$
     $$\text{sellerAmount} = \text{amount} - \text{feeAmount}$$
   - Invariants: Fee is transferred to `feeCollector`; remainder is transferred to `seller`. Escrow token balance becomes `0`. Terminal state.
4. **`State.Refunded (3)`**:
   - Set when `refund()` is invoked.
   - Authorized callers: `arbiter` at any time while Funded; `buyer` only after `block.timestamp > deadline`.
   - Invariants: Full `amount` transferred to `buyer`. Fee is `0`. Escrow token balance becomes `0`. Terminal state.
5. **`State.Disputed (4)`**:
   - Set when `raiseDispute()` is invoked by `buyer` or `seller`.
   - Invariants: Funds remain safely in clone. Release and refund methods cannot be called while Disputed.
6. **`State.Resolved (5)`**:
   - Set when `arbiter` calls `resolveDispute(buyerAmount, sellerGross)`.
   - Precondition: `buyerAmount + sellerGross == amount`.
   - Fee rule: Fee applies only to `sellerGross`:
     $$\text{feeAmount} = \lfloor (\text{sellerGross} \times \text{feeBps}) / 10000 \rfloor$$
     $$\text{sellerNet} = \text{sellerGross} - \text{feeAmount}$$
   - Invariants: `buyerAmount` sent to buyer (fee-free); `feeAmount` to feeCollector; `sellerNet` to seller. Terminal state.

### 2.3 Comprehensive Event Signatures & Topic0 Hashes

| Contract | Event Signature | `topic0` Hex Hash |
|---|---|---|
| `LanarkEscrow` | `Initialized(bytes32 indexed,address indexed,address indexed,address,uint256,uint256)` | `0xe76fd833bfc299e8a2c977ad3ebcb3b3ab76dc94efd9181a66a60511cf9cb913` |
| `LanarkEscrow` | `Deposited(bytes32 indexed,address indexed,uint256)` | `0x87d4c0b5e30d6808bc8a94ba1c4d839b29d664151551a31753387ee9ef48429b` |
| `LanarkEscrow` | `Released(bytes32 indexed,address indexed,uint256,uint256)` | `0xbaa21fb6000fbb6d014fac9cd1b0726799e6f352a967157a59f4b2da8ef32211` |
| `LanarkEscrow` | `Refunded(bytes32 indexed,address indexed,uint256)` | `0xf552ca82e113ac3c539c3d617f29fcd19c172a0c75dad017555c9e109f7fe183` |
| `LanarkEscrow` | `Disputed(bytes32 indexed,address indexed)` | `0x0ba174eb1c3530da63920b98261208eeb30b48447d1cfcbbdf116fd4ee8c62db` |
| `LanarkEscrow` | `Resolved(bytes32 indexed,uint256,uint256,uint256)` | `0xfe0c7bc3e6a26396f4d85ec6e9858901c2943beca85b5b74826a2c30cc2546e3` |
| `LanarkEscrowFactory` | `EscrowCreated(bytes32 indexed,address indexed,address indexed,address,address,uint256,uint256)` | `0x893895ff42f2e69f0bb5c54a03654f51a36e15623afd39c49fca7f5ab66c4653` |
| `LanarkEscrowFactory` | `Deposited(bytes32 indexed,address indexed,address,uint256)` | `0xcfccc5211684bc31ce945214025a7453ba30a1ffcc38fcb691ce742437f3f256` |
| `LanarkEscrowFactory` | `Released(bytes32 indexed,address indexed,address,uint256,uint256)` | `0x703d1f677dc7a240b8578621df4ac5a0d8323e943fcc50ce0ffd9dcc8f6974cc` |
| `LanarkEscrowFactory` | `Refunded(bytes32 indexed,address indexed,address,uint256)` | `0x2e0668a62a5f556368dca9c7113e20f2852c05155548243804bf714ce72b25a6` |
| `LanarkEscrowFactory` | `Disputed(bytes32 indexed,address indexed,address)` | `0x0ca882864c159f8c3f79785f25a2b8a4499d7854e87ace268a083faa80cc81a0` |
| `LanarkEscrowFactory` | `Resolved(bytes32 indexed,address indexed,uint256,uint256,uint256)` | `0x098ca058649d1e6cee0a006b5333ae655ba071f7f57af6c08fbf04182c428f8d` |

### 2.4 Trace & Root-Cause Elimination of `BUG-1`

#### Root Cause 1: Artificial Off-Chain Stub in `prepareSettlement` & `confirmOrder`
- **Location**: `app/actions/settlement.ts:161` and `lib/agent/tools.ts:1074`.
- **Mechanism**: When `isWorkerConfigured()` is not met or when `confirmOrder` is invoked by the chat agent, the code updates `orders.status = "awaiting_settlement"` without creating an escrow clone, leaving `orders.tx_hash = null` and `orders.deposit_tx_hash = null`.
- **Elimination**:
  1. Remove the off-chain mock mutation. `prepareSettlement` must require worker configuration (`LANARK_WORKER_PRIVATE_KEY` and `LANARK_ESCROW_FACTORY`). If unconfigured, it must return an explicit typed failure `{ ok: false, error: "escrow_service_unavailable" }` instead of silently changing the order status to `awaiting_settlement`.
  2. In `lib/agent/tools.ts`, remove `confirmOrder` auto-marking `awaiting_settlement`. The chat agent must only transition to `pending`, and hand off to the payment runner (`AgentCheckoutSettle` or x402).

#### Root Cause 2: Asymmetric Transaction Link Checking in UI
- **Location**: `components/dashboard/client.tsx:142` and `components/state-board.tsx:177`.
- **Mechanism**: Both components checked only `o.tx_hash`. When an order is funded on-chain, `recordDeposit` sets `deposit_tx_hash`. If `tx_hash` was null or not synced, the UI rendered `sin tx` even though a real on-chain deposit occurred!
- **Elimination**:
  - Update all UI boards to check `const tx = o.deposit_tx_hash ?? o.tx_hash ?? o.release_tx_hash`.
  - Display explorer link whenever any verified transaction hash exists:
    ```tsx
    const activeTx = o.release_tx_hash ?? o.deposit_tx_hash ?? o.tx_hash
    {activeTx ? (
      <a href={explorerTxUrl(activeTx)} target="_blank" rel="noopener noreferrer">
        {shortAddress(activeTx)} ↗
      </a>
    ) : (
      <span className="text-muted-foreground/60">pendiente de pago</span>
    )}
    ```

#### Root Cause 3: Inconsistent & Deceptive UI Labels Across Surfaces
- **Location**:
  - `components/state-board.tsx:54`: maps `awaiting_settlement` to `"En liquidación"`.
  - `components/dashboard/shopkeeper.tsx:39`: maps `awaiting_settlement` to `"pago en curso"`.
  - `components/dashboard/client.tsx:232`: maps `awaiting_settlement` to `"por pagar"`.
- **Elimination**:
  - Unify status labels across all surfaces via a single domain dictionary:
    - `preinscribed`: `"Por autorizar"`
    - `pending`: `"Por pagar"`
    - `awaiting_settlement`: `"Garantía lista · Esperando pago"` (never `"pago en curso"` or `"en liquidación"`)
    - `escrowed`: `"En garantía on-chain"`
    - `settled`: `"Completada · Pago liberado"`

---

## Detailed Specification: 3. Zero-PII Encrypted Delivery Vault (`delivery_vault`)

### 3.1 Privacy Threat Model & Legal Ground Truth

- **Applicable Frameworks**: Colombian Ley 1581 de 2012 (Habeas Data), GDPR, and LANARK Core Rule 2.
- **PII Definition**: Full recipient name, street address, apartment/suite number, municipality/city, department, delivery instructions, phone number, email.
- **Threats Mitigated**:
  1. Database leaks / SQL injection revealing customer home addresses and phone numbers.
  2. Unauthorized shopkeepers harvesting customer contact info prior to payment.
  3. LLM agent trace logs leaking addresses into Sentry or model fine-tuning sets.
  4. Dictionary attacks reversing unsalted cryptographic hashes of Colombian phone numbers (which have high predictability: `+57 3XX XXX XXXX`).

### 3.2 AES-256-GCM Symmetric Encryption Scheme

- **Algorithm**: `AES-256-GCM` (NIST SP 800-38D).
- **Master Encryption Key**: 256 bits (32 bytes), loaded via `LANARK_VAULT_ENCRYPTION_KEY` (64-char hex string).
- **IV (Initialization Vector)**: 96 bits (12 bytes) cryptographically secure random bytes generated per encryption call (`crypto.randomBytes(12)`). NEVER reuse an IV with the same key.
- **Authentication Tag**: 128 bits (16 bytes) generated by GCM cipher (`cipher.getAuthTag()`). Guarantees ciphertext integrity and authenticity.
- **Payload Schema**:
  ```typescript
  export interface PlaintextDeliveryData {
    recipientName: string
    streetAddress: string
    complement?: string // Apto, casa, torre
    city: string
    department: string
    postalCode?: string
    phone: string // E.164 (+57...)
    deliveryNotes?: string
  }
  ```

### 3.3 Salted Keccak256 Normalization & Hashing

- **User Salt**: 32-byte cryptographically secure random hex string generated once per user and stored in `delivery_vault_salts` (or the vault row).
- **Address Normalization (`normalizeAddress`)**:
  - Convert to lowercase.
  - Normalize unicode (`nfkd`).
  - Strip punctuation (replace `#`, `-`, `.`, `,`, `°` with spaces).
  - Collapse multiple spaces into single space and trim.
  - Example: `"Calle 100 # 15-20, Apto. 502"` -> `"calle 100 15 20 apto 502"`.
- **Phone Normalization (`normalizePhone`)**:
  - Remove all non-numeric characters except leading `+`.
  - Format strictly as E.164 (e.g. `+573001234567`).
- **Salted Hash Formula**:
  $$\text{address\_hash} = \text{keccak256}(\text{stringToBytes}(\text{userSalt} \mathbin{\Vert} \text{":"} \mathbin{\Vert} \text{normalizedAddress}))$$
  $$\text{contact\_hash} = \text{keccak256}(\text{stringToBytes}(\text{userSalt} \mathbin{\Vert} \text{":"} \mathbin{\Vert} \text{normalizedPhone}))$$

### 3.4 Additive Idempotent SQL Migration (`sql/2026_10_17_delivery_vault.sql`)

```sql
-- Migration: 2026_10_17_delivery_vault.sql
-- Zero-PII Encrypted Delivery Vault for LANARK.
-- Stores AES-256-GCM encrypted buyer delivery profiles and salted keccak256 digests.
-- Additive and idempotent (IF NOT EXISTS).

-- 1) Create delivery_vault table
CREATE TABLE IF NOT EXISTS public.delivery_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  user_salt text NOT NULL,
  address_hash text NOT NULL,
  contact_hash text NOT NULL,
  encrypted_data text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 2) Create indexes
CREATE INDEX IF NOT EXISTS delivery_vault_user_idx ON public.delivery_vault (user_id);
CREATE INDEX IF NOT EXISTS delivery_vault_order_idx ON public.delivery_vault (order_id);
CREATE INDEX IF NOT EXISTS delivery_vault_address_hash_idx ON public.delivery_vault (address_hash);

-- 3) Additive columns on orders table
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_vault_id uuid REFERENCES public.delivery_vault(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_address_hash text,
  ADD COLUMN IF NOT EXISTS delivery_contact_hash text;

-- 4) Additive columns on profiles table
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS delivery_vault_id uuid REFERENCES public.delivery_vault(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_address_hash text,
  ADD COLUMN IF NOT EXISTS delivery_contact_hash text;

-- 5) Row Level Security on delivery_vault
ALTER TABLE public.delivery_vault ENABLE ROW LEVEL SECURITY;

-- Owner (buyer) can read their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_select ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_select ON public.delivery_vault
  FOR SELECT USING (user_id = auth.uid());

-- Owner (buyer) can insert their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_insert ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_insert ON public.delivery_vault
  FOR INSERT WITH CHECK (user_id = auth.uid());

-- Owner (buyer) can update their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_update ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_update ON public.delivery_vault
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
```

### 3.5 Role-Locked Server Actions & UI Masking

#### Action 1: `saveDeliveryVaultProfile(input: DeliveryProfileInput)`
- **Input**: `{ recipientName, streetAddress, complement, city, department, phone, deliveryNotes, orderId? }` (Validated via Zod).
- **Execution**:
  1. Authenticates session caller via `supabase.auth.getUser()`.
  2. Generates or retrieves existing `user_salt` for `user.id`.
  3. Computes normalized `address_hash` and `contact_hash`.
  4. Encrypts full profile with AES-256-GCM using `LANARK_VAULT_ENCRYPTION_KEY`.
  5. Inserts into `delivery_vault`.
  6. Updates `profiles.delivery_vault_id = vaultId, delivery_address_hash = address_hash`.
  7. Returns `{ ok: true, vaultId, addressHash, masked: { phone: maskPhone(phone), address: "Dirección guardada ✓" } }`.

#### Action 2: `getDeliveryDetailsForOrder(orderId: string)`
- **Security Check**:
  1. Authenticates session caller (`auth.uid()`).
  2. Queries `orders` for `client_id`, `shopkeeper_id`, `status`, and `delivery_vault_id`.
  3. Access Rule:
     - If caller is `client_id`: ALLOW.
     - If caller is `shopkeeper_id`:
       - Allow ONLY if order `status` is in `['escrowed', 'settled']` or `fulfillment_status` in `['accepted', 'preparing', 'dispatched']`.
       - If order is `preinscribed` or `pending` (unpaid): FORBIDDEN (`"El pedido aún no ha sido pagado en garantía"`).
     - If caller is neither: FORBIDDEN.
  4. Reads encrypted row from `delivery_vault`.
  5. Decrypts with AES-256-GCM master key.
  6. Returns decrypted structured profile.

#### UI Masking Default Specifications:
- **Phone Masking**:
  - Function: `maskPhone(phone: string): string`
  - Input: `+573001234567`
  - Output: `+57 *** ** 67` (Preserves country code and last 2 digits, masks the interior 7 digits with asterisks).
- **Address Masking**:
  - Default display: `"Dirección guardada ✓"`.
  - Never display raw street address on public or client dashboard cards without explicit user action ("Ver dirección").

---

## Verification & Test Plan

To satisfy Acceptance Criteria, the implementation must include the following test suites in `test/` or `lib/*.test.mjs`:

1. **`lib/pricing.test.mjs`**:
   - Covers 18-decimal `USDm` pricing math, sub-cent purchases (`0.001 USDm`), and COPm conversions at rate `4000`.
2. **`lib/x402.test.mjs`**:
   - Validates `HTTP 402` JSON challenge payload generation matching MoonPay PayBox format.
   - Validates `X-PAYMENT` header parsing (raw hex, JSON, base64).
   - Validates mock on-chain receipt verification (`status: 1`, `Deposited` event parsing, amount delta check).
   - Verifies invalid/reverted transactions are rejected.
3. **`lib/vault.test.mjs`**:
   - Validates AES-256-GCM roundtrip encryption/decryption.
   - Validates auth tag tampering detection (decryption throws on tampered ciphertext).
   - Validates `keccak256(userSalt || normalized)` hashing with salt invariance and dictionary protection.
   - Validates UI masking for phones (`+57 *** ** 40`) and addresses (`"Dirección guardada ✓"`).
4. **`npx tsc --noEmit` & `npm test`**:
   - 0 TypeScript compiler errors.
   - `node --test` runs all test suites with 100% pass rate.
