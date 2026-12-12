-- LANARK Commerce — Shopkeeper Onboarding & Simple Platform KYC Hardening
--
-- Safe, additive, idempotent migration (zero UPDATE/DELETE/TRUNCATE on existing rows):
--   1. Fixes `4719` (Variedades, Miscelánea y Comercio al por Menor) CHECK constraints
--      on `public.stores` (`stores_ciiu_code_check` & `stores_internal_tax_code_check`).
--   2. Adds onboarding store metadata columns (`contact_phone`, `store_address`, `kyc_tier`).
--   3. Extends `public.store_kyc_records` for natural-person & business Simple KYC
--      (zero plaintext PII; preserves existing `tax_id_*` columns & `/api/merchant/kyc`).
--   4. P0 Security Guard: prevents `authenticated` / `anon` PostgREST clients from
--      self-verifying `stores.kyc_status` or `stores.kyc_tier` on INSERT or UPDATE,
--      while allowing `service_role` and `postgres` backend operations cleanly.

-- ============================================================================
-- 1. FIX `4719` CHECK CONSTRAINTS ON `public.stores`
-- ============================================================================
ALTER TABLE public.stores
  DROP CONSTRAINT IF EXISTS stores_ciiu_code_check,
  DROP CONSTRAINT IF EXISTS stores_internal_tax_code_check;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_ciiu_code_check
  CHECK (
    ciiu_code IS NULL
    OR ciiu_code IN ('5611', '4711', '4719', '4761', '5630', '9602', '4741', '4771')
  )
  NOT VALID;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_internal_tax_code_check
  CHECK (
    internal_tax_code IS NULL
    OR internal_tax_code IN ('5611', '4711', '4719', '4761', '5630', '9602', '4741', '4771')
  )
  NOT VALID;

-- ============================================================================
-- 2. ADDITIVE STORE ONBOARDING METADATA COLUMNS
-- ============================================================================
ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS contact_phone text,
  ADD COLUMN IF NOT EXISTS store_address text,
  ADD COLUMN IF NOT EXISTS kyc_tier text DEFAULT 'none';

ALTER TABLE public.stores
  DROP CONSTRAINT IF EXISTS stores_kyc_tier_check;

ALTER TABLE public.stores
  ADD CONSTRAINT stores_kyc_tier_check
  CHECK (
    kyc_tier IS NULL
    OR kyc_tier IN ('none', 'simple_platform', 'institutional')
  )
  NOT VALID;

-- ============================================================================
-- 3. ADDITIVE `store_kyc_records` COLUMNS FOR SIMPLE PLATFORM KYC (NO RAW PII)
--    Keeps existing `tax_id_hash` / `tax_id_encrypted` / `tax_id_*` untouched.
-- ============================================================================
ALTER TABLE public.store_kyc_records
  ADD COLUMN IF NOT EXISTS document_type text DEFAULT 'NIT',
  ADD COLUMN IF NOT EXISTS document_masked text,
  ADD COLUMN IF NOT EXISTS kyc_tier text DEFAULT 'simple_platform',
  ADD COLUMN IF NOT EXISTS legal_name_masked text,
  ADD COLUMN IF NOT EXISTS contact_phone_hash text;

ALTER TABLE public.store_kyc_records
  DROP CONSTRAINT IF EXISTS store_kyc_records_document_type_check,
  DROP CONSTRAINT IF EXISTS store_kyc_records_kyc_tier_check;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_document_type_check
  CHECK (
    document_type IS NULL
    OR document_type IN ('CC', 'CE', 'PPT', 'NIT')
  )
  NOT VALID;

ALTER TABLE public.store_kyc_records
  ADD CONSTRAINT store_kyc_records_kyc_tier_check
  CHECK (
    kyc_tier IS NULL
    OR kyc_tier IN ('none', 'simple_platform', 'institutional')
  )
  NOT VALID;

-- ============================================================================
-- 4. P0 SECURITY GUARD: SERVER-MANAGED `stores.kyc_status` & `stores.kyc_tier`
--    Blocks direct PostgREST `authenticated` / `anon` self-verification while
--    allowing `service_role` and `postgres` operations to manage KYC transitions.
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
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.kyc_status IS DISTINCT FROM OLD.kyc_status
         OR NEW.kyc_tier IS DISTINCT FROM OLD.kyc_tier THEN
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

-- Reload PostgREST schema cache so new columns are immediately visible.
NOTIFY pgrst, 'reload schema';
