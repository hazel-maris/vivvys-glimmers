-- Demo account: a public "Try the demo" login filled with made-up data.
--
-- A user is a demo user when their app_metadata has "demo": true. Only the
-- server can set app_metadata, so visitors can't turn it on or off.
-- Every rule below starts with "not a demo user -> allowed", so real
-- accounts behave exactly as before.
--
-- What this adds:
--   1. Limits for demo users: how many rows and files they can add, and
--      how long each row can be.
--   2. The starter photo files (in <demo id>/seed/) can't be deleted or
--      replaced by visitors.
--   3. Visitors can't change the demo account's email or password.
--   4. public.demo_reset_rows(), which puts the starter data back. The
--      demo-reset Edge Function calls it every night after removing
--      visitors' uploaded files. The function checks its caller against a
--      secret that the database generates and keeps in Vault
--      (public.demo_reset_secret_ok), so the secret never leaves the
--      database.
--
-- Rollback: supabase/rollbacks/20261228000000_demo_account.sql

create schema if not exists private;
revoke all on schema private from public;
-- Row-level security policies run as the signed-in user, so they need to
-- reach private.is_demo(). Nothing else in this schema is granted.
grant usage on schema private to authenticated;


-- ------------------------------------------------------------
-- Who is a demo user?
-- ------------------------------------------------------------

create or replace function private.is_demo()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'demo')::boolean, false)
$$;

revoke all on function private.is_demo() from public;
grant execute on function private.is_demo() to authenticated;


-- ------------------------------------------------------------
-- 1. Limits on what demo users can add
--    trigger arguments: maximum rows per user, maximum row size (characters)
-- ------------------------------------------------------------

create or replace function private.demo_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_rows  integer := tg_argv[0]::integer;
  max_chars integer := tg_argv[1]::integer;
  row_count integer;
begin
  if not private.is_demo() then
    return new;
  end if;

  if length(row_to_json(new)::text) > max_chars then
    raise exception 'That is too long for the demo. Please try something shorter.'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' then
    execute format('select count(*) from %I.%I where user_id = $1',
                   tg_table_schema, tg_table_name)
      into row_count
      using new.user_id;

    if row_count >= max_rows then
      raise exception 'The demo is full. Delete something to make room, or come back tomorrow after it resets.'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.demo_guard() from public;

create trigger demo_guard before insert or update on public.glimmers
  for each row execute function private.demo_guard('150', '3000');
create trigger demo_guard before insert or update on public.photos
  for each row execute function private.demo_guard('60', '5000');
create trigger demo_guard before insert or update on public.photo_metadata
  for each row execute function private.demo_guard('60', '3000');
create trigger demo_guard before insert or update on public.videos
  for each row execute function private.demo_guard('40', '6000');


-- ------------------------------------------------------------
-- 2. Demo photo files: a limit on uploads, and the starter files are
--    protected. Restrictive policies are combined with the existing ones
--    using AND, so they can only take permissions away.
-- ------------------------------------------------------------

create or replace function private.demo_file_count(folder text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from storage.objects
  where bucket_id = 'vivvy-photos'
    and name like folder || '/%'
$$;

revoke all on function private.demo_file_count(text) from public;
grant execute on function private.demo_file_count(text) to authenticated;

create policy "Demo: limited uploads, starter files protected"
  on storage.objects as restrictive for insert to authenticated
  with check (
    not private.is_demo()
    or (
      (storage.foldername(name))[2] is distinct from 'seed'
      and private.demo_file_count((storage.foldername(name))[1]) < 80
    )
  );

create policy "Demo: starter files can't be replaced"
  on storage.objects as restrictive for update to authenticated
  using (not private.is_demo() or (storage.foldername(name))[2] is distinct from 'seed')
  with check (not private.is_demo() or (storage.foldername(name))[2] is distinct from 'seed');

create policy "Demo: starter files can't be deleted"
  on storage.objects as restrictive for delete to authenticated
  using (not private.is_demo() or (storage.foldername(name))[2] is distinct from 'seed');


-- ------------------------------------------------------------
-- 3. Keep the demo login working: visitors can't change its email,
--    password, phone or metadata. Maintenance (the reset, or an admin
--    setting demo.maintenance = 'on' in the same transaction) can.
-- ------------------------------------------------------------

create or replace function private.protect_demo_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((old.raw_app_meta_data ->> 'demo')::boolean, false)
     and coalesce(current_setting('demo.maintenance', true), '') <> 'on' then
    new.email                      := old.email;
    new.encrypted_password         := old.encrypted_password;
    new.email_change               := old.email_change;
    new.email_change_token_new     := old.email_change_token_new;
    new.email_change_token_current := old.email_change_token_current;
    new.phone                      := old.phone;
    new.phone_change               := old.phone_change;
    new.raw_app_meta_data          := old.raw_app_meta_data;
    new.raw_user_meta_data         := old.raw_user_meta_data;
    new.banned_until               := old.banned_until;
  end if;
  return new;
end;
$$;

revoke all on function private.protect_demo_login() from public;

create trigger protect_demo_login before update on auth.users
  for each row execute function private.protect_demo_login();


-- ------------------------------------------------------------
-- 4. The starter data, and the nightly reset
-- ------------------------------------------------------------

create or replace function private.demo_seed(demo_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  photo record;
  new_id uuid;
begin
  -- Glimmers, oldest first.
  insert into public.glimmers (user_id, content, is_favorite, created_at)
  select demo_id, g.content, g.favorite, now() - make_interval(days => g.days_ago)
  from (values
    ('The neighbor''s little boy waved at me from the school bus every single morning this week.', false, 120),
    ('Found a $5 bill in my winter coat pocket. Past me is very generous.', false, 112),
    ('Fresh sheets on the bed, the window cracked open, and rain on the roof.', true, 104),
    ('Made Grandma''s pierogi from her handwritten card. They tasted exactly like Christmas Eve.', true, 97),
    ('The cashier at the grocery store remembered my name and asked how my garden was doing.', false, 90),
    ('Two cardinals at the feeder at the same time.', false, 84),
    ('An old friend called out of the blue just to say she was thinking about me.', true, 77),
    ('First tomato of the summer, still warm from the sun.', false, 70),
    ('Watched the whole sunset from the porch without checking my phone once.', false, 63),
    ('The library had the book I''ve been waiting for, and nobody else had put it on hold.', false, 57),
    ('Got caught in a summer storm and decided to just enjoy it.', false, 50),
    ('My granddaughter taught me a card game and then let me win. Twice.', true, 44),
    ('Hot coffee, a crossword, and nowhere I need to be.', false, 38),
    ('The dogs were so excited when I came home you''d think I''d been gone a year.', false, 32),
    ('Finally fixed the squeaky kitchen drawer. Small victory, big satisfaction.', false, 27),
    ('A stranger complimented my scarf, and it was the one I knitted myself.', true, 22),
    ('Smelled cinnamon rolls the minute I walked into the bakery.', false, 18),
    ('Spent the afternoon going through old photo albums and laughing at our haircuts.', false, 14),
    ('The first snowfall, big slow flakes, the kind that stick to your eyelashes.', true, 10),
    ('Someone let me merge in traffic and gave a little wave.', false, 7),
    ('Soup on the stove, music on, and the whole house smells wonderful.', false, 4),
    ('Heard our song on the radio in the car and sang every word.', false, 2),
    ('Woke up before the alarm feeling truly rested.', false, 1)
  ) as g (content, favorite, days_ago);

  -- Photos (files already in <demo id>/seed/) with their dates and places.
  for photo in
    select * from (values
      ('01', 'The walk behind the library', 'Our favorite loop on a quiet Sunday morning.', false, '2025-05-18', 'day', 'Valley Forge Park', 'Pennsylvania', 'United States', 60),
      ('02', 'Grandma''s old coffee mug', 'Chipped, faded and still the best mug in the house.', true, '2024-11-02', 'day', null, null, null, 56),
      ('03', 'Cliffs at the shore', 'The wildflowers were blooming right to the edge.', false, '2023-07-09', 'day', 'Ogunquit', 'Maine', 'United States', 52),
      ('04', 'The trip we saved up for', 'Ten years of a coffee can on the counter, and it was worth every penny.', true, '2019-09-14', 'day', 'Oia, Santorini', 'South Aegean', 'Greece', 48),
      ('05', 'Grape picking day', null, false, '2022-09', 'month', 'Finger Lakes', 'New York', 'United States', 44),
      ('06', 'End of the pier', 'We walked all the way out and back twice.', false, '2021-06-20', 'day', null, null, null, 40),
      ('07', 'Cherry blossoms', 'Peak bloom, and we got there before the crowds.', true, '2024-04-03', 'day', 'Washington', 'District of Columbia', 'United States', 36),
      ('08', 'First raspberries from the garden', 'Only four, but they were perfect.', false, '2025-07-01', 'day', null, null, null, 32),
      ('09', 'Sunset on the drive home', null, false, '2023-10-21', 'day', null, null, null, 28),
      ('10', 'Tuscany', 'The cypress road from the postcard on the fridge.', true, '2018-05', 'month', 'Val d''Orcia', 'Tuscany', 'Italy', 24),
      ('11', 'Saturday at the beach', 'Just sitting and watching the waves.', false, '2022-08-13', 'day', 'Cape May', 'New Jersey', 'United States', 20),
      ('12', 'Porch petunias', 'They came back bigger than ever this year.', false, '2025-06-08', 'day', null, null, null, 16),
      ('13', 'Bruges', 'Chocolate shops on every corner.', false, '2017', 'year', 'Bruges', 'Flanders', 'Belgium', 12),
      ('14', 'Leaf pile season', null, false, '2024-10-27', 'day', null, null, null, 8),
      ('15', 'The pups', 'Taken right before they rolled in something.', true, '2025-04-12', 'day', null, null, null, 4)
    ) as p (file, title, description, favorite, taken, precision, place, region, country, days_ago)
  loop
    insert into public.photos (user_id, storage_path, title, description, is_favorite, created_at)
    values (demo_id, demo_id::text || '/seed/' || photo.file || '.jpg',
            photo.title, photo.description, photo.favorite,
            now() - make_interval(days => photo.days_ago))
    returning id into new_id;

    insert into public.photo_metadata (
      photo_id, user_id, taken_local, date_precision, date_source,
      place_name, region, country, place_source, exif_status, exif_checked_at)
    values (
      new_id, demo_id,
      case photo.precision
        when 'year'  then (photo.taken || '-01-01')::timestamp
        when 'month' then (photo.taken || '-01')::timestamp
        else photo.taken::timestamp
      end,
      photo.precision, 'manual',
      photo.place, photo.region, photo.country,
      case when coalesce(photo.place, photo.region, photo.country) is null then null else 'manual' end,
      'none', now());
  end loop;

  -- YouTube videos.
  insert into public.videos (user_id, youtube_id, youtube_title, channel_name, title, description, is_favorite, is_featured, created_at)
  values
    (demo_id, 'ZbZSe6N_BXs', 'Pharrell Williams - Happy (Official Video)', 'PharrellWilliamsVEVO',
     'Kitchen dance party', 'Impossible to sit still for this one.', true, true, now() - interval '30 days'),
    (demo_id, 'HgzGwKwLmgM', 'Queen - Don''t Stop Me Now (Official Video Remastered 4K)', 'Queen Official',
     'Road trip anthem', 'Windows down, volume up.', false, false, now() - interval '24 days'),
    (demo_id, '450p7goxZqg', 'John Legend - All of Me (Official Video)', 'johnlegendVEVO',
     'Our first dance', null, true, false, now() - interval '18 days'),
    (demo_id, '2Vv-BfVoq4g', 'Ed Sheeran - Perfect (Official Music Video)', 'Ed Sheeran',
     'The wedding playlist', 'Everyone got up for this one.', false, false, now() - interval '12 days'),
    (demo_id, 'ru0K8uYEZWw', 'Justin Timberlake - CAN''T STOP THE FEELING! (from DreamWorks Animation''s "TROLLS") (Official Video)', 'justintimberlakeVEVO',
     'Movie night with the grandkids', null, false, false, now() - interval '6 days');
end;
$$;

revoke all on function private.demo_seed(uuid) from public;


-- Removes everything in every demo account and puts the starter data back.
-- Only the service role (the demo-reset Edge Function) may run it.
create or replace function public.demo_reset_rows()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  demo_id uuid;
  accounts integer := 0;
begin
  for demo_id in
    select id from auth.users
    where coalesce((raw_app_meta_data ->> 'demo')::boolean, false)
  loop
    delete from public.photos   where user_id = demo_id;  -- metadata goes with them
    delete from public.glimmers where user_id = demo_id;
    delete from public.videos   where user_id = demo_id;
    -- Visitors could set up two-factor sign-in, which would lock everyone
    -- else out of the demo.
    delete from auth.mfa_factors where user_id = demo_id;
    perform private.demo_seed(demo_id);
    accounts := accounts + 1;
  end loop;
  return accounts;
end;
$$;

revoke all on function public.demo_reset_rows() from public, anon, authenticated;
grant execute on function public.demo_reset_rows() to service_role;


-- The demo-reset Edge Function uses this to find visitors' uploaded files.
create or replace function public.demo_uploaded_files()
returns table (name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
  from storage.objects o
  join auth.users u
    on o.name like u.id::text || '/%'
  where o.bucket_id = 'vivvy-photos'
    and coalesce((u.raw_app_meta_data ->> 'demo')::boolean, false)
    and o.name not like u.id::text || '/seed/%'
$$;

revoke all on function public.demo_uploaded_files() from public, anon, authenticated;
grant execute on function public.demo_uploaded_files() to service_role;


-- The demo-reset Edge Function checks the caller's secret here. The
-- secret is generated inside the database and kept in Vault
-- (supabase/demo/schedule-nightly-reset.sql); pg_cron sends it.
create or replace function public.demo_reset_secret_ok(given text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select length(given) >= 32 and decrypted_secret = given
     from vault.decrypted_secrets
     where name = 'demo_reset_secret'),
    false)
$$;

revoke all on function public.demo_reset_secret_ok(text) from public, anon, authenticated;
grant execute on function public.demo_reset_secret_ok(text) to service_role;
