-- LANARK 2026-12-21: Promotional Pricing with Instant Expiration, Shopkeeper
-- Price Authority Trigger, Preserved 36+4 Column public_catalog View,
-- Fair Per-Store Home Preview View, and Media Import Queue.
-- Strictly ADDITIVE and IDEMPOTENT for live PostgreSQL.

-- =====================================================================
-- 1. PROMOTIONAL PRICING & TAXONOMY COLUMNS ON PRODUCTS
-- =====================================================================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS compare_at_price_cents integer,
  ADD COLUMN IF NOT EXISTS promo_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS subcategory text,
  ADD COLUMN IF NOT EXISTS season_tag text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'negotiable'
  ) THEN
    ALTER TABLE public.products ALTER COLUMN negotiable SET DEFAULT false;
  END IF;
END $$;

-- Use NOT VALID so legacy rows never abort the migration; enforced on all new writes.
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_stock_non_negative;
ALTER TABLE public.products ADD CONSTRAINT products_stock_non_negative
  CHECK (stock >= 0) NOT VALID;

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_compare_at_valid;
ALTER TABLE public.products ADD CONSTRAINT products_compare_at_valid
  CHECK (
    compare_at_price_cents IS NULL
    OR (
      compare_at_price_cents > price_cents
      AND compare_at_price_cents <= 2000000000
    )
  ) NOT VALID;

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_discount_pct_bounds;
ALTER TABLE public.products ADD CONSTRAINT products_discount_pct_bounds
  CHECK (
    discount_percentage IS NULL
    OR (discount_percentage >= 0 AND discount_percentage <= 90)
  ) NOT VALID;

-- =====================================================================
-- 2. APPEND-ONLY PRICE AUDIT & SHOPKEEPER-ONLY MUTATION GUARD
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.product_price_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  shopkeeper_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  old_price_cents integer,
  new_price_cents integer,
  old_compare_at_price_cents integer,
  new_compare_at_price_cents integer,
  old_discount_percentage numeric,
  new_discount_percentage numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_price_audit_product_idx
  ON public.product_price_audit (product_id, created_at DESC);

ALTER TABLE public.product_price_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS product_price_audit_owner_read ON public.product_price_audit;
CREATE POLICY product_price_audit_owner_read ON public.product_price_audit
  FOR SELECT USING (shopkeeper_id = auth.uid());

-- Enforce that ONLY the owning authenticated shopkeeper may alter prices or
-- discounts. Blocks even service_role / platform scripts (auth.uid() IS NULL).
CREATE OR REPLACE FUNCTION public.enforce_shopkeeper_price_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF (
    NEW.price_cents IS DISTINCT FROM OLD.price_cents
    OR NEW.compare_at_price_cents IS DISTINCT FROM OLD.compare_at_price_cents
    OR NEW.discount_percentage IS DISTINCT FROM OLD.discount_percentage
    OR NEW."price_USDM" IS DISTINCT FROM OLD."price_USDM"
    OR NEW.promo_ends_at IS DISTINCT FROM OLD.promo_ends_at
  ) THEN
    IF v_uid IS NULL OR v_uid IS DISTINCT FROM OLD.shopkeeper_id THEN
      RAISE EXCEPTION 'shopkeeper_price_ownership_required'
        USING ERRCODE = '42501',
              DETAIL = 'Only the owning shopkeeper session may modify product prices or discounts.';
    END IF;
    IF NEW.shopkeeper_id IS DISTINCT FROM OLD.shopkeeper_id THEN
      RAISE EXCEPTION 'shopkeeper_transfer_forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_shopkeeper_price_ownership ON public.products;
CREATE TRIGGER trg_enforce_shopkeeper_price_ownership
  BEFORE UPDATE OF price_cents, compare_at_price_cents, discount_percentage, "price_USDM", promo_ends_at
  ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_shopkeeper_price_ownership();

CREATE OR REPLACE FUNCTION public.log_product_price_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (
    NEW.price_cents IS DISTINCT FROM OLD.price_cents
    OR NEW.compare_at_price_cents IS DISTINCT FROM OLD.compare_at_price_cents
    OR NEW.discount_percentage IS DISTINCT FROM OLD.discount_percentage
  ) THEN
    INSERT INTO public.product_price_audit (
      product_id, shopkeeper_id, actor_id,
      old_price_cents, new_price_cents,
      old_compare_at_price_cents, new_compare_at_price_cents,
      old_discount_percentage, new_discount_percentage
    ) VALUES (
      NEW.id, NEW.shopkeeper_id, COALESCE(auth.uid(), NEW.shopkeeper_id),
      OLD.price_cents, NEW.price_cents,
      OLD.compare_at_price_cents, NEW.compare_at_price_cents,
      OLD.discount_percentage, NEW.discount_percentage
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_product_price_change ON public.products;
CREATE TRIGGER trg_log_product_price_change
  AFTER UPDATE OF price_cents, compare_at_price_cents, discount_percentage
  ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.log_product_price_change();

-- =====================================================================
-- 3. PUBLIC CATALOG PROJECTION (PRESERVES EXACT 36 COLUMNS + APPENDS 4)
--    - Auto-reverts expired promo_ends_at to compare_at_price_cents at read time
--    - Normalizes 'Colombia' -> 'CO' for territory_compliance_configs join
--    - Matches legacy products with store_id IS NULL via owner_id = shopkeeper_id
-- =====================================================================
CREATE OR REPLACE VIEW public.public_catalog WITH (security_invoker = true) AS
SELECT
  p.id,
  p.title,
  p.description,
  p.image_url,
  p.thumbnail_url,
  CASE
    WHEN p.promo_ends_at IS NOT NULL
      AND p.promo_ends_at <= now()
      AND p.compare_at_price_cents IS NOT NULL
      AND p.compare_at_price_cents > p.price_cents
    THEN p.compare_at_price_cents
    ELSE p.price_cents
  END AS price_cents,
  p.currency,
  p.settle_token,
  p.stock,
  p.category,
  p.brand,
  p.rating,
  CASE
    WHEN p.promo_ends_at IS NOT NULL AND p.promo_ends_at <= now() THEN NULL
    ELSE p.discount_percentage
  END AS discount_percentage,
  p.tags,
  p.price_cop,
  p."price_USDM",
  p.price_cusd,
  p.created_at,
  COALESCE(p.store_id, s.id) AS store_id,
  p.shopkeeper_id,
  s.name AS store_name,
  s.slug AS store_slug,
  COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  ) AS store_country,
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
    concat_ws(' ', p.title, p.description, p.category, p.subcategory, p.brand, p.sku, s.name)
  ) AS search_text,
  public.lanark_search_normalize(p.category) AS category_normalized,
  public.lanark_search_normalize(p.brand) AS brand_normalized,
  CASE
    WHEN p.promo_ends_at IS NOT NULL AND p.promo_ends_at <= now() THEN NULL
    ELSE p.compare_at_price_cents
  END AS compare_at_price_cents,
  p.promo_ends_at,
  p.subcategory,
  p.season_tag
FROM public.products p
LEFT JOIN public.stores s
  ON s.id = p.store_id
  OR (p.store_id IS NULL AND p.shopkeeper_id IS NOT NULL AND s.owner_id = p.shopkeeper_id AND s.active = true)
LEFT JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  )
WHERE p.active = true
  AND s.id IS NOT NULL
  AND s.active = true
  AND (
    s.kyc_status IS NULL
    OR s.kyc_status = 'verified'
    OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
  )
  AND COALESCE(tc.status, 'BLOCKED_COMPLIANCE') = 'ACTIVE';

GRANT SELECT ON public.public_catalog TO anon, authenticated;
GRANT SELECT ON public.territory_compliance_configs TO anon, authenticated;

-- Extend active_territory_municipalities appending store_names & store_slugs cleanly.
CREATE OR REPLACE VIEW public.active_territory_municipalities WITH (security_invoker = true) AS
SELECT
  s.country_code,
  s.department_code,
  s.municipality_code,
  COUNT(DISTINCT s.id)::integer AS active_stores_count,
  COUNT(DISTINCT p.id)::integer AS active_products_count,
  array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL) AS store_names,
  array_agg(DISTINCT s.slug) FILTER (WHERE s.slug IS NOT NULL) AS store_slugs
FROM public.stores s
JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  )
 AND tc.status = 'ACTIVE'
JOIN public.products p
  ON (p.store_id = s.id OR (p.store_id IS NULL AND p.shopkeeper_id = s.owner_id))
 AND p.active = true
 AND p.stock > 0
WHERE s.active = true
  AND (
    s.kyc_status IS NULL
    OR s.kyc_status = 'verified'
    OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
  )
  AND s.department_code IS NOT NULL
  AND s.municipality_code IS NOT NULL
GROUP BY s.country_code, s.department_code, s.municipality_code;

GRANT SELECT ON public.active_territory_municipalities TO anon, authenticated;

-- Partitioned per-store home preview view: max 10 products per store on "/".
CREATE OR REPLACE VIEW public.public_home_store_products
WITH (security_invoker = true) AS
SELECT *
FROM (
  SELECT
    pc.*,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(pc.store_slug, '__unlinked__')
      ORDER BY pc.rating DESC NULLS LAST, pc.created_at DESC, pc.id ASC
    ) AS store_rank,
    COUNT(*) OVER (
      PARTITION BY COALESCE(pc.store_slug, '__unlinked__')
    )::integer AS store_total_products
  FROM public.public_catalog pc
) ranked
WHERE ranked.store_rank <= 10;

GRANT SELECT ON public.public_home_store_products TO anon, authenticated;

-- =====================================================================
-- 4. ASYNC ZERO-TRUST MEDIA INGESTION QUEUE (FOR BULK EXCEL IMPORTS)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.product_media_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  shopkeeper_id uuid NOT NULL,
  source_url text NOT NULL,
  source_url_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  error_code text,
  low_resolution boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_media_import_jobs_store_status_idx
  ON public.product_media_import_jobs (store_id, status, created_at ASC);

ALTER TABLE public.product_media_import_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS media_jobs_owner_all ON public.product_media_import_jobs;
CREATE POLICY media_jobs_owner_all ON public.product_media_import_jobs
  FOR ALL USING (shopkeeper_id = auth.uid()) WITH CHECK (shopkeeper_id = auth.uid());

NOTIFY pgrst, 'reload schema';
