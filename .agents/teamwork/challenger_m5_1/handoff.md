# LANARK Empirical Challenge & Stress-Test Report (M5)

**Agent**: `challenger_m5_1` (EMPIRICAL CHALLENGER — critic, specialist)  
**Date**: 2026-10-16T23:51:00Z  
**Verdict**: **`REQUEST_CHANGES`**  
**Risk Assessment**: **HIGH**

---

## 1. Observation

Direct empirical observations obtained from executing verification harnesses (`node test/stress_challenger.mjs`, `npm test`, `npx tsc --noEmit`) against the actual codebase implementation files:

### Observation 1.1: `SettlementAmount.fromUSDM` Inverts Negative Fractions to Positive Wei
- **File & Lines**: `domain/value-objects/settlement-amount.ts:29-42`
```typescript
  static fromUSDM(amount: number | string): SettlementAmount {
    const str = typeof amount === "number" ? amount.toFixed(SettlementAmount.DECIMALS) : amount
    const parts = str.split(".")
    const whole = parts[0] ? BigInt(parts[0]) : BigInt(0)
    let fractionStr = parts[1] ?? ""
    if (fractionStr.length > SettlementAmount.DECIMALS) {
      fractionStr = fractionStr.slice(0, SettlementAmount.DECIMALS)
    } else {
      fractionStr = fractionStr.padEnd(SettlementAmount.DECIMALS, "0")
    }
    const fraction = BigInt(fractionStr)
    const totalWei = whole * SettlementAmount.WEI_PER_UNIT + fraction
    return new SettlementAmount(totalWei)
  }
```
- **Empirical Execution**:
```bash
node -e '
const jiti = require("jiti")(process.cwd() + "/index.js", { alias: { "@": process.cwd() } });
const { SettlementAmount } = jiti("./domain/value-objects/settlement-amount.ts");
const a = SettlementAmount.fromUSDM("-0.50");
console.log("Result wei:", a.toWeiString());
'
# Output: Result wei: 500000000000000000
```
- **Observation Detail**: When `amount` is `"-0.50"`, `parts[0]` is `"-0"`. In JavaScript, `BigInt("-0") === 0n`. Consequently, `whole * WEI_PER_UNIT` evaluates to `0n`. The fractional string `"50"` is parsed as `+500000000000000000n`, resulting in `totalWei = +500000000000000000n`. Because `totalWei > 0n`, the constructor invariant check (`if (wei < BigInt(0))`) is completely bypassed. Negative refund, adjustment, or discount amounts between `0` and `-1` USDm are silently inverted to positive charges.

---

### Observation 1.2: `verifyPaymentProof` Live Mode Bypasses Deposit Amount Check
- **File & Lines**: `lib/x402.ts:405-414, 461-465`
```typescript
// Lines 405-414:
      const client = publicClient()
      const liveReceipt = await client.getTransactionReceipt({ hash: txHash })
      if (liveReceipt) {
        receipt = {
          status: liveReceipt.status === "success" ? 1 : 0,
          to: liveReceipt.to ?? "",
          blockNumber: liveReceipt.blockNumber,
        }
      }

// Lines 461-465:
  const depositedWei = BigInt(String(receipt.depositedAmountWei ?? order.total_USDM_wei ?? "0").split(".")[0] || "0")
  const expectedWei = BigInt(String(order.total_USDM_wei ?? "0").split(".")[0] || "0")
  if (depositedWei < expectedWei) {
    return {
      status: 422,
      body: { ok: false, error: "insufficient_deposit_amount", ... }
    }
  }
```
- **Empirical Execution**:
```bash
node -e '
const jiti = require("jiti")(process.cwd() + "/index.js", { alias: { "@": process.cwd() } });
const { verifyPaymentProof } = jiti("./lib/x402.ts");
const order = { id: "o-1", status: "pending", total_USDM_wei: "10000000000000000000", escrow_address: "0x1234567890123456789012345678901234567890" };
verifyPaymentProof({
  order,
  headerValue: "0x" + "a".repeat(64),
  receiptOracle: async () => ({ status: 1, to: order.escrow_address }) // standard receipt without depositedAmountWei
}).then(res => console.log(res.status, res.body.status));
'
# Output: 200 escrowed
```
- **Observation Detail**: In production (live public client) or any receipt oracle omitting `depositedAmountWei`, `liveReceipt` does not parse contract event logs (`Deposited`). At line 462, `receipt.depositedAmountWei ?? order.total_USDM_wei` defaults to `order.total_USDM_wei`. As a result, `depositedWei` equals `expectedWei`, causing the underfunded check (`depositedWei < expectedWei`) to evaluate to `false`. Any on-chain transaction to the escrow address (even one transferring 0 or 1 wei) successfully transitions the order to `escrowed`.

---

### Observation 1.3: `authorizeVaultAccess` Grants Decryption When `userId` is Undefined
- **File & Lines**: `lib/vault/crypto.ts:182-192, 198-200`
```typescript
export function authorizeVaultAccess(
  params: AuthorizeVaultAccessParams,
): AuthorizeVaultAccessResult {
  const { role, userId, order } = params
  const buyerId = order.buyer_id ?? order.client_id

  // Client/Buyer can always access their own delivery profile
  if (role === "client" && buyerId === userId) {
    return { authorized: true }
  }
...
  if (role === "shopkeeper" && order.shopkeeper_id === userId) {
...
```
- **Empirical Execution**:
```bash
node -e '
const jiti = require("jiti")(process.cwd() + "/index.js", { alias: { "@": process.cwd() } });
const { authorizeVaultAccess } = jiti("./lib/vault/crypto.ts");
const res = authorizeVaultAccess({ role: "client", userId: undefined, order: { status: "pending" } });
console.log(res);
'
# Output: { authorized: true }
```
- **Observation Detail**: `authorizeVaultAccess` does not check `if (!userId) return { authorized: false }`. When `userId` is `undefined` and the order has no `buyer_id` or `client_id` (`undefined`), JavaScript equality `undefined === undefined` evaluates to `true`. Similarly, for an escrowed order with `order.shopkeeper_id === undefined`, an unauthenticated caller with `role: "shopkeeper"` and `userId: undefined` evaluates `undefined === undefined` and receives `{ authorized: true }`.

---

### Observation 1.4: `NegotiationBand` Truncation Allows 0-Wei Offers for Sub-100-Wei List Prices
- **File & Lines**: `domain/value-objects/negotiation-band.ts:24, 38-66`
```typescript
this.floorWei = (listPriceWei * NegotiationBand.MIN_PERCENT) / BigInt(100)
...
  validate(offerWei: bigint | string): { ... } {
    const wei = typeof offerWei === "string" ? BigInt(offerWei) : offerWei
    if (wei < this.floorWei) { ... }
    if (wei > this.ceilingWei) { ... }
    return { valid: true, floorWei: this.floorWei, ceilingWei: this.ceilingWei }
  }
```
- **Empirical Execution**:
```bash
node -e '
const jiti = require("jiti")(process.cwd() + "/index.js", { alias: { "@": process.cwd() } });
const { NegotiationBand } = jiti("./domain/value-objects/negotiation-band.ts");
const band = NegotiationBand.fromWei(1n);
console.log("floorWei:", band.floorWei.toString());
console.log("validate(0n):", band.validate(0n));
'
# Output: floorWei: 0, validate(0n): { valid: true, floorWei: 0n, ceilingWei: 1n }
```
- **Observation Detail**: For a 1 wei listing, `(1n * 82n) / 100n` integer-divides to `0n`. Because `validate` checks only `wei < this.floorWei` (and lacks `if (wei <= 0n)`), an offer of `0 wei` passes as valid.

---

### Observation 1.5: Salted Keccak256 Lacks Domain Delimiter (Cross-Boundary Prefix Collision)
- **File & Lines**: `lib/vault/crypto.ts:85-97`, `domain/value-objects/vault-hash.ts:38-51`
```typescript
  const saltBytes = stringToBytes(userSalt.trim())
  const valueBytes = stringToBytes(value.trim())
  const combined = concat([saltBytes, valueBytes])
  return keccak256(combined)
```
- **Empirical Execution**:
```bash
node -e '
const jiti = require("jiti")(process.cwd() + "/index.js", { alias: { "@": process.cwd() } });
const { computeSaltedHash } = jiti("./lib/vault/crypto.ts");
const h1 = computeSaltedHash("XYZ", "0123456789abcdef");
const h2 = computeSaltedHash("YZ", "0123456789abcdefX");
console.log("Collision?:", h1 === h2);
'
# Output: Collision?: true
```
- **Observation Detail**: Hashing is performed via raw un-delimited byte concatenation: `keccak256(concat([saltBytes, valueBytes]))`. Because `computeSaltedHash` accepts variable-length salts (any string >= 16 characters), a 16-byte salt with value `"XYZ"` yields the exact same hash digest as a 17-byte salt with value `"YZ"`.

---

### Observation 1.6: Divergence Between `LanarkRole.canAccessDeliveryData` and `authorizeVaultAccess`
- **File & Lines**: `domain/value-objects/lanark-role.ts:98-106` vs `lib/vault/crypto.ts:198-217`
- **Observation Detail**:
  - In `domain/value-objects/lanark-role.ts:100-105`:
    `const activeFulfillmentStates = ["accepted", "preparing", "dispatched", "delivered"]`
    `if (isPaid || isFulfillmentActive) return { allowed: true }`
    If a merchant calls `advanceFulfillment(orderId, "accept")` on an unpaid order (`orderStatus: "pending"` or `"awaiting_settlement"`), `isFulfillmentActive` becomes `true`, granting merchant access to buyer delivery PII before on-chain escrow funding.
  - In `lib/vault/crypto.ts:198-217`, `authorizeVaultAccess` strictly enforces `fundedStates.includes(order.status)`.
  - While `app/actions/vault.ts` currently delegates to `authorizeVaultAccess`, the domain entity `LanarkRole` violates the zero-PII security invariant.

---

### Observation 1.7: Mock Test Suite Masking in Existing Tests
- **File & Lines**: `test/pricing.test.mjs:30-84`, `test/unit/domain.test.mjs:18-60`
- **Observation Detail**: The existing test suite passed 141 tests because the test files redefined standalone mock copies of domain functions (e.g., `validateNegotiationBand` with `if (offerWei <= 0n)` in `test/helpers.mjs`) rather than importing the production implementations from `domain/` and `lib/`.

---

## 2. Logic Chain

1. **Premise 1 (Financial Integrity)**: Accounting and settlement amounts must never allow negative numbers to invert into positive balances or allow underfunded deposits to unlock fulfillment.
2. **Step 1 (Observation 1.1)**: `SettlementAmount.fromUSDM("-0.50")` splits the string at `.` into `"-0"` and `"50"`. In JavaScript, `BigInt("-0")` evaluates to `0n`. Multiplying `0n * WEI_PER_UNIT` yields `0n`. Adding `fraction` (`500000000000000000n`) yields a positive wei amount. This converts negative numbers in the range `(-1, 0)` into positive values, bypassing the non-negative invariant check.
3. **Step 2 (Observation 1.2)**: `verifyPaymentProof` in `lib/x402.ts` queries the live client for a transaction receipt but does not parse `Deposited` event logs. Line 462 sets `depositedWei` to `receipt.depositedAmountWei ?? order.total_USDM_wei`. Because `depositedAmountWei` is undefined on a raw Viem receipt, `depositedWei` equals `order.total_USDM_wei`, completely bypassing the deposit amount validation for live transactions.
4. **Step 3 (Observation 1.3)**: `authorizeVaultAccess` compares `buyerId === userId` and `order.shopkeeper_id === userId` without validating that `userId` is a truthy string. If `userId` is undefined, it matches any order where `buyerId` or `shopkeeper_id` is undefined.
5. **Step 4 (Observation 1.4 - 1.6)**: Negotiation band truncation permits 0-wei offers on 1-wei items; un-delimited salted keccak256 allows cross-boundary collisions; and `LanarkRole` permits PII decryption on unfunded orders if `fulfillmentStatus === "accepted"`.
6. **Conclusion**: The codebase contains 3 HIGH-severity and 3 MEDIUM-severity vulnerabilities that must be resolved before production deployment.

---

## 3. Caveats

- In `app/actions/vault.ts:193-198`, the server action checks `if (!user) return { ok: false, error: "No autenticado" }`. Thus, direct Next.js user-invoked calls pass a valid `user.id`. The `undefined === undefined` defect in `authorizeVaultAccess` affects internal worker pipelines, script callers, or edge routes where `userId` may be omitted or corrupted.
- In `lib/settlement/escrow.ts:289-301`, the dedicated `verifyDepositOnChain` helper correctly parses `Deposited` logs. The vulnerability in Observation 1.2 is isolated to `lib/x402.ts:verifyPaymentProof` used by `app/api/x402/settle/route.ts`.
- Sub-100-wei negotiation band issues (Observation 1.4) only manifest for items priced under 100 wei (less than $0.0000000000000001 USDm), which is below standard retail prices, but represents a formal domain invariant violation.

---

## 4. Conclusion & Required Changes

**Verdict**: **`REQUEST_CHANGES`**

The following fixes must be implemented by the development workers:

1. **Fix `SettlementAmount.fromUSDM`** (`domain/value-objects/settlement-amount.ts`):
   - Reject negative numbers immediately at the start of `fromUSDM`:
     `if (str.startsWith("-") || Number(amount) < 0) throw new Error("Settlement amount cannot be negative")`
2. **Fix `verifyPaymentProof`** (`lib/x402.ts`):
   - In live mode (lines 405-414), parse the receipt logs using `parseEventLogs` with `ESCROW_ABI` to extract `depEvent.args.amount` into `receipt.depositedAmountWei`.
   - Never default `depositedAmountWei` to `order.total_USDM_wei` if the receipt exists; if `depositedAmountWei` is missing or cannot be parsed, reject with `422 insufficient_deposit_amount`.
3. **Fix `authorizeVaultAccess`** (`lib/vault/crypto.ts`):
   - Add strict truthy check at the beginning:
     `if (!userId || typeof userId !== "string" || !userId.trim()) return { authorized: false, reason: "unauthorized", error: "Invalid caller identity" }`
4. **Fix `NegotiationBand.validate`** (`domain/value-objects/negotiation-band.ts`):
   - Explicitly reject non-positive offers:
     `if (wei <= BigInt(0)) return { valid: false, floorWei: this.floorWei, ceilingWei: this.ceilingWei, reason: "Offer must be strictly positive" }`
5. **Fix `LanarkRole.canAccessDeliveryData`** (`domain/value-objects/lanark-role.ts`):
   - Enforce that `isFulfillmentActive` only grants access if `isPaid` is also `true`, or remove `isFulfillmentActive` as an independent bypass for unfunded orders.
6. **Fix `computeSaltedHash`** (`lib/vault/crypto.ts` & `VaultHash`):
   - Add a fixed delimiter or domain separator between salt and value:
     `concat([saltBytes, stringToBytes(":"), valueBytes])`

---

## 5. Verification Method

To independently verify all findings and execute the empirical stress test suite:

1. **Run the Empirical Challenger Stress Test Suite**:
   ```bash
   node test/stress_challenger.mjs
   ```
   *Expected outcome*: Confirms 22 passed stress probes and reproduces all 7 findings documented above.

2. **Run Existing Test Suite**:
   ```bash
   npm test
   ```
   *Expected outcome*: 141 tests pass cleanly.

3. **Verify Type Safety Across Touchpoints**:
   ```bash
   npx tsc --noEmit
   ```
   *Expected outcome*: 0 TypeScript errors.
