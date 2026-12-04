-- Anti-bot Human Verification, Simple Colombian KYC (salted hash, no raw ID exposure),
-- and non-Bancolombia PSE ramp session audit table.

CREATE TABLE IF NOT EXISTS public.human_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('turnstile', 'hmac_human_challenge', 'cedula_kyc', 'self_protocol')),
  level text NOT NULL CHECK (level IN ('human_checked', 'basic_kyc', 'verified_self')),
  document_type text CHECK (document_type IN ('CC', 'CE', 'PPT', 'PASAPORTE')),
  document_hash text,
  masked_document text,
  full_name text,
  phone_last4 text,
  verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id)
);

ALTER TABLE public.human_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "human_verifications_owner_select" ON public.human_verifications;
CREATE POLICY "human_verifications_owner_select"
  ON public.human_verifications FOR SELECT
  USING (auth.uid() = user_id);

-- All writes to human_verifications happen strictly via server-side service_role
-- after Turnstile / KYC validation so clients cannot self-promote verification levels.
DROP POLICY IF EXISTS "human_verifications_owner_upsert" ON public.human_verifications;

CREATE TABLE IF NOT EXISTS public.pse_ramp_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('koywe', 'blindpay', 'epayco_davivienda', 'eldorado_minipay')),
  bank_code text NOT NULL CHECK (bank_code <> '1007'),
  bank_name text NOT NULL CHECK (
    lower(bank_name) NOT LIKE '%bancolombia%'
    AND lower(bank_name) NOT LIKE '%wompi%'
    AND lower(bank_name) NOT LIKE '%nequi%'
  ),
  cop_amount numeric(14, 2) NOT NULL CHECK (cop_amount > 0),
  usdm_amount numeric(18, 6) NOT NULL CHECK (usdm_amount > 0),
  external_ref text,
  checkout_url text,
  status text NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'pending_bank', 'credited', 'failed', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pse_ramp_sessions_order ON public.pse_ramp_sessions(order_id, created_at DESC);

ALTER TABLE public.pse_ramp_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pse_ramp_sessions_owner_select" ON public.pse_ramp_sessions;
CREATE POLICY "pse_ramp_sessions_owner_select"
  ON public.pse_ramp_sessions FOR SELECT
  USING (auth.uid() = user_id);
