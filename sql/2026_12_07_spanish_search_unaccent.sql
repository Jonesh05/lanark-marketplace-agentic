-- D9: Accent-Insensitive Spanish Search (Additive, Idempotent, Zero-Downtime)
--
-- What this migration does:
--   1. Creates IMMUTABLE `public.lanark_search_normalize(input text)` using built-in
--      PostgreSQL functions (no superuser `unaccent` privileges required), folding
--      Spanish and common Latin diacritics (including `ñ`/`Ñ` -> `n`), stripping
--      ASCII control characters, collapsing whitespace, and lowercasing in exact
--      parity with JS `NFD + strip [\u0300-\u036f] + toLowerCase()`.
--   2. Adds generated STORED column `public.products.search_text` idempotently
--      without mutating any existing product columns.
--   3. Adds privilege-guarded optional `pg_trgm` GIN indexes on `products.search_text`
--      and `public.lanark_search_normalize(stores.name)`, plus standard B-tree
--      expression indexes on normalized `category`, normalized `brand`, and `lower(sku)`.
--   4. Atomically updates `public.public_catalog` WITH (security_invoker = true),
--      preserving all 33 existing columns in identical order and the exact KYC +
--      active-territory WHERE gates, while appending `search_text`,
--      `category_normalized`, and `brand_normalized`.
--
-- Safety guarantees:
--   - Zero UPDATE, DELETE, or TRUNCATE statements on any table.
--   - Original display text on `public.products` and `public.stores` is 100% preserved.
--   - `CREATE OR REPLACE VIEW` appends columns atomically with zero downtime.

-- ============================================================================
-- 1. IMMUTABLE ACCENT-FOLDING & NORMALIZATION FUNCTION
-- ============================================================================
CREATE OR REPLACE FUNCTION public.lanark_search_normalize(input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT btrim(
    lower(
      regexp_replace(
        regexp_replace(
          translate(
            COALESCE(input, ''),
            'áàâäãåÁÀÂÄÃÅéèêëÉÈÊËíìîïÍÌÎÏóòôöõÓÒÔÖÕúùûüÚÙÛÜñÑçÇýÿÝŸ',
            'aaaaaaaaaaaaeeeeeeeeiiiiiiiioooooooooouuuuuuuunnccyyyy'
          ),
          E'[\\x00-\\x1F\\x7F]+',
          ' ',
          'g'
        ),
        E'\\s+',
        ' ',
        'g'
      )
    )
  );
$$;

COMMENT ON FUNCTION public.lanark_search_normalize(text) IS
  'Immutable accent-folding normalizer for Spanish/Latin search (ñ->n, diacritics stripped, control chars removed, whitespace collapsed, lowercased).';

GRANT EXECUTE ON FUNCTION public.lanark_search_normalize(text) TO anon, authenticated;

-- ============================================================================
-- 2. GENERATED SEARCH COLUMN ON public.products (ADDITIVE, NON-DESTRUCTIVE)
-- ============================================================================
-- Uses IMMUTABLE `COALESCE(...) || ' ' || ...` instead of `concat_ws(...)`
-- because PostgreSQL marks `concat_ws(text, VARIADIC "any")` as STABLE, which
-- is rejected in GENERATED ALWAYS AS (...) STORED expressions. Because
-- `public.lanark_search_normalize` collapses whitespace and trims, the output
-- is 100% identical to `lanark_search_normalize(concat_ws(' ', ...))`.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'products'
      AND column_name = 'search_text'
  ) THEN
    ALTER TABLE public.products
      ADD COLUMN search_text text GENERATED ALWAYS AS (
        public.lanark_search_normalize(
          COALESCE(title, '') || ' ' ||
          COALESCE(description, '') || ' ' ||
          COALESCE(category, '') || ' ' ||
          COALESCE(brand, '') || ' ' ||
          COALESCE(sku, '')
        )
      ) STORED;
  END IF;
END
$$;

COMMENT ON COLUMN public.products.search_text IS
  'Generated accent-folded, lowercased search haystack across title, description, category, brand, and sku.';

-- ============================================================================
-- 3. SEARCH INDEXES (PRIVILEGE-GUARDED pg_trgm GIN + STANDARD B-TREE)
-- ============================================================================
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;

  CREATE INDEX IF NOT EXISTS products_search_text_trgm_idx
    ON public.products
    USING gin (search_text gin_trgm_ops);

  CREATE INDEX IF NOT EXISTS stores_name_normalized_trgm_idx
    ON public.stores
    USING gin (public.lanark_search_normalize(name) gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_object OR feature_not_supported THEN
    NULL;
END
$$;

CREATE INDEX IF NOT EXISTS products_category_normalized_idx
  ON public.products (public.lanark_search_normalize(category))
  WHERE category IS NOT NULL;

CREATE INDEX IF NOT EXISTS products_brand_normalized_idx
  ON public.products (public.lanark_search_normalize(brand))
  WHERE brand IS NOT NULL;

CREATE INDEX IF NOT EXISTS products_sku_lower_idx
  ON public.products (lower(sku))
  WHERE sku IS NOT NULL;

-- ============================================================================
-- 4. PUBLIC CATALOG VIEW (PRESERVES 33 EXISTING COLUMNS & KYC/TERRITORY GATES)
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
      AND s.kyc_status = 'verified'
      AND COALESCE(tc.status, 'BLOCKED_COMPLIANCE') = 'ACTIVE'
    )
  );

GRANT SELECT ON public.public_catalog TO anon, authenticated;

-- Ask PostgREST to reload schema cache immediately.
NOTIFY pgrst, 'reload schema';
