-- LANARK Commerce — Progressive Onboarding (`Staging -> Live Lite`),
-- Dual Settlement Rail Readiness (Celo + ePayco Split Payout), and
-- Mandate / Split Wallet Vault Columns for `store_kyc_records`.
--
-- Safe, strictly additive, idempotent migration:
--   - ZERO DROP TABLE, ZERO TRUNCATE, ZERO destructive DELETE.
--   - Grandfathers existing `kyc_status = 'verified'` stores into `onboarding_stage = 'live'`.
--   - Preserves all 36 columns and search normalization of `public.public_catalog`.
--   - Hardens `public.guard_stores_kyc_columns()` so `authenticated` / `anon` cannot
--     self-promote `kyc_status`, `kyc_tier`, `onboarding_stage`, `celo_rail_status`,
--     or `fiat_split_status`.

-- ============================================================================
-- 1. `public.stores` PROGRESSIVE STAGE, RAIL STATUSES & EXTENDED KYC STATUSES
-- ============================================================================
ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS onboarding_stage text NOT NULL DEFAULT 'staging',
  ADD COLUMN IF NOT EXISTS celo_rail_status text NOT NULL DEFAULT 'inactive',
  ADD COLUMN IF NOT EXISTS fiat_split_status text NOT NULL DEFAULT 'inactive';

-- Grandfather already-verified live stores into `onboarding_stage = 'live'`.
-- Pending / staging stores remain untouched (`'staging'`).
UPDATE public.stores
SET onboarding_stage = 'live'
WHERE kyc_status = 'verified'
  AND onboarding_stage IS DISTINCT FROM 'live';

-- Grandfather already-verified stores with an ePayco merchant ID into
-- `fiat_split_status = 'active'` (idempotent; only promotes `'inactive'`).
UPDATE public.stores
SET fiat_split_status = 'active'
WHERE kyc_status = 'verified'
  AND epayco_merchant_id IS NOT NULL
  AND btrim(epayco_merchant_id) <> ''
  AND fiat_split_status = 'inactive';

-- Grandfather already-verified stores whose owner already has a valid Celo
-- 0x wallet in `profiles.primary_address` into `celo_rail_status = 'active'`
-- (idempotent; only promotes `'inactive'`).
UPDATE public.stores s
SET celo_rail_status = 'active'
FROM public.profiles p
WHERE s.owner_id = p.id
  AND s.kyc_status = 'verified'
  AND s.celo_rail_status = 'inactive'
  AND p.primary_address IS NOT NULL
  AND btrim(p.primary_address) ~ '^0x[a-fA-F0-9]{40}$';

ALTER TABLE public.stores
  DROP CONSTRAINT IF EXISTS stores_onboarding_stage_chk,
  DROP CONSTRAINT IF EXISTS stores_celo_rail_status_chk,
  DROP CONSTRAINT IF EXISTS stores_fiat_split_status_chk;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_onboarding_stage_chk
  CHECK (onboarding_stage IN ('staging', 'live'))
  NOT VALID;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_celo_rail_status_chk
  CHECK (celo_rail_status IN ('inactive', 'pending_activation', 'active', 'action_required'))
  NOT VALID;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_fiat_split_status_chk
  CHECK (fiat_split_status IN ('inactive', 'pending_activation', 'active', 'action_required'))
  NOT VALID;

-- Safely replace any existing `kyc_status` CHECK constraint on `public.stores`
-- to support `'pending_review'` and `'action_required'`.
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.stores'::regclass
      AND c.contype = 'c'
      AND (
        c.conname IN ('stores_kyc_status_chk', 'stores_kyc_status_check')
        OR pg_get_constraintdef(c.oid) ILIKE '%kyc_status%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.stores DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;
END
$$;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_kyc_status_chk
  CHECK (
    kyc_status IN (
      'pending',
      'pending_review',
      'under_review',
      'verified',
      'action_required',
      'rejected'
    )
  )
  NOT VALID;

CREATE INDEX IF NOT EXISTS stores_active_live_territory_idx
  ON public.stores (country_code, department_code, municipality_code)
  WHERE active = true
    AND (
      kyc_status = 'verified'
      OR (kyc_status = 'pending_review' AND onboarding_stage = 'live')
    );

COMMENT ON COLUMN public.stores.onboarding_stage IS
  'Progressive storefront stage: staging (private draft) or live (publicly visible via verified or prechecked Live Lite). Server-managed.';
COMMENT ON COLUMN public.stores.celo_rail_status IS
  'Celo USDm settlement rail activation status (inactive, pending_activation, active, action_required). Server-managed.';
COMMENT ON COLUMN public.stores.fiat_split_status IS
  'Colombia COP Split Payments (PSE/ePayco) rail activation status (inactive, pending_activation, active, action_required). Server-managed.';

-- ============================================================================
-- 2. P0 SECURITY GUARD: SERVER-MANAGED LIFECYCLE & RAIL COLUMNS ON `stores`
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_stores_kyc_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  v_jwt_role text;
  v_claims_raw text;
BEGIN
  v_jwt_role := NULLIF(current_setting('request.jwt.claim.role', true), '');
  IF v_jwt_role IS NULL THEN
    v_claims_raw := NULLIF(current_setting('request.jwt.claims', true), '');
    IF v_claims_raw IS NOT NULL AND left(ltrim(v_claims_raw), 1) = '{' THEN
      v_jwt_role := NULLIF(v_claims_raw::jsonb ->> 'role', '');
    END IF;
  END IF;

  IF v_jwt_role IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.kyc_status := 'pending';
      NEW.kyc_tier := 'none';
      NEW.onboarding_stage := 'staging';
      NEW.celo_rail_status := 'inactive';
      NEW.fiat_split_status := 'inactive';
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.kyc_status IS DISTINCT FROM OLD.kyc_status
         OR NEW.kyc_tier IS DISTINCT FROM OLD.kyc_tier
         OR NEW.onboarding_stage IS DISTINCT FROM OLD.onboarding_stage
         OR NEW.celo_rail_status IS DISTINCT FROM OLD.celo_rail_status
         OR NEW.fiat_split_status IS DISTINCT FROM OLD.fiat_split_status THEN
        RAISE EXCEPTION 'kyc_status_server_managed'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_stores_kyc_status ON public.stores;
CREATE TRIGGER trg_guard_stores_kyc_status
  BEFORE UPDATE ON public.stores
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_stores_kyc_columns();

DROP TRIGGER IF EXISTS trg_guard_stores_kyc_insert ON public.stores;
CREATE TRIGGER trg_guard_stores_kyc_insert
  BEFORE INSERT ON public.stores
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_stores_kyc_columns();

-- ============================================================================
-- 3. PUBLIC CATALOG & ACTIVE TERRITORY COVERAGE VIEWS (VERIFIED + LIVE LITE)
--    Preserves all 36 columns in identical order from 2026_12_07_spanish_search_unaccent.sql.
-- ============================================================================
CREATE OR REPLACE VIEW public.public_catalog WITH (security_invoker = true) AS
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
  s.municipality_code AS store_municipality_code,
  public.lanark_search_normalize(
    concat_ws(' ', p.title, p.description, p.category, p.brand, p.sku, s.name)
  ) AS search_text,
  public.lanark_search_normalize(p.category) AS category_normalized,
  public.lanark_search_normalize(p.brand) AS brand_normalized
FROM public.products p
LEFT JOIN public.stores s ON s.id = p.store_id
LEFT JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(s.country_code, s.country, 'CO')
WHERE p.active = true
  AND (
    p.store_id IS NULL
    OR (
      s.active = true
      AND (
        s.kyc_status = 'verified'
        OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
      )
      AND COALESCE(tc.status, 'BLOCKED_COMPLIANCE') = 'ACTIVE'
    )
  );

GRANT SELECT ON public.public_catalog TO anon, authenticated;

CREATE OR REPLACE VIEW public.active_territory_municipalities WITH (security_invoker = true) AS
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
  AND (
    s.kyc_status = 'verified'
    OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
  )
  AND s.department_code IS NOT NULL
  AND s.municipality_code IS NOT NULL
GROUP BY s.country_code, s.department_code, s.municipality_code;

GRANT SELECT ON public.active_territory_municipalities TO anon, authenticated;

-- ============================================================================
-- 4. ADDITIVE `public.store_kyc_records` COLUMNS (DIAN DV, SPLIT PAYOUT, MANDATE)
-- ============================================================================
ALTER TABLE public.store_kyc_records
  ADD COLUMN IF NOT EXISTS person_type text DEFAULT 'natural',
  ADD COLUMN IF NOT EXISTS dian_dv text,
  ADD COLUMN IF NOT EXISTS split_entity_code text,
  ADD COLUMN IF NOT EXISTS split_entity_name text,
  ADD COLUMN IF NOT EXISTS split_account_type text,
  ADD COLUMN IF NOT EXISTS split_account_masked text,
  ADD COLUMN IF NOT EXISTS split_account_encrypted text,
  ADD COLUMN IF NOT EXISTS split_account_iv text,
  ADD COLUMN IF NOT EXISTS split_account_auth_tag text,
  ADD COLUMN IF NOT EXISTS split_account_hash text,
  ADD COLUMN IF NOT EXISTS split_holder_verified boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS mandate_version text,
  ADD COLUMN IF NOT EXISTS mandate_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS mandate_accepted_ip_hash text,
  ADD COLUMN IF NOT EXISTS action_required_fields text[] DEFAULT '{}';

ALTER TABLE public.store_kyc_records
  DROP CONSTRAINT IF EXISTS store_kyc_records_person_type_check,
  DROP CONSTRAINT IF EXISTS store_kyc_records_split_account_type_check,
  DROP CONSTRAINT IF EXISTS store_kyc_records_dian_dv_check;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_person_type_check
  CHECK (person_type IS NULL OR person_type IN ('natural', 'juridica'))
  NOT VALID;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_split_account_type_check
  CHECK (
    split_account_type IS NULL
    OR split_account_type IN ('billetera_digital', 'ahorros', 'corriente')
  )
  NOT VALID;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_dian_dv_check
  CHECK (dian_dv IS NULL OR dian_dv ~ '^[0-9]$')
  NOT VALID;

-- Safely replace any existing `review_status` CHECK constraint on `public.store_kyc_records`
-- to support `'pending_review'` and `'action_required'`.
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.store_kyc_records'::regclass
      AND c.contype = 'c'
      AND (
        c.conname IN ('store_kyc_records_review_status_check', 'store_kyc_records_review_status_chk')
        OR pg_get_constraintdef(c.oid) ILIKE '%review_status%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.store_kyc_records DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;
END
$$;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_review_status_check
  CHECK (
    review_status IN (
      'pending',
      'pending_review',
      'under_review',
      'verified',
      'action_required',
      'rejected'
    )
  )
  NOT VALID;

-- Ask PostgREST to reload schema cache immediately.
NOTIFY pgrst, 'reload schema';
