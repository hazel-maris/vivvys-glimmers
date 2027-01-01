// ============================================================
// PHOTOS — gallery of every photo, 24 at a time, with the
// fullscreen viewer, favorites, titles/descriptions, dates and
// places, choosing several photos at once, and a one-time check
// of older photos for the date and place they were taken.
// ============================================================

import { filterPhotos, plural } from "../lib/collections.js";
import { stateMessage, iconSvg, toast, openDialog, setBusy } from "../lib/ui.js";
import {
  deletePhoto as deleteEverywhere, fromAws, listLegacy, originalUrl, pictureUrl, refOf, saveDetails, saveFavorite, savePhotoMeta
} from "../lib/photo-provider.js";
import { createMergedPager } from "../lib/photo-merge.js";
import { drawTiles, fillTiles } from "../lib/photo-tiles.js";
import { api, awsInfo, awsReady, awsState } from "../lib/aws/api.js";
import { chooseAlbum } from "../lib/album-picker.js";
import { openGallery } from "../lib/viewer.js";
import { openPhotoPicker } from "../lib/add-dialog.js";
import { emit, on } from "../lib/events.js";
import { needsCheck, backfillMany } from "../lib/metadata.js";
import { createWhenWhereFields } from "../lib/when-where.js";

export const PAGE_SIZE = 24;

const ORDERS = [
  ["newest", "Recently added"],
  ["oldest", "First added"],
  ["taken-newest", "Taken: newest"],
  ["taken-oldest", "Taken: oldest"]
];

const root = document.querySelector('[data-view="photos"]');
const body = root.querySelector(".view-body");

let photos = [];  // every older photo's record (Supabase), newest added first
let pager = null; // older and newer photos together, a page at a time
let state = { order: "newest", favoritesOnly: false };
let loaded = false;
let loading = false;
let generation = 0;
let els = null;

let choosing = false;
let chosen = new Set();
let checking = false;
let stopRequested = false;


// ------------------------------------------------------------
// Page skeleton
// ------------------------------------------------------------

function build() {
  body.innerHTML = `
    <div class="toolbar">
      <button type="button" class="toolbar-add" data-action="add">
        ${iconSvg("plus")}<span>Add photos</span>
      </button>
      <div class="toolbar-row toolbar-row-photos">
        <div class="segmented segmented-4" role="group" aria-label="Order">
          ${ORDERS.map(([value, label]) =>
            `<button type="button" data-order="${value}" aria-pressed="${value === "newest"}">${label}</button>`).join("")}
        </div>
        <div class="toolbar-pair">
          <button type="button" class="toggle" data-action="favorites" aria-pressed="false">
            ${iconSvg("heart")}<span>Favorites only</span>
          </button>
          <button type="button" class="toggle" data-action="choose" aria-pressed="false">
            <span>Choose photos</span>
          </button>
        </div>
      </div>
    </div>

    <section class="check-card" data-check hidden aria-labelledby="check-title">
      <h3 id="check-title">Find dates and places</h3>
      <p data-check-text></p>
      <p class="check-progress" data-check-progress role="status" aria-live="polite"></p>
      <div class="form-row">
        <button type="button" data-action="check">Check my photos</button>
        <button type="button" class="button-secondary" data-action="stop" hidden>Stop</button>
      </div>
    </section>

    <p class="list-note" data-part-note hidden>Some photos can't be reached right now. They're safe: please try again in a little while.</p>
    <p class="list-count" role="status" aria-live="polite"></p>
    <p class="list-note" data-taken-note hidden></p>
    <ul class="photo-grid" role="list"></ul>
    <div class="grid-more">
      <button type="button" class="button-secondary" data-action="more" hidden>Show more photos</button>
    </div>

    <div class="choose-bar" data-choose-bar hidden>
      <p class="choose-count" role="status" aria-live="polite" data-choose-count>0 chosen</p>
      <button type="button" data-action="album" hidden disabled>Add to album</button>
      <button type="button" data-action="bulk-edit" disabled>Set date &amp; place</button>
      <button type="button" class="button-secondary" data-action="choose-done">Done</button>
    </div>`;

  const q = sel => body.querySelector(sel);
  els = {
    count: q(".list-count"),
    takenNote: q("[data-taken-note]"),
    partNote: q("[data-part-note]"),
    grid: q(".photo-grid"),
    more: q('[data-action="more"]'),
    favorites: q('[data-action="favorites"]'),
    choose: q('[data-action="choose"]'),
    add: q('[data-action="add"]'),
    check: q("[data-check]"),
    checkText: q("[data-check-text]"),
    checkProgress: q("[data-check-progress]"),
    checkButton: q('[data-action="check"]'),
    stopButton: q('[data-action="stop"]'),
    chooseBar: q("[data-choose-bar]"),
    chooseCount: q("[data-choose-count]"),
    bulkButton: q('[data-action="bulk-edit"]'),
    albumButton: q('[data-action="album"]')
  };

  els.add.addEventListener("click", () => openPhotoPicker(els.add));

  body.querySelectorAll("[data-order]").forEach(button => {
    button.addEventListener("click", () => {
      state.order = button.dataset.order;
      body.querySelectorAll("[data-order]").forEach(b =>
        b.setAttribute("aria-pressed", String(b === button)));
      restart();
    });
  });

  els.favorites.addEventListener("click", () => {
    state.favoritesOnly = !state.favoritesOnly;
    els.favorites.setAttribute("aria-pressed", String(state.favoritesOnly));
    restart();
  });

  els.choose.addEventListener("click", () => setChoosing(!choosing));
  q('[data-action="choose-done"]').addEventListener("click", () => {
    setChoosing(false);
    els.choose.focus();
  });
  els.bulkButton.addEventListener("click", openBulkEdit);
  els.albumButton.addEventListener("click", addToAlbum);

  els.more.addEventListener("click", async () => {
    const firstNew = shownPhotos().length;
    const mine = pager;
    setBusy(els.more, true, "Loading...");
    try {
      await mine.more(PAGE_SIZE);
    } catch (error) {
      console.error("Photo page error:", error);
      toast("Couldn't load more photos. Please try again.", { tone: "error" });
    }
    if (!els || mine !== pager) return;
    setBusy(els.more, false);
    render();
    els.grid.children[firstNew]?.querySelector("button")?.focus();
  });

  els.grid.addEventListener("click", event => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    if (choosing) toggleChosen(button);
    else openAt(button.dataset.id);
  });

  els.checkButton.addEventListener("click", runCheck);
  els.stopButton.addEventListener("click", () => {
    stopRequested = true;
    els.stopButton.disabled = true;
    els.checkProgress.textContent = "Stopping after this photo...";
  });
}


// ------------------------------------------------------------
// Loading
// ------------------------------------------------------------

async function load({ keep = PAGE_SIZE } = {}) {
  const run = ++generation;
  loading = true;
  if (!pager) {
    els.count.textContent = "";
    els.more.hidden = true;
    els.grid.replaceChildren(listItem(stateMessage({ title: "Loading your photos...", icon: "photo" })));
  }

  const [older] = await Promise.allSettled([listLegacy(), awsReady()]);
  if (run !== generation) return;
  loading = false;

  // Show whichever side can be reached.
  const reachable = older.status === "fulfilled";
  if (!reachable) console.error("Photo list error:", older.reason);
  if (!reachable && awsState() !== "ready") {
    els.count.textContent = "";
    els.grid.replaceChildren(listItem(stateMessage({
      title: "Couldn't load your photos",
      message: "Please check the internet connection and try again.",
      icon: "photo"
    })));
    return;
  }
  els.partNote.hidden = reachable && awsState() !== "error";
  photos = reachable ? older.value : [];
  loaded = true;
  await restart(keep);
  renderCheckCard();
}

// Start the list again in the current order.
async function restart(count = PAGE_SIZE) {
  if (!loaded || !els) return;
  const run = generation;
  const { order, favoritesOnly } = state;
  const mine = createMergedPager({
    order,
    legacy: filterPhotos(photos, state),
    fetchPage: awsState() !== "ready" ? null : async cursor => {
      const page = await api.photos({ order, favorites: favoritesOnly ? 1 : undefined, cursor, limit: PAGE_SIZE });
      return { photos: page.photos.map(fromAws), next: page.next };
    }
  });
  pager = mine;
  try {
    await mine.more(count);
  } catch (error) {
    if (run !== generation || mine !== pager) return;
    console.error("Photo list error:", error.code || error);
    els.partNote.hidden = false;
  }
  if (run === generation && mine === pager) render();
}

const shownPhotos = () => (pager ? filterPhotos(pager.items, state) : []);
const totalPhotos = () => photos.length + (awsInfo()?.photoCount || 0);
function totalShown() {
  const shown = shownPhotos().length;
  if (!pager?.hasMore) return shown;
  const all = state.favoritesOnly
    ? photos.filter(photo => photo.is_favorite).length + (awsInfo()?.favoriteCount || 0)
    : totalPhotos();
  return Math.max(all, shown + 1);
}

function listItem(child) {
  const li = document.createElement("li");
  li.className = "grid-message";
  li.append(child);
  return li;
}


// ------------------------------------------------------------
// Drawing the grid
// ------------------------------------------------------------

async function render() {
  if (!els || loading || !pager) return;
  const run = generation;
  const mine = pager;
  const visible = shownPhotos();
  const total = totalShown();

  if (!visible.length) {
    els.more.hidden = true;
    els.takenNote.hidden = true;
    els.count.textContent = state.favoritesOnly && totalPhotos() ? "No favorites yet." : "";
    els.grid.replaceChildren(listItem(state.favoritesOnly && totalPhotos()
      ? stateMessage({
        title: "No favorites yet",
        message: "Open a photo and tap the heart to make it a favorite.",
        icon: "heart"
      })
      : stateMessage({
        title: "No photos yet",
        message: "Tap “Add photos” to choose one photo or lots at once.",
        icon: "photo"
      })));
    return;
  }

  els.count.textContent = state.favoritesOnly
    ? `${plural(total, "favorite photo")} of ${totalPhotos().toLocaleString()}`
    : plural(total, "photo");

  // Be clear that undated photos are at the end, not mixed in by upload date.
  if (state.order.startsWith("taken-")) {
    const undated = visible.filter(photo => !photo.meta?.taken_local).length;
    els.takenNote.hidden = undated === 0 && !mine.hasMore;
    els.takenNote.textContent = mine.hasMore
      ? "Photos with no known date are at the end."
      : undated === visible.length
        ? "None of these photos has a known date yet, so they're shown newest added first."
        : `${plural(undated, "photo")} with no known date ${undated === 1 ? "is" : "are"} at the end.`;
  } else {
    els.takenNote.hidden = true;
  }

  drawTiles(els.grid, visible, { choosing, chosen });

  const remaining = total - visible.length;
  els.more.hidden = !mine.hasMore;
  els.more.textContent = `Show more photos (${remaining.toLocaleString()} more)`;

  try {
    await fillTiles(els.grid, visible, () => run === generation && mine === pager && Boolean(els));
  } catch (error) {
    console.error("Photo link error:", error);
    if (run === generation) toast("Couldn't load some photos. Please try again.", { tone: "error" });
  }
}


// ------------------------------------------------------------
// Viewer
// ------------------------------------------------------------

function openAt(id) {
  const shown = shownPhotos();
  const index = shown.findIndex(photo => photo.id === id);
  if (index < 0) return;
  const mine = pager;

  openGallery({
    items: shown,
    index,
    total: totalShown,
    hasMore: mine.hasMore,
    loadMore: async () => {
      await mine.more(PAGE_SIZE);
      return { items: shownPhotos(), more: mine.hasMore };
    },
    resolveUrl: pictureUrl,
    resolveOriginal: originalUrl,
    onFavorite: saveFavorite,
    onSaveDetails: saveDetails,
    onDelete: deletePhoto,
    returnFocusFor: photo => {
      render();
      return [...(els?.grid.querySelectorAll("button[data-id]") || [])].find(b => b.dataset.id === photo?.id) || els?.add;
    }
  });
}

async function deletePhoto(photo) {
  if (!await deleteEverywhere(photo)) return false;
  photos = photos.filter(p => p.id !== photo.id);
  pager?.drop(photo.id);
  chosen.delete(photo.id);
  render();
  emit("photos-changed", { source: "photos" });
  return true;
}


// ------------------------------------------------------------
// Choosing several photos, then setting their date and place
// ------------------------------------------------------------

function setChoosing(value) {
  choosing = value;
  chosen = new Set();
  els.choose.setAttribute("aria-pressed", String(value));
  els.chooseBar.hidden = !value;
  root.classList.toggle("is-choosing", value);
  updateChooseBar();
  render();
}

function toggleChosen(button) {
  const id = button.dataset.id;
  if (chosen.has(id)) chosen.delete(id);
  else chosen.add(id);
  button.setAttribute("aria-pressed", String(chosen.has(id)));
  updateChooseBar();
}

function updateChooseBar() {
  els.chooseCount.textContent = chosen.size === 0
    ? "Tap photos to choose them"
    : `${plural(chosen.size, "photo")} chosen`;
  els.bulkButton.disabled = chosen.size === 0;
  els.albumButton.disabled = chosen.size === 0;
  els.albumButton.hidden = awsState() !== "ready";
}

async function addToAlbum() {
  const refs = shownPhotos().filter(photo => chosen.has(photo.id)).map(refOf);
  const album = await chooseAlbum({ heading: `Add ${plural(refs.length, "photo")} to...`, returnFocus: els.albumButton });
  if (!album || !els) return;
  setBusy(els.albumButton, true, "Adding...");
  try {
    for (let i = 0; i < refs.length; i += 200) await api.addToAlbum(album.id, refs.slice(i, i + 200));
    if (!els) return;
    setBusy(els.albumButton, false);
    setChoosing(false);
    els.choose.focus();
    toast(`Added ${plural(refs.length, "photo")} to “${album.name}” ♡`, { tone: "success" });
  } catch (error) {
    if (els) setBusy(els.albumButton, false);
    toast(error.message, { tone: "error" });
  }
}

const bulkDialog = document.getElementById("bulk-dialog");
const bulkTitle = document.getElementById("bulk-title");
const bulkError = document.getElementById("bulk-error");
const bulkSave = document.getElementById("bulk-save");
const bulkFields = createWhenWhereFields({ mode: "bulk" });
document.getElementById("bulk-fields").append(bulkFields.el);

function openBulkEdit() {
  bulkTitle.textContent = `Set the date and place for ${plural(chosen.size, "photo")}`;
  bulkError.textContent = "";
  bulkFields.set(null);
  openDialog(bulkDialog, { returnFocus: els.bulkButton });
  bulkFields.focusFirst();
}

document.getElementById("bulk-cancel").addEventListener("click", () => bulkDialog.close());

document.getElementById("bulk-form").addEventListener("submit", async event => {
  event.preventDefault();
  const result = bulkFields.read();
  if (result.error) {
    bulkError.textContent = result.error;
    return;
  }
  if (!Object.keys(result.fields).length) {
    bulkError.textContent = "Nothing to change: choose a date or a place first.";
    return;
  }

  setBusy(bulkSave, true, "Saving...");
  bulkError.textContent = "";
  const targets = shownPhotos().filter(photo => chosen.has(photo.id));
  let saved = 0;
  let failed = 0;
  for (const photo of targets) {
    try {
      await savePhotoMeta(photo, result.fields);
      saved++;
    } catch (error) {
      console.error("Bulk date/place error:", error);
      failed++;
    }
  }
  setBusy(bulkSave, false);

  if (failed) {
    bulkError.textContent = `${saved} saved, ${failed} couldn't be saved. Please try again.`;
    render();
    return;
  }
  bulkDialog.close();
  setChoosing(false);
  els.choose.focus();
  toast(`Updated ${plural(saved, "photo")} ♡`, { tone: "success" });
});


// ------------------------------------------------------------
// One-time check of older photos for dates and places.
// Reads each stored file; fills in only what's missing; never
// overwrites anything typed in; never changes the files.
// ------------------------------------------------------------

function renderCheckCard() {
  if (!els) return;
  const waiting = photos.filter(needsCheck).length;
  if (!waiting && !checking) {
    els.check.hidden = true;
    return;
  }
  els.check.hidden = false;
  if (!checking) {
    els.checkText.textContent =
      `${plural(waiting, "photo")} ${waiting === 1 ? "hasn't" : "haven't"} been checked yet for when ` +
      "and where they were taken. This only reads your photos: nothing in them is changed, " +
      "and nothing you've typed in is replaced.";
  }
}

async function runCheck() {
  const todo = photos.filter(needsCheck);
  if (!todo.length || checking) return;
  checking = true;
  stopRequested = false;
  const run = generation;
  els.checkButton.hidden = true;
  els.stopButton.hidden = false;
  els.stopButton.disabled = false;
  els.stopButton.focus();

  const summary = await backfillMany(todo, {
    shouldStop: () => stopRequested || run !== generation,
    onProgress: ({ done, total }) => {
      if (run === generation) els.checkProgress.textContent = `Checking photo ${done} of ${total}...`;
    },
    onSaved: (photo, meta) => { photo.meta = meta; }
  });

  checking = false;
  if (run !== generation || !els) return;

  els.stopButton.hidden = true;
  els.checkButton.hidden = false;
  const parts = [];
  parts.push(summary.filledDates
    ? `Found the date for ${plural(summary.filledDates, "photo")}`
    : "No new dates were found");
  parts.push(summary.filledPlaces
    ? `and the place for ${plural(summary.filledPlaces, "photo")}.`
    : "and no new places.");
  let message = parts.join(" ");
  if (summary.nothingNew > 0) {
    message += ` ${plural(summary.nothingNew, "photo")} didn't have this information saved inside ` +
      "(common for scans, screenshots and edited pictures). You can add it yourself in “Edit details”.";
  }
  if (summary.failed) message += ` ${plural(summary.failed, "photo")} couldn't be read; you can try again.`;
  if (summary.stopped) message = `Stopped. ${message}`;
  els.checkProgress.textContent = message;
  renderCheckCard();
  els.check.hidden = false; // keep the summary visible
  render();
  els.checkButton.focus();
  if (!photos.some(needsCheck)) els.checkButton.hidden = true;
}

// New photos from the Add dialog.
on("photos-changed", ({ source }) => {
  if (loaded && els && source !== "photos") load({ keep: Math.max(PAGE_SIZE, pager?.items.length || 0) });
});


// ------------------------------------------------------------
// View interface
// ------------------------------------------------------------

export const photosView = {
  title: "Photos",

  show() {
    if (!els) build();
    if (!loaded && !loading) load();
  },

  reset() {
    generation++;
    photos = [];
    pager = null;
    state = { order: "newest", favoritesOnly: false };
    loaded = false;
    loading = false;
    choosing = false;
    chosen = new Set();
    checking = false;
    stopRequested = false;
    root.classList.remove("is-choosing");
    els = null;
    body.replaceChildren();
  }
};
