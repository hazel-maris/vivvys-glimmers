// Albums shared between the Albums page, the album chooser and imports.

import { api } from "./aws/api.js";
import { fromAws, legacyByIds } from "./photo-provider.js";

export async function allAlbums() {
  const albums = [];
  let cursor;
  do {
    const page = await api.albums(cursor);
    albums.push(...page.albums);
    cursor = page.next;
  } while (cursor);
  return albums;
}

export const ALBUM_ORDERS = [["recent", "Recently changed"], ["name", "A to Z"], ["count", "Most photos"]];
export function sortAlbums(albums, order) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || (a.id < b.id ? -1 : 1);
  const rules = {
    recent: (a, b) => b.updated_at.localeCompare(a.updated_at) || byName(a, b),
    count: (a, b) => b.count - a.count || byName(a, b),
    name: byName
  };
  return [...albums].sort(rules[order]);
}

// One page of an album, with older photos looked up in Supabase as their
// owner. Returns { photos, missing, next }: "missing" ones were deleted.
export async function albumPage(id, params) {
  const page = await api.albumPhotos(id, params);
  const olderIds = page.items.filter(item => item.ref.startsWith("legacy:")).map(item => item.ref.slice(7));
  const older = new Map((await legacyByIds(olderIds)).map(photo => [`legacy:${photo.id}`, photo]));
  const photos = page.items.map(item => (item.photo ? fromAws(item.photo) : older.get(item.ref))).filter(Boolean);
  return { photos, missing: olderIds.filter(oid => !older.has(`legacy:${oid}`)), next: page.next };
}

// The photos used as covers: Map of reference -> photo.
export async function coverPhotos(albums) {
  const refs = [...new Set(albums.map(album => album.cover).filter(Boolean))];
  const older = await legacyByIds(refs.filter(ref => ref.startsWith("legacy:")).map(ref => ref.slice(7))).catch(() => []);
  return new Map([
    ...refs.filter(ref => ref.startsWith("aws:")).map(ref => [ref, { id: ref }]),
    ...older.map(photo => [`legacy:${photo.id}`, photo])
  ]);
}
