// Runs every hour: finishes anything that stopped half-way.
//   upload  a reservation over a day old (kept if the photo arrived)
//   thumb   thumbnails that never got made (tried again, 5 times)
//   photo / album / clean   deletions that were interrupted

import { keys, PENDING } from "./db.mjs";

export function createSweeper({ db, photos, albums, imports, queue, now, log = () => {} }) {
  return async function sweep({ max = 500 } = {}) {
    const result = { done: 0, failed: 0 };
    const seen = new Set();
    let start;
    while (result.done + result.failed < max) {
      const out = await db.query({
        IndexName: "g1", KeyConditionExpression: "g1pk = :p AND g1sk < :now",
        ExpressionAttributeValues: { ":p": PENDING, ":now": new Date(now()).toISOString() }, Limit: 50,
        ...(start ? { ExclusiveStartKey: start } : {})
      });
      for (const row of out.Items) {
        const tag = `${row.pk}|${row.sk}`;
        if (seen.has(tag)) continue;
        seen.add(tag);
        try {
          if (row.type === "upload") await imports.reconcile(row);
          else if (row.type === "photo") await photos.remove(row.owner, row.id, albums);
          else if (row.type === "album") await albums.remove(row.owner, row.id);
          else if (row.type === "clean") await photos.clean(row.owner, row.sk.slice(6), row.key);
          else if (row.type === "thumb") await thumb(row);
          result.done++;
        } catch (error) {
          result.failed++;
          log({ sweep: row.type, error: error.name });
        }
      }
      start = out.LastEvaluatedKey;
      if (!start) break;
    }
    return result;
  };

  async function thumb(row) {
    const photo = await db.get(keys.photo(row.owner, row.id));
    if (!photo || photo.thumbStatus !== "pending") return db.remove(keys.thumb(row.owner, row.id));
    if (row.attempts >= 5) {
      await db.update(keys.photo(row.owner, row.id), {
        UpdateExpression: "SET thumbStatus = :f ADD rev :one", ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeValues: { ":f": "failed", ":one": 1 }
      });
      return db.remove(keys.thumb(row.owner, row.id));
    }
    await queue.thumbnail({ owner: row.owner, photoId: row.id, key: photo.key });
    return db.update(keys.thumb(row.owner, row.id), {
      UpdateExpression: "SET g1sk = :t ADD attempts :one",
      ExpressionAttributeValues: { ":t": new Date(now() + 3600000).toISOString(), ":one": 1 }
    });
  }
}
