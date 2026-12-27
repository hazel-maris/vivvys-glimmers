-- ============================================================
-- UNDO M1. Only run this if M1 must be reversed.
-- WARNING: this deletes favorites, photo titles and photo
-- descriptions saved since M1. Glimmers and photos themselves stay.
-- ============================================================

drop index if exists public.photos_user_created_idx;
drop index if exists public.glimmers_user_created_idx;

revoke update (title, description, is_favorite) on public.photos from authenticated;
revoke update (content, is_favorite) on public.glimmers from authenticated;

drop policy if exists "Edit own photos" on public.photos;
drop policy if exists "Edit own glimmers" on public.glimmers;

drop trigger if exists photos_set_updated_at on public.photos;
drop trigger if exists glimmers_set_updated_at on public.glimmers;
drop function if exists public.set_updated_at();

alter table public.photos
  drop constraint if exists photos_description_length,
  drop constraint if exists photos_title_length,
  drop column if exists updated_at,
  drop column if exists is_favorite,
  drop column if exists description,
  drop column if exists title;

alter table public.glimmers
  drop column if exists updated_at,
  drop column if exists is_favorite;
