-- ============================================================
-- M2 — photo dates and places, kept apart from the image files
-- v2.0 phase 3. Additive only: no existing data is changed.
-- Undo: supabase/rollbacks/20261227010000_m2_photo_metadata.sql
--
-- Honesty rules built into the table:
--   * Every field is optional. Unknown stays unknown (null).
--   * date_source / place_source say where a value came from:
--       'exif'   read from the photo file itself
--       'gps'    place looked up from the photo's own GPS
--       'manual' typed in by a person
--     A source of 'manual' with an empty value means "a person
--     cleared it": the backfill will never fill it back in.
--   * Upload dates are never stored here (photos.created_at has those).
--   * taken_local is the camera's clock time exactly as recorded, with
--     no time zone guessed. taken_offset_minutes is only set when the
--     photo itself recorded its offset from UTC.
-- ============================================================

-- Lets photo_metadata prove (photo, owner) pairs with a foreign key.
alter table public.photos
  add constraint photos_id_user_id_key unique (id, user_id);

create table public.photo_metadata (
  photo_id uuid primary key,
  user_id  uuid not null default auth.uid(),

  -- When the photo was taken
  taken_local          timestamp,
  taken_offset_minutes smallint
    check (taken_offset_minutes between -840 and 840),
  date_precision text
    check (date_precision in ('exact', 'day', 'month', 'year')),
  date_source text
    check (date_source in ('exif', 'manual')),

  -- Where it was taken
  latitude  numeric(9, 6) check (latitude  between -90  and 90),
  longitude numeric(9, 6) check (longitude between -180 and 180),
  place_name text check (char_length(place_name) <= 200),
  region     text check (char_length(region)     <= 200),
  country    text check (char_length(country)    <= 200),
  place_source text
    check (place_source in ('gps', 'manual')),

  -- What happened when the file was read
  exif_status text not null default 'not_checked'
    check (exif_status in ('not_checked', 'found', 'none', 'unsupported', 'error')),
  exif_checked_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz,

  -- One row per photo, and only for the photo's own owner.
  foreign key (photo_id, user_id)
    references public.photos (id, user_id) on delete cascade,

  -- A date always says how precise it is, and where it came from.
  constraint photo_metadata_date_complete check (
    (taken_local is null) = (date_precision is null)
    and (taken_local is null or date_source is not null)
  ),
  -- An offset only makes sense with a date from the photo.
  constraint photo_metadata_offset_needs_exif_date check (
    taken_offset_minutes is null
    or (taken_local is not null and date_source = 'exif')
  ),
  -- Coordinates come in pairs.
  constraint photo_metadata_coordinates_paired check (
    (latitude is null) = (longitude is null)
  ),
  -- A looked-up place needs the coordinates it came from;
  -- any place text needs a source.
  constraint photo_metadata_place_source check (
    (place_source <> 'gps' or latitude is not null)
    and (coalesce(place_name, region, country) is null or place_source is not null)
  )
);

comment on table public.photo_metadata is
  'Dates and places for photos, read from the photo file (EXIF) or typed in. Kept separately because resizing can strip EXIF from the stored file.';

create index photo_metadata_user_taken_idx
  on public.photo_metadata (user_id, taken_local);
create index photo_metadata_user_country_idx
  on public.photo_metadata (user_id, country);

create trigger photo_metadata_set_updated_at
  before update on public.photo_metadata
  for each row execute function public.set_updated_at();


-- ------------------------------------------------------------
-- Row-level security: owners only. No delete: a row goes away
-- only when its photo does (cascade).
-- ------------------------------------------------------------

alter table public.photo_metadata enable row level security;

create policy "Read own photo metadata" on public.photo_metadata
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "Add own photo metadata" on public.photo_metadata
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "Edit own photo metadata" on public.photo_metadata
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.photo_metadata from anon, authenticated;

grant select on public.photo_metadata to authenticated;

grant insert (
  photo_id,
  taken_local, taken_offset_minutes, date_precision, date_source,
  latitude, longitude, place_name, region, country, place_source,
  exif_status, exif_checked_at
) on public.photo_metadata to authenticated;

grant update (
  taken_local, taken_offset_minutes, date_precision, date_source,
  latitude, longitude, place_name, region, country, place_source,
  exif_status, exif_checked_at
) on public.photo_metadata to authenticated;
