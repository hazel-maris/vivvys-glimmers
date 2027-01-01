// ============================================================
// IMPORTS — jobs, upload reservations and completion
//
// A photo moves through: reserved -> uploaded straight to S3 by the
// browser -> checked here (size, SHA-256, real image) -> saved.
// Every step can be repeated safely: ids are fixed by the request, and
// each change is a conditional transaction.
// ============================================================

import { randomUUID } from "node:crypto";
import { bad, cleanText, HttpError, notFound, requireUuid, SHA256_HEX } from "./http.mjs";
import { clampLimit, ConditionFailed, idFromToken, jobPk, keys, PENDING } from "./db.mjs";
import { inspectImage, TYPES } from "./images.mjs";
import { indexPhoto, live, mergeMeta } from "./photos.mjs";
import { albumAdd, memberItem } from "./albums.mjs";

const FINAL = new Set(["saved", "present"]);
const COUNTED = ["saved", "present", "unsupported", "failed", "cancelled"];
const REPORTABLE = new Set(["queued", "unsupported", "failed", "cancelled"]);
const DAY = 86400000;
const HEAD_BYTES = 256 * 1024;

const publicItem = item => ({
  itemId: item.itemId, path: item.path, name: item.name, size: item.size, state: item.state,
  reason: item.reason ?? null, albumId: item.albumId ?? null, sha256: item.sha256 ?? null
});
const publicJob = job => {
  const counts = Object.fromEntries(COUNTED.map(name => [name, job[name] || 0]));
  // Cancelling leaves unsent photos unsent: count them as cancelled.
  const left = Math.max(0, (job.total || 0) - COUNTED.reduce((sum, name) => sum + counts[name], 0));
  if (job.status === "cancelled") counts.cancelled += left;
  return {
    id: job.id, status: job.status, created_at: job.createdAt, updated_at: job.updatedAt,
    total: job.total || 0, bytesTotal: job.bytesTotal || 0, bytesSaved: job.bytesSaved || 0,
    ...counts, remaining: job.status === "cancelled" ? 0 : left
  };
};

export function createImports({ db, s3, queue, limits, now }) {
  const iso = (offset = 0) => new Date(now() + offset).toISOString();

  async function activeJob(owner, jobId) {
    const job = await db.get(keys.job(owner, jobId));
    if (!job) throw notFound("import");
    return job;
  }

  // Change one item's state and the job's totals together.
  function moveItem(owner, jobId, item, state, { reason = null, sha256, photoId } = {}) {
    const adds = [];
    const values = { ":t": iso() };
    const add = (name, n) => { adds.push(`${name} :${name}`); values[`:${name}`] = n; };
    if (item.state !== state) {
      if (COUNTED.includes(item.state)) add(item.state, -1);
      if (COUNTED.includes(state)) add(state, 1);
    }
    if (FINAL.has(state) && !FINAL.has(item.state)) add("bytesSaved", item.size);
    return [
      { Update: {
        Key: keys.item(owner, jobId, item.itemId),
        UpdateExpression: "SET #state = :state, reason = :reason, sha256 = :sha, photoId = :photo",
        ConditionExpression: "#state = :old",
        ExpressionAttributeNames: { "#state": "state" },
        ExpressionAttributeValues: {
          ":state": state, ":old": item.state, ":reason": reason,
          ":sha": sha256 ?? item.sha256 ?? null, ":photo": photoId ?? item.photoId ?? null
        }
      } },
      ...(adds.length ? [{ Update: {
        Key: keys.job(owner, jobId), UpdateExpression: `SET updatedAt = :t ADD ${adds.join(", ")}`,
        ConditionExpression: "attribute_exists(pk)", ExpressionAttributeValues: values
      } }] : [])
    ];
  }

  async function spend(owner, window, ttlMs, count, bytes, max) {
    try {
      await db.update(keys.rate(owner, window), {
        UpdateExpression: "ADD n :n, bytes :b SET #ttl = :ttl",
        ConditionExpression: "attribute_not_exists(n) OR (n <= :maxN AND bytes <= :maxB)",
        ExpressionAttributeNames: { "#ttl": "ttl" },
        ExpressionAttributeValues: {
          ":n": count, ":b": bytes, ":ttl": Math.floor((now() + ttlMs) / 1000),
          ":maxN": max.count - count, ":maxB": (max.bytes ?? Number.MAX_SAFE_INTEGER) - bytes
        }
      });
      return true;
    } catch (error) {
      if (error.name === "ConditionalCheckFailedException") return false;
      throw error;
    }
  }

  // Put an already-stored photo in an album (if one was asked for).
  async function joinAlbum(owner, albumId, photo) {
    if (!albumId) return true;
    const ref = `aws:${photo.id}`;
    const at = iso();
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await db.get(keys.member(owner, albumId, ref))) return true;
      try {
        await db.transact([
          albumAdd(owner, albumId, 1, ref, at),
          { Put: { Item: memberItem(owner, albumId, ref, at, photo.meta.taken_local), ConditionExpression: "attribute_not_exists(pk)" } },
          { ConditionCheck: { Key: keys.photo(owner, photo.id), ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)" } }
        ]);
        return true;
      } catch (error) {
        if (!(error instanceof ConditionFailed)) throw error;
        if (error.failed.includes(0)) return false; // the album was deleted
        if (error.failed.includes(2)) throw new HttpError(409, "retry", "Please try again.");
      }
    }
    throw new HttpError(409, "retry", "Please try again.");
  }

  async function settle(owner, jobId, item, state, extra) {
    if (FINAL.has(item.state) || item.state === state) return;
    await db.transact(moveItem(owner, jobId, item, state, extra)).catch(error => {
      if (!(error instanceof ConditionFailed)) throw error; // someone else settled it
    });
  }

  function parseUpload(raw) {
    const size = raw?.size;
    if (!Number.isInteger(size) || size < 1) throw bad("empty_file", "This file is empty.");
    if (size > limits.maxPhotoBytes) throw bad("too_large", `This photo is larger than ${Math.round(limits.maxPhotoBytes / 1048576)} MB.`);
    const ext = String(raw.ext || "").toLowerCase().replace("jpeg", "jpg");
    if (!Object.hasOwn(TYPES, ext)) throw bad("unsupported_type", "Only JPG, PNG, WEBP and HEIC photos can be saved.");
    if (!SHA256_HEX.test(raw.sha256 || "")) throw bad("invalid_checksum", "Missing checksum.");
    return { size, ext, sha256: raw.sha256, meta: mergeMeta(null, raw.meta || {}) };
  }

  async function reserveOne(owner, job, raw) {
    const itemId = typeof raw?.itemId === "string" && SHA256_HEX.test(raw.itemId) ? raw.itemId : null;
    if (!itemId) throw bad("invalid_id", "Invalid item.");
    const wanted = parseUpload(raw);

    for (let attempt = 0; attempt < 6; attempt++) {
      const [item, hash, totals] = await Promise.all([
        db.get(keys.item(owner, job.id, itemId)),
        db.get(keys.hash(owner, wanted.sha256)),
        db.get(keys.meta(owner))
      ]);
      if (!item) throw bad("unknown_item", "This photo isn't part of this upload.");
      // The same item again (a retry, or after reopening): already done.
      if (FINAL.has(item.state)) {
        if (item.sha256 === wanted.sha256) return { itemId, status: "saved", repeat: true, outcome: item.state };
        throw bad("file_changed", "This file changed after it was uploaded. Start a new upload to add the new version.");
      }
      if (item.size !== wanted.size) throw bad("file_changed", "This file changed since it was chosen. Please choose it again.");

      if (hash?.state === "complete") {
        const photo = live(await db.get(keys.photo(owner, hash.photoId)));
        if (!photo) throw new HttpError(409, "retry", "Please try again.");
        const joined = await joinAlbum(owner, item.albumId, photo);
        await settle(owner, job.id, item, "present", { sha256: wanted.sha256, photoId: photo.id, reason: joined ? null : "album_gone" });
        return { itemId, status: "present" };
      }

      // Another item with identical bytes is on its way: share its slot, so
      // there can only ever be one stored copy.
      let upload = hash && await db.get(keys.upload(owner, hash.photoId));
      if (hash && !upload) continue;
      const claim = moveItem(owner, job.id, item, "uploading", { sha256: wanted.sha256, photoId: upload?.id });
      try {
        if (upload) {
          await db.transact([
            { Update: {
              Key: keys.upload(owner, upload.id), UpdateExpression: "SET g1sk = :t",
              ConditionExpression: "attribute_exists(pk)", ExpressionAttributeValues: { ":t": iso(DAY) }
            } }, ...claim
          ]);
        } else {
          if ((totals?.bytes || 0) + wanted.size > limits.maxUserBytes) throw new HttpError(403, "library_full", "The photo library is full.");
          if (!await spend(owner, `D${iso().slice(0, 10)}`, 3 * DAY, 1, wanted.size,
            { count: limits.maxDailyUploads, bytes: limits.maxDailyBytes })) {
            throw new HttpError(429, "daily_limit", "That's the most that can be uploaded in one day. Please carry on tomorrow.");
          }
          const id = randomUUID();
          const origin = item.albumId || "unfiled";
          upload = {
            ...keys.upload(owner, id), type: "upload", owner, id, ...wanted,
            key: `users/${owner}/albums/${origin}/photos/${id}/original.${wanted.ext}`,
            contentType: TYPES[wanted.ext].mime, name: item.name, lastModified: item.lastModified,
            originAlbumId: origin, jobId: job.id, itemId, createdAt: iso(), g1pk: PENDING, g1sk: iso(DAY)
          };
          const claimed = moveItem(owner, job.id, item, "uploading", { sha256: wanted.sha256, photoId: id });
          await db.transact([
            { Put: { Item: { ...keys.hash(owner, wanted.sha256), type: "hash", state: "pending", photoId: id }, ConditionExpression: "attribute_not_exists(pk)" } },
            { Put: { Item: upload, ConditionExpression: "attribute_not_exists(pk)" } },
            ...claimed
          ]);
        }
      } catch (error) {
        if (error instanceof ConditionFailed) continue; // lost a race: look again
        throw error;
      }
      return { itemId, status: "upload", photoId: upload.id, upload: signPut(upload) };
    }
    throw new HttpError(409, "retry", "Please try again.");
  }

  // One link, for one file: the key, exact size, type and checksum are all
  // part of the signature, and S3 refuses to replace an existing original.
  function signPut(upload) {
    const headers = {
      "content-type": upload.contentType,
      "if-none-match": "*",
      "x-amz-checksum-sha256": Buffer.from(upload.sha256, "hex").toString("base64")
    };
    return {
      url: s3.presignPut(upload.key, limits.uploadSeconds, { ...headers, "content-length": upload.size }),
      headers, expiresIn: limits.uploadSeconds
    };
  }

  // Look at what actually arrived in S3. Returns { missing } | { invalid } | { image }.
  async function inspectUpload(upload) {
    const head = await s3.head(upload.key);
    if (!head) return { missing: true };
    const checksum = Buffer.from(upload.sha256, "hex").toString("base64");
    if (head.size !== upload.size || head.sha256 !== checksum) return { invalid: "checksum_mismatch" };
    let image = inspectImage(await s3.read(upload.key, HEAD_BYTES));
    if (image && !image.width && upload.size > HEAD_BYTES) image = inspectImage(await s3.read(upload.key, 4 * 1048576));
    if (!image || image.kind !== TYPES[upload.ext].sniff) return { invalid: "not_an_image" };
    return { image };
  }

  async function discard(owner, upload, reason) {
    await s3.remove([upload.key]);
    await db.transact([
      { Delete: { Key: keys.upload(owner, upload.id) } },
      { Delete: {
        Key: keys.hash(owner, upload.sha256), ConditionExpression: "attribute_not_exists(pk) OR (photoId = :id AND #s = :pending)",
        ExpressionAttributeNames: { "#s": "state" }, ExpressionAttributeValues: { ":id": upload.id, ":pending": "pending" }
      } }
    ]).catch(error => { if (!(error instanceof ConditionFailed)) throw error; });
    const item = await db.get(keys.item(owner, upload.jobId, upload.itemId));
    if (item && reason) await settle(owner, upload.jobId, item, "failed", { reason });
  }

  // Turn a checked upload into a photo. Exactly one caller wins; anyone
  // else finds the finished photo.
  async function finalize(owner, upload, image) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const at = iso();
      const item = await db.get(keys.item(owner, upload.jobId, upload.itemId));
      const albumId = item?.albumId && live(await db.get(keys.album(owner, item.albumId))) ? item.albumId : null;
      const photo = {
        ...keys.photo(owner, upload.id), type: "photo", owner, id: upload.id, rev: 1,
        key: upload.key, ext: upload.ext, contentType: upload.contentType, size: upload.size, sha256: upload.sha256,
        name: upload.name, lastModified: upload.lastModified ?? null, originAlbumId: upload.originAlbumId,
        width: image.width, height: image.height, createdAt: upload.createdAt,
        title: null, description: null, favorite: false, meta: upload.meta, thumbStatus: "pending"
      };
      const ref = `aws:${upload.id}`;
      const ops = [
        { Put: { Item: indexPhoto(photo), ConditionExpression: "attribute_not_exists(pk)" } },
        { Delete: { Key: keys.upload(owner, upload.id), ConditionExpression: "attribute_exists(pk)" } },
        { Put: { Item: { ...keys.hash(owner, upload.sha256), type: "hash", state: "complete", photoId: upload.id } } },
        // A note that this photo still needs thumbnails; the sweeper follows up.
        { Put: { Item: { ...keys.thumb(owner, upload.id), type: "thumb", owner, id: upload.id, attempts: 1, g1pk: PENDING, g1sk: iso(20 * 60000) } } },
        { Update: {
          Key: keys.meta(owner), UpdateExpression: "ADD photos :one, bytes :b",
          ExpressionAttributeValues: { ":one": 1, ":b": upload.size }
        } },
        ...(albumId ? [
          albumAdd(owner, albumId, 1, ref, at),
          { Put: { Item: memberItem(owner, albumId, ref, at, photo.meta.taken_local), ConditionExpression: "attribute_not_exists(pk)" } }
        ] : []),
        ...(item && !FINAL.has(item.state)
          ? moveItem(owner, upload.jobId, item, "saved", { photoId: upload.id, sha256: upload.sha256, reason: item.albumId && !albumId ? "album_gone" : null })
          : [])
      ];
      try {
        await db.transact(ops);
      } catch (error) {
        if (!(error instanceof ConditionFailed)) throw error;
        if (error.failed.includes(0) || error.failed.includes(1)) return; // already finished by another request
        continue; // the album or item changed meanwhile
      }
      await queue.thumbnail({ owner, photoId: upload.id, key: upload.key }).catch(() => { /* the sweeper follows up */ });
      return;
    }
    throw new HttpError(409, "retry", "Please try again.");
  }

  return {
    async create(owner, body) {
      if (typeof body.token !== "string" || body.token.length < 8 || body.token.length > 200) throw bad("token_needed", "Missing request token.");
      const id = idFromToken(owner, "job", body.token);
      const item = { ...keys.job(owner, id), type: "job", owner, id, status: "active", total: 0, bytesTotal: 0, createdAt: iso(), updatedAt: iso() };
      try {
        await db.put(item, { ConditionExpression: "attribute_not_exists(pk)" });
      } catch (error) {
        if (error.name !== "ConditionalCheckFailedException") throw error;
        return { job: publicJob(await activeJob(owner, id)) };
      }
      return { job: publicJob(item) };
    },

    async list(owner, { cursor, limit }) {
      const { items, next } = await db.page({
        phases: [{ pk: `U#${owner}`, prefix: "JOB#", forward: true }], cursor, limit: clampLimit(limit, 50, 100), tag: "jobs"
      });
      return { jobs: items.map(publicJob), next };
    },

    get: async (owner, id) => ({ job: publicJob(await activeJob(owner, id)) }),

    async items(owner, id, { cursor, limit }) {
      await activeJob(owner, id);
      const { items, next } = await db.page({
        phases: [{ pk: jobPk(owner, id), prefix: "I#", forward: true }], cursor, limit: clampLimit(limit, 200, 500), tag: `items:${id}`
      });
      return { items: items.map(publicItem), next };
    },

    // Register photos with the import, or report ones that can't be sent.
    // Sending the same items again changes nothing, and never undoes a save.
    async addItems(owner, jobId, body) {
      const list = body.items;
      if (!Array.isArray(list) || !list.length || list.length > 25) throw bad("invalid_list", "Send 1 to 25 items.");
      const wanted = new Map(list.map(raw => {
        if (!SHA256_HEX.test(raw?.itemId || "")) throw bad("invalid_id", "Invalid item.");
        if (!Number.isInteger(raw.size) || raw.size < 0) throw bad("invalid_size", "Invalid size.");
        const state = raw.state ?? "queued";
        if (!REPORTABLE.has(state)) throw bad("invalid_state", "Invalid state.");
        return [raw.itemId, {
          itemId: raw.itemId, size: raw.size, state, explicit: raw.state !== undefined,
          name: cleanText(raw.name, 255, "File name") || "photo",
          path: cleanText(raw.path, 1000, "Folder") || "",
          lastModified: Number.isFinite(raw.lastModified) ? raw.lastModified : null,
          albumId: raw.albumId ? requireUuid(raw.albumId, "album") : null,
          reason: cleanText(raw.reason, 60, "Reason")
        }];
      }));
      const albumIds = [...new Set([...wanted.values()].map(i => i.albumId).filter(Boolean))];
      const albums = (await db.getMany(albumIds.map(id => keys.album(owner, id)))).filter(live);
      if (albums.length !== albumIds.length) throw notFound("album");

      for (let attempt = 0; attempt < 6; attempt++) {
        const job = await activeJob(owner, jobId);
        if (job.status === "cancelled") throw new HttpError(409, "cancelled", "This upload was cancelled.");
        const have = new Map((await db.getMany([...wanted.keys()].map(id => keys.item(owner, jobId, id)))).map(i => [i.itemId, i]));
        const ops = [];
        const delta = { total: 0, bytesTotal: 0 };
        const result = [];
        for (const item of wanted.values()) {
          const old = have.get(item.itemId);
          const { explicit, ...row } = item;
          if (!old) {
            ops.push({ Put: {
              Item: { ...keys.item(owner, jobId, item.itemId), type: "item", ...row, ttl: Math.floor((now() + 180 * DAY) / 1000) },
              ConditionExpression: "attribute_not_exists(pk)"
            } });
            delta.total++;
            delta.bytesTotal += item.size;
            if (COUNTED.includes(item.state)) delta[item.state] = (delta[item.state] || 0) + 1;
            result.push(publicItem(row));
          } else if (explicit && !FINAL.has(old.state) && (old.state !== item.state || old.reason !== item.reason)) {
            ops.push({ Update: {
              Key: keys.item(owner, jobId, item.itemId), UpdateExpression: "SET #state = :s, reason = :r",
              ConditionExpression: "#state = :old", ExpressionAttributeNames: { "#state": "state" },
              ExpressionAttributeValues: { ":s": item.state, ":old": old.state, ":r": item.reason }
            } });
            if (COUNTED.includes(old.state)) delta[old.state] = (delta[old.state] || 0) - 1;
            if (COUNTED.includes(item.state)) delta[item.state] = (delta[item.state] || 0) + 1;
            result.push(publicItem({ ...old, state: item.state, reason: item.reason }));
          } else result.push(publicItem(old));
        }
        if (!ops.length) return { items: result };
        if ((job.total || 0) + delta.total > limits.maxJobItems) throw bad("too_many", "That's too many photos for one upload. Please start another.");
        const names = Object.keys(delta).filter(name => delta[name]);
        ops.push({ Update: {
          Key: keys.job(owner, jobId),
          UpdateExpression: `SET updatedAt = :t${names.length ? ` ADD ${names.map(n => `${n} :${n}`).join(", ")}` : ""}`,
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeValues: { ":t": iso(), ...Object.fromEntries(names.map(n => [`:${n}`, delta[n]])) }
        } });
        try {
          await db.transact(ops);
          return { items: result };
        } catch (error) {
          if (!(error instanceof ConditionFailed)) throw error;
        }
      }
      throw new HttpError(409, "retry", "Please try again.");
    },

    async reserve(owner, jobId, body) {
      if (!limits.importsEnabled) throw new HttpError(503, "imports_paused", "Adding new photos is paused right now. Your saved photos are safe.");
      const list = body.items;
      if (!Array.isArray(list) || !list.length || list.length > 10) throw bad("invalid_list", "Send 1 to 10 items.");
      const job = await activeJob(owner, jobId);
      if (job.status === "cancelled") throw new HttpError(409, "cancelled", "This upload was cancelled.");
      if (!await spend(owner, `M${iso().slice(0, 16)}`, 3600000, list.length, 0, { count: limits.maxReservesPerMinute })) {
        throw new HttpError(429, "slow_down", "Going a little too fast. Trying again shortly.");
      }
      const items = [];
      for (const raw of list) {
        try {
          items.push(await reserveOne(owner, job, raw));
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          if (list.length === 1) throw error;
          items.push({ itemId: raw?.itemId, status: "error", code: error.code, message: error.message });
        }
      }
      return { items };
    },

    async complete(owner, photoId, body) {
      const jobId = requireUuid(body.jobId, "import");
      if (!SHA256_HEX.test(body.itemId || "")) throw bad("invalid_id", "Invalid item.");
      const item = await db.get(keys.item(owner, jobId, body.itemId));
      if (!item) throw notFound("import item");
      if (FINAL.has(item.state)) return { status: item.state };
      if (item.photoId !== photoId) throw bad("mismatch", "That upload belongs to another photo.");

      const upload = await db.get(keys.upload(owner, photoId));
      if (upload) {
        const seen = await inspectUpload(upload);
        if (seen.missing) throw new HttpError(409, "not_uploaded", "The photo hasn't arrived yet.");
        if (seen.invalid) {
          await discard(owner, upload, seen.invalid);
          await settle(owner, jobId, item, "failed", { reason: seen.invalid });
          throw new HttpError(422, seen.invalid, seen.invalid === "not_an_image"
            ? "This file isn't a photo we can read. It may be damaged." : "The photo was damaged on the way. Please try again.");
        }
        await finalize(owner, upload, seen.image);
      }
      const after = await db.get(keys.item(owner, jobId, body.itemId));
      if (FINAL.has(after.state)) return { status: after.state, reason: after.reason };
      // Its twin finished first: same bytes, so only this album's link is left to do.
      const photo = live(await db.get(keys.photo(owner, photoId)));
      if (!photo) throw new HttpError(409, "retry", "Please try again.");
      const joined = await joinAlbum(owner, after.albumId, photo);
      await settle(owner, jobId, after, "present", { photoId, reason: joined ? null : "album_gone" });
      return { status: "present" };
    },

    async setStatus(owner, jobId, status) {
      if (!["cancelled", "finished"].includes(status)) throw bad("invalid_state", "Invalid state.");
      await activeJob(owner, jobId);
      await db.update(keys.job(owner, jobId), {
        UpdateExpression: "SET #status = :s, updatedAt = :t", ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeNames: { "#status": "status" }, ExpressionAttributeValues: { ":s": status, ":t": iso() }
      });
      return { job: publicJob(await activeJob(owner, jobId)) };
    },

    // For the sweeper: an upload nobody finished. If the photo did arrive
    // safely, keep it. Only clear the slot when nothing usable is there.
    async reconcile(upload) {
      const seen = await inspectUpload(upload);
      if (seen.image) return finalize(upload.owner, upload, seen.image);
      return discard(upload.owner, upload, seen.invalid || null);
    }
  };
}
