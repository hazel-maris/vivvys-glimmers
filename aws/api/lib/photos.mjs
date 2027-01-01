// ============================================================
// PHOTOS STORED IN AWS — lists, edits, links, deletion
// ============================================================

import { bad, cleanText, HttpError, notFound } from "./http.mjs";
import { clampLimit, ConditionFailed, keys, PENDING, reversePk, userPk } from "./db.mjs";

const TEXT_META = { place_name: 200, region: 200, country: 200 };
const META_KEYS = ["taken_local", "taken_offset_minutes", "date_precision", "date_source",
  "latitude", "longitude", "place_name", "region", "country", "place_source", "exif_status", "exif_checked_at"];
const oneOf = (value, allowed, name) => {
  if (value !== null && !allowed.includes(value)) throw bad("invalid_meta", `Invalid ${name}.`);
  return value;
};
const number = (value, min, max, name) => {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw bad("invalid_meta", `Invalid ${name}.`);
  return value;
};

// The same rules as the photo_metadata table: nothing guessed, dates say
// how precise they are, coordinates come in pairs.
export function mergeMeta(existing, changes) {
  const m = Object.fromEntries(META_KEYS.map(key => [key, existing?.[key] ?? null]));
  if (changes !== undefined && (changes === null || typeof changes !== "object")) throw bad("invalid_meta", "Invalid details.");
  for (const [key, raw] of Object.entries(changes || {})) {
    const value = raw ?? null;
    if (key === "taken_local") {
      const ok = value === null || (typeof value === "string" &&
        /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}Z`)));
      if (!ok) throw bad("invalid_meta", "Invalid date.");
      m[key] = value;
    } else if (key === "taken_offset_minutes") m[key] = number(value, -840, 840, "time offset");
    else if (key === "date_precision") m[key] = oneOf(value, ["exact", "day", "month", "year"], "precision");
    else if (key === "date_source") m[key] = oneOf(value, ["exif", "manual"], "date source");
    else if (key === "latitude") m[key] = number(value, -90, 90, "latitude");
    else if (key === "longitude") m[key] = number(value, -180, 180, "longitude");
    else if (key === "place_source") m[key] = oneOf(value, ["gps", "manual"], "place source");
    else if (key === "exif_status") m[key] = oneOf(value, ["not_checked", "found", "none", "unsupported", "error"], "status");
    else if (key === "exif_checked_at") m[key] = value === null ? null : new Date(Date.parse(value) || 0).toISOString();
    else if (key in TEXT_META) m[key] = cleanText(value, TEXT_META[key], "Place");
    else throw bad("invalid_meta", "Unknown detail.");
  }
  if ((m.taken_local === null) !== (m.date_precision === null) || (m.taken_local && !m.date_source)) {
    throw bad("invalid_meta", "A date needs its precision and source.");
  }
  if (!m.taken_local || m.date_source !== "exif") m.taken_offset_minutes = null;
  if ((m.latitude === null) !== (m.longitude === null)) throw bad("invalid_meta", "Coordinates come in pairs.");
  if (m.place_source === "gps" && m.latitude === null) throw bad("invalid_meta", "That place needs coordinates.");
  if ((m.place_name || m.region || m.country) && !m.place_source) throw bad("invalid_meta", "A place needs its source.");
  return m;
}

// Index keys for the photo lists. Undated photos live in their own
// partition so they always come last, never mixed in by upload date.
export function indexPhoto(photo) {
  const root = userPk(photo.owner);
  const added = `${photo.createdAt}#${photo.id}`;
  const taken = photo.meta.taken_local;
  const takenKey = taken ? `${taken}#${photo.id}` : added;
  const item = {
    ...photo, g1pk: `${root}#P`, g1sk: added,
    g2pk: `${root}#P${taken ? "T" : "U"}`, g2sk: takenKey
  };
  for (const name of ["g3pk", "g3sk", "g4pk", "g4sk"]) delete item[name];
  if (photo.favorite) {
    Object.assign(item, { g3pk: `${root}#F`, g3sk: added, g4pk: `${root}#F${taken ? "T" : "U"}`, g4sk: takenKey });
  }
  return item;
}

export const ORDERS = ["newest", "oldest", "taken-newest", "taken-oldest"];
export function phasesFor(order, { added, taken, base }) {
  if (!ORDERS.includes(order)) throw bad("invalid_order", "Unknown order.");
  if (!order.startsWith("taken")) return [{ index: added, pk: base, forward: order === "oldest" }];
  return [
    { index: taken, pk: `${base}T`, forward: order === "taken-oldest" },
    { index: taken, pk: `${base}U`, forward: false }
  ];
}

export const publicPhoto = photo => ({
  id: photo.id, name: photo.name, size: photo.size, type: photo.contentType, ext: photo.ext,
  width: photo.width, height: photo.height, created_at: photo.createdAt,
  title: photo.title ?? null, description: photo.description ?? null,
  is_favorite: Boolean(photo.favorite), meta: photo.meta, thumb: photo.thumbStatus
});

export const live = photo => (photo && !photo.deleting ? photo : null);
const folderOf = key => key.slice(0, key.lastIndexOf("/") + 1);

export function createPhotos({ db, s3, limits, now }) {
  const iso = (offset = 0) => new Date(now() + offset).toISOString();

  async function mine(owner, id) {
    const photo = live(await db.get(keys.photo(owner, id)));
    if (!photo) throw notFound("photo");
    return photo;
  }

  async function reverse(owner, ref) {
    const list = [];
    let start;
    do {
      const out = await db.query({
        IndexName: "g3", KeyConditionExpression: "g3pk = :pk",
        ExpressionAttributeValues: { ":pk": reversePk(owner, ref) },
        ...(start ? { ExclusiveStartKey: start } : {})
      });
      list.push(...out.Items);
      start = out.LastEvaluatedKey;
    } while (start);
    return list;
  }

  return {
    reverse,

    async summary(owner) {
      const meta = await db.get(keys.meta(owner));
      return { photoCount: meta?.photos ?? 0, favoriteCount: meta?.favorites ?? 0, bytes: meta?.bytes ?? 0 };
    },

    async list(owner, { order = "newest", favorites, cursor, limit }) {
      const base = `${userPk(owner)}#${favorites ? "F" : "P"}`;
      const { items, next } = await db.page({
        phases: phasesFor(order, favorites ? { added: "g3", taken: "g4", base } : { added: "g1", taken: "g2", base }),
        cursor, limit: clampLimit(limit), tag: `photos:${order}:${favorites ? 1 : 0}`
      });
      return { photos: items.map(publicPhoto), next };
    },

    // Ids are random, so "the first one after a random id" is a fair pick
    // without reading the whole library.
    async random(owner, exclude) {
      const from = crypto.randomUUID();
      const pick = async low => (await db.query({
        KeyConditionExpression: "pk = :pk AND sk BETWEEN :low AND :high",
        ExpressionAttributeValues: { ":pk": userPk(owner), ":low": `PHOTO#${low}`, ":high": "PHOTO#~" }, Limit: 8
      })).Items.filter(live);
      const found = [...await pick(from), ...await pick("")];
      const photo = found.find(p => p.id !== exclude && p.thumbStatus === "ready")
        || found.find(p => p.id !== exclude) || found[0];
      return { photo: photo ? publicPhoto(photo) : null };
    },

    async edit(owner, id, body) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const old = await mine(owner, id);
        const next = { ...old, rev: old.rev + 1, updatedAt: iso() };
        if ("title" in body) next.title = cleanText(body.title, 120, "Title");
        if ("description" in body) next.description = cleanText(body.description, 2000, "Description");
        if ("is_favorite" in body) {
          if (typeof body.is_favorite !== "boolean") throw bad("invalid_favorite", "Invalid favorite.");
          next.favorite = body.is_favorite;
        }
        if ("meta" in body) next.meta = mergeMeta(old.meta, body.meta);
        const change = Number(Boolean(next.favorite)) - Number(Boolean(old.favorite));
        try {
          await db.transact([
            { Put: {
              Item: indexPhoto(next), ConditionExpression: "rev = :rev AND attribute_not_exists(deleting)",
              ExpressionAttributeValues: { ":rev": old.rev }
            } },
            ...(change ? [{ Update: {
              Key: keys.meta(owner), UpdateExpression: "ADD favorites :n", ExpressionAttributeValues: { ":n": change }
            } }] : [])
          ]);
        } catch (error) {
          if (error instanceof ConditionFailed) continue; // edited meanwhile: look again
          throw error;
        }
        if (next.meta.taken_local !== old.meta.taken_local) await this.retime(owner, `aws:${id}`, next.meta.taken_local);
        return { photo: publicPhoto(next) };
      }
      throw new HttpError(409, "changed", "This photo was just changed. Please try again.");
    },

    // Keep each album's "taken" order right after a date changes.
    async retime(owner, ref, taken) {
      for (const member of await reverse(owner, ref)) {
        const k = memberTakenKeys(owner, member.albumId, ref, member.addedAt, taken);
        await db.update({ pk: member.pk, sk: member.sk }, {
          UpdateExpression: "SET g2pk = :a, g2sk = :b", ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeValues: { ":a": k.g2pk, ":b": k.g2sk }
        }).catch(error => { if (error.name !== "ConditionalCheckFailedException") throw error; });
      }
    },

    async links(owner, ids, variant, download) {
      if (!["thumb", "preview", "original"].includes(variant)) throw bad("invalid_variant", "Unknown picture size.");
      const found = new Map((await db.getMany(ids.map(id => keys.photo(owner, id)))).filter(live).map(p => [p.id, p]));
      return {
        expiresIn: limits.linkSeconds,
        links: ids.map(id => {
          const photo = found.get(id);
          if (!photo) return { id, status: "missing" };
          if (variant !== "original" && photo.thumbStatus !== "ready") return { id, status: photo.thumbStatus };
          const key = variant === "original" ? photo.key : `${folderOf(photo.key)}${variant}.webp`;
          const name = encodeURIComponent(photo.name || `photo.${photo.ext}`);
          return {
            id, status: "ready",
            url: s3.presignGet(key, limits.linkSeconds,
              variant === "original" && download ? { "response-content-disposition": `attachment; filename*=UTF-8''${name}` } : {})
          };
        })
      };
    },

    // Deleting a photo: hide it everywhere, take it out of its albums,
    // drop the record, then the files. Every step can be repeated, and
    // the sweeper finishes the job if this stops half-way.
    async remove(owner, id, albums) {
      const photo = await db.get(keys.photo(owner, id));
      if (!photo) return { deleted: true };
      if (!photo.deleting) {
        await db.update(keys.photo(owner, id), {
          UpdateExpression: "SET deleting = :yes, g1pk = :p, g1sk = :t ADD rev :one REMOVE g2pk, g2sk, g3pk, g3sk, g4pk, g4sk",
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeValues: { ":yes": true, ":p": PENDING, ":t": iso(), ":one": 1 }
        });
      }
      const ref = `aws:${id}`;
      for (const member of await reverse(owner, ref)) await albums.removeMembers(owner, member.albumId, [ref]);
      const fresh = await db.get(keys.photo(owner, id));
      if (fresh) {
        await db.transact([
          { Delete: { Key: keys.photo(owner, id), ConditionExpression: "attribute_exists(pk)" } },
          { Delete: { Key: keys.hash(owner, fresh.sha256) } },
          { Delete: { Key: keys.thumb(owner, id) } },
          { Put: { Item: { ...keys.clean(owner, id), type: "clean", owner, key: fresh.key, g1pk: PENDING, g1sk: iso() } } },
          { Update: {
            Key: keys.meta(owner), UpdateExpression: "ADD photos :n, bytes :b, favorites :f",
            ExpressionAttributeValues: { ":n": -1, ":b": -fresh.size, ":f": fresh.favorite ? -1 : 0 }
          } }
        ]).catch(error => { if (!(error instanceof ConditionFailed)) throw error; });
        await this.clean(owner, id, fresh.key).catch(() => { /* the sweeper tries again */ });
      }
      return { deleted: true };
    },

    async clean(owner, id, key) {
      const folder = folderOf(key);
      if (!key.startsWith(`users/${owner}/albums/`) || !folder.endsWith(`/photos/${id}/`)) throw new Error("Unexpected key");
      await s3.remove([key, `${folder}thumb.webp`, `${folder}preview.webp`]);
      await db.remove(keys.clean(owner, id));
    }
  };
}

export function memberTakenKeys(owner, albumId, ref, addedAt, taken) {
  const base = `U#${owner}#A#${albumId}#M`;
  return { g2pk: `${base}${taken ? "T" : "U"}`, g2sk: taken ? `${taken}#${ref}` : `${addedAt}#${ref}` };
}
