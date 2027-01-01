// API tests: node --test aws/tests/
import test from "node:test";
import assert from "node:assert/strict";
import { presign } from "../api/lib/sigv4.mjs";
import { inspectImage } from "../api/lib/images.mjs";
import { fakeBackend } from "./fakes.mjs";
import { ANA, audit, BEN, client, engine, entry, file, jpeg, sha } from "./helpers.mjs";

const status = async promise => { try { await promise; return 200; } catch (e) { return e.status; } };
const code = async promise => { try { await promise; return "ok"; } catch (e) { return e.code; } };
const hexId = n => String(n).padStart(64, "0");

async function seeded(n = 3, options) {
  const b = fakeBackend(options);
  const ana = client(b, b.supabase.token(ANA));
  const ben = client(b, b.supabase.token(BEN));
  const album = await ana.album("Beach");
  const job = await ana.job();
  const e = engine(b, ana, job.id);
  await e.add(Array.from({ length: n }, (_, i) => entry(file(`p${i}.jpg`, `p${i}`), "Beach", album.id)));
  await e.run();
  assert.deepEqual(audit(b, ANA), []);
  const photos = (await ana.call("x", "GET", "/photos")).photos;
  return { b, ana, ben, album, job, photos };
}

test("upload links match AWS's published signature example", () => {
  const url = presign({
    method: "GET", host: "examplebucket.s3.amazonaws.com", key: "test.txt", region: "us-east-1", expires: 86400, now: new Date("2013-05-24T00:00:00Z"),
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" }
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test("image recognition goes by the bytes, not the name", () => {
  assert.deepEqual(inspectImage(jpeg("x")), { kind: "jpeg", width: 4000, height: 3000 });
  assert.equal(inspectImage(Buffer.from("<html>not a photo</html>........")), null);
  assert.equal(inspectImage(Buffer.alloc(0)), null);
  assert.equal(inspectImage(jpeg("x", { width: 0 })), null);
});

test("sign-in tokens: every bad kind is refused", async () => {
  const b = fakeBackend();
  const t = b.supabase.token;
  const me = async token => (await b.call(token, "GET", "/me")).status;
  assert.equal(await me(t(ANA)), 200);
  assert.equal(await me(null), 401);
  assert.equal(await me("a.b.c"), 401);
  assert.equal(await me("sb_publishable_test"), 401);
  assert.equal(await me(t(ANA, { role: "anon" })), 401);
  assert.equal(await me(t(ANA, { role: "service_role" })), 401);
  assert.equal(await me(t(ANA, { aud: "anon" })), 401);
  assert.equal(await me(t(ANA, { iss: "https://other.supabase.co/auth/v1" })), 401);
  assert.equal(await me(t(ANA, { exp: 1000 })), 401);
  assert.equal(await me(t(ANA, { exp: undefined })), 401);
  assert.equal(await me(t(ANA, { is_anonymous: true })), 401);
  assert.equal(await me(t("not-a-uuid")), 401);
  assert.equal(await me(t(ANA, {}, { header: { alg: "none" } })), 401);
  // Signed by someone else's key that claims our key id.
  const stranger = fakeBackend().supabase;
  assert.equal(await me(stranger.token(ANA, {}, { header: { kid: b.supabase.state.keys[0].kid } })), 401);
  // A changed body under a real signature.
  const [h, , s] = t(ANA).split(".");
  const [, p] = t(BEN).split(".");
  assert.equal(await me(`${h}.${p}.${s}`), 401);
});

test("signing key rotation is picked up; legacy HS256 is checked by Supabase", async () => {
  let time = Date.now();
  const b = fakeBackend({ now: () => time });
  assert.equal((await b.call(b.supabase.token(ANA), "GET", "/me")).status, 200);
  b.supabase.rotate();
  time += 31000;
  assert.equal((await b.call(b.supabase.token(ANA), "GET", "/me")).status, 200);
  const hs = b.supabase.token(ANA, {}, { header: { alg: "HS256" } });
  assert.equal((await b.call(hs, "GET", "/me")).status, 200);
  b.supabase.state.rejectUser = true;
  assert.equal((await b.call(hs, "GET", "/me")).status, 401);
});

test("the demo account can't read or write anything", async () => {
  const b = fakeBackend();
  const demo = b.supabase.token(ANA, { app_metadata: { demo: true } });
  for (const [m, p] of [["GET", "/me"], ["GET", "/photos"], ["POST", "/albums"], ["POST", "/imports"]]) {
    assert.equal((await b.call(demo, m, p, m === "POST" ? { name: "x", token: "12345678" } : undefined)).status, 403);
  }
  assert.equal(b.ddb.rows.size, 0);
});

test("a second person can't see, use or change anything", async () => {
  const { b, ana, ben, album, job, photos } = await seeded(2);
  const id = photos[0].id;
  const ref = `aws:${id}`;
  assert.deepEqual((await ben.call("x", "GET", "/photos")).photos, []);
  assert.deepEqual((await ben.call("x", "GET", "/albums")).albums, []);
  assert.equal((await ben.call("x", "POST", "/photos/links", { ids: [id], variant: "original" })).links[0].status, "missing");
  assert.equal(await status(ben.call("x", "PATCH", `/photos/${id}`, { title: "mine" })), 404);
  await ben.call("x", "DELETE", `/photos/${id}`);
  for (const [m, p, body] of [["GET", `/albums/${album.id}`], ["GET", `/albums/${album.id}/photos`], ["PATCH", `/albums/${album.id}`, { name: "x" }],
    ["POST", `/albums/${album.id}/photos`, { refs: [ref] }], ["GET", `/imports/${job.id}`], ["GET", `/imports/${job.id}/items`],
    ["POST", `/imports/${job.id}/status`, { status: "cancelled" }], ["POST", `/imports/${job.id}/uploads`, { items: [{}] }]]) {
    assert.equal(await status(ben.call("x", m, p, body)), 404, `${m} ${p}`);
  }
  const his = await ben.album("His");
  assert.deepEqual((await ben.call("x", "POST", `/albums/${his.id}/photos`, { refs: [ref] })).missing, [ref]);
  assert.equal(await status(ben.call("x", "PATCH", `/albums/${his.id}`, { cover: ref })), 404);
  const hisJob = await ben.job();
  assert.equal(await status(ben.addItems(hisJob.id, [{ itemId: hexId(1), name: "a.jpg", size: 5, albumId: album.id }])), 404);
  assert.equal(await status(ben.complete(id, job.id, hexId(1))), 404);
  // A page link taken from Ana's list doesn't open it for Ben.
  const { next } = await ana.call("x", "GET", "/photos?limit=1");
  assert.equal(await code(ben.call("x", "GET", `/photos?limit=1&cursor=${next}`)), "invalid_cursor");
  // The same photo uploaded by both stays two separate copies.
  const e = engine(b, ben, hisJob.id);
  await e.add([entry(file("p0.jpg", "p0"), "", his.id)]);
  await e.run();
  assert.equal(e.totals.saved, 1);
  assert.deepEqual([...audit(b, ANA), ...audit(b, BEN)], []);
  assert.equal(b.s3.objects.size, 3);
});

test("nothing in storage is public, and links only do what they were made for", async () => {
  const { b, ana, photos } = await seeded(1);
  const [key] = b.s3.objects.keys();
  assert.match(key, new RegExp(`^users/${ANA}/albums/[0-9a-f-]{36}/photos/[0-9a-f-]{36}/original\\.jpg$`));
  assert.equal(b.s3.request("GET", `https://${b.s3.host}/${key}`).status, 403);
  const { links } = await ana.call("x", "POST", "/photos/links", { ids: [photos[0].id], variant: "original", download: true });
  assert.equal(b.s3.request("GET", links[0].url).status, 200);
  assert.equal(b.s3.request("GET", links[0].url.replace("original.jpg", "other.jpg")).status, 403);
  assert.equal(b.s3.request("PUT", links[0].url, {}, Buffer.from("x")).status, 403);

  const job = await ana.job("second-job");
  const body = jpeg("new");
  const item = { itemId: hexId(7), name: "n.jpg", size: body.length, path: "" };
  await ana.addItems(job.id, [item]);
  const slot = await ana.reserve(job.id, { ...item, ext: "jpg", sha256: sha(body) });
  const put = (data, headers = slot.upload.headers) => b.s3.request("PUT", slot.upload.url, headers, data).status;
  assert.equal(put(Buffer.concat([body, Buffer.from("extra")])), 403, "different size");
  assert.equal(put(jpeg("nex")), 400, "different content, same size");
  const { "if-none-match": _, ...without } = slot.upload.headers;
  assert.equal(put(body, without), 403, "overwrite protection can't be dropped");
  assert.equal(put(body), 200);
  assert.equal(put(body), 412, "never replaces an original");
  assert.equal(b.s3.stats.overwrites, 0);
});

test("completion checks what really arrived", async () => {
  const b = fakeBackend();
  const ana = client(b, b.supabase.token(ANA));
  const job = await ana.job();
  const send = async (n, body, tamper) => {
    const item = { itemId: hexId(n), name: `${n}.jpg`, size: body.length, path: "" };
    await ana.addItems(job.id, [item]);
    const slot = await ana.reserve(job.id, { ...item, ext: "jpg", sha256: sha(body) });
    if (tamper !== "missing") b.s3.request("PUT", slot.upload.url, slot.upload.headers, body);
    return code(ana.complete(slot.photoId, job.id, item.itemId));
  };
  assert.equal(await send(1, jpeg("ok")), "ok");
  assert.equal(await send(2, jpeg("missing"), "missing"), "not_uploaded");
  assert.equal(await send(3, Buffer.from("this is text, pretending to be a photo")), "not_an_image");
  assert.equal(await send(4, Buffer.from("\x89PNG\r\n\x1a\n0000IHDR00000000....", "latin1")), "not_an_image", "a PNG named .jpg");
  assert.equal(b.s3.objects.size, 1, "bad files aren't kept");
  assert.equal((await ana.getJob(job.id)).failed, 2);
  assert.equal(await code(ana.reserve(job.id, { itemId: hexId(1), sha256: "x", size: 1, ext: "jpg" })), "invalid_checksum");
  assert.equal(await code(ana.reserve(job.id, { itemId: hexId(1), sha256: sha("x"), size: 1, ext: "../../etc" })), "unsupported_type");
  assert.equal(await code(ana.reserve(job.id, { itemId: hexId(1), sha256: sha("x"), size: 1e12, ext: "jpg" })), "too_large");
});

test("edits, favorites and dates follow the same rules as before", async () => {
  const { b, ana, photos, album } = await seeded(3);
  const edit = (i, body) => ana.call("x", "PATCH", `/photos/${photos[i].id}`, body);
  const out = await edit(0, { title: "  Día de playa ☀️ ", is_favorite: true, meta: { taken_local: "2019-07-04T15:30:12", date_precision: "exact", date_source: "exif", taken_offset_minutes: -240, latitude: 40.1, longitude: -74.2, place_name: "Cape May", place_source: "gps" } });
  assert.equal(out.photo.title, "Día de playa ☀️");
  assert.equal(out.photo.meta.latitude, 40.1);
  await edit(0, { is_favorite: true }); // twice is still one favorite
  await edit(1, { meta: { taken_local: "1985-01-01T00:00:00", date_precision: "year", date_source: "manual" } });
  assert.equal((await ana.call("x", "GET", "/me")).favoriteCount, 1);
  for (const body of [{ meta: { taken_local: "2019-02-31", date_precision: "day", date_source: "manual" } }, { meta: { latitude: 5 } }, { title: "x".repeat(121) },
    { is_favorite: "yes" }, { meta: { owner: BEN } }, { meta: { taken_local: "2020-01-01T00:00:00" } }]) {
    assert.equal(await status(edit(2, body)), 400, JSON.stringify(body));
  }
  const names = async order => (await ana.call("x", "GET", `/photos?order=${order}`)).photos.map(p => p.id);
  const [a, c, d] = photos.map(p => p.id);
  assert.deepEqual(await names("taken-newest"), [a, c, d]);
  assert.deepEqual(await names("taken-oldest"), [c, a, d], "undated stays last");
  const inAlbum = async order => (await ana.call("x", "GET", `/albums/${album.id}/photos?order=${order}`)).items.map(i => i.photo.id);
  assert.deepEqual(await inAlbum("taken-oldest"), [c, a, d], "album order follows an edited date");
  assert.deepEqual((await ana.call("x", "GET", "/photos?favorites=1&order=taken-newest")).photos.map(p => p.id), [a]);
  assert.deepEqual(audit(b, ANA), []);
});

test("albums: several per photo, removal and deletion keep the photo and its file", async () => {
  const { b, ana, album, photos } = await seeded(5);
  const refs = photos.map(p => `aws:${p.id}`);
  const keysBefore = [...b.s3.objects.keys()];
  const second = await ana.album("Família 👨‍👩‍👧");
  assert.equal((await ana.album("Família 👨‍👩‍👧")).id, second.id, "a repeated request doesn't make a second album");
  const add = list => ana.call("x", "POST", `/albums/${second.id}/photos`, { refs: list });
  assert.deepEqual(await add(refs), { added: 5, already: 0, missing: [] });
  assert.deepEqual(await add(refs), { added: 0, already: 5, missing: [] });
  await ana.call("x", "PATCH", `/albums/${second.id}`, { name: "Renamed", cover: refs[2] });
  let info = (await ana.call("x", "GET", `/albums/${second.id}`)).album;
  assert.deepEqual([info.name, info.cover, info.count], ["Renamed", refs[2], 5]);
  await ana.call("x", "POST", `/albums/${second.id}/photos/remove`, { refs: [refs[2], refs[0]] });
  info = (await ana.call("x", "GET", `/albums/${second.id}`)).album;
  assert.equal(info.count, 3);
  assert.ok(info.cover && info.cover !== refs[2] && info.cover !== refs[0], "cover moves to a photo still in the album");
  assert.equal(await status(ana.call("x", "PATCH", `/albums/${second.id}`, { cover: refs[2] })), 404);
  assert.deepEqual(await ana.call("x", "DELETE", `/albums/${album.id}`), { deleted: true, done: true });
  assert.equal((await ana.call("x", "GET", "/photos")).photos.length, 5);
  assert.deepEqual([...b.s3.objects.keys()], keysBefore, "no file moved, renamed or deleted");
  // Deleting a photo takes it out of every album.
  await ana.call("x", "DELETE", `/photos/${photos[1].id}`);
  assert.equal((await ana.call("x", "GET", `/albums/${second.id}`)).album.count, 2);
  assert.equal(b.s3.objects.size, 4);
  assert.deepEqual(audit(b, ANA), []);
});

test("older Supabase photos: only the owner's, and stale ones are tidied", async () => {
  const { b, ana, album } = await seeded(1);
  const [mine, hers, gone] = ["a", "b", "c"].map(c => `${c.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`);
  b.supabase.state.photos = [{ id: mine, user_id: ANA, taken: "2001-01-01T00:00:00" }, { id: hers, user_id: BEN }];
  const refs = [mine, hers, gone].map(id => `legacy:${id}`);
  const out = await ana.call("x", "POST", `/albums/${album.id}/photos`, { refs });
  assert.deepEqual(out, { added: 1, already: 0, missing: [refs[1], refs[2]] });
  const list = async () => (await ana.call("x", "GET", `/albums/${album.id}/photos`)).items.map(i => i.ref);
  assert.ok((await list()).includes(refs[0]));
  b.supabase.state.down = true;
  assert.equal(await status(ana.call("x", "POST", "/legacy/refresh", { ids: [mine] })), 503);
  assert.ok((await list()).includes(refs[0]), "an outage never looks like a deleted photo");
  b.supabase.state.down = false;
  b.supabase.state.photos = [];
  assert.equal((await ana.call("x", "POST", "/legacy/refresh", { ids: [mine] })).removed, 1);
  assert.ok(!(await list()).includes(refs[0]));
  assert.deepEqual(audit(b, ANA), []);
});

test("the switch pauses new photos and leaves everything else working", async () => {
  const { b, ana, photos, job, album } = await seeded(2);
  await ana.addItems(job.id, [{ itemId: hexId(1), name: "a.jpg", size: 10 }]);
  b.limits.importsEnabled = false;
  assert.equal(await code(ana.reserve(job.id, { itemId: hexId(1), size: 10, ext: "jpg", sha256: sha("x") })), "imports_paused");
  assert.equal((await ana.call("x", "GET", "/me")).importsEnabled, false);
  assert.equal((await ana.call("x", "GET", "/photos")).photos.length, 2);
  assert.equal((await ana.call("x", "GET", `/albums/${album.id}/photos`)).items.length, 2);
  const { links } = await ana.call("x", "POST", "/photos/links", { ids: [photos[0].id], variant: "original" });
  assert.equal(b.s3.request("GET", links[0].url).status, 200);
  await ana.call("x", "PATCH", `/photos/${photos[0].id}`, { title: "Still editable" });
});

test("limits: daily uploads, library size, request rate", async () => {
  const run = async limits => {
    const b = fakeBackend({ limits });
    const ana = client(b, b.supabase.token(ANA));
    const job = await ana.job();
    const e = engine(b, ana, job.id, { concurrency: 1 });
    await e.add([0, 1, 2, 3].map(i => entry(file(`${i}.jpg`, i), "")));
    await e.run();
    assert.deepEqual(audit(b, ANA), []);
    return [e.status, e.stopReason, e.totals.saved, e.totals.failed];
  };
  assert.deepEqual(await run({ maxDailyUploads: 2 }), ["stopped", "daily_limit", 2, 0]);
  assert.deepEqual(await run({ maxUserBytes: 70 }), ["stopped", "library_full", 2, 0]);
  const b = fakeBackend({ limits: { maxReservesPerMinute: 2 } });
  const ana = client(b, b.supabase.token(ANA));
  const job = await ana.job();
  await ana.addItems(job.id, [1, 2, 3].map(n => ({ itemId: hexId(n), name: "a.jpg", size: 30 })));
  const go = n => code(ana.reserve(job.id, { itemId: hexId(n), size: 30, ext: "jpg", sha256: sha(String(n)) }));
  assert.deepEqual([await go(1), await go(2), await go(3)], ["ok", "ok", "slow_down"]);
});

test("the sweeper keeps photos that arrived and frees slots that didn't", async () => {
  let time = Date.parse("2027-01-01T12:00:00Z");
  const b = fakeBackend({ now: () => time });
  const ana = client(b, () => b.supabase.token(ANA));
  const album = await ana.album("Beach");
  const job = await ana.job();
  const reserve = async (n, body, upload) => {
    const item = { itemId: hexId(n), name: `${n}.jpg`, size: body.length, albumId: album.id };
    await ana.addItems(job.id, [item]);
    const slot = await ana.reserve(job.id, { ...item, ext: "jpg", sha256: sha(body) });
    if (upload) b.s3.request("PUT", slot.upload.url, slot.upload.headers, body);
    return slot;
  };
  await reserve(1, jpeg("arrived"), true);
  await reserve(2, jpeg("never"), false);
  await reserve(3, Buffer.from("not a photo at all, sorry"), true);
  await b.app.sweep();
  assert.equal((await ana.getJob(job.id)).saved, 0, "too early to touch anything");
  time += 25 * 3600000;
  await b.app.sweep();
  const after = await ana.getJob(job.id);
  assert.deepEqual([after.saved, after.failed, after.remaining], [1, 1, 1]);
  assert.equal(b.s3.objects.size, 1);
  assert.equal((await ana.call("x", "GET", `/albums/${album.id}`)).album.count, 1);
  assert.deepEqual(audit(b, ANA), []);
  assert.equal((await reserve(2, jpeg("never"), true)).status, "upload", "the free slot can be used again");
});

test("an interrupted photo deletion is finished later", async () => {
  const { b, ana, photos } = await seeded(2);
  const broken = b.s3.remove;
  b.s3.remove = async () => { throw new Error("S3 is down"); };
  await ana.call("x", "DELETE", `/photos/${photos[0].id}`);
  assert.equal((await ana.call("x", "GET", "/photos")).photos.length, 1);
  assert.equal(b.s3.objects.size, 2);
  b.s3.remove = broken;
  await new Promise(r => setTimeout(r, 5));
  await b.app.sweep();
  assert.equal(b.s3.objects.size, 1);
  assert.deepEqual(audit(b, ANA), []);
});

test("logs hold no names, links, tokens or people", async () => {
  const { b } = await seeded(2);
  const text = JSON.stringify(b.logs);
  for (const secret of [ANA, "Beach", "p0.jpg", "X-Amz", "Bearer", "original"]) assert.ok(!text.includes(secret), secret);
});
