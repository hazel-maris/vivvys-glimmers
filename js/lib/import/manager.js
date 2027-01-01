// ============================================================
// IMPORT MANAGER — connects the engine to this browser: the checksum
// worker, uploads with progress, connection and screen state, and a
// small per-person note in IndexedDB. The server remembers what's been
// saved; the note only remembers which folder went to which album.
// ============================================================

import { api, awsInfo, importsOpen, refreshInfo } from "../aws/api.js";
import { emit } from "../events.js";
import { readPhotoInfo } from "../exif.js";
import { fieldsFromInfo } from "../metadata.js";
import { ImportEngine } from "./engine.js";
import { describeReason, photoExtension, problemWith } from "./plan.js";

let userId = null;
let engine = null;
let job = null;        // { id, startedAt } for the import on screen
let unfinished = null; // one from an earlier visit, as the server last saw it
let albumNames = new Map();
let generation = 0;
const extra = new Set(); // small uploads from "Add photos"

export const currentImport = () => (engine ? { engine, job, albumNames } : null);
export const unfinishedImport = () => unfinished;
const changed = () => emit("import-changed");


// ------------------------------------------------------------
// Checksums, in a worker, one at a time
// ------------------------------------------------------------

let worker = null;
let calls = new Map();
let callId = 0;
function hash(file) {
  if (!worker) {
    worker = new Worker(new URL("./hash-worker.js", import.meta.url));
    worker.addEventListener("message", ({ data }) => {
      const call = calls.get(data.id);
      calls.delete(data.id);
      if (data.hash) call?.resolve(data.hash);
      else call?.reject(new Error(data.error));
    });
    worker.addEventListener("error", () => {
      calls.forEach(call => call.reject(new Error("worker")));
      calls.clear();
      worker?.terminate();
      worker = null;
    });
  }
  return new Promise((resolve, reject) => {
    calls.set(++callId, { resolve, reject });
    worker.postMessage({ id: callId, file });
  });
}


// ------------------------------------------------------------
// Sending one file straight to S3 (XHR, because it reports progress)
// ------------------------------------------------------------

function upload(url, headers, file, { onProgress, signal }) {
  return new Promise(resolve => {
    const xhr = new XMLHttpRequest();
    const stop = () => xhr.abort();
    const end = status => { signal.removeEventListener("abort", stop); resolve(status); };
    xhr.open("PUT", url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.addEventListener("progress", event => onProgress(Math.min(event.loaded, file.size)));
    // Give up on a stalled upload; the engine tries again.
    xhr.timeout = 60000 + file.size / 20;
    xhr.onload = () => end(xhr.status);
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => end(0);
    if (signal.aborted) return end(0);
    signal.addEventListener("abort", stop);
    xhr.send(file);
  });
}

const online = signal => new Promise(resolve => {
  if (navigator.onLine !== false || signal.aborted) return resolve();
  const go = () => { window.removeEventListener("online", go); signal.removeEventListener("abort", go); resolve(); };
  window.addEventListener("online", go);
  signal.addEventListener("abort", go);
});

const readMeta = async file => fieldsFromInfo(await readPhotoInfo(file));

// Older or smaller devices do fewer at once.
function uploadsAtOnce() {
  const slow = (navigator.deviceMemory || 4) <= 2 || (navigator.hardwareConcurrency || 4) <= 2 || navigator.connection?.saveData;
  return slow ? 1 : 3;
}

const makeEngine = (jobId, onChange) => new ImportEngine({
  jobId, api, hash, upload, online, readMeta, concurrency: uploadsAtOnce(), onChange
});

const toItem = (file, path, albumId) => ({
  file, path, albumId, name: file.name, size: file.size, ext: photoExtension(file),
  problem: problemWith(file, awsInfo()?.maxPhotoBytes)
});


// ------------------------------------------------------------
// The note in IndexedDB: { jobId, folders: { path: { id, name } } }
// ------------------------------------------------------------

const dbName = id => `vivvy-import-${id}`;
function withStore(mode, run) {
  return new Promise(resolve => {
    const open = indexedDB.open(dbName(userId), 1);
    open.onupgradeneeded = () => open.result.createObjectStore("notes");
    open.onerror = () => resolve(null); // private browsing: carry on without it
    open.onsuccess = () => {
      const database = open.result;
      const transaction = database.transaction("notes", mode);
      const request = run(transaction.objectStore("notes"));
      transaction.oncomplete = () => { database.close(); resolve(request?.result ?? null); };
      transaction.onerror = transaction.onabort = () => { database.close(); resolve(null); };
    };
  }).catch(() => null);
}
const readNote = jobId => withStore("readonly", store => store.get(jobId));
const writeNote = (jobId, note) => withStore("readwrite", store => store.put(note, jobId));

// Which album each folder went to, for carrying on after an interruption.
export async function rememberedFolders(jobId) {
  const note = await readNote(jobId);
  if (note?.folders) return new Map(Object.entries(note.folders));
  // Not on this device (or signed out since): the server knows too.
  const folders = new Map();
  let cursor;
  do {
    const page = await api.importItems(jobId, cursor);
    for (const item of page.items) if (!folders.has(item.path)) folders.set(item.path, { id: item.albumId });
    cursor = page.next;
  } while (cursor);
  return folders;
}


// ------------------------------------------------------------
// Starting, adding to, and carrying on an import
// ------------------------------------------------------------

// groups: [{ path, files, album: { id, name } | null }]. A group with no
// album goes to Photos only. Adds to the import on screen, if there is one.
export async function startImport(groups, { jobId, token } = {}) {
  const run = generation;
  if (engine && (engine.status === "cancelled" || (jobId && job.id !== jobId) || (!engine.running && !engine.remaining && !jobId))) {
    engine.dispose();
    engine = null;
  }
  if (!engine) {
    const found = jobId ? { id: jobId } : (await api.createImport(token || crypto.randomUUID())).job;
    if (run !== generation) return;
    job = { id: found.id };
    albumNames = new Map();
    engine = makeEngine(job.id, changed);
  }
  unfinished = null;
  const folders = (await readNote(job.id))?.folders || {};
  for (const group of groups) {
    if (group.album) albumNames.set(group.album.id, group.album.name);
    folders[group.path] = group.album ? { id: group.album.id, name: group.album.name } : { id: null };
    await engine.add(group.files.map(file => toItem(file, group.path, group.album?.id || null)));
    if (run !== generation) return;
  }
  writeNote(job.id, { folders });
  go();
}

async function go() {
  const mine = engine;
  const run = generation;
  job.server = null;
  keepAwake();
  await mine.run();
  releaseScreen();
  if (run !== generation || mine !== engine) return;
  if (!mine.remaining && mine.status !== "cancelled" && !mine.totals.failed) await api.setImportStatus(job.id, "finished").catch(() => {});
  // The final count comes from the server, including earlier visits.
  job.server = (await api.import(job.id).catch(() => null))?.job || null;
  await refreshInfo();
  if (run !== generation) return;
  changed();
  emit("photos-changed", { source: "import" });
  emit("albums-changed");
}

export const pauseImport = () => engine?.pause();
export const resumeImport = () => engine && go();
export function retryFailed() {
  if (!engine) return;
  engine.retryFailed();
  go();
}

export async function cancelImport() {
  const id = job?.id || unfinished?.id;
  if (engine) await engine.cancel();
  unfinished = null;
  if (id) await api.setImportStatus(id, "cancelled").catch(() => {});
  changed();
}

// Close the finished summary.
export function dismissImport() {
  const id = job?.id || unfinished?.id;
  engine?.dispose();
  engine = null;
  job = null;
  unfinished = null;
  if (id) api.setImportStatus(id, "finished").catch(() => {});
  changed();
}

// "Add photos": the same pipeline, without the panel. Resolves to
// { saved, failed, firstFailure } like the older uploader.
export async function quickUpload(files, { album = null, onProgress } = {}) {
  const run = generation;
  const { job: small } = await api.createImport(crypto.randomUUID());
  const one = makeEngine(small.id, e => onProgress?.({ done: e.totals.saved + e.totals.present, total: e.totals.total }));
  extra.add(one);
  await one.add(files.map(file => toItem(file, "", album?.id || null)));
  keepAwake();
  await one.run();
  extra.delete(one);
  releaseScreen();
  if (run !== generation) return { saved: 0, present: 0, failed: 0, firstFailure: "" };
  const { saved, present, failed, unsupported } = one.totals;
  const left = one.remaining;
  const messages = {
    imports_paused: "Adding new photos is paused right now. Your saved photos are safe.",
    daily_limit: "That's the most that can be added in one day. Please carry on tomorrow.",
    library_full: "The photo library is full."
  };
  await api.setImportStatus(small.id, "finished").catch(() => {});
  refreshInfo();
  return {
    saved, present, failed: failed + unsupported + left,
    firstFailure: messages[one.stopReason] || (failed + unsupported + left ? describeReason(one.failures()[0]?.reason || one.stopReason).replace("Tap “Try failed photos again”.", "Please try again.") : "")
  };
}


// ------------------------------------------------------------
// Keep the screen on while sending, and warn before leaving
// ------------------------------------------------------------

let lock = null;
const busy = () => Boolean(engine?.going || extra.size);
async function keepAwake() {
  try { lock ??= await navigator.wakeLock?.request("screen"); lock?.addEventListener("release", () => { lock = null; }); } catch { lock = null; }
}
function releaseScreen() {
  if (!busy()) { lock?.release().catch(() => {}); lock = null; }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && busy()) keepAwake(); });
window.addEventListener("beforeunload", event => { if (busy()) event.preventDefault(); });


// ------------------------------------------------------------
// Sign-in and sign-out
// ------------------------------------------------------------

export async function startImports(user) {
  userId = user.id;
  const run = generation;
  if (!importsOpen()) return;
  try {
    const jobs = [];
    let cursor;
    do {
      const page = await api.imports(cursor);
      jobs.push(...page.jobs);
      cursor = page.next;
    } while (cursor);
    if (run !== generation || engine) return;
    unfinished = jobs.filter(j => j.status === "active" && (j.remaining || j.failed))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0] || null;
    changed();
  } catch (error) {
    console.warn("Couldn't look for unfinished imports:", error.code);
  }
}

export function stopImports() {
  generation++;
  engine?.dispose();
  extra.forEach(one => one.dispose());
  extra.clear();
  engine = null;
  job = null;
  unfinished = null;
  albumNames = new Map();
  worker?.terminate();
  worker = null;
  calls.forEach(call => call.reject(new Error("stopped")));
  calls = new Map();
  lock?.release().catch(() => {});
  lock = null;
  if (userId) { try { indexedDB.deleteDatabase(dbName(userId)); } catch { /* nothing kept */ } }
  userId = null;
  changed();
}
