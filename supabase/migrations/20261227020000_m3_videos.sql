-- M3 — YouTube video library (v2.0 phase 4). Additive only: a new table.
-- Stores links and details only, never video files.
create table public.videos (
  id      uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  youtube_id text not null
    check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  start_seconds integer
    check (start_seconds between 1 and 86399),
  youtube_title text check (char_length(youtube_title) <= 300),
  channel_name  text check (char_length(channel_name)  <= 200),
  title         text check (char_length(title)         <= 120),
  description   text check (char_length(description)   <= 2000),
  is_favorite boolean not null default false,
  is_featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  -- The same video can't be saved twice by one person.
  constraint videos_user_youtube_key unique (user_id, youtube_id),
  -- Lets albums (phase 5) link only to their owner's videos.
  constraint videos_id_user_id_key unique (id, user_id)
);

comment on table public.videos is
  'Saved YouTube links (the video ID and details). The videos themselves stay on YouTube.';

-- At most one featured video per person.
create unique index videos_one_featured_idx
  on public.videos (user_id) where is_featured;
create index videos_user_created_idx
  on public.videos (user_id, created_at desc);

create trigger videos_set_updated_at
  before update on public.videos
  for each row execute function public.set_updated_at();

alter table public.videos enable row level security;

create policy "Read own videos" on public.videos
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "Add own videos" on public.videos
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "Edit own videos" on public.videos
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Remove own videos" on public.videos
  for delete to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.videos from anon, authenticated;

grant select, delete on public.videos to authenticated;

grant insert (
  youtube_id, start_seconds, youtube_title, channel_name,
  title, description, is_favorite, is_featured
) on public.videos to authenticated;

-- The link itself (youtube_id) and the owner can't be changed.
grant update (
  start_seconds, youtube_title, channel_name,
  title, description, is_favorite, is_featured
) on public.videos to authenticated;
