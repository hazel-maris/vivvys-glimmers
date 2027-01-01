// Import tests: the real upload engine against the real API code.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeBackend } from "./fakes.mjs";
import { ANA, audit, client, engine, entry, file } from "./helpers.mjs";

function setup(options) {
  const b = fakeBackend(options);
  return { b, ana: client(b, b.supabase.token(ANA)) };
}

test("identical photos in two albums: one file, two memberships", async () => {
  const { b, ana } = setup({ jitter: true });
  const [one, two] = [await ana.album("One"), await ana.album("Two")];
  const job = await ana.job();
  const e = engine(b, ana, job.id);
  await e.add([
    entry(file("IMG_1.jpg", "same"), "One", one.id), entry(file("copy.jpg", "same"), "Two", two.id),
    entry(file("copy2.jpg", "same"), "Two", two.id),
    entry(file("IMG_1.jpg", "other"), "Two", two.id) // same name, different photo
  ]);
  await e.run();
  assert.deepEqual([e.totals.saved, e.totals.present, e.totals.failed], [2, 2, 0]);
  assert.equal(b.s3.objects.size, 2);
  assert.equal(b.s3.stats.puts, 2, "the twin wasn't sent again");
  const albums = (await ana.call("x", "GET", "/albums")).albums;
  assert.deepEqual(albums.map(a => a.count).sort(), [1, 2]);
  assert.deepEqual(audit(b, ANA), []);
});

test("two devices sending the same photo at once still make one copy", async () => {
  const { b, ana } = setup({ jitter: true });
  const album = await ana.album("A");
  const jobs = await Promise.all(["phone-job", "laptop-job"].map(k => ana.job(k)));
  const engines = jobs.map(j => engine(b, ana, j.id));
  for (const e of engines) await e.add(Array.from({ length: 12 }, (_, i) => entry(file(`${i}.jpg`, i), "A", album.id)));
  await Promise.all(engines.map(e => e.run()));
  for (const e of engines) assert.equal(e.totals.saved + e.totals.present, 12, JSON.stringify(e.totals));
  assert.equal(b.s3.objects.size, 12);
  assert.equal(b.s3.stats.overwrites, 0);
  assert.deepEqual(audit(b, ANA), []);
});

test("same name and size, different photo, in separate visits: both survive", async () => {
  const { b, ana } = setup();
  const job = await ana.job();
  for (const seed of ["aaaa", "bbbb"]) {
    const e = engine(b, ana, job.id);
    await e.add([entry(file("photo.jpg", seed, { lastModified: seed.charCodeAt(0) }), "")]);
    await e.run();
    assert.equal(e.totals.saved, 1, JSON.stringify(e.failures().map(f => f.reason)));
  }
  assert.equal(b.s3.objects.size, 2);
  const both = engine(b, ana, (await ana.job("another-job")).id);
  await both.add([entry(file("x.jpg", "cccc", { lastModified: 1 }), ""), entry(file("x.jpg", "dddd", { lastModified: 2 }), "")]);
  await both.run();
  assert.equal(both.totals.saved, 2);
  assert.deepEqual(audit(b, ANA), []);
});

test("bad files fail on their own, with a reason, and can be retried", async () => {
  const { b, ana } = setup();
  const job = await ana.job();
  const locked = Object.assign(file("locked.jpg", "l"), { unreadable: true });
  const e = engine(b, ana, job.id);
  await e.add([
    entry(file("ok.jpg", "ok"), ""), entry(locked, ""),
    entry(file("corrupt.jpg", "", { body: Buffer.from("garbage garbage garbage") }), ""),
    { ...entry(file("clip.mp4", "v", { type: "video/mp4" }), ""), problem: "video" }
  ]);
  await e.run();
  assert.deepEqual([e.totals.saved, e.totals.failed, e.totals.unsupported, e.remaining], [1, 2, 1, 0]);
  assert.deepEqual(e.failures().map(f => f.reason).sort(), ["not_an_image", "unreadable", "video"]);
  let j = await ana.getJob(job.id);
  assert.deepEqual([j.total, j.saved, j.failed, j.unsupported, j.remaining], [4, 1, 2, 1, 0]);
  locked.unreadable = false;
  await e.retryFailed();
  j = await ana.getJob(job.id);
  assert.deepEqual([j.saved, j.failed], [2, 1]);
  assert.deepEqual(audit(b, ANA), []);
});

test("pause, resume and cancel", async () => {
  const { b, ana } = setup({ jitter: true });
  const job = await ana.job();
  const e = engine(b, ana, job.id, { onChange: x => { if (x.totals.saved === 5 && !x.didPause) { x.didPause = true; x.pause(); } } });
  await e.add(Array.from({ length: 40 }, (_, i) => entry(file(`${i}.jpg`, i), "")));
  await e.run();
  assert.equal(e.status, "paused");
  assert.ok(e.totals.saved >= 5 && e.totals.saved <= 8, String(e.totals.saved));
  e.onChange = x => { if (x.totals.saved === 20 && !x.didCancel) { x.didCancel = true; x.cancel(); } };
  await e.run();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(e.status, "cancelled");
  assert.equal(e.remaining, 0);
  await ana.call("x", "POST", `/imports/${job.id}/status`, { status: "cancelled" });
  assert.equal((await ana.getJob(job.id)).status, "cancelled");
  const count = (await ana.call("x", "GET", "/me")).photoCount;
  assert.ok(count >= 20 && count < 40, "everything saved before the cancel is kept");
  assert.deepEqual(audit(b, ANA), []);
});

test("sign-out stops the import and lets go of the files", async () => {
  const { b, ana } = setup({ jitter: true });
  const job = await ana.job();
  const e = engine(b, ana, job.id, { onChange: x => { if (x.totals.saved === 3) x.dispose(); } });
  await e.add(Array.from({ length: 30 }, (_, i) => entry(file(`${i}.jpg`, i), "")));
  await e.run();
  const puts = b.s3.stats.puts;
  await new Promise(r => setTimeout(r, 20));
  assert.equal(b.s3.stats.puts, puts);
  assert.ok(puts < 10);
  assert.equal(e.items.size, 0);
});

test("a dropped connection slows down and waits; it doesn't fail photos", async () => {
  const { b, ana } = setup();
  let offline = 6;
  const api = client(b, b.supabase.token(ANA), name => (name === "reserve" && offline-- > 0 ? "before" : null));
  const job = await ana.job();
  let waits = 0;
  const e = engine(b, api, job.id, { online: async () => { waits++; } });
  await e.add(Array.from({ length: 10 }, (_, i) => entry(file(`${i}.jpg`, i), "")));
  await e.run();
  assert.equal(e.totals.saved, 10);
  assert.ok(waits >= 6 && e.limit < 3);
});

test("14,000 photos: interrupted twice, flaky network, duplicates, repeated batches", { timeout: 600000 }, async () => {
  const { b, ana } = setup();
  b.ddb.conflictRate = 0.02;
  const N = 14000;
  const ALBUMS = ["Camera", "Été à la plage 🏖️", "WhatsApp Images", "Xmas 2019"];
  const albums = [];
  for (const name of ALBUMS) albums.push(await ana.album(name));
  const rng = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(42);
  const faults = { before: 0, after: 0, expired: 0 };
  const fault = name => {
    const r = rng();
    const kind = r < 0.01 ? "before" : r < 0.02 ? "after" : name === "put" && r < 0.03 ? "expired" : null;
    if (kind) faults[kind]++;
    return ["addItems", "reserve", "complete", "put"].includes(name) ? kind : null;
  };
  // Every 50th photo repeats the one before it, often in another album.
  const manifest = () => Array.from({ length: N }, (_, i) => {
    const album = i % ALBUMS.length;
    const seed = i % 50 === 49 ? i - 1 : i;
    return entry(file(`IMG_${Math.floor(i / 8)}_${i % 8 < 4 ? "a" : "b"}.jpg`, seed, { lastModified: i }), `DCIM/${ALBUMS[album]}/${i % 8}`, albums[album].id);
  });
  const unique = new Set(manifest().map(m => String(m.file.make()))).size;
  const api = client(b, b.supabase.token(ANA), fault);
  const job = await ana.job();
  const peaks = [];
  const visit = async (stopAt, list = manifest()) => { // each visit is a fresh page: files chosen again, nothing remembered
    const e = engine(b, api, job.id, { fault, onChange: x => { if (x.totals.saved + x.totals.present >= stopAt) x.status === "running" && x.pause(); } });
    await e.add(list);
    await e.run();
    peaks.push(e.peak);
    return e;
  };
  await visit(4000);
  const putsAfterFirst = b.s3.stats.puts;
  await visit(9000);
  assert.ok(b.s3.stats.puts < 9100, `saved photos weren't sent again (${putsAfterFirst} then ${b.s3.stats.puts})`);
  const last = await visit(Infinity);
  for (let i = 0; i < 3 && last.totals.failed; i++) await last.retryFailed();

  assert.deepEqual([last.totals.saved + last.totals.present, last.totals.failed, last.remaining], [N, 0, 0]);
  const done = await ana.getJob(job.id);
  assert.deepEqual([done.total, done.saved + done.present, done.remaining, done.failed], [N, N, 0, 0]);
  assert.equal(done.saved, unique);
  assert.equal(b.s3.objects.size, unique, "one file per distinct photo");
  assert.equal(b.s3.stats.overwrites, 0);
  assert.deepEqual(audit(b, ANA), []);
  assert.ok(Object.values(faults).every(n => n > 50), JSON.stringify(faults));
  assert.ok(b.ddb.stats.conflicts > 50);
  for (const p of peaks) assert.ok(p.sending <= 3 && p.ready <= 6, JSON.stringify(p));

  // A whole repeated import adds nothing.
  const again = engine(b, ana, (await ana.job("whole-thing-again")).id);
  const puts = b.s3.stats.puts;
  await again.add(manifest().slice(0, 1000));
  await again.run();
  assert.equal(again.totals.present, 1000);
  assert.equal(b.s3.stats.puts, puts);
  assert.deepEqual(audit(b, ANA), []);

  // Every photo can be reached, 24 at a time, each exactly once.
  const walk = async path => {
    const seen = new Set();
    let cursor = "";
    let steps = 0;
    do {
      const page = await ana.call("x", "GET", `${path}${path.includes("?") ? "&" : "?"}limit=60${cursor && `&cursor=${cursor}`}`);
      for (const p of page.photos || page.items) seen.add(p.id || p.ref);
      cursor = page.next;
      steps++;
    } while (cursor);
    return [seen.size, steps];
  };
  const [count] = await walk("/photos");
  assert.equal(count, unique);
  const info = (await ana.call("x", "GET", `/albums/${albums[0].id}`)).album;
  assert.ok(info.count > 1000);
  assert.equal((await walk(`/albums/${albums[0].id}/photos`))[0], info.count);
  assert.ok(b.ddb.stats.maxQuery <= 500, "no unbounded reads");
  console.log(`      ${N} items, ${unique} files, faults ${JSON.stringify(faults)}, ${b.ddb.stats.conflicts} conflicts, DynamoDB ${JSON.stringify(b.ddb.stats.calls)}`);
});
