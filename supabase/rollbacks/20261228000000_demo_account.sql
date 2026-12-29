-- Rollback for 20261228000000_demo_account.sql. Real accounts are not
-- affected either way. To remove the demo user itself as well, delete it in
-- Authentication > Users (its rows go with it; delete its files in Storage).
select cron.unschedule('demo-reset-nightly')
  where exists (select 1 from cron.job where jobname = 'demo-reset-nightly');
delete from vault.secrets where name = 'demo_reset_secret';

drop trigger if exists protect_demo_login on auth.users;
drop trigger if exists demo_guard on public.glimmers;
drop trigger if exists demo_guard on public.photos;
drop trigger if exists demo_guard on public.photo_metadata;
drop trigger if exists demo_guard on public.videos;

drop policy if exists "Demo: limited uploads, starter files protected" on storage.objects;
drop policy if exists "Demo: starter files can't be replaced" on storage.objects;
drop policy if exists "Demo: starter files can't be deleted" on storage.objects;

drop function if exists public.demo_reset_rows();
drop function if exists public.demo_uploaded_files();
drop function if exists public.demo_reset_secret_ok(text);
drop function if exists private.demo_seed(uuid);
drop function if exists private.protect_demo_login();
drop function if exists private.demo_file_count(text);
drop function if exists private.demo_guard();
drop function if exists private.is_demo();
