# LANARK — Execution Progress Log (`phase-0-ground-truth-baseline`)

## T0.1 — 2026-10-16T16:21:00-05:00

### Command
```bash
ls -la docs/DOM_AUDIT_BASELINE.md && grep -n -E "sin tx|EN LIQUIDACIÓN|En liquidación|PAGO EN CURSO|pago en curso|POR APROBAR|por aprobar" docs/DOM_AUDIT_BASELINE.md
```

### Raw Output
```text
-rw-r--r-- 1 jonesh jonesh 28419 Oct 16 16:17 docs/DOM_AUDIT_BASELINE.md
14:| **`· sin tx`** | `" · sin tx"` | `components/state-board.tsx:190` | Rendered in `StateBoard` (`Orders` section, `<Row secondary={...}>`, `L170-196`) inside `<div className="truncate font-mono text-[10px] text-muted-foreground">` (`L263`) whenever `!o.tx_hash` (`L177`). |
15:| **`SIN TX`** (`sin tx`) | `"sin tx"` | `components/dashboard/client.tsx:152` | Rendered in `ClientDashboard` (`Order history` list, `L122-170`) inside `<span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground">` (`L136`) whenever `!o.tx_hash` (`L142`). CSS `uppercase` renders it as `SIN TX`. |
16:| **`EN LIQUIDACIÓN`** | `return "En liquidación"` | `components/state-board.tsx:54` | Returned by `orderStatusLabel(status)` (`L47-64`) when `status === "awaiting_settlement"` (`L53`) and rendered in `<Row badge={...}>` (`L194, L267`) with `uppercase` class -> `EN LIQUIDACIÓN`. |
17:| **`en liquidación`** (Agent tool summary) | `"La orden quedó en liquidación. Aún no se ha movido dinero; te avisaremos al confirmarse."` | `lib/agent/tools.ts:1078` | Returned by the `confirmOrder` AI tool (`L1063-1080`) after updating `orders.status = "awaiting_settlement"` (`L1074`) with no on-chain tx. |
18:| **`PAGO EN CURSO`** | `awaiting_settlement: "pago en curso"` | `components/dashboard/shopkeeper.tsx:39` | Defined in `PAYMENT_LABEL` (`L36-47`) and rendered via `<Pill tone={PAYMENT_TONE(o.status)} text={PAYMENT_LABEL[o.status] ?? o.status} />` (`L183, L364-372`) with `uppercase` class -> `PAGO EN CURSO`. |
19:| **`POR APROBAR`** (Pill) | `pending_review: "por aprobar"` | `components/dashboard/shopkeeper.tsx:17` | Defined in `FULFILLMENT_LABEL` (`L16-24`) and rendered via `<Pill tone={FULFILLMENT_TONE[f] ?? ""} text={FULFILLMENT_LABEL[f] ?? f} />` (`L184, L364-372`) with `uppercase` class -> `POR APROBAR` when `(o.fulfillment_status ?? "pending_review") === "pending_review"` (`L163`). |
20:| **`POR APROBAR`** (KPI Stat) | `<Stat label="Por aprobar" value={toReview.toString()} accent />` | `components/dashboard/shopkeeper.tsx:151` | Secondary KPI card on `ShopkeeperDashboard` (`L148-153, L413`) with `uppercase` class -> `POR APROBAR`, counting active orders in `pending_review` (`L85-87`). |
303:### 4.3 Technical Root-Cause Trace of `BUG-1` (Why Orders Park in `awaiting_settlement` / `EN LIQUIDACIÓN` / `PAGO EN CURSO` with `sin tx`)
308:   - `checkoutCart` (`lib/agent/tools.ts:988-1015`) calls RPC `checkout_cart`, creating the order with `status = 'preinscribed'`, `fulfillment_status = 'pending_review'` (`POR APROBAR`), and `tx_hash = null` (`sin tx`).
319:     - `/app` `StateBoard` renders **`EN LIQUIDACIÓN`** (`components/state-board.tsx:54`) and **`· sin tx`** (`components/state-board.tsx:190`).
321:     - `/dashboard` `ShopkeeperDashboard` renders **`PAGO EN CURSO`** (`components/dashboard/shopkeeper.tsx:39`) and **`POR APROBAR`** (`components/dashboard/shopkeeper.tsx:17, 151`).
```

## T0.2 — 2026-10-16T16:21:30-05:00

### Command
```bash
ls -la docs/CHAIN_FACTS.md && grep -n -E "42220|USDm|0xF09F1c183dBe05b3333d5a093bB4712F8383c71B|0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797|0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e" docs/CHAIN_FACTS.md
```

### Raw Output
```text
-rw-r--r-- 1 jonesh jonesh 36598 Oct 16 16:17 docs/CHAIN_FACTS.md
4:**Network:** Celo Mainnet (`chainId = 42220` / `0xa4ec`)  
13:   - Chain ID is `42220` (Celo Mainnet).
14:   - Canonical Mento Dollar contract at `0x765DE816845861e75A25fCA122bb6898B8B1282a` returns `"USDm"` for `symbol()` and `18` for `decimals()`.
15:2. **Identity of `TRADE_CONTRACT` (`0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`):**
16:   - `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is **not** a standalone monolithic trade contract; its runtime bytecode (`45 bytes`) is an **EIP-1167 Minimal Proxy Clone**:
24:     0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
26:   - In this transaction, buyer `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` invoked `deposit()` (selector `0xd0e30db0`) on escrow clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`, transferring `7500000000000` wei (`0x6d23ad5f800`) of `USDm` into the clone.
28:   - `LanarkEscrow` (`0x5c132fa52d2938d33cc8c49b736696267112bb23` and every per-order clone including `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`) **DOES expose an explicit on-chain `release()` function** (selector `0x86d1a69f`).
30:   - Clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is currently in `state() == 1` (`State.Funded`) and still holds `7500000000000` wei of `USDm` (`release()` has not yet been called on this clone).
58:42220
74:"USDm"
99:cast code 0xF09F1c183dBe05b3333d5a093bB4712F8383c71B --rpc-url https://forno.celo.org
103:0x363d3d373d3d3d363d735c132fa52d2938d33cc8c49b736696267112bb235af43d82803e903d91602b57fd5bf3
120:cast receipt 0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797 --rpc-url https://forno.celo.org
203:  transactionHash: 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
```

## T0.3 — 2026-10-16T16:22:45-05:00

### Command
```bash
ls -la docs/REPO_FACTS.md && grep -n "^## " docs/REPO_FACTS.md
```

### Raw Output
```text
-rw-r--r-- 1 jonesh jonesh 66695 Oct 16 16:14 docs/REPO_FACTS.md
8:## (a) SQL Schema & Migrations (`sql/`)
252:## (b) Order & Offer Lifecycle (`app/actions/`)
314:## (c) Settlement Module (`lib/settlement/`)
364:## (d) Chain, Token & Pricing Configuration (`lib/celo.ts`, `lib/format.ts`, `lib/pricing.ts`, `lib/currency.ts`)
420:## (e) AI Agent Tools & Chat Route (`lib/agent/tools.ts`, `app/api/chat/route.ts`)
460:## (f) Auth & SIWE Stack (`lib/auth/`, `lib/reown/`, `app/api/auth/`, `components/auth/`, `app/actions/auth.ts`)
528:## (g) Dependencies (`package.json`) & Notification Provider (`lib/notify/`)
```
