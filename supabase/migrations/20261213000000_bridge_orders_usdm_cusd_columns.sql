-- Bridge migration: synchronize legacy *_cusd_wei columns with canonical *_usdm_wei
-- columns on public.orders and public.order_items so checkout_cart(),
-- orders_accumulate_daily_sales_metrics(), x402, PSE, and dashboard queries work
-- seamlessly on databases provisioned before the cUSD -> USDm rename.
-- Safe, additive, idempotent.

-- 1. Ensure canonical columns exist on public.orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS amount_usdm_wei numeric(78,0),
  ADD COLUMN IF NOT EXISTS total_usdm_wei numeric(78,0),
  ADD COLUMN IF NOT EXISTS shipping_cost_usdm_wei numeric(78,0),
  ADD COLUMN IF NOT EXISTS payment_rail text NOT NULL DEFAULT 'celo_onchain',
  ADD COLUMN IF NOT EXISTS external_payment_ref text,
  ADD COLUMN IF NOT EXISTS protocol_fee_bps integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS gross_cop numeric(20,2),
  ADD COLUMN IF NOT EXISTS protocol_fee_cop numeric(20,2),
  ADD COLUMN IF NOT EXISTS seller_net_cop numeric(20,2);

-- Ensure products has both "price_USDM" and price_cusd referenced by checkout_cart()
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "price_USDM" numeric,
  ADD COLUMN IF NOT EXISTS price_cusd numeric;

-- 2. Backfill & sync legacy amount_cusd_wei / total_cusd_wei on public.orders if present
DO $$
DECLARE
  v_has_amount_cusd boolean;
  v_has_total_cusd  boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'amount_cusd_wei'
  ) INTO v_has_amount_cusd;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'total_cusd_wei'
  ) INTO v_has_total_cusd;

  IF v_has_amount_cusd THEN
    EXECUTE 'ALTER TABLE public.orders ALTER COLUMN amount_cusd_wei DROP NOT NULL';
    EXECUTE 'UPDATE public.orders SET amount_usdm_wei = amount_cusd_wei WHERE amount_usdm_wei IS NULL AND amount_cusd_wei IS NOT NULL';
    EXECUTE 'UPDATE public.orders SET amount_cusd_wei = amount_usdm_wei WHERE amount_cusd_wei IS NULL AND amount_usdm_wei IS NOT NULL';
  END IF;

  IF v_has_total_cusd THEN
    EXECUTE 'ALTER TABLE public.orders ALTER COLUMN total_cusd_wei DROP NOT NULL';
    EXECUTE 'UPDATE public.orders SET total_usdm_wei = total_cusd_wei WHERE total_usdm_wei IS NULL AND total_cusd_wei IS NOT NULL';
    EXECUTE 'UPDATE public.orders SET total_cusd_wei = total_usdm_wei WHERE total_cusd_wei IS NULL AND total_usdm_wei IS NOT NULL';
  END IF;

  IF v_has_amount_cusd AND v_has_total_cusd THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.orders_sync_usdm_cusd_wei()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $trg$
      BEGIN
        IF NEW.amount_usdm_wei IS NULL AND NEW.amount_cusd_wei IS NOT NULL THEN
          NEW.amount_usdm_wei := NEW.amount_cusd_wei;
        ELSIF NEW.amount_cusd_wei IS NULL AND NEW.amount_usdm_wei IS NOT NULL THEN
          NEW.amount_cusd_wei := NEW.amount_usdm_wei;
        END IF;

        IF NEW.total_usdm_wei IS NULL AND NEW.total_cusd_wei IS NOT NULL THEN
          NEW.total_usdm_wei := NEW.total_cusd_wei;
        ELSIF NEW.total_cusd_wei IS NULL AND NEW.total_usdm_wei IS NOT NULL THEN
          NEW.total_cusd_wei := NEW.total_usdm_wei;
        END IF;

        RETURN NEW;
      END;
      $trg$;
    $fn$;

    EXECUTE 'DROP TRIGGER IF EXISTS trg_orders_sync_usdm_cusd_wei ON public.orders';
    EXECUTE 'CREATE TRIGGER trg_orders_sync_usdm_cusd_wei BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.orders_sync_usdm_cusd_wei()';
  END IF;
END $$;

-- 3. Ensure canonical columns exist on public.order_items
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS unit_price_usdm_wei numeric(78,0),
  ADD COLUMN IF NOT EXISTS line_total_usdm_wei numeric(78,0);

-- 4. Backfill & sync legacy unit_price_cusd_wei / line_total_cusd_wei on public.order_items if present
DO $$
DECLARE
  v_has_unit_cusd boolean;
  v_has_line_cusd boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'unit_price_cusd_wei'
  ) INTO v_has_unit_cusd;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'line_total_cusd_wei'
  ) INTO v_has_line_cusd;

  IF v_has_unit_cusd THEN
    EXECUTE 'ALTER TABLE public.order_items ALTER COLUMN unit_price_cusd_wei DROP NOT NULL';
    EXECUTE 'UPDATE public.order_items SET unit_price_usdm_wei = unit_price_cusd_wei WHERE unit_price_usdm_wei IS NULL AND unit_price_cusd_wei IS NOT NULL';
    EXECUTE 'UPDATE public.order_items SET unit_price_cusd_wei = unit_price_usdm_wei WHERE unit_price_cusd_wei IS NULL AND unit_price_usdm_wei IS NOT NULL';
  END IF;

  IF v_has_line_cusd THEN
    EXECUTE 'ALTER TABLE public.order_items ALTER COLUMN line_total_cusd_wei DROP NOT NULL';
    EXECUTE 'UPDATE public.order_items SET line_total_usdm_wei = line_total_cusd_wei WHERE line_total_usdm_wei IS NULL AND line_total_cusd_wei IS NOT NULL';
    EXECUTE 'UPDATE public.order_items SET line_total_cusd_wei = line_total_usdm_wei WHERE line_total_cusd_wei IS NULL AND line_total_usdm_wei IS NOT NULL';
  END IF;

  IF v_has_unit_cusd AND v_has_line_cusd THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.order_items_sync_usdm_cusd_wei()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $trg$
      BEGIN
        IF NEW.unit_price_usdm_wei IS NULL AND NEW.unit_price_cusd_wei IS NOT NULL THEN
          NEW.unit_price_usdm_wei := NEW.unit_price_cusd_wei;
        ELSIF NEW.unit_price_cusd_wei IS NULL AND NEW.unit_price_usdm_wei IS NOT NULL THEN
          NEW.unit_price_cusd_wei := NEW.unit_price_usdm_wei;
        END IF;

        IF NEW.line_total_usdm_wei IS NULL AND NEW.line_total_cusd_wei IS NOT NULL THEN
          NEW.line_total_usdm_wei := NEW.line_total_cusd_wei;
        ELSIF NEW.line_total_cusd_wei IS NULL AND NEW.line_total_usdm_wei IS NOT NULL THEN
          NEW.line_total_cusd_wei := NEW.line_total_usdm_wei;
        END IF;

        RETURN NEW;
      END;
      $trg$;
    $fn$;

    EXECUTE 'DROP TRIGGER IF EXISTS trg_order_items_sync_usdm_cusd_wei ON public.order_items';
    EXECUTE 'CREATE TRIGGER trg_order_items_sync_usdm_cusd_wei BEFORE INSERT OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION public.order_items_sync_usdm_cusd_wei()';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
