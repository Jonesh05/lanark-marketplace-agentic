-- D5: Product write idempotency, variant identity, and concurrency protection.
--
-- What this migration does:
--   1. Adds nullable `variant` and `idempotency_key` columns to `public.products`.
--   2. Adds idempotent CHECK constraints validating trimmed `variant` length (1..80)
--      and `idempotency_key` format (`^[A-Za-z0-9:._-]{8,128}$`).
--   3. Creates partial unique index `products_owner_idempotency_key_uq` on
--      `(shopkeeper_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
--   4. Creates case-insensitive partial unique index `products_owner_sku_variant_ci_uq`
--      on `(shopkeeper_id, lower(sku), COALESCE(lower(variant), '')) WHERE sku IS NOT NULL`.
--
-- Backward-compatibility guarantees:
--   - `products_owner_sku_uq` on `(shopkeeper_id, sku)` is intentionally left
--     completely untouched because `application/catalog/import-catalog.ts` relies on
--     `ON CONFLICT (shopkeeper_id, sku)`.
--   - Normalized titles are NEVER indexed as unique: distinct offers may share titles.
--   - Existing rows are never mutated (purely additive, idempotent, non-destructive).

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS variant text;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS idempotency_key text;

COMMENT ON COLUMN public.products.variant IS
  'Optional human-readable variant label (e.g. size, weight, color; 1..80 trimmed chars).';

COMMENT ON COLUMN public.products.idempotency_key IS
  'Optional merchant-scoped write idempotency token preventing duplicate product creation on retries.';

-- ---------------------------------------------------------------------
-- 2. Check constraints (idempotent)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_variant_length_chk'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_variant_length_chk
      CHECK (variant IS NULL OR (char_length(btrim(variant)) BETWEEN 1 AND 80));
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_idempotency_key_format_chk'
      AND conrelid = 'public.products'::regclass
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_idempotency_key_format_chk
      CHECK (
        idempotency_key IS NULL
        OR idempotency_key ~ '^[A-Za-z0-9:._-]{8,128}$'
      );
  END IF;
END
$$;

-- ---------------------------------------------------------------------
-- 3. Partial unique indexes (additive; preserves products_owner_sku_uq)
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS products_owner_idempotency_key_uq
  ON public.products (shopkeeper_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS products_owner_sku_variant_ci_uq
  ON public.products (shopkeeper_id, lower(sku), COALESCE(lower(variant), ''))
  WHERE sku IS NOT NULL;

-- Ask PostgREST to reload schema cache immediately.
NOTIFY pgrst, 'reload schema';
