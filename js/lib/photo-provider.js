// ============================================================
// ONE WAY TO WORK WITH A PHOTO, WHEREVER IT IS KEPT
//   Older photos: Supabase (id is a plain uuid).
//   Newer photos: AWS (id starts with "aws:").
// Pages never need to know which; every read, edit, favorite, link and
// delete goes to the right place from here.
// ============================================================

import { db } from "../supabase.js";
import { PHOTO_BUCKET } from "../config.js";
import { api, awsState, refreshInfo } from "./aws/api.js";
import { metaOf, saveMeta, METADATA_COLUMNS } from "./metadata.js";
import { signedUrls, clearSignedUrls } from "./photo-urls.js";

const COLUMNS = `id, storage_path, created_at, title, description, is_favorite, photo_metadata(${METADATA_COLUMNS})`;
export const isAws = photo => String(photo.id).startsWith("aws:");
const awsId = photo => photo.id.slice(4);

// How albums refer to a photo.
export const refOf = photo => (isAws(photo) ? photo.id : `legacy:${photo.id}`);

export const fromAws = photo => ({ ...photo, id: `aws:${photo.id}` });
function fromLegacy(row) {
  const { photo_metadata: _, ...photo } = row;
  return { ...photo, meta: metaOf(row) };
}


// ------------------------------------------------------------
// Lists
// ------------------------------------------------------------

// Every older photo's record (no pictures). Supabase returns at most
// 1,000 rows at a time, so keep asking until there are no more.
export async function listLegacy(columns = COLUMNS) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("photos").select(columns)
      .order("created_at", { ascending: false }).order("id").range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return [...new Map(rows.map(row => [row.id, fromLegacy(row)])).values()];
}

export async function legacyByIds(ids) {
  const photos = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from("photos").select(COLUMNS).in("id", ids.slice(i, i + 100));
    if (error) throw error;
    photos.push(...data.map(fromLegacy));
  }
  return photos;
}

// Older photos changed: albums keep their own order and covers, so tell them.
function tellAlbums(photo) {
  if (awsState() === "ready") api.refreshLegacy([photo.id]).catch(error => console.warn("Album update:", error.code));
}


// ------------------------------------------------------------
// Pictures: short-lived private links, asked for only when needed
// ------------------------------------------------------------

const links = new Map(); // "variant|id" -> { url, until }
const MARGIN = 60 * 1000;

// variant: "thumb" | "preview" | "original".
// Returns a Map of photo id -> { url } or { status } ("pending", "unsupported"...).
export async function pictures(photos, variant = "thumb") {
  const result = new Map();
  const older = photos.filter(photo => !isAws(photo));
  const newer = photos.filter(isAws);

  const loadOlder = async () => {
    if (!older.length) return;
    const urls = await signedUrls(older.map(photo => photo.storage_path));
    for (const photo of older) result.set(photo.id, urls.has(photo.storage_path) ? { url: urls.get(photo.storage_path) } : { status: "missing" });
  };
  const loadNewer = async () => {
    const needed = [];
    for (const photo of newer) {
      const saved = links.get(`${variant}|${photo.id}`);
      if (saved && saved.until - Date.now() > MARGIN) result.set(photo.id, { url: saved.url });
      else needed.push(photo);
    }
    for (let i = 0; i < needed.length; i += 48) {
      const asked = Date.now();
      const out = await api.links(needed.slice(i, i + 48).map(awsId), variant);
      for (const link of out.links) {
        const id = `aws:${link.id}`;
        if (link.url) links.set(`${variant}|${id}`, { url: link.url, until: asked + out.expiresIn * 1000 });
        result.set(id, link.url ? { url: link.url } : { status: link.status });
      }
    }
  };
  // One side having trouble shouldn't hide the other side's pictures.
  const outcomes = await Promise.allSettled([loadOlder(), loadNewer()]);
  const failed = outcomes.find(outcome => outcome.status === "rejected");
  if (failed && !result.size) throw failed.reason;
  return result;
}

// The big picture for the viewer and Home.
export async function pictureUrl(photo) {
  const found = (await pictures([photo], "preview")).get(photo.id);
  if (found?.url || !isAws(photo)) return found?.url || null;
  // No display copy (yet, or ever for HEIC): some browsers can show the original.
  if (found?.status === "missing") return null;
  return (await pictures([photo], "original")).get(photo.id)?.url || null;
}

// A link that saves the untouched original.
export async function originalUrl(photo) {
  if (!isAws(photo)) return null;
  return (await api.links([awsId(photo)], "original", true)).links[0]?.url || null;
}

// A link stopped working: forget it, so the next one is fresh.
export function forgetPicture(photo) {
  if (!isAws(photo)) return clearSignedUrls();
  for (const variant of ["thumb", "preview", "original"]) links.delete(`${variant}|${photo.id}`);
}

export function clearPictures() {
  links.clear();
  clearSignedUrls();
}


// ------------------------------------------------------------
// Changes. Each returns true when saved.
// ------------------------------------------------------------

export async function saveFavorite(photo, value) {
  if (isAws(photo)) {
    try { await api.editPhoto(awsId(photo), { is_favorite: value }); } catch (error) {
      console.error("Photo favorite error:", error.code);
      return false;
    }
    refreshInfo();
  } else {
    const { error } = await db.from("photos").update({ is_favorite: value }).eq("id", photo.id);
    if (error) {
      console.error("Photo favorite error:", error);
      return false;
    }
  }
  photo.is_favorite = value;
  return true;
}

export async function savePhotoMeta(photo, fields) {
  if (isAws(photo)) photo.meta = (await api.editPhoto(awsId(photo), { meta: fields })).photo.meta;
  else {
    photo.meta = await saveMeta(photo.id, photo.meta, fields);
    if ("taken_local" in fields) tellAlbums(photo);
  }
}

export async function saveDetails(photo, { title, description, meta }) {
  const hasMeta = meta && Object.keys(meta).length > 0;
  if (isAws(photo)) {
    try {
      const out = await api.editPhoto(awsId(photo), { title, description, ...(hasMeta ? { meta } : {}) });
      Object.assign(photo, { title: out.photo.title, description: out.photo.description, meta: out.photo.meta });
      return true;
    } catch (error) {
      console.error("Photo details error:", error.code);
      return false;
    }
  }

  if (title !== photo.title || description !== photo.description) {
    const { error } = await db.from("photos").update({ title, description }).eq("id", photo.id);
    if (error) {
      console.error("Photo details error:", error);
      return false;
    }
    photo.title = title;
    photo.description = description;
  }
  if (hasMeta) {
    try { await savePhotoMeta(photo, meta); } catch (error) {
      console.error("Photo date/place error:", error);
      return false;
    }
  }
  return true;
}

// Older photos: remove the record first (its date and place go with it),
// then the file. If only the file removal fails, nothing shows the photo
// any more and the leftover file stays private.
export async function deletePhoto(photo) {
  if (isAws(photo)) {
    try { await api.deletePhoto(awsId(photo)); } catch (error) {
      console.error("Photo delete error:", error.code);
      return false;
    }
    forgetPicture(photo);
    refreshInfo();
    return true;
  }
  const { data, error } = await db.from("photos").delete().eq("id", photo.id).select("id");
  if (error || !data?.length) {
    console.error("Photo delete error:", error || "no row deleted");
    return false;
  }
  const { error: fileError } = await db.storage.from(PHOTO_BUCKET).remove([photo.storage_path]);
  if (fileError) console.warn("Photo file left in storage:", fileError);
  tellAlbums(photo);
  return true;
}
