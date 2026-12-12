# SPECS_MASTER_PLAN.md — LANARK V1.5 Exhaustive Engineering Specification
> Target Engine: Antigravity IDE (Gemini 4.1 Argon Flash High Multi-Agent Execution)
> Repository: https://github.com/Jonesh05/lanark-marketplace-agentic
> Live Deployment: https://lanark-marketplace-agentic.vercel.app/

---

## 0. ABSOLUTE ARCHITECTURAL & VISUAL INVARIANTS (NEVER VIOLATE)
1. **Visual & Typography Preservation**:
   - Preserve the exact dark-mode aesthetic (`#000000` / `#0a0a0a` surfaces, subtle borders, serif display headers like `Your trades`, `Tech Bros`, `Your Celo wallet`, `Your account`, and uppercase monospace micro-labels).
   - **DO NOT MODIFY `lib/format.ts` DECIMAL ROUNDING FOR `0.00 USDm` OR `COPM 0`**: Leave `0.00 USDm` and `COPM 0` rendering untouched in KPI cards. Never add subscript characters or alter existing currency formatters.
2. **Cryptographic Proof of Payment via URLs**:
   - Because live mainnet tests use micro-fractions of a cent (e.g., `0.0000075 USDm` / `0,01 COP`), payment verification in the UI MUST be proven via:
     a) Explicit Order Status Badges (`PAGADO · ON-CHAIN`, `EN DESPACHO`, `LIQUIDADO`).
     b) Clickable monospace links to **Celoscan TX Hash** (`https://celoscan.io/tx/${tx_hash}`) and **Trade Contract Address** (`https://celoscan.io/address/0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`).
3. **Verified On-Chain Constants (Celo Mainnet — Chain ID `42220`)**:
   - `CELO_CHAIN_ID = 42220`
   - `USDM_TOKEN_ADDRESS = "0x765DE816845861e75A25fCA122bb6898B8B1282a"` (18 decimals — always use `bigint` and `microToWei` in `lib/celo.ts`).
   - `LANARK_TRADE_CONTRACT = "0xF09F1c183dBe05b3333d5a093bB4712F8383c71B"`
   - Verified Test Buyer Wallet (`CLIENT`): `"0x11792c4AB19a58123B097dA6e959b6741C3fC5e9"`
   - Verified Test Shopkeeper Wallet (`Tech Bros` / `STORE-3EDEE3A6`): `"0x55988316a0cbdb1a9993b67d0fb88a3fba070839"`
   - Verified Reference TXs: Approve `0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797` (Block `80126236`) & Pay `0x9673...9a587e`.
4. **Zero-Crash Backward Compatibility**:
   - Never remove or rename existing exports in `lib/types.ts`, `lib/celo.ts`, `app/actions/offers.ts`, `app/actions/orders.ts`, or `lib/agent/tools.ts`.
   - All new fields on existing TypeScript types MUST be optional (`?:`) with safe fallbacks so no existing component crashes.

---

## PHASE 1: LIVE BROWSER CRAWL & DOM BASELINE AUDIT
1. Use the integrated Browser Agent to visit `https://lanark-marketplace-agentic.vercel.app/` and local dev server (`http://localhost:3000` or `http://localhost:3001`).
2. Capture screenshots and inspect the live DOM across all 5 routes:
   - `/` (`app/page.tsx`): Storefront carousel (`Tech Bros`, China cross-border test reference store `Sam's Club`, and local businesses) + `ProductCard` grid (`Sci-Fi E-books`, `ABCD Book`, `mackbook pro M5 14"`, `Laptop Stand`).
   - `/app` (`Surface`): Left agent chat + Right state sidebar (`IDENTITY`, `REPUTATION`, `PENDING OFFERS`, `YOUR OFFERS`, `ORDERS`, `TOP LISTINGS`).
   - `/dashboard` (Client `Your trades` & Shopkeeper `Tech Bros · STORE-3EDEE3A6`).
   - `/wallet` (`Your Celo wallet`) & `/profile` (`Your account`).
3. Log exact file paths and component hierarchies in `docs/DOM_AUDIT_BASELINE.md` before modifying code.

---

## PHASE 2: DATABASE SCHEMA & DOMAIN TYPES EXPANSION (NON-DESTRUCTIVE)

### Task 2.1: Create Migration `sql/2026_10_15_lanark_unified_ops.sql`
Write an idempotent SQL migration (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS` and `CREATE TABLE IF NOT EXISTS`) with strict RLS policies:

```sql
-- 1. Enrich orders table with full on-chain evidence & proximity logistics
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_ref text,
  ADD COLUMN IF NOT EXISTS tx_hash text,
  ADD COLUMN IF NOT EXISTS approve_tx_hash text,
  ADD COLUMN IF NOT EXISTS contract_address text DEFAULT '0xF09F1c183dBe05b3333d5a093bB4712F8383c71B',
  ADD COLUMN IF NOT EXISTS token_address text DEFAULT '0x765DE816845861e75A25fCA122bb6898B8B1282a',
  ADD COLUMN IF NOT EXISTS chain_id integer DEFAULT 42220,
  ADD COLUMN IF NOT EXISTS payment_rail text DEFAULT 'celo_onchain',
  ADD COLUMN IF NOT EXISTS shipping_address text,
  ADD COLUMN IF NOT EXISTS buyer_phone text,
  ADD COLUMN IF NOT EXISTS delivery_window text DEFAULT 'EXPRESS_30_45M',
  ADD COLUMN IF NOT EXISTS fulfillment_type text DEFAULT 'local_proximity',
  ADD COLUMN IF NOT EXISTS funded_at timestamptz,
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz,
  ADD COLUMN IF NOT EXISTS settled_at timestamptz;

-- 2. Storefront multi-tenant metadata (Local barrio, Gastrobar, Barbershop, or China Cross-Border like Sam's Club)
CREATE TABLE IF NOT EXISTS public.storefront_profiles (
  store_id text PRIMARY KEY,
  owner_address text NOT NULL,
  payout_address text NOT NULL,
  store_name text NOT NULL,
  business_category text DEFAULT 'general_retail', -- 'barbershop' | 'brewery_gastrobar' | 'neighborhood_store' | 'cross_border' | 'digital'
  country_code text DEFAULT 'CO',                  -- 'CO' | 'CN' | 'US'
  fulfillment_mode text DEFAULT 'local_proximity', -- 'local_proximity' | 'cross_border' | 'digital_instant'
  base_currency text DEFAULT 'COPm',               -- 'COPm' | 'USDm'
  tax_regime text DEFAULT 'iva_19',                -- 'iva_19' | 'impoconsumo_8' | 'simplified_none'
  auto_restock_enabled boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

-- 3. Supplier Route Frequencies & B2B Auto-Restock (Outperforming legacy POS tools)
CREATE TABLE IF NOT EXISTS public.supplier_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id text NOT NULL,
  supplier_name text NOT NULL,
  supplier_contact_phone text,
  supplier_wallet text,
  visit_days text[] NOT NULL DEFAULT ARRAY['MON', 'THU'], -- Preventa / route visit days
  delivery_window text DEFAULT 'FRANJA_AM_08_12',
  lead_time_hours integer DEFAULT 24,
  min_order_cop numeric DEFAULT 50000,
  active boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.restock_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id text NOT NULL,
  listing_id uuid,
  product_title text NOT NULL,
  current_stock integer NOT NULL,
  suggested_qty integer NOT NULL,
  unit_cost_usdm numeric DEFAULT 0,
  route_id uuid REFERENCES public.supplier_routes(id),
  next_visit_date date,
  status text DEFAULT 'draft', -- 'draft' | 'approved' | 'dispatched_to_supplier'
  created_at timestamptz DEFAULT now()
);

-- 4. Daily Cash Close & DIAN Fiscal Ledger (Silent CFO Engine)
CREATE TABLE IF NOT EXISTS public.daily_cash_closes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id text NOT NULL,
  close_date date NOT NULL DEFAULT CURRENT_DATE,
  orders_count integer DEFAULT 0,
  gross_sales_usdm numeric DEFAULT 0,
  tax_provision_usdm numeric DEFAULT 0, -- IVA 19% or Impoconsumo 8%
  restock_reserve_usdm numeric DEFAULT 0,
  net_liquid_usdm numeric DEFAULT 0,
  generated_by_agent boolean DEFAULT true,
  created_at timestamptz DEFAULT now(),
  UNIQUE(store_id, close_date)
);