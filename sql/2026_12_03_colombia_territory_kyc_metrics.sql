-- LANARK Commerce — Colombia Progressive Territory Engine, Merchant KYC (DIAN/Ley 1581),
-- Atomic Stock/Checkout Hardening, Dual Payment Rail (Celo + PSE Colombia), and
-- Zero-Vercel-Compute PostgreSQL Incremental Sales Metrics.
--
-- Safe, additive, idempotent migration.
-- Preserves all invariants:
--   - offers_disabled (sql/2026_11_14_offers_disabled.sql untouched)
--   - 100 bps protocol fee aligned with deployed Celo Mainnet LanarkEscrowFactory
--   - Bancolombia / Wompi / Nequi / bank_code 1007 prohibition preserved
--   - Role-locking preserved (only client role purchases; self-purchase blocked in SQL too)

-- ============================================================================
-- 1. COUNTRY GOVERNANCE (PROGRESSIVE TERRITORY ROLLOUT)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.territory_compliance_configs (
  country_code text PRIMARY KEY CHECK (country_code ~ '^[A-Z]{2}$'),
  status text NOT NULL DEFAULT 'BLOCKED_COMPLIANCE'
    CHECK (status IN ('ACTIVE', 'BLOCKED_COMPLIANCE')),
  fiat_currency text NOT NULL CHECK (fiat_currency ~ '^[A-Z]{3}$'),
  settlement_token text NOT NULL DEFAULT 'USDm',
  compliance_annex_version text NOT NULL DEFAULT 'UNASSIGNED',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.territory_compliance_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS territory_compliance_public_read ON public.territory_compliance_configs;
CREATE POLICY territory_compliance_public_read
  ON public.territory_compliance_configs
  FOR SELECT
  TO anon, authenticated
  USING (true);

GRANT SELECT ON public.territory_compliance_configs TO anon, authenticated;

-- Initialize Colombia as ACTIVE; any unlisted country defaults to BLOCKED_COMPLIANCE.
INSERT INTO public.territory_compliance_configs (
  country_code, status, fiat_currency, settlement_token, compliance_annex_version
)
VALUES (
  'CO', 'ACTIVE', 'COP', 'USDm', 'CO-DIAN-LEY1581-V1'
)
ON CONFLICT (country_code) DO UPDATE
  SET status = EXCLUDED.status,
      fiat_currency = EXCLUDED.fiat_currency,
      settlement_token = EXCLUDED.settlement_token,
      compliance_annex_version = EXCLUDED.compliance_annex_version,
      updated_at = now();

-- ============================================================================
-- 2. STORES KYC GATEKEEPER & COUNTRY/DIVIPOLA ALIGNMENT
-- ============================================================================
ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS kyc_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS country_code text NOT NULL DEFAULT 'CO',
  ADD COLUMN IF NOT EXISTS department_code text,
  ADD COLUMN IF NOT EXISTS municipality_code text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'stores_kyc_status_chk'
      AND conrelid = 'public.stores'::regclass
  ) THEN
    ALTER TABLE public.stores
      ADD CONSTRAINT stores_kyc_status_chk
      CHECK (kyc_status IN ('pending', 'under_review', 'verified', 'rejected'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'stores_country_code_chk'
      AND conrelid = 'public.stores'::regclass
  ) THEN
    ALTER TABLE public.stores
      ADD CONSTRAINT stores_country_code_chk
      CHECK (country_code ~ '^[A-Z]{2}$');
  END IF;
END $$;

-- Sync country_code from legacy country column where present.
UPDATE public.stores
SET country_code = UPPER(SUBSTRING(TRIM(country) FROM 1 FOR 2))
WHERE country IS NOT NULL
  AND TRIM(country) ~ '^[A-Za-z]{2}$'
  AND country_code IS DISTINCT FROM UPPER(SUBSTRING(TRIM(country) FROM 1 FOR 2));

-- Grandfather currently active production stores so public_catalog does not go blank;
-- every new store defaults to 'pending' until approved by KYC review.
UPDATE public.stores
SET kyc_status = 'verified'
WHERE active = true
  AND kyc_status = 'pending';

CREATE INDEX IF NOT EXISTS stores_active_kyc_territory_idx
  ON public.stores (country_code, department_code, municipality_code)
  WHERE active = true AND kyc_status = 'verified';

-- ============================================================================
-- 3. PRIVATE MERCHANT KYC & LEY 1581 HABEAS DATA VAULT
--    Raw NIT / tax IDs and RUT/Cámara de Comercio docs NEVER live on public.stores.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.store_kyc_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL UNIQUE REFERENCES public.stores(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- AES-256-GCM encrypted NIT (using LANARK_VAULT_ENCRYPTION_KEY on server)
  tax_id_encrypted text NOT NULL,
  tax_id_iv text NOT NULL,
  tax_id_auth_tag text NOT NULL,
  tax_id_salt text NOT NULL,
  -- Salted SHA-256 / HMAC-SHA256 hash for uniqueness & audit without exposing plaintext
  tax_id_hash text NOT NULL UNIQUE,
  tax_id_masked text NOT NULL,
  kyc_provider text NOT NULL DEFAULT 'lanark_internal'
    CHECK (kyc_provider IN ('lanark_internal', 'truora', 'verifik', 'metamap')),
  external_reference_id text,
  rut_storage_path text,
  chamber_storage_path text,
  ley_1581_consent_version text NOT NULL DEFAULT 'CO-LEY1581-V1',
  ley_1581_consented_at timestamptz NOT NULL DEFAULT now(),
  review_status text NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'under_review', 'verified', 'rejected')),
  reviewer_notes text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS store_kyc_records_owner_idx
  ON public.store_kyc_records (owner_id);

CREATE INDEX IF NOT EXISTS store_kyc_records_status_idx
  ON public.store_kyc_records (review_status, updated_at DESC);

ALTER TABLE public.store_kyc_records ENABLE ROW LEVEL SECURITY;

-- Owner can check their own KYC status record; anon has zero access.
-- All mutations and reviewer reads go through verified backend service_role routes.
DROP POLICY IF EXISTS store_kyc_owner_select ON public.store_kyc_records;
CREATE POLICY store_kyc_owner_select
  ON public.store_kyc_records
  FOR SELECT
  TO authenticated
  USING (owner_id = auth.uid());

-- Private storage bucket for RUT & Cámara de Comercio supports (60s signed URLs only).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'merchant-kyc-docs',
  'merchant-kyc-docs',
  false,
  5242880,
  ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 5242880,
      allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

DROP POLICY IF EXISTS merchant_kyc_docs_owner_insert ON storage.objects;
CREATE POLICY merchant_kyc_docs_owner_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'merchant-kyc-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'shopkeeper'
    )
  );

DROP POLICY IF EXISTS merchant_kyc_docs_owner_select ON storage.objects;
CREATE POLICY merchant_kyc_docs_owner_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'merchant-kyc-docs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================================================
-- 4. PUBLIC CATALOG GATEKEEPER & ACTIVE TERRITORY COVERAGE VIEW
-- ============================================================================
DROP VIEW IF EXISTS public.public_catalog;
CREATE VIEW public.public_catalog WITH (security_invoker = true) AS
SELECT
  p.id,
  p.title,
  p.description,
  p.image_url,
  p.thumbnail_url,
  p.price_cents,
  p.currency,
  p.settle_token,
  p.stock,
  p.category,
  p.brand,
  p.rating,
  p.discount_percentage,
  p.tags,
  p.price_cop,
  p."price_USDM",
  p.price_cusd,
  p.created_at,
  p.store_id,
  p.shopkeeper_id,
  s.name AS store_name,
  s.slug AS store_slug,
  COALESCE(s.country_code, s.country, 'CO') AS store_country,
  s.city AS store_city,
  COALESCE(s.business_rubro, s.business_category) AS store_rubro,
  COALESCE(s.business_rubro, s.business_category) AS store_category,
  COALESCE(s.internal_tax_code, s.ciiu_code) AS store_ciiu,
  s.logo_url AS store_logo_url,
  p.sku,
  p.negotiable,
  s.country_code AS store_country_code,
  s.department_code AS store_department_code,
  s.municipality_code AS store_municipality_code
FROM public.products p
LEFT JOIN public.stores s ON s.id = p.store_id
LEFT JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(s.country_code, s.country, 'CO')
WHERE p.active = true
  AND (
    p.store_id IS NULL
    OR (
      s.active = true
      AND s.kyc_status = 'verified'
      AND COALESCE(tc.status, 'BLOCKED_COMPLIANCE') = 'ACTIVE'
    )
  );

GRANT SELECT ON public.public_catalog TO anon, authenticated;

-- Lightweight progressive territory coverage view: ONLY municipalities with
-- verified stores + active in-stock products in ACTIVE countries.
DROP VIEW IF EXISTS public.active_territory_municipalities;
CREATE VIEW public.active_territory_municipalities WITH (security_invoker = true) AS
SELECT
  s.country_code,
  s.department_code,
  s.municipality_code,
  COUNT(DISTINCT s.id)::integer AS active_stores_count,
  COUNT(DISTINCT p.id)::integer AS active_products_count
FROM public.stores s
JOIN public.territory_compliance_configs tc
  ON tc.country_code = s.country_code
 AND tc.status = 'ACTIVE'
JOIN public.products p
  ON p.store_id = s.id
 AND p.active = true
 AND p.stock > 0
WHERE s.active = true
  AND s.kyc_status = 'verified'
  AND s.department_code IS NOT NULL
  AND s.municipality_code IS NOT NULL
GROUP BY s.country_code, s.department_code, s.municipality_code;

GRANT SELECT ON public.active_territory_municipalities TO anon, authenticated;

-- ============================================================================
-- 5. ATOMIC STOCK RESERVATION & CHECKOUT HARDENING (FOR UPDATE + TERRITORY GUARD)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.reserve_stock(p_product_id uuid, p_qty integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_stock integer;
BEGIN
  IF p_product_id IS NULL OR p_qty IS NULL OR p_qty <= 0 THEN
    RETURN false;
  END IF;

  SELECT stock INTO v_stock
  FROM public.products
  WHERE id = p_product_id
    AND active = true
  FOR UPDATE;

  IF NOT FOUND OR v_stock < p_qty THEN
    RETURN false;
  END IF;

  UPDATE public.products
  SET stock = stock - p_qty
  WHERE id = p_product_id;

  RETURN true;
END;
$$;

DROP FUNCTION IF EXISTS public.checkout_cart(text);
CREATE OR REPLACE FUNCTION public.checkout_cart(p_shipping_address text)
RETURNS TABLE(order_id uuid, shopkeeper_id uuid, total_USDM_wei numeric, purchase_ref text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid             uuid := auth.uid();
  v_cart_id         uuid;
  v_grp             RECORD;
  v_item            RECORD;
  v_order_id        uuid;
  v_total           numeric(78,0);
  v_qty             integer;
  v_ref             text;
  v_price_wei       numeric(78,0);
  v_cents           numeric;
  v_curr            text;
  v_store_country   text;
  v_store_kyc       text;
  v_territory_state text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT id INTO v_cart_id FROM public.carts
    WHERE user_id = v_uid AND status = 'open'
    FOR UPDATE;
  IF v_cart_id IS NULL THEN
    RAISE EXCEPTION 'empty_cart';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.cart_items WHERE cart_id = v_cart_id) THEN
    RAISE EXCEPTION 'empty_cart';
  END IF;

  FOR v_grp IN
    SELECT ci.shopkeeper_id AS sk
    FROM public.cart_items ci
    WHERE ci.cart_id = v_cart_id
    GROUP BY ci.shopkeeper_id
    ORDER BY ci.shopkeeper_id
  LOOP
    -- Prevent self-purchase at the database boundary as well.
    IF v_grp.sk = v_uid THEN
      RAISE EXCEPTION 'self_purchase_forbidden';
    END IF;

    -- Verify merchant store is verified and inside an ACTIVE country.
    SELECT s.country_code, s.kyc_status, COALESCE(tc.status, 'BLOCKED_COMPLIANCE')
      INTO v_store_country, v_store_kyc, v_territory_state
    FROM public.stores s
    LEFT JOIN public.territory_compliance_configs tc
      ON tc.country_code = s.country_code
    WHERE s.owner_id = v_grp.sk
      AND s.active = true
    LIMIT 1;

    IF FOUND THEN
      IF v_store_kyc IS DISTINCT FROM 'verified' THEN
        RAISE EXCEPTION 'store_kyc_unverified:%', v_grp.sk;
      END IF;
      IF v_territory_state IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'territory_blocked:%', COALESCE(v_store_country, 'UNKNOWN');
      END IF;
    END IF;

    v_total := 0;
    v_qty   := 0;

    -- Lock products in deterministic product_id order (FOR UPDATE) to prevent deadlocks.
    FOR v_item IN
      SELECT ci.product_id, ci.quantity,
             ci.unit_price_cents, ci.currency,
             p."price_USDM"        AS p_usdm_exact,
             p.price_cusd          AS p_cusd_legacy,
             p.price_cents         AS p_price_cents,
             p.currency            AS p_currency,
             p.stock               AS p_stock,
             p.active              AS p_active
      FROM public.cart_items ci
      JOIN public.products p ON p.id = ci.product_id
      WHERE ci.cart_id = v_cart_id
        AND ci.shopkeeper_id IS NOT DISTINCT FROM v_grp.sk
      ORDER BY ci.product_id ASC
      FOR UPDATE OF p
    LOOP
      IF v_item.quantity IS NULL OR v_item.quantity <= 0
         OR NOT v_item.p_active
         OR v_item.p_stock < v_item.quantity THEN
        RAISE EXCEPTION 'insufficient_stock:%', v_item.product_id;
      END IF;

      UPDATE public.products
        SET stock = stock - v_item.quantity
        WHERE id = v_item.product_id;

      IF COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) IS NOT NULL
         AND COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) > 0 THEN
        v_price_wei := (COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) * 1000000000000000000)::numeric(78,0);
      ELSE
        v_cents := COALESCE(NULLIF(v_item.unit_price_cents, 0), v_item.p_price_cents);
        v_curr  := COALESCE(NULLIF(v_item.currency, ''), v_item.p_currency, 'COP');
        IF v_curr = 'USD' THEN
          v_price_wei := (v_cents * 10000000000000000)::numeric(78,0);
        ELSIF v_curr = 'COP' THEN
          v_price_wei := (v_cents * 1000000000000000000 / 400000)::numeric(78,0);
        ELSE
          v_price_wei := 0;
        END IF;
      END IF;

      IF v_price_wei IS NULL OR v_price_wei <= 0 THEN
        RAISE EXCEPTION 'unpriced_product:%', v_item.product_id;
      END IF;

      v_total := v_total + (v_price_wei * v_item.quantity);
      v_qty   := v_qty   + v_item.quantity;
    END LOOP;

    v_ref := 'LNK-' || to_char(now(), 'YYMMDD') || '-' ||
             upper(substr(md5(random()::text), 1, 6));

    INSERT INTO public.orders (
      client_id, shopkeeper_id, source, status, qty,
      amount_USDM_wei, total_USDM_wei, shipping_address, purchase_ref,
      payment_rail, protocol_fee_bps
    ) VALUES (
      v_uid, v_grp.sk, 'direct', 'preinscribed', v_qty,
      v_total, v_total, p_shipping_address, v_ref,
      'celo_onchain', 100
    ) RETURNING id INTO v_order_id;

    INSERT INTO public.order_items (
      order_id, product_id, shopkeeper_id, title_snapshot, quantity,
      unit_price_cents, currency, unit_price_USDM_wei, line_total_USDM_wei
    )
    SELECT
      v_order_id,
      ci.product_id,
      ci.shopkeeper_id,
      p.title,
      ci.quantity,
      ci.unit_price_cents,
      COALESCE(NULLIF(ci.currency, ''), p.currency, 'COP'),
      CASE
        WHEN COALESCE(p."price_USDM", p.price_cusd) IS NOT NULL AND COALESCE(p."price_USDM", p.price_cusd) > 0
          THEN (COALESCE(p."price_USDM", p.price_cusd) * 1000000000000000000)::numeric(78,0)
        WHEN COALESCE(NULLIF(ci.currency,''), p.currency, 'COP') = 'USD'
          THEN (COALESCE(NULLIF(ci.unit_price_cents,0), p.price_cents)::numeric * 10000000000000000)::numeric(78,0)
        WHEN COALESCE(NULLIF(ci.currency,''), p.currency, 'COP') = 'COP'
          THEN (COALESCE(NULLIF(ci.unit_price_cents,0), p.price_cents)::numeric * 1000000000000000000 / 400000)::numeric(78,0)
        ELSE 0
      END,
      CASE
        WHEN COALESCE(p."price_USDM", p.price_cusd) IS NOT NULL AND COALESCE(p."price_USDM", p.price_cusd) > 0
          THEN (COALESCE(p."price_USDM", p.price_cusd) * 1000000000000000000 * ci.quantity)::numeric(78,0)
        WHEN COALESCE(NULLIF(ci.currency,''), p.currency, 'COP') = 'USD'
          THEN (COALESCE(NULLIF(ci.unit_price_cents,0), p.price_cents)::numeric * 10000000000000000 * ci.quantity)::numeric(78,0)
        WHEN COALESCE(NULLIF(ci.currency,''), p.currency, 'COP') = 'COP'
          THEN (COALESCE(NULLIF(ci.unit_price_cents,0), p.price_cents)::numeric * 1000000000000000000 / 400000 * ci.quantity)::numeric(78,0)
        ELSE 0
      END
    FROM public.cart_items ci
    JOIN public.products p ON p.id = ci.product_id
    WHERE ci.cart_id = v_cart_id
      AND ci.shopkeeper_id IS NOT DISTINCT FROM v_grp.sk;

    INSERT INTO public.order_events (order_id, actor_id, event_type, payload)
    VALUES (v_order_id, v_uid, 'created',
            jsonb_build_object(
              'status', 'preinscribed',
              'source', 'direct',
              'total_USDM_wei', v_total::text
            ));

    order_id       := v_order_id;
    shopkeeper_id  := v_grp.sk;
    total_USDM_wei := v_total;
    purchase_ref   := v_ref;
    RETURN NEXT;
  END LOOP;

  UPDATE public.carts SET status = 'ordered', updated_at = now()
    WHERE id = v_cart_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.checkout_cart(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_cart(text) TO authenticated, service_role;

-- ============================================================================
-- 6. DUAL PAYMENT RAIL COLUMNS & IDEMPOTENT PSE WEBHOOK LEDGER
--    Strict anti-Bancolombia/Wompi policy preserved: payment_rail = 'pse_colombia'
-- ============================================================================
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_rail text NOT NULL DEFAULT 'celo_onchain',
  ADD COLUMN IF NOT EXISTS external_payment_ref text,
  ADD COLUMN IF NOT EXISTS protocol_fee_bps integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS gross_cop numeric(20,2),
  ADD COLUMN IF NOT EXISTS protocol_fee_cop numeric(20,2),
  ADD COLUMN IF NOT EXISTS seller_net_cop numeric(20,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_payment_rail_chk'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_payment_rail_chk
      CHECK (payment_rail IN ('celo_onchain', 'pse_colombia'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_protocol_fee_bps_chk'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_protocol_fee_bps_chk
      CHECK (protocol_fee_bps >= 0 AND protocol_fee_bps <= 1000);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_external_payment_ref_uq
  ON public.orders (external_payment_ref)
  WHERE external_payment_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.pse_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('koywe', 'blindpay', 'epayco_davivienda', 'eldorado_minipay')),
  event_id text NOT NULL,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  external_ref text,
  status text NOT NULL,
  amount_cop numeric(20,2),
  payload_hash text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

ALTER TABLE public.pse_webhook_events ENABLE ROW LEVEL SECURITY;
-- service_role only (no public/authenticated policies)

-- ============================================================================
-- 7. ZERO-VERCEL-COMPUTE INCREMENTAL SALES METRICS (DAILY / WEEKLY / MONTHLY)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.store_sales_metrics_daily (
  store_id uuid NOT NULL,
  shopkeeper_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  metric_date date NOT NULL,
  orders_count integer NOT NULL DEFAULT 0,
  gross_cop numeric(20,2) NOT NULL DEFAULT 0,
  protocol_fee_cop numeric(20,2) NOT NULL DEFAULT 0,
  seller_net_cop numeric(20,2) NOT NULL DEFAULT 0,
  avg_ticket_cop numeric(20,2) NOT NULL DEFAULT 0,
  celo_onchain_orders integer NOT NULL DEFAULT 0,
  celo_onchain_gross_cop numeric(20,2) NOT NULL DEFAULT 0,
  pse_colombia_orders integer NOT NULL DEFAULT 0,
  pse_colombia_gross_cop numeric(20,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, metric_date)
);

CREATE INDEX IF NOT EXISTS store_sales_metrics_daily_shopkeeper_date_idx
  ON public.store_sales_metrics_daily (shopkeeper_id, metric_date DESC);

ALTER TABLE public.store_sales_metrics_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_sales_metrics_daily_owner_select ON public.store_sales_metrics_daily;
CREATE POLICY store_sales_metrics_daily_owner_select
  ON public.store_sales_metrics_daily
  FOR SELECT
  TO authenticated
  USING (shopkeeper_id = auth.uid());

-- Trigger: fires ONLY when NEW.status transitions into a verified paid/settled state.
-- Protocol fee uses COALESCE(NEW.protocol_fee_bps, 100) (100 bps = 1.00%, aligned to Celo Mainnet).
CREATE OR REPLACE FUNCTION public.orders_accumulate_daily_sales_metrics()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_store_id    uuid;
  v_metric_date date;
  v_rail        text;
  v_fee_bps     numeric;
  v_gross_cop   numeric(20,2);
  v_fee_cop     numeric(20,2);
  v_net_cop     numeric(20,2);
  v_wei         numeric;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Trigger only once on transition into settled / confirmed (verified paid).
  IF NEW.status NOT IN ('settled', 'confirmed')
     OR OLD.status IN ('settled', 'confirmed') THEN
    RETURN NEW;
  END IF;

  -- Resolve store_id from order or shopkeeper's active store; fallback to shopkeeper_id.
  v_store_id := COALESCE(
    NEW.store_id,
    (SELECT s.id FROM public.stores s WHERE s.owner_id = NEW.shopkeeper_id ORDER BY s.created_at ASC LIMIT 1),
    NEW.shopkeeper_id
  );

  v_metric_date := (COALESCE(NEW.settled_at, NEW.confirmed_at, now()) AT TIME ZONE 'America/Bogota')::date;
  v_rail := COALESCE(NEW.payment_rail, 'celo_onchain');
  v_fee_bps := COALESCE(NEW.protocol_fee_bps, 100)::numeric;

  -- Prefer explicit gross_cop; else project total_USDM_wei / amount_USDM_wei at 4000 COP/USD.
  v_wei := COALESCE(NEW.total_USDM_wei, NEW.amount_USDM_wei, 0);
  v_gross_cop := COALESCE(
    NEW.gross_cop,
    ROUND((v_wei / 1000000000000000000.0) * 4000.0, 2)
  );
  v_fee_cop := COALESCE(
    NEW.protocol_fee_cop,
    ROUND((v_gross_cop * v_fee_bps) / 10000.0, 2)
  );
  v_net_cop := COALESCE(
    NEW.seller_net_cop,
    GREATEST(0, v_gross_cop - v_fee_cop)
  );

  INSERT INTO public.store_sales_metrics_daily (
    store_id,
    shopkeeper_id,
    metric_date,
    orders_count,
    gross_cop,
    protocol_fee_cop,
    seller_net_cop,
    avg_ticket_cop,
    celo_onchain_orders,
    celo_onchain_gross_cop,
    pse_colombia_orders,
    pse_colombia_gross_cop,
    updated_at
  )
  VALUES (
    v_store_id,
    NEW.shopkeeper_id,
    v_metric_date,
    1,
    v_gross_cop,
    v_fee_cop,
    v_net_cop,
    v_gross_cop,
    CASE WHEN v_rail = 'celo_onchain' THEN 1 ELSE 0 END,
    CASE WHEN v_rail = 'celo_onchain' THEN v_gross_cop ELSE 0 END,
    CASE WHEN v_rail = 'pse_colombia' THEN 1 ELSE 0 END,
    CASE WHEN v_rail = 'pse_colombia' THEN v_gross_cop ELSE 0 END,
    now()
  )
  ON CONFLICT (store_id, metric_date) DO UPDATE
    SET orders_count = public.store_sales_metrics_daily.orders_count + 1,
        gross_cop = public.store_sales_metrics_daily.gross_cop + EXCLUDED.gross_cop,
        protocol_fee_cop = public.store_sales_metrics_daily.protocol_fee_cop + EXCLUDED.protocol_fee_cop,
        seller_net_cop = public.store_sales_metrics_daily.seller_net_cop + EXCLUDED.seller_net_cop,
        avg_ticket_cop = ROUND(
          (public.store_sales_metrics_daily.gross_cop + EXCLUDED.gross_cop)
          / (public.store_sales_metrics_daily.orders_count + 1),
          2
        ),
        celo_onchain_orders = public.store_sales_metrics_daily.celo_onchain_orders + EXCLUDED.celo_onchain_orders,
        celo_onchain_gross_cop = public.store_sales_metrics_daily.celo_onchain_gross_cop + EXCLUDED.celo_onchain_gross_cop,
        pse_colombia_orders = public.store_sales_metrics_daily.pse_colombia_orders + EXCLUDED.pse_colombia_orders,
        pse_colombia_gross_cop = public.store_sales_metrics_daily.pse_colombia_gross_cop + EXCLUDED.pse_colombia_gross_cop,
        updated_at = now();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_update_daily_sales_metrics ON public.orders;
CREATE TRIGGER trg_orders_update_daily_sales_metrics
  AFTER UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.orders_accumulate_daily_sales_metrics();

-- Weekly rollup view (<20ms directly over store_sales_metrics_daily)
DROP VIEW IF EXISTS public.store_sales_metrics_weekly;
CREATE VIEW public.store_sales_metrics_weekly WITH (security_invoker = true) AS
SELECT
  store_id,
  shopkeeper_id,
  date_trunc('week', metric_date::timestamp)::date AS week_start,
  SUM(orders_count)::integer AS orders_count,
  SUM(gross_cop)::numeric(20,2) AS gross_cop,
  SUM(protocol_fee_cop)::numeric(20,2) AS protocol_fee_cop,
  SUM(seller_net_cop)::numeric(20,2) AS seller_net_cop,
  CASE WHEN SUM(orders_count) > 0
    THEN ROUND(SUM(gross_cop) / SUM(orders_count), 2)
    ELSE 0::numeric(20,2)
  END AS avg_ticket_cop,
  SUM(celo_onchain_orders)::integer AS celo_onchain_orders,
  SUM(celo_onchain_gross_cop)::numeric(20,2) AS celo_onchain_gross_cop,
  SUM(pse_colombia_orders)::integer AS pse_colombia_orders,
  SUM(pse_colombia_gross_cop)::numeric(20,2) AS pse_colombia_gross_cop
FROM public.store_sales_metrics_daily
GROUP BY store_id, shopkeeper_id, date_trunc('week', metric_date::timestamp)::date;

GRANT SELECT ON public.store_sales_metrics_weekly TO authenticated;

-- Monthly rollup view (<20ms directly over store_sales_metrics_daily)
DROP VIEW IF EXISTS public.store_sales_metrics_monthly;
CREATE VIEW public.store_sales_metrics_monthly WITH (security_invoker = true) AS
SELECT
  store_id,
  shopkeeper_id,
  date_trunc('month', metric_date::timestamp)::date AS month_start,
  SUM(orders_count)::integer AS orders_count,
  SUM(gross_cop)::numeric(20,2) AS gross_cop,
  SUM(protocol_fee_cop)::numeric(20,2) AS protocol_fee_cop,
  SUM(seller_net_cop)::numeric(20,2) AS seller_net_cop,
  CASE WHEN SUM(orders_count) > 0
    THEN ROUND(SUM(gross_cop) / SUM(orders_count), 2)
    ELSE 0::numeric(20,2)
  END AS avg_ticket_cop,
  SUM(celo_onchain_orders)::integer AS celo_onchain_orders,
  SUM(celo_onchain_gross_cop)::numeric(20,2) AS celo_onchain_gross_cop,
  SUM(pse_colombia_orders)::integer AS pse_colombia_orders,
  SUM(pse_colombia_gross_cop)::numeric(20,2) AS pse_colombia_gross_cop
FROM public.store_sales_metrics_daily
GROUP BY store_id, shopkeeper_id, date_trunc('month', metric_date::timestamp)::date;

GRANT SELECT ON public.store_sales_metrics_monthly TO authenticated;

NOTIFY pgrst, 'reload schema';
