// ============================================================
// IMPORT PANEL — stays at the top of every page while photos upload
// ============================================================

import { on } from "../events.js";
import { plural } from "../collections.js";
import { confirmDialog } from "../ui.js";
import { cancelImport, currentImport, dismissImport, pauseImport, resumeImport, retryFailed, unfinishedImport } from "./manager.js";
import { openImport } from "./dialog.js";
import { previewTile } from "./previews.js";
import { describeReason, formatBytes } from "./plan.js";

const panel = document.getElementById("import-panel");
const q = selector => panel.querySelector(selector);
const heading = q("h2");
const bar = q("progress");
const line = q("[data-line]");
const live = q("[data-live]");
const tip = q("[data-tip]");
const albums = q("[data-albums]");
const albumBox = q("[data-album-box]");
const counts = q("[data-counts]");
const problems = q("[data-problems]");
const problemBox = q("[data-problem-box]");
const buttons = Object.fromEntries(["pause", "resume", "retry", "cancel", "continue", "dismiss"].map(name => [name, q(`[data-${name}]`)]));

const n = value => value.toLocaleString();
const STOPPED = {
  imports_paused: "Adding new photos is paused right now. Saved photos are safe. Please try again later.",
  daily_limit: "That's the most that can be uploaded in one day. Please carry on tomorrow.",
  library_full: "The photo library is full, so the rest can't be added.",
  unauthorized: "You've been signed out. Sign in again to carry on.",
  cancelled: "This upload was cancelled."
};

let timer = null;
let lastSpoken = "";
on("import-changed", () => { timer ??= setTimeout(() => { timer = null; draw(); }, 200); });

function rows(target, entries) {
  target.replaceChildren(...entries.flatMap(([label, value]) => {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    return [dt, dd];
  }));
}
const reconciliation = t => [
  ["Chosen", n(t.total)], ["Newly saved", n(t.saved)], ["Already here", n(t.present)],
  ["Can't be uploaded", n(t.unsupported)], ["Failed", n(t.failed)],
  ...(t.cancelled ? [["Cancelled", n(t.cancelled)]] : []), ["Still to do", n(t.remaining)]
];
const show = visible => Object.entries(buttons).forEach(([name, button]) => {
  // Don't let a button vanish from under the keyboard.
  if (!visible.includes(name) && document.activeElement === button) panel.focus();
  button.hidden = !visible.includes(name);
});
function speak(text) {
  if (text !== lastSpoken) { lastSpoken = text; live.textContent = text; }
}

// The panel redraws often: make each small picture once.
const pictures = new WeakMap();
function pictureOf(item) {
  if (!pictures.has(item)) {
    const blank = document.createElement("span");
    pictures.set(item, item.file && !item.problem ? previewTile(item.file) : Object.assign(blank, { className: "preview-tile" }));
  }
  return pictures.get(item);
}

function draw() {
  const current = currentImport();
  const earlier = unfinishedImport();
  panel.hidden = !current && !earlier;
  if (panel.hidden) { albums.replaceChildren(); problems.replaceChildren(); counts.replaceChildren(); lastSpoken = live.textContent = line.textContent = tip.textContent = ""; heading.textContent = "Uploading photos"; bar.value = 0; show([]); return; }

  if (!current) {
    heading.textContent = "An upload isn't finished";
    line.textContent = `${n(earlier.saved + earlier.present)} of ${plural(earlier.total, "photo")} saved.`;
    tip.textContent = "Your browser needs you to choose the same folders or photos again. Saved ones won't be uploaded twice.";
    bar.hidden = false;
    bar.max = earlier.total || 1;
    bar.value = earlier.saved + earlier.present;
    rows(counts, reconciliation(earlier));
    albumBox.hidden = problemBox.hidden = true;
    show(["continue", "dismiss"]);
    return;
  }

  const { engine, job, albumNames } = current;
  const t = engine.totals;
  const safe = t.saved + t.present;
  const finished = !engine.running && engine.remaining === 0;
  const pausing = engine.running && !engine.going && engine.status === "paused";
  const percent = t.total ? Math.floor(((t.total - engine.remaining) / t.total) * 100) : 0;

  heading.textContent = finished ? (engine.status === "cancelled" ? "Upload cancelled" : t.failed ? "Upload finished, with some problems" : "Upload finished ♡")
    : engine.going ? "Uploading photos" : engine.status === "stopped" ? "Upload stopped" : pausing ? "Pausing..." : "Upload paused";
  bar.hidden = finished;
  bar.max = t.bytes || 1;
  bar.value = Math.min(t.bytes, engine.bytesSent);
  line.textContent = finished
    ? `${plural(safe, "photo")} safely saved.`
    : `${n(safe)} of ${plural(t.total, "photo")} saved · ${formatBytes(engine.bytesSent)} of ${formatBytes(t.bytes)}`;
  tip.textContent = finished
    ? "Your originals are still on your device. Keep a separate backup of them."
    : engine.status === "stopped" ? STOPPED[engine.stopReason] || "Couldn't reach the photo service. Tap “Resume” to try again."
      : navigator.onLine === false ? "No internet connection. It will carry on by itself when you're back online."
        : "Keep this page open and your screen on. If it closes, come back and choose the same photos again: saved ones won't be uploaded twice.";

  rows(counts, reconciliation(finished && job.server && engine.status !== "cancelled" ? job.server : { ...t, remaining: engine.remaining }));
  const perAlbum = [...engine.albums];
  albumBox.hidden = !perAlbum.length;
  rows(albums, perAlbum.map(([id, c]) => [
    id ? albumNames.get(id) || "Album" : "No album",
    `${n(c.saved + c.present)} of ${n(c.total)}${c.failed + c.unsupported ? ` (${n(c.failed + c.unsupported)} not saved)` : ""}`
  ]));

  const bad = engine.failures();
  problemBox.hidden = !bad.length;
  q("[data-problem-title]").textContent = `${plural(bad.length, "photo")} not saved`;
  // A long list would slow the phone down: the first 50 are enough to act on.
  problems.replaceChildren(...bad.slice(0, 50).map(item => {
    const li = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = item.path ? `${item.path}/${item.name}` : item.name;
    const words = document.createElement("span");
    words.append(describeReason(item.reason), name);
    li.append(pictureOf(item), words);
    return li;
  }));
  if (bad.length > 50) {
    const li = document.createElement("li");
    li.textContent = `...and ${n(bad.length - 50)} more.`;
    problems.append(li);
  }

  show(finished ? [...(t.failed && engine.status !== "cancelled" ? ["retry"] : []), "dismiss"]
    : engine.going ? ["pause", "cancel"]
      : [...(pausing ? [] : ["resume"]), ...(t.failed ? ["retry"] : []), "cancel"]);

  // Screen readers hear each tenth, not every photo.
  speak(finished ? `${heading.textContent}. ${line.textContent}` : `${heading.textContent}, ${Math.floor(percent / 10) * 10} percent`);
}

buttons.pause.addEventListener("click", () => { pauseImport(); draw(); });
buttons.resume.addEventListener("click", () => { resumeImport(); draw(); });
buttons.retry.addEventListener("click", () => { retryFailed(); draw(); });
buttons.continue.addEventListener("click", () => openImport({ opener: buttons.continue, job: unfinishedImport() }));
buttons.dismiss.addEventListener("click", async () => {
  const earlier = !currentImport() && unfinishedImport();
  if (earlier?.remaining && !await confirmDialog({
    title: "Leave this upload unfinished?",
    message: `${plural(earlier.remaining, "photo")} won't be uploaded. Everything already saved stays.`,
    confirmLabel: "Leave it", cancelLabel: "Go back", returnFocus: buttons.dismiss
  })) return;
  dismissImport();
  draw();
  document.getElementById("main").focus();
});
buttons.cancel.addEventListener("click", async () => {
  const left = currentImport()?.engine.remaining || 0;
  const sure = await confirmDialog({
    title: "Cancel the rest?",
    message: `${plural(left, "photo")} won't be uploaded. Photos already saved stay saved, and nothing on your device changes.`,
    confirmLabel: "Cancel the rest", cancelLabel: "Keep going", danger: true, returnFocus: buttons.cancel
  });
  if (sure) { await cancelImport(); draw(); }
});
