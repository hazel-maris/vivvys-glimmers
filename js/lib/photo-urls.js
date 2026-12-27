// ============================================================
// SIGNED PHOTO LINKS
// The photo bucket is private, so each picture needs a signed link.
// Links are made in batches and reused until shortly before they expire.
// ============================================================

import { db } from "../supabase.js";
import { PHOTO_BUCKET, SIGNED_URL_SECONDS } from "../config.js";

const cache = new Map(); // storage_path -> { url, expiresAt }
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

function fresh(entry) {
  return entry && entry.expiresAt - Date.now() > REFRESH_MARGIN_MS;
}

// Returns a Map of storage_path -> signed url (missing if signing failed).
export async function signedUrls(paths) {
  const needed = [...new Set(paths)].filter(path => !fresh(cache.get(path)));

  if (needed.length) {
    const requestedAt = Date.now();
    const { data, error } = await db.storage
      .from(PHOTO_BUCKET)
      .createSignedUrls(needed, SIGNED_URL_SECONDS);

    if (error) throw error;

    for (const item of data || []) {
      if (item.signedUrl && !item.error) {
        cache.set(item.path, {
          url: item.signedUrl,
          expiresAt: requestedAt + SIGNED_URL_SECONDS * 1000
        });
      }
    }
  }

  const result = new Map();
  for (const path of paths) {
    const entry = cache.get(path);
    if (fresh(entry)) result.set(path, entry.url);
  }
  return result;
}

export async function signedUrl(path) {
  return (await signedUrls([path])).get(path) || null;
}

// Sign-out: forget every link.
export function clearSignedUrls() {
  cache.clear();
}
