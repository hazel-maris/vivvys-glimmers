-- ============================================================
-- UNDO M2. Only run this if M2 must be reversed.
-- WARNING: this deletes every photo date and place saved since M2
-- (read from photos or typed in). Photos themselves stay.
-- ============================================================

drop table if exists public.photo_metadata;

alter table public.photos
  drop constraint if exists photos_id_user_id_key;
