-- Store profile metadata (business category + Colombian CIIU classification)
-- and extended public_catalog view.
-- Additive and idempotent: safe to run multiple times on existing environments.

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS business_category text,
  ADD COLUMN IF NOT EXISTS ciiu_code text;

DO $$
BEGIN
  ALTER TABLE stores
    ADD CONSTRAINT stores_ciiu_code_check
    CHECK (ciiu_code IS NULL OR ciiu_code IN ('4761','4711','5611','5630','9602'))
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DROP VIEW IF EXISTS public_catalog;
CREATE VIEW public_catalog WITH (security_invoker = true) AS
SELECT
  p.id, p.title, p.description, p.image_url, p.thumbnail_url,
  p.price_cents, p.currency, p.settle_token, p.stock,
  p.category, p.brand, p.rating, p.discount_percentage, p.tags,
  p.price_cop, p.price_USDM, p.created_at,
  p.store_id, p.shopkeeper_id,
  s.name AS store_name, s.slug AS store_slug,
  s.country AS store_country,
  s.business_category AS store_category,
  s.ciiu_code AS store_ciiu,
  s.logo_url AS store_logo_url
FROM products p
LEFT JOIN stores s ON s.id = p.store_id
WHERE p.active = true;

GRANT SELECT ON public_catalog TO anon, authenticated;
