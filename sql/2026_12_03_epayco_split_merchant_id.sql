-- Idempotent migration: add nullable ePayco Split Payments receiver merchant ID to public.stores.
-- Stores the merchant's ePayco P_CUST_ID_CLIENTE receiver ID for Split Payments dispersion (split_receivers).

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS epayco_merchant_id text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'stores_epayco_merchant_id_format_chk'
      AND conrelid = 'public.stores'::regclass
  ) THEN
    ALTER TABLE public.stores
      ADD CONSTRAINT stores_epayco_merchant_id_format_chk
      CHECK (epayco_merchant_id IS NULL OR epayco_merchant_id ~ '^[0-9]{4,20}$');
  END IF;
END
$$;

COMMENT ON COLUMN public.stores.epayco_merchant_id IS
  'Merchant ePayco P_CUST_ID_CLIENTE numeric receiver ID used for Split Payments dispersion (split_receivers).';
