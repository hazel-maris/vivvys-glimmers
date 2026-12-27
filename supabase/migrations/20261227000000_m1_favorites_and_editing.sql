-- ============================================================
-- M1 — favorites, photo titles/descriptions, and editing
-- v2.0 phase 2. Additive only: no data is changed or removed.
-- Undo: supabase/rollbacks/20261227000000_m1_favorites_and_editing.sql
-- ============================================================

-- Favorites and edit times. Existing rows start as "not favorite".
alter table public.glimmers
  add column is_favorite boolean not null default false,
  add column updated_at  timestamptz;

alter table public.photos
  add column title       text,
  add column description text,
  add column is_favorite boolean not null default false,
  add column updated_at  timestamptz;

alter table public.photos
  add constraint photos_title_length
    check (title is null or char_length(title) <= 120),
  add constraint photos_description_length
    check (description is null or char_length(description) <= 2000);


-- Record when a row was last edited.
create function public.set_updated_at()
  returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger glimmers_set_updated_at
  before update on public.glimmers
  for each row execute function public.set_updated_at();

create trigger photos_set_updated_at
  before update on public.photos
  for each row execute function public.set_updated_at();


-- Editing: owners only (before this, nothing could be updated).
create policy "Edit own glimmers" on public.glimmers
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Edit own photos" on public.photos
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Only these columns can change. user_id and storage_path never can.
grant update (content, is_favorite) on public.glimmers to authenticated;
grant update (title, description, is_favorite) on public.photos to authenticated;


-- Fast "newest first" lists.
create index glimmers_user_created_idx on public.glimmers (user_id, created_at desc);
create index photos_user_created_idx on public.photos (user_id, created_at desc);
