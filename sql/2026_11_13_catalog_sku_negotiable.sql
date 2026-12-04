-- Catalog bulk import: per-owner SKU and per-product "negotiable" flag.
--
-- What it does
--   1. products.sku        text, optional. The shopkeeper's own code for a product.
--   2. products.negotiable boolean NOT NULL DEFAULT true. Existing rows become
--      negotiable, which is today's behavior (every product accepts offers).
--   3. products_owner_sku_uq: plain unique index on (shopkeeper_id, sku). NULL
--      skus never collide, and the import can upsert with
--      ON CONFLICT (shopkeeper_id, sku).
--   4. products_sku_format_chk: sku is NULL or matches [A-Za-z0-9._-]{1,40}.
--   5. my_store_products and public_catalog are re-created with the two new
--      columns appended at the end (the only change CREATE OR REPLACE VIEW
--      accepts). public_catalog keeps the column list of
--      2026_10_26_store_profile_human.sql, so that migration must already be
--      applied.
--   6. Trigger on offers: an offer on a product with negotiable = false is
--      refused with the exception 'product_not_negotiable'. This is the
--      authoritative check for every code path that inserts into offers.
--
-- Safe to re-run: every statement is additive and idempotent (IF NOT EXISTS,
-- CREATE OR REPLACE, or a guard on the system catalogs). Nothing is dropped,
-- renamed or retyped.
--
-- How to run (from the repository root; the script reads the database URL from
-- .env and runs the file inside one transaction, so a failure applies nothing):
--   node scripts/run_migration.js 2026_11_13_catalog_sku_negotiable.sql

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
ALTER TABLE products ADD COLUMN IF NOT EXISTS sku text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS negotiable boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------
-- 2. One SKU per shopkeeper. Not partial on purpose: PostgREST can only
--    target a plain unique index with ON CONFLICT (shopkeeper_id, sku).
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS products_owner_sku_uq ON products (shopkeeper_id, sku);

-- ---------------------------------------------------------------------
-- 3. SKU format. Same rule as lib/catalog-import (SKU_PATTERN).
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_sku_format_chk'
      AND conrelid = 'products'::regclass
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT products_sku_format_chk
      CHECK (sku IS NULL OR sku ~ '^[A-Za-z0-9._-]{1,40}$');
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 4. Private dashboard view. Same text as 2026_06_18_tenant_separation.sql;
--    p.* now also yields sku and negotiable, appended after the old columns.
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW my_store_products WITH (security_invoker = true) AS
SELECT p.*
FROM products p
WHERE p.shopkeeper_id = auth.uid();

GRANT SELECT ON my_store_products TO authenticated;

-- ---------------------------------------------------------------------
-- 5. Public marketplace view. Column list copied from
--    2026_10_26_store_profile_human.sql, with p.sku and p.negotiable added
--    at the very end.
-- ---------------------------------------------------------------------
CREATE OR REPLACE VIEW public_catalog WITH (security_invoker = true) AS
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
  s.logo_url AS store_logo_url,
  p.sku,
  p.negotiable
FROM products p
LEFT JOIN stores s ON s.id = p.store_id
WHERE p.active = true;

GRANT SELECT ON public_catalog TO anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. No offers on fixed-price products. SECURITY DEFINER so the check also
--    sees products the caller cannot read through RLS (drafts); it only
--    reads one boolean and never returns data.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offers_require_negotiable_product()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM products p
    WHERE p.id = NEW.product_id
      AND p.negotiable = false
  ) THEN
    RAISE EXCEPTION 'product_not_negotiable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'trg_offers_require_negotiable_product'
      AND tgrelid = 'offers'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_offers_require_negotiable_product
      BEFORE INSERT ON offers
      FOR EACH ROW
      EXECUTE FUNCTION public.offers_require_negotiable_product();
  END IF;
END $$;

-- Ask PostgREST to pick up the new columns right away.
NOTIFY pgrst, 'reload schema';
