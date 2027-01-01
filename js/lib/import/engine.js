// ============================================================
// IMPORT ENGINE — uploads thousands of photos, safely and steadily.
//
// No DOM and no globals: everything it needs is passed in, so tests can
// run 14,000 photos through it. The server is the source of truth for
// what has been saved; this only decides what to do next.
//
//   register (25 at a time) -> checksum (one at a time) -> a short queue
//   -> reserve, send, confirm (up to three at a time)
// ============================================================

const DONE = new Set(["saved", "present", "unsupported", "failed", "cancelled"]);
const SAFE = new Set(["saved", "present"]);
const COUNTS = ["saved", "present", "unsupported", "failed", "cancelled"];
// These stop the whole import rather than failing one photo after another.
const STOPPERS = new Set(["imports_paused", "daily_limit", "library_full", "unauthorized", "stopped", "cancelled", "demo"]);
const TRIES = 7;
const BATCH = 25;

const blank = () => ({ total: 0, bytes: 0, bytesDone: 0, saved: 0, present: 0, unsupported: 0, failed: 0, cancelled: 0 });

export async function itemId(item, extra = "") {
  const text = JSON.stringify([item.path, item.name, item.size, item.albumId || "", extra]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export class ImportEngine {
  // api: { addItems, reserve, complete }   hash(file) -> hex
  // upload(url, headers, file, { onProgress, signal }) -> HTTP status (0 = no connection)
  // readMeta(file) -> fields | null
  constructor({
    jobId, api, hash, upload, readMeta = async () => null, online = async () => {},
    sleep = ms => new Promise(r => setTimeout(r, ms)), random = Math.random,
    concurrency = 3, onChange = () => {}
  }) {
    Object.assign(this, { jobId, api, hash, upload, readMeta, online, sleep, random, onChange });
    this.most = concurrency;
    this.limit = concurrency;
    this.items = new Map();
    this.order = [];
    this.totals = blank();
    this.albums = new Map(); // albumId or "" -> counts
    this.status = "idle";    // idle | running | paused | stopped | cancelled
    this.stopReason = null;
    this.active = new Set(); // items being sent right now
    this.abort = new AbortController();
    this.sending = new Map(); // sha256 -> promise, so twins don't both upload
    this.smooth = 0;
    this.peak = { ready: 0, hashing: 0, sending: 0 };
  }

  // list: [{ file, path, name, size, albumId, ext, problem }]
  async add(list) {
    for (const raw of list) {
      const item = { ...raw, albumId: raw.albumId || null, lastModified: raw.file?.lastModified ?? null, state: "queued", reason: null, loaded: 0, known: null, registered: false };
      let id = await itemId(item);
      const twin = this.items.get(id);
      if (twin) {
        if (twin.lastModified === item.lastModified) {
          // The same photo chosen again: give a failed or interrupted one a fresh file.
          if (!SAFE.has(twin.state)) twin.file = item.file;
          if (twin.state === "failed" && twin.reason !== "unsupported_type") this.#move(twin, "queued");
          continue;
        }
        id = await itemId(item, String(item.lastModified)); // same name, different photo
        if (this.items.has(id)) continue;
      }
      item.id = id;
      this.items.set(id, item);
      this.order.push(item);
      for (const count of [this.totals, this.#album(item)]) { count.total++; count.bytes += item.size; }
      if (item.problem) this.#move(item, "unsupported", item.problem);
    }
    this.onChange(this);
  }

  #album(item) {
    const key = item.albumId || "";
    if (!this.albums.has(key)) this.albums.set(key, blank());
    return this.albums.get(key);
  }

  #move(item, state, reason = null) {
    for (const count of [this.totals, this.#album(item)]) {
      if (COUNTS.includes(item.state)) count[item.state]--;
      if (COUNTS.includes(state)) count[state]++;
      if (SAFE.has(state) && !SAFE.has(item.state)) count.bytesDone += item.size;
    }
    item.state = state;
    item.reason = reason;
    if (DONE.has(state)) item.loaded = 0;
    this.onChange(this);
  }

  get remaining() {
    const t = this.totals;
    return t.total - COUNTS.reduce((sum, name) => sum + t[name], 0);
  }

  get bytesSent() {
    let sent = this.totals.bytesDone;
    for (const item of this.active) sent += item.loaded;
    return sent;
  }

  failures() { return this.order.filter(item => item.state === "failed" || item.state === "unsupported"); }

  // Runs until everything is done, or until paused, cancelled or stopped.
  run() {
    // Resumed while the last photos of a pause were still finishing.
    if (this.running) return this.going ? this.running : this.running.then(() => this.run());
    if (this.status === "cancelled") return Promise.resolve(this.status);
    this.status = "running";
    this.stopReason = null;
    this.limit = this.most;
    this.abort = new AbortController();
    this.running = this.#work().finally(() => {
      this.running = null;
      if (this.status === "running") this.status = "idle";
      this.onChange(this);
    });
    this.onChange(this);
    return this.running;
  }

  get going() { return this.status === "running"; }

  // Photos being sent are allowed to finish, so nothing is sent twice.
  pause() {
    if (this.going) { this.status = "paused"; this.#wake(); this.onChange(this); }
  }

  async cancel() {
    this.status = "cancelled";
    this.abort.abort();
    this.#wake();
    for (const item of this.order) if (!DONE.has(item.state) && !this.active.has(item)) this.#move(item, "cancelled");
    await this.running;
    for (const item of this.order) if (!DONE.has(item.state)) this.#move(item, "cancelled");
  }

  // Sign-out: stop at once and drop every file.
  dispose() {
    this.onChange = () => {};
    this.status = "stopped";
    this.abort.abort();
    this.#wake();
    this.items.clear();
    this.order = [];
  }

  retryFailed() {
    for (const item of this.order) if (item.state === "failed") this.#move(item, "queued");
    return this.run();
  }

  #stop(reason) {
    if (!this.going) return;
    this.status = "stopped";
    this.stopReason = reason;
    this.#wake();
  }

  // Small waiting room: loops sleep here until something changes.
  #waiters = [];
  #wake() { this.#waiters.splice(0).forEach(go => go()); }
  #changed() { return new Promise(go => this.#waiters.push(go)); }

  async #work() {
    const ready = [];
    let hashed = false;
    let registering = true;

    const register = async () => {
      for (;;) {
        // Problem files are reported too, so the server's totals match.
        const batch = this.order.filter(i => !i.registered).slice(0, BATCH);
        if (!this.going || !batch.length) break;
        const out = await this.#patient(() => this.api.addItems(this.jobId, batch.map(i => ({
          itemId: i.id, path: i.path, name: i.name, size: i.size, albumId: i.albumId,
          lastModified: i.lastModified,
          ...(i.state === "unsupported" ? { state: "unsupported", reason: i.reason } : {})
        }))));
        if (!out) break;
        const known = new Map(out.items.map(i => [i.itemId, i]));
        for (const item of batch) { item.known = known.get(item.id) || null; item.registered = true; }
        this.#wake();
      }
      registering = false;
      this.#wake();
    };

    const checksum = async () => {
      let at = 0;
      while (this.going) {
        const item = this.order[at];
        if (!item) {
          if (registering) { await this.#changed(); continue; }
          break;
        }
        if (item.state !== "queued") { at++; continue; }
        if (!item.registered) {
          if (!registering) break;
          await this.#changed();
          continue;
        }
        // Keep only a handful of photos waiting, never the whole library.
        if (ready.length >= this.limit * 2) { await this.#changed(); continue; }
        at++;
        try {
          this.peak.hashing = Math.max(this.peak.hashing, 1);
          item.sha256 ??= await this.hash(item.file);
        } catch {
          this.#fail(item, "unreadable");
          continue;
        }
        if (!this.going) break;
        // Saved before an interruption, and this really is the same photo.
        if (SAFE.has(item.known?.state) && item.known.sha256 === item.sha256) {
          this.#move(item, item.known.state, item.known.reason);
          item.file = null;
          continue;
        }
        ready.push(item);
        this.peak.ready = Math.max(this.peak.ready, ready.length);
        this.#wake();
      }
      hashed = true;
      this.#wake();
    };

    const send = async number => {
      while (this.going) {
        const item = number < this.limit ? ready.shift() : null;
        if (!item) {
          if (hashed && !ready.length) break;
          await this.#changed();
          continue;
        }
        this.#wake();
        this.active.add(item);
        this.peak.sending = Math.max(this.peak.sending, this.active.size);
        await this.#sendOne(item);
        this.active.delete(item);
        this.onChange(this);
      }
    };

    await Promise.all([register(), checksum(), ...Array.from({ length: this.most }, (_, n) => send(n))]);
    await this.#report();
  }

  // Ask the server again, patiently, for problems that usually pass.
  async #patient(call) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        if (STOPPERS.has(error.code)) { this.#stop(error.code); return null; }
        const passing = error.status === 0 || error.status === 429 || error.status >= 500 || error.status === 409;
        if (!passing || attempt >= TRIES) { this.#stop(error.code || "server_error"); return null; }
        await this.#backoff(attempt);
        if (!this.going) return null;
      }
    }
  }

  async #backoff(attempt) {
    await this.online(this.abort.signal); // no point trying with no connection
    if (this.abort.signal.aborted) return;
    await this.sleep(Math.min(30000, 600 * 2 ** attempt) * (0.5 + this.random() / 2));
  }

  #slower() {
    this.limit = Math.max(1, this.limit - 1);
    this.smooth = 0;
  }

  #fail(item, reason) {
    item.unreported = true;
    this.#move(item, "failed", reason);
  }

  async #sendOne(item) {
    // An identical photo is already on its way: wait, then just link to it.
    while (this.sending.has(item.sha256) && this.going) await this.sending.get(item.sha256);
    if (!this.going) return;
    let finished;
    this.sending.set(item.sha256, new Promise(resolve => { finished = resolve; }));
    try {
      await this.#attempts(item);
    } finally {
      this.sending.delete(item.sha256);
      finished();
    }
  }

  async #attempts(item) {
    let meta;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      // A paused import still finishes the photo it has started.
      if (this.status === "cancelled" || this.status === "stopped") return;
      try {
        meta ??= (await this.readMeta(item.file).catch(() => null)) || {};
        const slot = await this.api.reserve(this.jobId, {
          itemId: item.id, sha256: item.sha256, size: item.size, ext: item.ext, meta
        });
        if (slot.status === "present" || slot.status === "saved") return this.#done(item, slot.outcome || slot.status);

        item.loaded = 0;
        const status = await this.upload(slot.upload.url, slot.upload.headers, item.file, {
          signal: this.abort.signal,
          onProgress: loaded => { item.loaded = loaded; this.onChange(this); }
        });
        // 412: it arrived earlier but we never heard back. Just confirm it.
        if (status !== 412 && (status < 200 || status > 299)) {
          if (status === 400) throw Object.assign(new Error(), { code: "checksum_mismatch", status: 400 });
          throw Object.assign(new Error(), { code: "network", status: status === 403 ? 409 : status >= 400 && status < 500 ? 409 : status });
        }
        const out = await this.api.complete(slot.photoId, this.jobId, item.id);
        return this.#done(item, out.status, out.reason);
      } catch (error) {
        if (this.abort.signal.aborted) return;
        item.loaded = 0;
        if (STOPPERS.has(error.code)) return this.#stop(error.code);
        if (error.code === "file_changed" && !item.variant) {
          // Same name and size as one saved earlier, but a different photo.
          await this.#asNewItem(item);
          continue;
        }
        const passing = error.status === 0 || error.status === 409 || error.status === 429 || error.status >= 500;
        if (!passing || attempt === TRIES - 1) return this.#fail(item, error.code || "server_error");
        if (error.status === 0 || error.status === 429) this.#slower();
        await this.#backoff(attempt);
      }
    }
  }

  async #asNewItem(item) {
    this.items.delete(item.id);
    item.variant = true;
    item.id = await itemId(item, item.sha256);
    this.items.set(item.id, item);
    await this.#patient(() => this.api.addItems(this.jobId, [{
      itemId: item.id, path: item.path, name: item.name, size: item.size, albumId: item.albumId
    }]));
  }

  #done(item, state, reason = null) {
    this.#move(item, state, reason);
    item.file = null; // let go of the file as soon as it's safe
    if (++this.smooth >= 30 && this.limit < this.most) { this.limit++; this.smooth = 0; this.#wake(); }
  }

  // Tell the server about failures, so they're still listed after a reload.
  async #report() {
    const list = this.order.filter(i => i.unreported && i.registered && i.state === "failed");
    for (let i = 0; i < list.length; i += BATCH) {
      const batch = list.slice(i, i + BATCH);
      try {
        await this.api.addItems(this.jobId, batch.map(f => ({
          itemId: f.id, path: f.path, name: f.name, size: f.size, albumId: f.albumId, state: "failed", reason: String(f.reason).slice(0, 60)
        })));
        batch.forEach(f => { f.unreported = false; });
      } catch { return; } // sent again next time
    }
  }
}
