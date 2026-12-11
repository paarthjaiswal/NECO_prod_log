-- Align Run Sheet tables with Item-based tracking (item_key + item_name)

CREATE TABLE IF NOT EXISTS public.run_sheet_opening_stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month_key text NOT NULL,
  item_key text NOT NULL,
  item_name text NOT NULL DEFAULT '',
  opening_stock integer NOT NULL DEFAULT 0 CHECK (opening_stock >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_sheet_opening_stock_month_item_key UNIQUE (month_key, item_key)
);

CREATE TABLE IF NOT EXISTS public.run_sheet_daily_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_date date NOT NULL,
  item_key text NOT NULL,
  item_name text NOT NULL DEFAULT '',
  dispatch_qty integer NOT NULL DEFAULT 0 CHECK (dispatch_qty >= 0),
  remarks text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_sheet_daily_dispatches_date_item_key UNIQUE (dispatch_date, item_key)
);

-- Upgrade legacy machine_id-based run_sheet tables in-place if they already exist
DO $$
BEGIN
  -- 1. public.run_sheet_opening_stock
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'run_sheet_opening_stock' AND column_name = 'machine_id'
  ) THEN
    DELETE FROM public.run_sheet_opening_stock;
    ALTER TABLE public.run_sheet_opening_stock DROP COLUMN IF EXISTS machine_id CASCADE;
  END IF;

  ALTER TABLE public.run_sheet_opening_stock ADD COLUMN IF NOT EXISTS item_key text NOT NULL DEFAULT '';
  ALTER TABLE public.run_sheet_opening_stock ADD COLUMN IF NOT EXISTS item_name text NOT NULL DEFAULT '';

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.run_sheet_opening_stock'::regclass
      AND conname = 'run_sheet_opening_stock_month_item_key'
  ) THEN
    ALTER TABLE public.run_sheet_opening_stock
      ADD CONSTRAINT run_sheet_opening_stock_month_item_key UNIQUE (month_key, item_key);
  END IF;

  -- 2. public.run_sheet_daily_dispatches
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'run_sheet_daily_dispatches' AND column_name = 'machine_id'
  ) THEN
    DELETE FROM public.run_sheet_daily_dispatches;
    ALTER TABLE public.run_sheet_daily_dispatches DROP COLUMN IF EXISTS machine_id CASCADE;
  END IF;

  ALTER TABLE public.run_sheet_daily_dispatches ADD COLUMN IF NOT EXISTS item_key text NOT NULL DEFAULT '';
  ALTER TABLE public.run_sheet_daily_dispatches ADD COLUMN IF NOT EXISTS item_name text NOT NULL DEFAULT '';
  ALTER TABLE public.run_sheet_daily_dispatches ADD COLUMN IF NOT EXISTS remarks text NOT NULL DEFAULT '';

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.run_sheet_daily_dispatches'::regclass
      AND conname = 'run_sheet_daily_dispatches_date_item_key'
  ) THEN
    ALTER TABLE public.run_sheet_daily_dispatches
      ADD CONSTRAINT run_sheet_daily_dispatches_date_item_key UNIQUE (dispatch_date, item_key);
  END IF;
END $$;

GRANT ALL ON TABLE public.run_sheet_opening_stock TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.run_sheet_daily_dispatches TO anon, authenticated, service_role;
