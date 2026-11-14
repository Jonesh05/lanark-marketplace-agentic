-- Human-centric store profile metadata (business_rubro, internal_tax_code,
-- geographic fields city/neighborhood, operational prep_time_minutes,
-- delivery_coverage, banner_url) and updated public_catalog view.
-- Additive and idempotent: safe to run multiple times on existing environments.

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS business_category text,
  ADD COLUMN IF NOT EXISTS ciiu_code text,
  ADD COLUMN IF NOT EXISTS business_rubro text,
  ADD COLUMN IF NOT EXISTS internal_tax_code text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS neighborhood text,
  ADD COLUMN IF NOT EXISTS prep_time_minutes integer DEFAULT 30,
  ADD COLUMN IF NOT EXISTS delivery_coverage text DEFAULT 'city',
  ADD COLUMN IF NOT EXISTS banner_url text;

ALTER TABLE public.stores
  DROP CONSTRAINT IF EXISTS stores_ciiu_code_check,
  DROP CONSTRAINT IF EXISTS stores_internal_tax_code_check;

DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_ciiu_code_check
    CHECK (ciiu_code IS NULL OR ciiu_code IN ('5611', '4711', '4761', '5630', '9602', '4741', '4771'))
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_internal_tax_code_check
    CHECK (internal_tax_code IS NULL OR internal_tax_code IN ('5611', '4711', '4761', '5630', '9602', '4741', '4771'))
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DROP VIEW IF EXISTS public_catalog;
CREATE VIEW public_catalog WITH (security_invoker = true) AS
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
  p.price_USDM,
  p.created_at,
  p.store_id,
  p.shopkeeper_id,
  s.name AS store_name,
  s.slug AS store_slug,
  s.country AS store_country,
  s.city AS store_city,
  COALESCE(s.business_rubro, s.business_category) AS store_rubro,
  COALESCE(s.business_rubro, s.business_category) AS store_category,
  COALESCE(s.internal_tax_code, s.ciiu_code) AS store_ciiu,
  s.logo_url AS store_logo_url
FROM products p
LEFT JOIN stores s ON s.id = p.store_id
WHERE p.active = true;

GRANT SELECT ON public_catalog TO anon, authenticated;
