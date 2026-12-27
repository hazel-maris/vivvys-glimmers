// ============================================================
// VIDEO DATA — saving changes to videos in Supabase.
// ============================================================

import { db } from "../supabase.js";

export const VIDEO_COLUMNS =
  "id, youtube_id, start_seconds, youtube_title, channel_name, title, description, " +
  "is_favorite, is_featured, created_at";

// Only one video is featured at a time: un-feature the old one first
// (the database refuses two). videoId null = feature none.
export async function setFeatured(videoId) {
  let query = db.from("videos").update({ is_featured: false }).eq("is_featured", true);
  if (videoId) query = query.neq("id", videoId);
  const cleared = await query;
  if (cleared.error) return { error: cleared.error };
  if (!videoId) return {};
  const { error } = await db.from("videos").update({ is_featured: true }).eq("id", videoId);
  return { error };
}
