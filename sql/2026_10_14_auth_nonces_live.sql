-- auth_nonces is now the live store for wallet sign-in nonces
-- (lib/auth/nonce-store.ts). The burn is a conditional UPDATE on
-- (nonce, address, used_at is null, expires_at > now()); nonce is the PK so the
-- lookup is already indexed. This partial index keeps the opportunistic purge
-- (delete where expires_at < now() - 1h) cheap as the table grows.
--
-- Prerequisite: sql/2026_06_18_auth_nonces.sql must be applied first.

create index if not exists auth_nonces_unused_expires_idx
  on public.auth_nonces (expires_at)
  where used_at is null;

-- Service role only: make sure no client role can touch nonces even if a
-- policy is added by mistake later.
revoke all on table public.auth_nonces from anon, authenticated;
