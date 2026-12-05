-- 1) Orders placed in a company / licensed dealer (עוסק מורשה) name (website checkout + POS).
--    The invoice (ezcount-doc) is issued to company_name with company_tax_id (ח.פ).
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS company_name text,
  ADD COLUMN IF NOT EXISTS company_tax_id text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_company_tax_id_check') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_company_tax_id_check
      CHECK (company_tax_id IS NULL OR company_tax_id ~ '^[0-9]{9}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_company_pair_check') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_company_pair_check
      CHECK ((company_name IS NULL) = (company_tax_id IS NULL));
  END IF;
END $$;

-- 2) Server-side purchase events for card (HYP) orders.
--    The HYP payment flow is intentionally left untouched, so paid card orders
--    were never reported to TikTok / Meta / GA4 from the server. A sweep
--    (edge function conversions-sweep, every 30 min at :05/:35) reports paid website card
--    orders that have no server_conversion yet. Same event ids as the browser
--    pixel, so the platforms dedupe.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'conversions_cron_token') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'conversions_cron_token', 'Auth token for the conversions-sweep cron job');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.verify_conversions_cron_token(p_token text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'conversions_cron_token' AND decrypted_secret = p_token
  );
$$;
REVOKE ALL ON FUNCTION public.verify_conversions_cron_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_conversions_cron_token(text) TO service_role;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'conversions-sweep';
SELECT cron.schedule(
  'conversions-sweep',
  '5,35 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://gboskpvfvwrsiqwzpctk.supabase.co/functions/v1/conversions-sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdib3NrcHZmdndyc2lxd3pwY3RrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzA4Mjc2NDIsImV4cCI6MjA4NjQwMzY0Mn0.yB_DLYwx7iPTMSixOeAHL01EeqpCUtQLOIRsyyz38Tk',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imdib3NrcHZmdndyc2lxd3pwY3RrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzA4Mjc2NDIsImV4cCI6MjA4NjQwMzY0Mn0.yB_DLYwx7iPTMSixOeAHL01EeqpCUtQLOIRsyyz38Tk',
      'x-cron-token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'conversions_cron_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  ) AS request_id;
  $cron$
);
