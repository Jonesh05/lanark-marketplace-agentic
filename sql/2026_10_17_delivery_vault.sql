-- Migration: 2026_10_17_delivery_vault.sql
-- Zero-PII Encrypted Delivery Vault for LANARK.
-- Stores AES-256-GCM encrypted buyer delivery profiles and salted keccak256 digests.
-- Additive and idempotent (IF NOT EXISTS).

-- 1) Create delivery_vault table
CREATE TABLE IF NOT EXISTS public.delivery_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  user_salt text NOT NULL,
  address_hash text NOT NULL,
  contact_hash text NOT NULL,
  encrypted_data text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_version integer NOT NULL DEFAULT 1,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 2) Create indexes
CREATE INDEX IF NOT EXISTS delivery_vault_user_idx ON public.delivery_vault (user_id);
CREATE INDEX IF NOT EXISTS delivery_vault_order_idx ON public.delivery_vault (order_id);
CREATE INDEX IF NOT EXISTS delivery_vault_address_hash_idx ON public.delivery_vault (address_hash);

-- 3) Additive columns on orders table & unique partial index on tx_hash
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_vault_id uuid REFERENCES public.delivery_vault(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_address_hash text,
  ADD COLUMN IF NOT EXISTS delivery_contact_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS orders_tx_hash_uq
  ON public.orders (tx_hash)
  WHERE tx_hash IS NOT NULL;

-- 4) Additive columns on profiles table
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS delivery_vault_id uuid REFERENCES public.delivery_vault(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_address_hash text,
  ADD COLUMN IF NOT EXISTS delivery_contact_hash text;

-- 5) Row Level Security on delivery_vault
ALTER TABLE public.delivery_vault ENABLE ROW LEVEL SECURITY;

-- Owner (buyer) can read their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_select ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_select ON public.delivery_vault
  FOR SELECT USING (user_id = auth.uid());

-- Owner (buyer) can insert their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_insert ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_insert ON public.delivery_vault
  FOR INSERT WITH CHECK (user_id = auth.uid());

-- Owner (buyer) can update their own vault records
DROP POLICY IF EXISTS delivery_vault_owner_update ON public.delivery_vault;
CREATE POLICY delivery_vault_owner_update ON public.delivery_vault
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- 6) Additive encrypted 4-digit reception PIN columns on delivery_vault
ALTER TABLE public.delivery_vault
  ADD COLUMN IF NOT EXISTS reception_pin_ciphertext text,
  ADD COLUMN IF NOT EXISTS reception_pin_iv text,
  ADD COLUMN IF NOT EXISTS reception_pin_tag text,
  ADD COLUMN IF NOT EXISTS reception_pin_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reception_pin_verified_at timestamptz;

-- 7) Idempotent Domain Events Log (deduplicates funded tx_hash and lifecycle transitions)
CREATE TABLE IF NOT EXISTS public.domain_events_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  topic text NOT NULL,
  aggregate_id uuid,
  payload_hash text NOT NULL,
  status text NOT NULL DEFAULT 'processed' CHECK (status IN ('pending', 'processed', 'failed')),
  created_at timestamptz DEFAULT now(),
  processed_at timestamptz
);

ALTER TABLE public.domain_events_log
  ALTER COLUMN status SET DEFAULT 'processed';

CREATE INDEX IF NOT EXISTS domain_events_log_topic_idx ON public.domain_events_log (topic);
CREATE INDEX IF NOT EXISTS domain_events_log_aggregate_idx ON public.domain_events_log (aggregate_id);

ALTER TABLE public.domain_events_log ENABLE ROW LEVEL SECURITY;

-- Service-role only policy on domain_events_log (zero direct client mutation)
DROP POLICY IF EXISTS domain_events_log_service_role_all ON public.domain_events_log;
CREATE POLICY domain_events_log_service_role_all ON public.domain_events_log
  FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- 8) Atomic stock guard & event deduplication helper
-- Note: public.checkout_cart (sql/2026_06_20_checkout_cart_authoritative.sql) enforces
-- atomic stock decrement via `UPDATE products SET stock = stock - qty WHERE id = ... AND stock >= qty`
-- and raises `insufficient_stock` when NOT FOUND. Together with unique `event_key`
-- deduplication (`ON CONFLICT (event_key) DO NOTHING`) below, concurrent checkouts or
-- duplicate `tx_hash` confirmations never double-decrement stock or double-process events.
CREATE OR REPLACE FUNCTION public.record_domain_event_once(
  p_event_key text,
  p_topic text,
  p_aggregate_id uuid,
  p_payload_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_inserted uuid;
BEGIN
  INSERT INTO public.domain_events_log (
    event_key,
    topic,
    aggregate_id,
    payload_hash,
    status,
    processed_at
  )
  VALUES (
    p_event_key,
    p_topic,
    p_aggregate_id,
    p_payload_hash,
    'processed',
    now()
  )
  ON CONFLICT (event_key) DO NOTHING
  RETURNING id INTO v_inserted;

  RETURN v_inserted IS NOT NULL;
END;
$function$;

