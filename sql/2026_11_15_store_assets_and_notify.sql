-- 1) Public Supabase Storage bucket `store-assets` for real store logos & banners
-- 2) Stores optional banner/description columns
-- 3) Notifications status check permitting honest 'unconfigured' and 'dispatched' states
-- 4) Lockdown of human_verifications client-side write policy

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'store-assets',
  'store-assets',
  true,
  2097152,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp'];

DROP POLICY IF EXISTS "store_assets_public_read" ON storage.objects;
CREATE POLICY "store_assets_public_read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'store-assets');

DROP POLICY IF EXISTS "store_assets_owner_insert" ON storage.objects;
CREATE POLICY "store_assets_owner_insert"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'store-assets'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role = 'shopkeeper'
    )
  );

DROP POLICY IF EXISTS "store_assets_owner_update" ON storage.objects;
CREATE POLICY "store_assets_owner_update"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id = 'store-assets'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'store-assets'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "store_assets_owner_delete" ON storage.objects;
CREATE POLICY "store_assets_owner_delete"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'store-assets'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS banner_url text,
  ADD COLUMN IF NOT EXISTS delivery_coverage text DEFAULT 'city';

-- Ensure public.notifications permits honest 'unconfigured' and 'dispatched' status values
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'public'
      AND t.relname = 'notifications'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS %I', con_name);
  END LOOP;

  ALTER TABLE public.notifications
    ADD CONSTRAINT notifications_status_check
    CHECK (status IN ('queued', 'dispatched', 'sent', 'failed', 'skipped', 'unconfigured'));
EXCEPTION
  WHEN undefined_table THEN NULL;
END $$;

-- Drop permissive client-write RLS policy if present
DROP POLICY IF EXISTS "human_verifications_owner_upsert" ON public.human_verifications;
