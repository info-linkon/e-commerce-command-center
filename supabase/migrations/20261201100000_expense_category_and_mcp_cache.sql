-- 1) Expense category + order link
--    category: fixed values instead of guessing from free text.
--    'bank_deposit' is money moved to the bank, NOT an expense (reports exclude it).
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'expenses_category_check') THEN
    ALTER TABLE public.expenses
      ADD CONSTRAINT expenses_category_check
      CHECK (category IN ('shipping', 'salary', 'marketing', 'bank_deposit', 'other'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS expenses_category_idx ON public.expenses (category);
CREATE INDEX IF NOT EXISTS expenses_order_id_idx ON public.expenses (order_id) WHERE order_id IS NOT NULL;

-- Closed cash periods stay locked for money changes, but re-classifying an expense
-- (category / order link only — amount, register, date and description untouched)
-- is allowed, so old expenses can be categorised.
CREATE OR REPLACE FUNCTION public.guard_locked_cash_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  reg uuid;
  ts timestamptz;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

  IF TG_TABLE_NAME = 'expenses' AND TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'category' - 'order_id') = (to_jsonb(OLD) - 'category' - 'order_id') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'cash_transfers' THEN
    ts := r.created_at;
    IF public.is_cash_period_locked(r.from_register_id, ts)
       OR public.is_cash_period_locked(r.to_register_id, ts) THEN
      RAISE EXCEPTION 'CASH_PERIOD_LOCKED';
    END IF;
  ELSE
    reg := r.cash_register_id;
    ts := r.created_at;
    IF reg IS NOT NULL AND public.is_cash_period_locked(reg, ts) THEN
      RAISE EXCEPTION 'CASH_PERIOD_LOCKED';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

-- One-time backfill of existing rows from their description (only rows still 'other').
UPDATE public.expenses SET category = 'bank_deposit'
WHERE category = 'other' AND description ~* '(הפקד|إيداع|ايداع)';

UPDATE public.expenses SET category = 'salary'
WHERE category = 'other' AND description ~* '(משכורת|משכורות|תלוש שכר|رواتب|راتب)';

UPDATE public.expenses SET category = 'shipping'
WHERE category = 'other' AND description ~* '(משלוח|משלוחים|توصيل|شحن)';

UPDATE public.expenses SET category = 'marketing'
WHERE category = 'other' AND description ~* '(סרטונ|צילום|פרסום|שיווק|ממומן|מטא|פייסבוק|אינסטגרם|اعلان|إعلان|تصوير)';

-- Link single-order shipping expenses ("משלוח להזמנה #794", "משלוח עסקה 512", "עלות משלוח לעסקה 77").
UPDATE public.expenses e
SET order_id = o.id
FROM public.orders o
WHERE e.order_id IS NULL
  AND e.category = 'shipping'
  AND o.order_number = (substring(e.description from '(?:להזמנה\s*#?|עסקה\s*#?|לעסקה\s*#?)\s*(\d+)'))::int
  AND e.description !~ '\d+\s*[.\-]\s*\d+';  -- skip multi-order lines like "512.513.514"

-- 2) Small cache for the read-only MCP server (Meta API responses, ~15 min).
--    Only the service role uses it (RLS on, no policies).
CREATE TABLE IF NOT EXISTS public.mcp_cache (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.mcp_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_cache FROM anon, authenticated;
