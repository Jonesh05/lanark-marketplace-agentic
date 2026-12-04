-- Store location: official municipality codes and coordinates.
--
-- WHAT IT DOES
--   Adds four nullable columns to public.stores:
--     department_code    text              DANE DIVIPOLA department, 2 digits ("05")
--     municipality_code  text              DANE DIVIPOLA municipality, 5 digits ("05001")
--     latitude           double precision  store (business) location, WGS84
--     longitude          double precision  store (business) location, WGS84
--   plus format checks and two partial indexes on the codes for active stores.
--
--   Store locations are PUBLIC business data. Shopper coordinates are never
--   stored anywhere; nothing in this migration relates to shoppers.
--
-- WHY
--   stores.city is free text ("Bogotá", "Bogotá D.C.", "bogota"). The home
--   page already derives the municipality from that text at read time
--   (lib/location/ladder.ts, createStoreLocator), so the site works BEFORE
--   this migration. Once it is applied, the merchant profile form stores the
--   official codes chosen in the department/municipality picker and the read
--   path prefers them over the text.
--
-- SAFETY
--   Additive and idempotent: safe to run more than once. No existing column,
--   row, policy or view is changed. Existing RLS policies on public.stores
--   apply to the new columns (they are row-level).
--
-- HOW TO APPLY (from the repository root; reads the database URL from .env)
--   node scripts/run_migration.js 2026_11_13_store_location.sql
--
-- AFTER APPLYING
--   No deploy is required. app/profile/seller/page.tsx writes the codes in a
--   separate UPDATE and, until the columns exist, logs
--   "[stores] department_code/municipality_code not saved: columns missing"
--   and carries on. That warning stops once this file is applied.

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS department_code text,
  ADD COLUMN IF NOT EXISTS municipality_code text,
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision;

COMMENT ON COLUMN public.stores.department_code IS
  'DANE DIVIPOLA department code (2 digits). Source: lib/location/data/divipola-co.json.';
COMMENT ON COLUMN public.stores.municipality_code IS
  'DANE DIVIPOLA municipality code (5 digits, starts with department_code).';
COMMENT ON COLUMN public.stores.latitude IS
  'Store (business) latitude, WGS84 decimal degrees. Public data.';
COMMENT ON COLUMN public.stores.longitude IS
  'Store (business) longitude, WGS84 decimal degrees. Public data.';

-- Shape checks. NOT VALID: enforced for new/updated rows without scanning the
-- table. DIVIPOLA shapes (2 and 5 digits); relax these if another country's
-- official codes with a different shape are ever stored in the same columns.
DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_department_code_format_check
    CHECK (department_code IS NULL OR department_code ~ '^[0-9]{2}$')
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_municipality_code_format_check
    CHECK (municipality_code IS NULL OR municipality_code ~ '^[0-9]{5}$')
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_municipality_in_department_check
    CHECK (
      municipality_code IS NULL
      OR department_code IS NULL
      OR left(municipality_code, 2) = department_code
    )
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.stores
    ADD CONSTRAINT stores_coordinates_range_check
    CHECK (
      (latitude IS NULL OR (latitude >= -90 AND latitude <= 90))
      AND (longitude IS NULL OR (longitude >= -180 AND longitude <= 180))
    )
    NOT VALID;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- "Active stores in this municipality / department" are the two lookups the
-- location ladder needs once the home page filters in SQL.
CREATE INDEX IF NOT EXISTS stores_active_municipality_code_idx
  ON public.stores (municipality_code)
  WHERE active = true AND municipality_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS stores_active_department_code_idx
  ON public.stores (department_code)
  WHERE active = true AND department_code IS NOT NULL;

-- Make PostgREST (Supabase API) see the new columns immediately.
NOTIFY pgrst, 'reload schema';

-- BACKFILL (follow-up, intentionally NOT done here)
--   Setting the codes from existing stores.city text needs the official
--   municipality list (1,122 rows) and the same matching rules as the app
--   ("Cali" -> "Santiago de Cali"; "Armenia" is ambiguous and must be
--   skipped). Embedding that list in SQL would create a second copy of the
--   dataset, so it is left to a script that reuses lib/location:
--     for each store with municipality_code IS NULL and city IS NOT NULL:
--       match = directory.matchMunicipality(city)   -- lib/location/directory.ts
--       if match.status = 'matched' (exactly one municipality):
--         UPDATE public.stores
--            SET department_code = <match.departmentCode>,
--                municipality_code = <match.code>
--          WHERE id = <store id> AND municipality_code IS NULL;
--   Ambiguous or unknown text is left NULL. The script is safe to re-run
--   because it only touches rows whose municipality_code is still NULL.
--   Until then nothing is lost: the read path derives the same code from the
--   text on every request, and a merchant saving the profile form stores it.
