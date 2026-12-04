-- Bridge migration for environments where `products.price_cusd` exists instead of `products."price_USDM"`,
-- and `stores` / `public_catalog` have not yet received store-profile + catalog-SKU + negotiable updates.
-- Safe, additive, and idempotent: runs in a single transaction.

-- 1. Store profile metadata columns (idempotent)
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

-- 2. Product columns: quoted "price_USDM" for PostgREST case-exact compatibility, sku, negotiable
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "price_USDM" numeric,
  ADD COLUMN IF NOT EXISTS sku text,
  ADD COLUMN IF NOT EXISTS negotiable boolean NOT NULL DEFAULT true;

-- Backfill "price_USDM" from existing price_cusd where missing
UPDATE public.products
SET "price_USDM" = price_cusd
WHERE "price_USDM" IS NULL
  AND price_cusd IS NOT NULL;

-- Keep "price_USDM" and price_cusd synchronized on future INSERT/UPDATE
CREATE OR REPLACE FUNCTION public.products_sync_price_usdm_cusd()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."price_USDM" IS NOT NULL AND NEW.price_cusd IS NULL THEN
      NEW.price_cusd := NEW."price_USDM";
    ELSIF NEW.price_cusd IS NOT NULL AND NEW."price_USDM" IS NULL THEN
      NEW."price_USDM" := NEW.price_cusd;
    END IF;
  ELSE
    IF NEW."price_USDM" IS DISTINCT FROM OLD."price_USDM" AND NEW."price_USDM" IS NOT NULL THEN
      NEW.price_cusd := NEW."price_USDM";
    ELSIF NEW.price_cusd IS DISTINCT FROM OLD.price_cusd AND NEW.price_cusd IS NOT NULL THEN
      NEW."price_USDM" := NEW.price_cusd;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_sync_price_usdm_cusd ON public.products;
CREATE TRIGGER trg_products_sync_price_usdm_cusd
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.products_sync_price_usdm_cusd();

-- 3. Unique index for bulk catalog import upsert ON CONFLICT (shopkeeper_id, sku)
CREATE UNIQUE INDEX IF NOT EXISTS products_owner_sku_uq
  ON public.products (shopkeeper_id, sku);

-- 4. SKU format constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_sku_format_chk'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_sku_format_chk
      CHECK (sku IS NULL OR sku ~ '^[A-Za-z0-9._-]{1,40}$');
  END IF;
END $$;

-- 5. Recreate views including both "price_USDM", price_cusd, sku, negotiable, and store profile fields
DROP VIEW IF EXISTS public.my_store_products;
CREATE VIEW public.my_store_products WITH (security_invoker = true) AS
SELECT p.*
FROM public.products p
WHERE p.shopkeeper_id = auth.uid();

GRANT SELECT ON public.my_store_products TO authenticated;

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
  s.country AS store_country,
  s.city AS store_city,
  COALESCE(s.business_rubro, s.business_category) AS store_rubro,
  COALESCE(s.business_rubro, s.business_category) AS store_category,
  COALESCE(s.internal_tax_code, s.ciiu_code) AS store_ciiu,
  s.logo_url AS store_logo_url,
  p.sku,
  p.negotiable
FROM public.products p
LEFT JOIN public.stores s ON s.id = p.store_id
WHERE p.active = true;

GRANT SELECT ON public.public_catalog TO anon, authenticated;

-- 6. Guard offers on fixed-price (negotiable = false) products
CREATE OR REPLACE FUNCTION public.offers_require_negotiable_product()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.products p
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
      AND tgrelid = 'public.offers'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_offers_require_negotiable_product
      BEFORE INSERT ON public.offers
      FOR EACH ROW
      EXECUTE FUNCTION public.offers_require_negotiable_product();
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
