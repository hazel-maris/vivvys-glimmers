// ============================================================
// SAVING PHOTO DATES AND PLACES (table: photo_metadata)
// ============================================================

import { db } from "../supabase.js";
import { backfillPatch } from "./memory-dates.js";
import { readPhotoInfo, placeFor } from "./exif.js";
import { signedUrl } from "./photo-urls.js";

export const METADATA_COLUMNS =
  "photo_id, taken_local, taken_offset_minutes, date_precision, date_source, " +
  "latitude, longitude, place_name, region, country, place_source, exif_status, exif_checked_at";

// PostgREST returns an embedded row as an object or a one-item array.
export function embeddedMeta(photo) {
  const value = photo?.photo_metadata;
  if (Array.isArray(value)) return value[0] || null;
  return value || null;
}

// Numbers come back from numeric columns as strings; make them numbers.
function tidy(row) {
  if (!row) return null;
  return {
    ...row,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude)
  };
}

// The photo's saved date/place record, tidied, or null.
export function metaOf(photo) {
  return tidy(embeddedMeta(photo));
}

// Create the row if it doesn't exist yet, otherwise update it.
// Returns the saved row, or throws.
export async function saveMeta(photoId, existing, fields) {
  if (existing) {
    const { data, error } = await db
      .from("photo_metadata")
      .update(fields)
      .eq("photo_id", photoId)
      .select(METADATA_COLUMNS)
      .single();
    if (error) throw error;
    return tidy(data);
  }
  const { data, error } = await db
    .from("photo_metadata")
    .insert({ photo_id: photoId, ...fields })
    .select(METADATA_COLUMNS)
    .single();
  if (error) throw error;
  return tidy(data);
}

// Fields for a brand-new photo, from what was read from its file.
export async function fieldsFromInfo(info) {
  const place = await placeFor(info.latitude, info.longitude);
  return {
    ...backfillPatch(null, info, place, info.status),
    exif_checked_at: new Date().toISOString()
  };
}

// Check one already-uploaded photo's stored file and fill in only
// what's missing. Never overwrites anything a person typed or cleared,
// and never changes the file. Returns { meta, filledDate, filledPlace }.
export async function backfillOne(photo) {
  const existing = currentMeta(photo);
  let info;
  const url = await signedUrl(photo.storage_path);
  if (!url) {
    info = { status: "error" };
  } else {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Download failed (${response.status})`);
      info = await readPhotoInfo(await response.blob());
    } catch (error) {
      console.warn("Backfill download error:", error);
      info = { status: "error" };
    }
  }

  const lat = info.latitude ?? existing?.latitude ?? null;
  const lon = info.longitude ?? existing?.longitude ?? null;
  const place = lat != null ? await placeFor(lat, lon) : null;

  const patch = backfillPatch(existing, info, place, info.status);
  // A recheck that finds nothing new must not downgrade "found".
  if (existing?.exif_status === "found" && patch.exif_status !== "found") {
    patch.exif_status = "found";
  }
  patch.exif_checked_at = new Date().toISOString();

  const meta = await saveMeta(photo.id, existing, patch);
  return {
    meta,
    filledDate: "taken_local" in patch,
    filledPlace: "place_name" in patch || "latitude" in patch
  };
}

// The gallery keeps the record as photo.meta; raw rows have photo_metadata.
function currentMeta(photo) {
  return "meta" in photo ? photo.meta : metaOf(photo);
}

// Photos whose files haven't been read yet (or failed last time).
export function needsCheck(photo) {
  const meta = currentMeta(photo);
  return !meta || meta.exif_status === "not_checked" || meta.exif_status === "error";
}

// Run backfillOne over many photos, one at a time.
// onProgress({ done, total, filledDates, filledPlaces })
// shouldStop() is checked between photos.
export async function backfillMany(photos, { onProgress, shouldStop, onSaved } = {}) {
  const summary = { done: 0, total: photos.length, filledDates: 0, filledPlaces: 0, nothingNew: 0, failed: 0, stopped: false };
  for (const photo of photos) {
    if (shouldStop?.()) {
      summary.stopped = true;
      break;
    }
    try {
      const result = await backfillOne(photo);
      if (result.filledDate) summary.filledDates++;
      if (result.filledPlace) summary.filledPlaces++;
      if (result.meta.exif_status === "error") summary.failed++;
      else if (!result.filledDate && !result.filledPlace) summary.nothingNew++;
      onSaved?.(photo, result.meta);
    } catch (error) {
      console.error("Backfill save error:", error);
      summary.failed++;
    }
    summary.done++;
    onProgress?.({ ...summary });
  }
  return summary;
}
