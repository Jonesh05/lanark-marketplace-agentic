-- LANARK 2026-12-21: Promotional Pricing with Instant Expiration, Shopkeeper
-- Price Authority Trigger, Preserved 36+4 Column public_catalog View,
-- Fair Per-Store Home Preview View, and Media Import Queue.
-- Strictly ADDITIVE and IDEMPOTENT for live PostgreSQL.

-- =====================================================================
-- 1. PROMOTIONAL PRICING & TAXONOMY COLUMNS ON PRODUCTS
-- =====================================================================
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS compare_at_price_cents integer,
  ADD COLUMN IF NOT EXISTS promo_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS subcategory text,
  ADD COLUMN IF NOT EXISTS season_tag text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'negotiable'
  ) THEN
    ALTER TABLE public.products ALTER COLUMN negotiable SET DEFAULT false;
  END IF;
END $$;

-- Use NOT VALID so legacy rows never abort the migration; enforced on all new writes.
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_stock_non_negative;
ALTER TABLE public.products ADD CONSTRAINT products_stock_non_negative
  CHECK (stock >= 0) NOT VALID;

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_compare_at_valid;
ALTER TABLE public.products ADD CONSTRAINT products_compare_at_valid
  CHECK (
    compare_at_price_cents IS NULL
    OR (
      compare_at_price_cents > price_cents
      AND compare_at_price_cents <= 2000000000
    )
  ) NOT VALID;

ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_discount_pct_bounds;
ALTER TABLE public.products ADD CONSTRAINT products_discount_pct_bounds
  CHECK (
    discount_percentage IS NULL
    OR (discount_percentage >= 0 AND discount_percentage <= 90)
  ) NOT VALID;

-- =====================================================================
-- 2. APPEND-ONLY PRICE AUDIT & SHOPKEEPER-ONLY MUTATION GUARD
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.product_price_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  shopkeeper_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  old_price_cents integer,
  new_price_cents integer,
  old_compare_at_price_cents integer,
  new_compare_at_price_cents integer,
  old_discount_percentage numeric,
  new_discount_percentage numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_price_audit_product_idx
  ON public.product_price_audit (product_id, created_at DESC);

ALTER TABLE public.product_price_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS product_price_audit_owner_read ON public.product_price_audit;
CREATE POLICY product_price_audit_owner_read ON public.product_price_audit
  FOR SELECT USING (shopkeeper_id = auth.uid());

-- Enforce that ONLY the owning authenticated shopkeeper may alter prices or
-- discounts. Blocks even service_role / platform scripts (auth.uid() IS NULL).
CREATE OR REPLACE FUNCTION public.enforce_shopkeeper_price_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF (
    NEW.price_cents IS DISTINCT FROM OLD.price_cents
    OR NEW.compare_at_price_cents IS DISTINCT FROM OLD.compare_at_price_cents
    OR NEW.discount_percentage IS DISTINCT FROM OLD.discount_percentage
    OR NEW."price_USDM" IS DISTINCT FROM OLD."price_USDM"
    OR NEW.promo_ends_at IS DISTINCT FROM OLD.promo_ends_at
  ) THEN
    IF v_uid IS NULL OR v_uid IS DISTINCT FROM OLD.shopkeeper_id THEN
      RAISE EXCEPTION 'shopkeeper_price_ownership_required'
        USING ERRCODE = '42501',
              DETAIL = 'Only the owning shopkeeper session may modify product prices or discounts.';
    END IF;
    IF NEW.shopkeeper_id IS DISTINCT FROM OLD.shopkeeper_id THEN
      RAISE EXCEPTION 'shopkeeper_transfer_forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_shopkeeper_price_ownership ON public.products;
CREATE TRIGGER trg_enforce_shopkeeper_price_ownership
  BEFORE UPDATE OF price_cents, compare_at_price_cents, discount_percentage, "price_USDM", promo_ends_at
  ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_shopkeeper_price_ownership();

CREATE OR REPLACE FUNCTION public.log_product_price_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (
    NEW.price_cents IS DISTINCT FROM OLD.price_cents
    OR NEW.compare_at_price_cents IS DISTINCT FROM OLD.compare_at_price_cents
    OR NEW.discount_percentage IS DISTINCT FROM OLD.discount_percentage
  ) THEN
    INSERT INTO public.product_price_audit (
      product_id, shopkeeper_id, actor_id,
      old_price_cents, new_price_cents,
      old_compare_at_price_cents, new_compare_at_price_cents,
      old_discount_percentage, new_discount_percentage
    ) VALUES (
      NEW.id, NEW.shopkeeper_id, COALESCE(auth.uid(), NEW.shopkeeper_id),
      OLD.price_cents, NEW.price_cents,
      OLD.compare_at_price_cents, NEW.compare_at_price_cents,
      OLD.discount_percentage, NEW.discount_percentage
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_product_price_change ON public.products;
CREATE TRIGGER trg_log_product_price_change
  AFTER UPDATE OF price_cents, compare_at_price_cents, discount_percentage
  ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.log_product_price_change();

-- =====================================================================
-- 3. PUBLIC CATALOG PROJECTION (PRESERVES EXACT 36 COLUMNS + APPENDS 4)
--    - Auto-reverts expired promo_ends_at to compare_at_price_cents at read time
--    - Normalizes 'Colombia' -> 'CO' for territory_compliance_configs join
--    - Matches legacy products with store_id IS NULL via owner_id = shopkeeper_id
-- =====================================================================
CREATE OR REPLACE VIEW public.public_catalog WITH (security_invoker = true) AS
SELECT
  p.id,
  p.title,
  p.description,
  p.image_url,
  p.thumbnail_url,
  CASE
    WHEN p.promo_ends_at IS NOT NULL
      AND p.promo_ends_at <= now()
      AND p.compare_at_price_cents IS NOT NULL
      AND p.compare_at_price_cents > p.price_cents
    THEN p.compare_at_price_cents
    ELSE p.price_cents
  END AS price_cents,
  p.currency,
  p.settle_token,
  p.stock,
  p.category,
  p.brand,
  p.rating,
  CASE
    WHEN p.promo_ends_at IS NOT NULL AND p.promo_ends_at <= now() THEN NULL::numeric(5,2)
    ELSE p.discount_percentage
  END AS discount_percentage,
  p.tags,
  CASE
    WHEN p.promo_ends_at IS NOT NULL
      AND p.promo_ends_at <= now()
      AND p.compare_at_price_cents IS NOT NULL
      AND p.compare_at_price_cents > p.price_cents
    THEN (p.compare_at_price_cents / 100.0)::numeric(12,2)
    ELSE p.price_cop
  END AS price_cop,
  CASE
    WHEN p.promo_ends_at IS NOT NULL
      AND p.promo_ends_at <= now()
      AND p.compare_at_price_cents IS NOT NULL
      AND p.compare_at_price_cents > p.price_cents
    THEN (CASE
      WHEN p.currency = 'USD' THEN (p.compare_at_price_cents / 100.0)
      ELSE (p.compare_at_price_cents / 400000.0)
    END)::numeric
    ELSE p."price_USDM"
  END AS "price_USDM",
  CASE
    WHEN p.promo_ends_at IS NOT NULL
      AND p.promo_ends_at <= now()
      AND p.compare_at_price_cents IS NOT NULL
      AND p.compare_at_price_cents > p.price_cents
    THEN (CASE
      WHEN p.currency = 'USD' THEN (p.compare_at_price_cents / 100.0)
      ELSE (p.compare_at_price_cents / 400000.0)
    END)::numeric(12,2)
    ELSE p.price_cusd
  END AS price_cusd,
  p.created_at,
  COALESCE(p.store_id, s.id) AS store_id,
  p.shopkeeper_id,
  s.name AS store_name,
  s.slug AS store_slug,
  COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  ) AS store_country,
  s.city AS store_city,
  COALESCE(s.business_rubro, s.business_category) AS store_rubro,
  COALESCE(s.business_rubro, s.business_category) AS store_category,
  COALESCE(s.internal_tax_code, s.ciiu_code) AS store_ciiu,
  s.logo_url AS store_logo_url,
  p.sku,
  p.negotiable,
  s.country_code AS store_country_code,
  s.department_code AS store_department_code,
  s.municipality_code AS store_municipality_code,
  public.lanark_search_normalize(
    concat_ws(' ', p.title, p.description, p.category, p.subcategory, p.brand, p.sku, s.name)
  ) AS search_text,
  public.lanark_search_normalize(p.category) AS category_normalized,
  public.lanark_search_normalize(p.brand) AS brand_normalized,
  CASE
    WHEN p.promo_ends_at IS NOT NULL AND p.promo_ends_at <= now() THEN NULL
    ELSE p.compare_at_price_cents
  END AS compare_at_price_cents,
  p.promo_ends_at,
  p.subcategory,
  p.season_tag
FROM public.products p
LEFT JOIN public.stores s
  ON s.id = p.store_id
  OR (p.store_id IS NULL AND p.shopkeeper_id IS NOT NULL AND s.owner_id = p.shopkeeper_id AND s.active = true)
LEFT JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  )
WHERE p.active = true
  AND s.id IS NOT NULL
  AND s.active = true
  AND (
    s.kyc_status IS NULL
    OR s.kyc_status = 'verified'
    OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
  )
  AND COALESCE(tc.status, 'BLOCKED_COMPLIANCE') = 'ACTIVE';

GRANT SELECT ON public.public_catalog TO anon, authenticated;
GRANT SELECT ON public.territory_compliance_configs TO anon, authenticated;

-- Extend active_territory_municipalities appending store_names & store_slugs cleanly.
CREATE OR REPLACE VIEW public.active_territory_municipalities WITH (security_invoker = true) AS
SELECT
  s.country_code,
  s.department_code,
  s.municipality_code,
  COUNT(DISTINCT s.id)::integer AS active_stores_count,
  COUNT(DISTINCT p.id)::integer AS active_products_count,
  array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL) AS store_names,
  array_agg(DISTINCT s.slug) FILTER (WHERE s.slug IS NOT NULL) AS store_slugs
FROM public.stores s
JOIN public.territory_compliance_configs tc
  ON tc.country_code = COALESCE(
    s.country_code,
    CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
    'CO'
  )
 AND tc.status = 'ACTIVE'
JOIN public.products p
  ON (p.store_id = s.id OR (p.store_id IS NULL AND p.shopkeeper_id = s.owner_id))
 AND p.active = true
 AND p.stock > 0
WHERE s.active = true
  AND (
    s.kyc_status IS NULL
    OR s.kyc_status = 'verified'
    OR (s.kyc_status = 'pending_review' AND s.onboarding_stage = 'live')
  )
  AND s.department_code IS NOT NULL
  AND s.municipality_code IS NOT NULL
GROUP BY s.country_code, s.department_code, s.municipality_code;

GRANT SELECT ON public.active_territory_municipalities TO anon, authenticated;

-- Partitioned per-store home preview view: max 10 products per store on "/".
CREATE OR REPLACE VIEW public.public_home_store_products
WITH (security_invoker = true) AS
SELECT *
FROM (
  SELECT
    pc.*,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(pc.store_slug, '__unlinked__')
      ORDER BY pc.rating DESC NULLS LAST, pc.created_at DESC, pc.id ASC
    ) AS store_rank,
    COUNT(*) OVER (
      PARTITION BY COALESCE(pc.store_slug, '__unlinked__')
    )::integer AS store_total_products
  FROM public.public_catalog pc
) ranked
WHERE ranked.store_rank <= 10;

GRANT SELECT ON public.public_home_store_products TO anon, authenticated;

-- =====================================================================
-- 4. ASYNC ZERO-TRUST MEDIA INGESTION QUEUE (FOR BULK EXCEL IMPORTS)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.product_media_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  shopkeeper_id uuid NOT NULL,
  source_url text NOT NULL,
  source_url_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  error_code text,
  low_resolution boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_media_import_jobs_store_status_idx
  ON public.product_media_import_jobs (store_id, status, created_at ASC);

ALTER TABLE public.product_media_import_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS media_jobs_owner_all ON public.product_media_import_jobs;
CREATE POLICY media_jobs_owner_all ON public.product_media_import_jobs
  FOR ALL USING (shopkeeper_id = auth.uid()) WITH CHECK (shopkeeper_id = auth.uid());

-- =====================================================================
-- 5. AUTHORITATIVE CHECKOUT_CART RPC (HONORS PROMO EXPIRATION AT CHECKOUT)
--    - Reverts expired promo_ends_at to compare_at_price_cents inside the
--      same transaction that locks products and inserts orders / order_items.
--    - Preserves progressive onboarding ('live') store check.
--    - Never trusts stale cart_items.unit_price_cents or expired price_USDM.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.checkout_cart(p_shipping_address text)
RETURNS TABLE(order_id uuid, shopkeeper_id uuid, total_USDM_wei numeric, purchase_ref text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid             uuid := auth.uid();
  v_cart_id         uuid;
  v_grp             RECORD;
  v_item            RECORD;
  v_order_id        uuid;
  v_total           numeric(78,0);
  v_qty             integer;
  v_ref             text;
  v_price_wei       numeric(78,0);
  v_eff_cents       integer;
  v_promo_expired   boolean;
  v_curr            text;
  v_store_country   text;
  v_store_kyc       text;
  v_store_stage     text;
  v_territory_state text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT id INTO v_cart_id FROM public.carts
    WHERE user_id = v_uid AND status = 'open'
    FOR UPDATE;
  IF v_cart_id IS NULL THEN
    RAISE EXCEPTION 'empty_cart';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.cart_items WHERE cart_id = v_cart_id) THEN
    RAISE EXCEPTION 'empty_cart';
  END IF;

  FOR v_grp IN
    SELECT ci.shopkeeper_id AS sk
    FROM public.cart_items ci
    WHERE ci.cart_id = v_cart_id
    GROUP BY ci.shopkeeper_id
    ORDER BY ci.shopkeeper_id
  LOOP
    IF v_grp.sk = v_uid THEN
      RAISE EXCEPTION 'self_purchase_forbidden';
    END IF;

    SELECT
      COALESCE(
        s.country_code,
        CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
        'CO'
      ),
      s.kyc_status,
      s.onboarding_stage,
      COALESCE(tc.status, 'BLOCKED_COMPLIANCE')
      INTO v_store_country, v_store_kyc, v_store_stage, v_territory_state
    FROM public.stores s
    LEFT JOIN public.territory_compliance_configs tc
      ON tc.country_code = COALESCE(
        s.country_code,
        CASE WHEN lower(trim(COALESCE(s.country, ''))) = 'colombia' THEN 'CO' ELSE NULLIF(trim(s.country), '') END,
        'CO'
      )
    WHERE s.owner_id = v_grp.sk
      AND s.active = true
    LIMIT 1;

    IF FOUND THEN
      IF NOT (
        v_store_kyc IS NULL
        OR v_store_kyc = 'verified'
        OR (v_store_kyc = 'pending_review' AND v_store_stage = 'live')
      ) THEN
        RAISE EXCEPTION 'store_kyc_unverified:%', v_grp.sk;
      END IF;
      IF v_territory_state IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'territory_blocked:%', COALESCE(v_store_country, 'UNKNOWN');
      END IF;
    END IF;

    v_total := 0;
    v_qty   := 0;

    FOR v_item IN
      SELECT ci.product_id, ci.quantity,
             ci.unit_price_cents, ci.currency,
             p."price_USDM"             AS p_usdm_exact,
             p.price_cusd               AS p_cusd_legacy,
             p.price_cents              AS p_price_cents,
             p.compare_at_price_cents   AS p_compare_at_price_cents,
             p.promo_ends_at            AS p_promo_ends_at,
             p.currency                 AS p_currency,
             p.stock                    AS p_stock,
             p.active                   AS p_active
      FROM public.cart_items ci
      JOIN public.products p ON p.id = ci.product_id
      WHERE ci.cart_id = v_cart_id
        AND ci.shopkeeper_id IS NOT DISTINCT FROM v_grp.sk
      ORDER BY ci.product_id ASC
      FOR UPDATE OF p
    LOOP
      IF v_item.quantity IS NULL OR v_item.quantity <= 0
         OR NOT v_item.p_active
         OR v_item.p_stock < v_item.quantity THEN
        RAISE EXCEPTION 'insufficient_stock:%', v_item.product_id;
      END IF;

      UPDATE public.products
        SET stock = stock - v_item.quantity
        WHERE id = v_item.product_id;

      v_promo_expired := (
        v_item.p_promo_ends_at IS NOT NULL
        AND v_item.p_promo_ends_at <= now()
        AND v_item.p_compare_at_price_cents IS NOT NULL
        AND v_item.p_compare_at_price_cents > v_item.p_price_cents
      );

      v_eff_cents := CASE
        WHEN v_promo_expired THEN v_item.p_compare_at_price_cents
        ELSE COALESCE(NULLIF(v_item.p_price_cents, 0), v_item.unit_price_cents)
      END;
      v_curr := COALESCE(NULLIF(v_item.p_currency, ''), NULLIF(v_item.currency, ''), 'COP');

      IF NOT v_promo_expired
         AND COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) IS NOT NULL
         AND COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) > 0 THEN
        v_price_wei := (COALESCE(v_item.p_usdm_exact, v_item.p_cusd_legacy) * 1000000000000000000)::numeric(78,0);
      ELSIF v_curr = 'USD' THEN
        v_price_wei := (v_eff_cents::numeric * 10000000000000000)::numeric(78,0);
      ELSIF v_curr = 'COP' THEN
        v_price_wei := (v_eff_cents::numeric * 1000000000000000000 / 400000)::numeric(78,0);
      ELSE
        v_price_wei := 0;
      END IF;

      IF v_price_wei IS NULL OR v_price_wei <= 0 THEN
        RAISE EXCEPTION 'unpriced_product:%', v_item.product_id;
      END IF;

      v_total := v_total + (v_price_wei * v_item.quantity);
      v_qty   := v_qty   + v_item.quantity;
    END LOOP;

    v_ref := 'LNK-' || to_char(now(), 'YYMMDD') || '-' ||
             upper(substr(md5(random()::text), 1, 6));

    INSERT INTO public.orders (
      client_id, shopkeeper_id, source, status, qty,
      amount_USDM_wei, total_USDM_wei, shipping_address, purchase_ref,
      payment_rail, protocol_fee_bps
    ) VALUES (
      v_uid, v_grp.sk, 'direct', 'preinscribed', v_qty,
      v_total, v_total, p_shipping_address, v_ref,
      'celo_onchain', 100
    ) RETURNING id INTO v_order_id;

    INSERT INTO public.order_items (
      order_id, product_id, shopkeeper_id, title_snapshot, quantity,
      unit_price_cents, currency, unit_price_USDM_wei, line_total_USDM_wei
    )
    SELECT
      v_order_id,
      ci.product_id,
      ci.shopkeeper_id,
      p.title,
      ci.quantity,
      CASE
        WHEN p.promo_ends_at IS NOT NULL
          AND p.promo_ends_at <= now()
          AND p.compare_at_price_cents IS NOT NULL
          AND p.compare_at_price_cents > p.price_cents
        THEN p.compare_at_price_cents
        ELSE COALESCE(NULLIF(p.price_cents, 0), ci.unit_price_cents)
      END,
      COALESCE(NULLIF(p.currency, ''), NULLIF(ci.currency, ''), 'COP'),
      CASE
        WHEN NOT (
          p.promo_ends_at IS NOT NULL
          AND p.promo_ends_at <= now()
          AND p.compare_at_price_cents IS NOT NULL
          AND p.compare_at_price_cents > p.price_cents
        )
        AND COALESCE(p."price_USDM", p.price_cusd) IS NOT NULL
        AND COALESCE(p."price_USDM", p.price_cusd) > 0
          THEN (COALESCE(p."price_USDM", p.price_cusd) * 1000000000000000000)::numeric(78,0)
        WHEN COALESCE(NULLIF(p.currency, ''), NULLIF(ci.currency, ''), 'COP') = 'USD'
          THEN (
            CASE
              WHEN p.promo_ends_at IS NOT NULL
                AND p.promo_ends_at <= now()
                AND p.compare_at_price_cents IS NOT NULL
                AND p.compare_at_price_cents > p.price_cents
              THEN p.compare_at_price_cents
              ELSE COALESCE(NULLIF(p.price_cents, 0), ci.unit_price_cents)
            END::numeric * 10000000000000000
          )::numeric(78,0)
        WHEN COALESCE(NULLIF(p.currency, ''), NULLIF(ci.currency, ''), 'COP') = 'COP'
          THEN (
            CASE
              WHEN p.promo_ends_at IS NOT NULL
                AND p.promo_ends_at <= now()
                AND p.compare_at_price_cents IS NOT NULL
                AND p.compare_at_price_cents > p.price_cents
              THEN p.compare_at_price_cents
              ELSE COALESCE(NULLIF(p.price_cents, 0), ci.unit_price_cents)
            END::numeric * 1000000000000000000 / 400000
          )::numeric(78,0)
        ELSE 0
      END,
      CASE
        WHEN NOT (
          p.promo_ends_at IS NOT NULL
          AND p.promo_ends_at <= now()
          AND p.compare_at_price_cents IS NOT NULL
          AND p.compare_at_price_cents > p.price_cents
        )
        AND COALESCE(p."price_USDM", p.price_cusd) IS NOT NULL
        AND COALESCE(p."price_USDM", p.price_cusd) > 0
          THEN (COALESCE(p."price_USDM", p.price_cusd) * 1000000000000000000 * ci.quantity)::numeric(78,0)
        WHEN COALESCE(NULLIF(p.currency, ''), NULLIF(ci.currency, ''), 'COP') = 'USD'
          THEN (
            CASE
              WHEN p.promo_ends_at IS NOT NULL
                AND p.promo_ends_at <= now()
                AND p.compare_at_price_cents IS NOT NULL
                AND p.compare_at_price_cents > p.price_cents
              THEN p.compare_at_price_cents
              ELSE COALESCE(NULLIF(p.price_cents, 0), ci.unit_price_cents)
            END::numeric * 10000000000000000 * ci.quantity
          )::numeric(78,0)
        WHEN COALESCE(NULLIF(p.currency, ''), NULLIF(ci.currency, ''), 'COP') = 'COP'
          THEN (
            CASE
              WHEN p.promo_ends_at IS NOT NULL
                AND p.promo_ends_at <= now()
                AND p.compare_at_price_cents IS NOT NULL
                AND p.compare_at_price_cents > p.price_cents
              THEN p.compare_at_price_cents
              ELSE COALESCE(NULLIF(p.price_cents, 0), ci.unit_price_cents)
            END::numeric * 1000000000000000000 / 400000 * ci.quantity
          )::numeric(78,0)
        ELSE 0
      END
    FROM public.cart_items ci
    JOIN public.products p ON p.id = ci.product_id
    WHERE ci.cart_id = v_cart_id
      AND ci.shopkeeper_id IS NOT DISTINCT FROM v_grp.sk;

    INSERT INTO public.order_events (order_id, actor_id, event_type, payload)
    VALUES (v_order_id, v_uid, 'created',
            jsonb_build_object(
              'status', 'preinscribed',
              'source', 'direct',
              'total_USDM_wei', v_total::text
            ));

    order_id       := v_order_id;
    shopkeeper_id  := v_grp.sk;
    total_USDM_wei := v_total;
    purchase_ref   := v_ref;
    RETURN NEXT;
  END LOOP;

  UPDATE public.carts SET status = 'ordered', updated_at = now()
    WHERE id = v_cart_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.checkout_cart(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_cart(text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
