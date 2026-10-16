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
