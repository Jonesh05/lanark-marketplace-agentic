-- Single-use sign-in nonces for serverless-safe authentication (SEC-02).
-- Issued by GET /api/auth/nonce and atomically burned by POST /api/auth/wallet
-- via lib/auth/nonce-store.ts.
--
-- Strictly service_role only: anon and authenticated roles have no grants and
-- cannot read, insert, update, or delete nonces.

CREATE TABLE IF NOT EXISTS public.auth_nonces (
  nonce text PRIMARY KEY,
  address text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX IF NOT EXISTS auth_nonces_expires_idx
  ON public.auth_nonces (expires_at);

CREATE INDEX IF NOT EXISTS auth_nonces_unused_expires_idx
  ON public.auth_nonces (expires_at)
  WHERE used_at IS NULL;

CREATE INDEX IF NOT EXISTS auth_nonces_used_at_idx
  ON public.auth_nonces (used_at)
  WHERE used_at IS NOT NULL;

ALTER TABLE public.auth_nonces ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.auth_nonces FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.auth_nonces TO service_role;

DROP POLICY IF EXISTS auth_nonces_service_role_all ON public.auth_nonces;
CREATE POLICY auth_nonces_service_role_all
  ON public.auth_nonces
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Cleanup helper for expired or previously used nonces (callable from cron or
-- opportunistic maintenance via service_role).
CREATE OR REPLACE FUNCTION public.cleanup_expired_auth_nonces()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.auth_nonces
  WHERE expires_at < now()
     OR (used_at IS NOT NULL AND used_at < now() - interval '1 hour');

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_auth_nonces() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_auth_nonces() TO service_role;
