// ============================================================
// ALBUMS — names and memberships only. Nothing here ever moves,
// renames or deletes a file: a photo's S3 folder is where it was
// first added, for good.
// ============================================================

import { bad, cleanText, HttpError, notFound, parseRef } from "./http.mjs";
import { albumPk, clampLimit, ConditionFailed, idFromToken, keys, PENDING, reversePk, userPk } from "./db.mjs";
import { live, memberTakenKeys, phasesFor, publicPhoto } from "./photos.mjs";

const CHUNK = 40; // 40 memberships + 40 checks + 1 album stays under DynamoDB's 100
const publicAlbum = album => ({
  id: album.id, name: album.name, count: album.photos, cover: album.cover || album.autoCover || null,
  cover_chosen: Boolean(album.cover), created_at: album.createdAt, updated_at: album.updatedAt
});

export function memberItem(owner, albumId, ref, addedAt, taken) {
  return {
    ...keys.member(owner, albumId, ref), type: "member", owner, albumId, ref, addedAt,
    g1pk: `${albumPk(owner, albumId)}#M`, g1sk: `${addedAt}#${ref}`,
    ...memberTakenKeys(owner, albumId, ref, addedAt, taken),
    g3pk: reversePk(owner, ref), g3sk: albumId
  };
}

export const albumAdd = (owner, albumId, n, ref, at) => ({ Update: {
  Key: keys.album(owner, albumId),
  UpdateExpression: "SET updatedAt = :t, autoCover = if_not_exists(autoCover, :ref) ADD photos :n",
  ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)",
  ExpressionAttributeValues: { ":t": at, ":ref": ref, ":n": n }
} });

export function createAlbums({ db, legacy, limits, now }) {
  const iso = () => new Date(now()).toISOString();

  async function mine(owner, id) {
    const album = live(await db.get(keys.album(owner, id)));
    if (!album) throw notFound("album");
    return album;
  }
  const requireName = value => {
    const name = cleanText(value, 120, "Album name");
    if (!name) throw bad("name_needed", "Please give the album a name.");
    return name;
  };

  const albums = {
    get: async (owner, id) => ({ album: publicAlbum(await mine(owner, id)) }),

    async list(owner, { cursor, limit }) {
      const { items, next } = await db.page({
        phases: [{ pk: userPk(owner), prefix: "ALBUM#", forward: true }],
        cursor, limit: clampLimit(limit, 100, 100), tag: "albums"
      });
      return { albums: items.filter(live).map(publicAlbum), next };
    },

    async create(owner, body) {
      const name = requireName(body.name);
      if (typeof body.token !== "string" || body.token.length < 8 || body.token.length > 200) throw bad("token_needed", "Missing request token.");
      const id = idFromToken(owner, "album", body.token);
      const at = iso();
      const item = { ...keys.album(owner, id), type: "album", owner, id, name, photos: 0, createdAt: at, updatedAt: at };
      try {
        await db.transact([
          { Put: { Item: item, ConditionExpression: "attribute_not_exists(pk)" } },
          { Update: {
            Key: keys.meta(owner), UpdateExpression: "ADD albums :one",
            ConditionExpression: "attribute_not_exists(albums) OR albums < :max",
            ExpressionAttributeValues: { ":one": 1, ":max": limits.maxAlbums }
          } }
        ]);
      } catch (error) {
        if (!(error instanceof ConditionFailed)) throw error;
        if (error.failed.includes(0)) return { album: publicAlbum(await mine(owner, id)) }; // a retry
        throw new HttpError(409, "album_limit", "There are too many albums to add another.");
      }
      return { album: publicAlbum(item) };
    },

    async edit(owner, id, body) {
      const sets = ["updatedAt = :t"];
      const values = { ":t": iso() };
      const names = {};
      const checks = [];
      if ("name" in body) { sets.push("#name = :name"); names["#name"] = "name"; values[":name"] = requireName(body.name); }
      if ("cover" in body) {
        const { ref } = parseRef(body.cover);
        sets.push("cover = :cover");
        values[":cover"] = ref;
        // A cover must be one of this person's photos, in this album.
        checks.push({ ConditionCheck: { Key: keys.member(owner, id, ref), ConditionExpression: "attribute_exists(pk)" } });
      }
      if (sets.length === 1) throw bad("nothing", "Nothing to change.");
      try {
        await db.transact([{ Update: {
          Key: keys.album(owner, id), UpdateExpression: `SET ${sets.join(", ")}`,
          ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)",
          ...(names["#name"] ? { ExpressionAttributeNames: names } : {}), ExpressionAttributeValues: values
        } }, ...checks]);
      } catch (error) {
        if (error instanceof ConditionFailed) throw notFound(error.failed.includes(0) ? "album" : "photo");
        throw error;
      }
      return albums.get(owner, id);
    },

    async photos(owner, id, { order = "newest", cursor, limit }) {
      await mine(owner, id);
      const { items, next } = await db.page({
        phases: phasesFor(order, { added: "g1", taken: "g2", base: `${albumPk(owner, id)}#M` }),
        cursor, limit: clampLimit(limit), tag: `album:${id}:${order}`
      });
      const ids = items.filter(m => m.ref.startsWith("aws:")).map(m => m.ref.slice(4));
      const found = new Map((await db.getMany(ids.map(pid => keys.photo(owner, pid)))).filter(live).map(p => [`aws:${p.id}`, p]));
      return {
        next,
        items: items.flatMap(m => {
          if (m.ref.startsWith("legacy:")) return [{ ref: m.ref, added_at: m.addedAt }];
          const photo = found.get(m.ref);
          return photo ? [{ ref: m.ref, added_at: m.addedAt, photo: publicPhoto(photo) }] : [];
        })
      };
    },

    // Add photos from either place. Repeats are harmless: a photo is in an
    // album once. Returns how many were new.
    async addMembers(owner, id, refs, token) {
      await mine(owner, id);
      const parsed = refs.map(parseRef);
      const awsIds = parsed.filter(r => r.provider === "aws").map(r => r.id);
      const legacyIds = parsed.filter(r => r.provider === "legacy").map(r => r.id);
      // Ownership is proven for both sides: AWS photos live under the
      // caller's own key; older ones are looked up as the caller.
      const taken = new Map();
      for (const photo of (await db.getMany(awsIds.map(pid => keys.photo(owner, pid)))).filter(live)) {
        taken.set(`aws:${photo.id}`, photo.meta.taken_local);
      }
      if (legacyIds.length) {
        for (const row of await legacy.verify(owner, token, legacyIds)) taken.set(`legacy:${row.id}`, row.taken);
      }
      const usable = refs.filter(ref => taken.has(ref));
      let added = 0;
      for (let i = 0; i < usable.length; i += CHUNK) {
        const chunk = usable.slice(i, i + CHUNK);
        for (let attempt = 0; ; attempt++) {
          const have = new Set((await db.getMany(chunk.map(ref => keys.member(owner, id, ref)))).map(m => m.ref));
          const todo = chunk.filter(ref => !have.has(ref));
          if (!todo.length) break;
          const at = iso();
          try {
            await db.transact([
              albumAdd(owner, id, todo.length, todo[0], at),
              ...todo.map(ref => ({ Put: {
                Item: memberItem(owner, id, ref, at, taken.get(ref)), ConditionExpression: "attribute_not_exists(pk)"
              } })),
              ...todo.filter(ref => ref.startsWith("aws:")).map(ref => ({ ConditionCheck: {
                Key: keys.photo(owner, ref.slice(4)), ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)"
              } }))
            ]);
            added += todo.length;
            break;
          } catch (error) {
            if (!(error instanceof ConditionFailed)) throw error;
            if (error.failed.includes(0)) throw notFound("album");
            if (attempt > 4) throw new HttpError(409, "changed", "Those photos were just changed. Please try again.");
          }
        }
      }
      return { added, already: usable.length - added, missing: refs.filter(ref => !taken.has(ref)) };
    },

    // Takes photos out of an album. The photos themselves stay.
    async removeMembers(owner, id, refs) {
      let removed = 0;
      for (let i = 0; i < refs.length; i += CHUNK) {
        for (let attempt = 0; ; attempt++) {
          const there = (await db.getMany(refs.slice(i, i + CHUNK).map(ref => keys.member(owner, id, parseRef(ref).ref)))).map(m => m.ref);
          if (!there.length) break;
          const album = await db.get(keys.album(owner, id));
          try {
            await db.transact([
              ...there.map(ref => ({ Delete: { Key: keys.member(owner, id, ref), ConditionExpression: "attribute_exists(pk)" } })),
              ...(album ? [{ Update: {
                Key: keys.album(owner, id), UpdateExpression: "SET updatedAt = :t ADD photos :n",
                ConditionExpression: "attribute_exists(pk)", ExpressionAttributeValues: { ":t": iso(), ":n": -there.length }
              } }] : [])
            ]);
            removed += there.length;
            break;
          } catch (error) {
            if (!(error instanceof ConditionFailed) || attempt > 4) throw error;
          }
        }
      }
      if (removed) await albums.fixCover(owner, id, refs);
      return { removed };
    },

    // If the cover left the album, use its newest photo instead.
    async fixCover(owner, id, gone) {
      const album = await db.get(keys.album(owner, id));
      if (!album) return;
      const chosenGone = gone.includes(album.cover);
      const autoGone = gone.includes(album.autoCover);
      if (!chosenGone && !autoGone) return;
      const first = autoGone ? (await db.query({
        IndexName: "g1", KeyConditionExpression: "g1pk = :pk",
        ExpressionAttributeValues: { ":pk": `${albumPk(owner, id)}#M` }, ScanIndexForward: false, Limit: 1
      })).Items[0]?.ref : null;
      const removes = [...(chosenGone ? ["cover"] : []), ...(autoGone && !first ? ["autoCover"] : [])];
      await db.update(keys.album(owner, id), {
        UpdateExpression: [
          first ? "SET autoCover = :ref" : "", removes.length ? `REMOVE ${removes.join(", ")}` : ""
        ].filter(Boolean).join(" "),
        ConditionExpression: "attribute_exists(pk)",
        ...(first ? { ExpressionAttributeValues: { ":ref": first } } : {})
      });
    },

    // Hides the album at once, then clears its memberships in small steps.
    // The sweeper finishes very large albums. Photos are never touched.
    async remove(owner, id, { maxChunks = 200 } = {}) {
      const album = await db.get(keys.album(owner, id));
      if (!album) return { deleted: true, done: true };
      if (!album.deleting) {
        await db.transact([
          { Update: {
            Key: keys.album(owner, id), UpdateExpression: "SET deleting = :yes, g1pk = :p, g1sk = :t",
            ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)",
            ExpressionAttributeValues: { ":yes": true, ":p": PENDING, ":t": iso() }
          } },
          { Update: { Key: keys.meta(owner), UpdateExpression: "ADD albums :n", ExpressionAttributeValues: { ":n": -1 } } }
        ]).catch(error => { if (!(error instanceof ConditionFailed)) throw error; });
      }
      for (let i = 0; i < maxChunks; i++) {
        const { Items } = await db.query({
          KeyConditionExpression: "pk = :pk AND begins_with(sk, :m)",
          ExpressionAttributeValues: { ":pk": albumPk(owner, id), ":m": "M#" }, Limit: 50
        });
        if (!Items.length) {
          await db.remove(keys.album(owner, id));
          return { deleted: true, done: true };
        }
        await db.transact(Items.map(m => ({ Delete: { Key: { pk: m.pk, sk: m.sk } } })));
      }
      return { deleted: true, done: false };
    },

    // Re-check older (Supabase) photos as their owner: forget references to
    // ones that are gone, and keep album order right after a date change.
    async refreshLegacy(owner, ids, token, photos) {
      const rows = new Map((await legacy.verify(owner, token, ids)).map(row => [row.id, row]));
      let removed = 0;
      for (const id of ids) {
        const ref = `legacy:${id}`;
        if (rows.has(id)) await photos.retime(owner, ref, rows.get(id).taken);
        else for (const m of await photos.reverse(owner, ref)) removed += (await albums.removeMembers(owner, m.albumId, [ref])).removed;
      }
      return { removed };
    }
  };
  return albums;
}
