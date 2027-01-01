// ============================================================
// ONE LIST FROM TWO PLACES
// Older photos (Supabase) and newer ones (AWS) come from separate lists,
// each with its own cursor. This zips them into one, in a stable order.
// Pure (no DOM, no network), so it can be unit tested.
// ============================================================

import { takenSortKey } from "./memory-dates.js";

const byAdded = (a, b, direction) =>
  (Date.parse(a.created_at) - Date.parse(b.created_at)) * direction ||
  (a.id < b.id ? -direction : a.id > b.id ? direction : 0);

// The same rules as collections.js and the API: undated photos go last.
export function comparePhotos(order) {
  return (a, b) => {
    if (!order.startsWith("taken-")) return byAdded(a, b, order === "oldest" ? 1 : -1);
    const ka = takenSortKey(a.meta);
    const kb = takenSortKey(b.meta);
    if (!ka && !kb) return byAdded(a, b, -1);
    if (!ka || !kb) return ka ? -1 : 1;
    const direction = order === "taken-oldest" ? 1 : -1;
    return ka === kb ? byAdded(a, b, -1) : ka < kb ? -direction : direction;
  };
}

// legacy: a list already in order.  fetchPage(cursor) -> { photos, next }, or null for no AWS.
export function createMergedPager({ order, legacy, fetchPage }) {
  const compare = comparePhotos(order);
  const seen = new Set();
  const items = [];
  let at = 0;
  let buffer = [];
  let cursor = null;
  let ended = !fetchPage;
  let busy = null;

  async function load(count) {
    const goal = items.length + count;
    while (items.length < goal) {
      // Never guess what comes next: have a page from AWS before comparing.
      while (!buffer.length && !ended) {
        const page = await fetchPage(cursor);
        buffer = page.photos.filter(photo => !seen.has(photo.id));
        cursor = page.next;
        ended = !cursor;
      }
      const old = legacy[at];
      const recent = buffer[0];
      if (!old && !recent) break;
      const next = !recent || (old && compare(old, recent) <= 0) ? (at++, old) : buffer.shift();
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      items.push(next);
    }
    return items;
  }

  return {
    items,
    get hasMore() { return at < legacy.length || buffer.length > 0 || !ended; },
    more(count) { return (busy = (busy || Promise.resolve()).catch(() => {}).then(() => load(count))); },
    drop(id) {
      const i = items.findIndex(photo => photo.id === id);
      if (i >= 0) items.splice(i, 1);
      const j = legacy.findIndex(photo => photo.id === id);
      if (j >= 0) { legacy.splice(j, 1); if (j < at) at--; }
    }
  };
}
