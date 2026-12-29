-- Schedules the nightly demo reset (run once, after deploying demo-reset).
-- The secret is generated here, inside the database, and never shown.
create extension if not exists pg_cron;
create extension if not exists pg_net schema extensions;

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'demo_reset_secret',
  'Shared secret for the demo-reset Edge Function');

select cron.schedule(
  'demo-reset-nightly',
  '0 8 * * *',  -- 08:00 UTC = 3 AM Eastern (4 AM during daylight time)
  $$
  select net.http_post(
    url := 'https://pmzfiubwcvxjkzbxbcsn.supabase.co/functions/v1/demo-reset',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-demo-reset-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'demo_reset_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
  $$);
