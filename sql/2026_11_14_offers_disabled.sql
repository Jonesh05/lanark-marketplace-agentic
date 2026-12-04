-- Buyer-initiated offers are retired. Additive write defense independent of RLS.
-- Apply through the normal migration process; this file does not change old rows.
-- Historical SELECTs remain subject to existing RLS. Existing accepted offers
-- and their orders/settlement are untouched. Existing policies/constraints still
-- govern rejection, cancellation and other non-accepting maintenance updates.
-- No INSERT is allowed, even with an already accepted/rejected status.
-- UPDATE may not change any old status (including pending) into accepted.
-- AFTER checks the final row even if a legacy BEFORE trigger changes its status;
-- raising an exception rolls back the statement and its trigger side effects.

CREATE OR REPLACE FUNCTION public.enforce_offers_disabled()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'offers_disabled' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.status::text = 'accepted'
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'offers_disabled' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  -- A missing prerequisite table must fail deployment, not silently skip defense.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_offers_disabled'
      AND tgrelid = 'public.offers'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_offers_disabled
      AFTER INSERT OR UPDATE ON public.offers
      FOR EACH ROW
      EXECUTE FUNCTION public.enforce_offers_disabled();
  END IF;
END;
$$;
