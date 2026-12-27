// ============================================================
// PHOTOS — gallery of every photo, 24 at a time, with the
// fullscreen viewer, favorites, titles/descriptions, dates and
// places, choosing several photos at once, and a one-time check
// of older photos for the date and place they were taken.
// ============================================================

import { db } from "../supabase.js";
import { filterPhotos, visibleCount, formatDay, plural } from "../lib/collections.js";
import { stateMessage, iconSvg, toast, openDialog, setBusy } from "../lib/ui.js";
import { signedUrls, signedUrl } from "../lib/photo-urls.js";
import { openGallery } from "../lib/viewer.js";
import { openPhotoPicker } from "../lib/add-dialog.js";
import { emit, on } from "../lib/events.js";
import { PHOTO_BUCKET } from "../config.js";
import { metaOf, saveMeta, needsCheck, backfillMany, METADATA_COLUMNS } from "../lib/metadata.js";
import { createWhenWhereFields } from "../lib/when-where.js";
import { formatTaken } from "../lib/memory-dates.js";

export const PAGE_SIZE = 24;

const ORDERS = [
  ["newest", "Recently added"],
  ["oldest", "First added"],
  ["taken-newest", "Taken: newest"],
  ["taken-oldest", "Taken: oldest"]
];

const root = document.querySelector('[data-view="photos"]');
const body = root.querySelector(".view-body");

let photos = [];
let state = { order: "newest", favoritesOnly: false };
let pages = 1;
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

    <p class="list-count" role="status" aria-live="polite"></p>
    <p class="list-note" data-taken-note hidden></p>
    <ul class="photo-grid" role="list"></ul>
    <div class="grid-more">
      <button type="button" class="button-secondary" data-action="more" hidden>Show more photos</button>
    </div>

    <div class="choose-bar" data-choose-bar hidden>
      <p class="choose-count" role="status" aria-live="polite" data-choose-count>0 chosen</p>
      <button type="button" data-action="bulk-edit" disabled>Set date &amp; place</button>
      <button type="button" class="button-secondary" data-action="choose-done">Done</button>
    </div>`;

  const q = sel => body.querySelector(sel);
  els = {
    count: q(".list-count"),
    takenNote: q("[data-taken-note]"),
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
    bulkButton: q('[data-action="bulk-edit"]')
  };

  els.add.addEventListener("click", () => openPhotoPicker(els.add));

  body.querySelectorAll("[data-order]").forEach(button => {
    button.addEventListener("click", () => {
      state.order = button.dataset.order;
      body.querySelectorAll("[data-order]").forEach(b =>
        b.setAttribute("aria-pressed", String(b === button)));
      pages = 1;
      render();
    });
  });

  els.favorites.addEventListener("click", () => {
    state.favoritesOnly = !state.favoritesOnly;
    els.favorites.setAttribute("aria-pressed", String(state.favoritesOnly));
    pages = 1;
    render();
  });

  els.choose.addEventListener("click", () => setChoosing(!choosing));
  q('[data-action="choose-done"]').addEventListener("click", () => {
    setChoosing(false);
    els.choose.focus();
  });
  els.bulkButton.addEventListener("click", openBulkEdit);

  els.more.addEventListener("click", () => {
    const firstNew = visibleCount(filterPhotos(photos, state).length, PAGE_SIZE, pages);
    pages++;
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

async function load() {
  const run = ++generation;
  loading = true;
  if (!photos.length) {
    els.count.textContent = "";
    els.more.hidden = true;
    els.grid.replaceChildren(listItem(stateMessage({ title: "Loading your photos...", icon: "photo" })));
  }

  const { data, error } = await db
    .from("photos")
    .select(`id, storage_path, created_at, title, description, is_favorite, photo_metadata(${METADATA_COLUMNS})`)
    .order("created_at", { ascending: false });

  if (run !== generation) return;
  loading = false;

  if (error) {
    console.error("Photo list error:", error);
    els.count.textContent = "";
    els.grid.replaceChildren(listItem(stateMessage({
      title: "Couldn't load your photos",
      message: "Please check the internet connection and try again.",
      icon: "photo"
    })));
    return;
  }

  photos = (data || []).map(row => {
    const { photo_metadata: _, ...photo } = row;
    return { ...photo, meta: metaOf(row) };
  });
  loaded = true;
  render();
  renderCheckCard();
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

function labelFor(photo) {
  const parts = [photo.title || "Photo"];
  const taken = formatTaken(photo.meta);
  if (taken) parts.push(`taken ${taken}`);
  else {
    const day = formatDay(photo.created_at);
    if (day) parts.push(`added ${day}`);
  }
  return parts.join(", ");
}

async function render() {
  if (!els || loading) return;
  const run = generation;
  const shown = filterPhotos(photos, state);
  const count = visibleCount(shown.length, PAGE_SIZE, pages);
  const visible = shown.slice(0, count);

  if (!photos.length) {
    els.count.textContent = "";
    els.more.hidden = true;
    els.takenNote.hidden = true;
    els.grid.replaceChildren(listItem(stateMessage({
      title: "No photos yet",
      message: "Tap “Add photos” to choose one photo or lots at once.",
      icon: "photo"
    })));
    return;
  }

  if (!shown.length) {
    els.count.textContent = "No favorites yet.";
    els.more.hidden = true;
    els.takenNote.hidden = true;
    els.grid.replaceChildren(listItem(stateMessage({
      title: "No favorites yet",
      message: "Open a photo and tap the heart to make it a favorite.",
      icon: "heart"
    })));
    return;
  }

  els.count.textContent = state.favoritesOnly
    ? `${plural(shown.length, "favorite photo")} of ${photos.length}`
    : plural(shown.length, "photo");

  // Be clear that undated photos are at the end, not mixed in by upload date.
  if (state.order.startsWith("taken-")) {
    const undated = shown.filter(photo => !photo.meta?.taken_local).length;
    els.takenNote.hidden = undated === 0;
    els.takenNote.textContent = undated === shown.length
      ? "None of these photos has a known date yet, so they're shown newest added first."
      : `${plural(undated, "photo")} with no known date ${undated === 1 ? "is" : "are"} at the end.`;
  } else {
    els.takenNote.hidden = true;
  }

  const existing = new Map(
    [...els.grid.querySelectorAll("button[data-id]")].map(b => [b.dataset.id, b.closest("li")])
  );
  els.grid.replaceChildren(...visible.map(photo => tile(photo, existing.get(photo.id))));

  const remaining = shown.length - count;
  els.more.hidden = remaining <= 0;
  els.more.textContent = remaining > 0
    ? `Show more photos (${remaining} more)`
    : "Show more photos";

  const needLinks = visible.filter(photo => !els.grid
    .querySelector(`button[data-id="${photo.id}"] img`)?.getAttribute("src"));
  if (!needLinks.length) return;

  let urls;
  try {
    urls = await signedUrls(needLinks.map(photo => photo.storage_path));
  } catch (error) {
    console.error("Photo link error:", error);
    if (run === generation) {
      toast("Couldn't load some photos. Please try again.", { tone: "error" });
    }
    return;
  }
  if (run !== generation || !els) return;

  for (const photo of needLinks) {
    const img = els.grid.querySelector(`button[data-id="${photo.id}"] img`);
    const url = urls.get(photo.storage_path);
    if (img && url) img.src = url;
  }
}

function tile(photo, reuse) {
  const li = reuse || document.createElement("li");
  let button = li.querySelector("button");

  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "photo-tile";
    button.dataset.id = photo.id;

    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("load", () => button.classList.add("loaded"));
    img.addEventListener("error", () => button.classList.add("broken"));

    const badge = document.createElement("span");
    badge.className = "tile-favorite";
    badge.innerHTML = iconSvg("heart", 20);

    const check = document.createElement("span");
    check.className = "tile-check";
    check.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    button.append(img, badge, check);
    li.append(button);
  }

  button.querySelector(".tile-favorite").hidden = !photo.is_favorite;
  button.classList.toggle("choosing", choosing);
  if (choosing) {
    button.setAttribute("aria-pressed", String(chosen.has(photo.id)));
    button.setAttribute("aria-label", `Choose ${labelFor(photo)}`);
  } else {
    button.removeAttribute("aria-pressed");
    button.setAttribute("aria-label", `Open ${labelFor(photo)}${photo.is_favorite ? " (favorite)" : ""}`);
  }
  return li;
}


// ------------------------------------------------------------
// Viewer
// ------------------------------------------------------------

function openAt(id) {
  const shown = filterPhotos(photos, state);
  const index = shown.findIndex(photo => photo.id === id);
  if (index < 0) return;

  openGallery({
    items: shown,
    index,
    resolveUrl: photo => signedUrl(photo.storage_path),
    onFavorite: saveFavorite,
    onSaveDetails: saveDetails,
    onDelete: deletePhoto,
    returnFocusFor: photo => {
      const list = filterPhotos(photos, state);
      const position = list.findIndex(p => p.id === photo?.id);
      if (position >= 0 && position >= visibleCount(list.length, PAGE_SIZE, pages)) {
        pages = Math.ceil((position + 1) / PAGE_SIZE);
      }
      render();
      return els?.grid.querySelector(`button[data-id="${photo?.id}"]`) || els?.add;
    }
  });
}

// Remove the photo's record first (its date and place go with it), then
// the file. If only the file removal fails, nothing shows the photo any
// more and the leftover file stays private.
async function deletePhoto(photo) {
  const { data, error } = await db.from("photos").delete().eq("id", photo.id).select("id");
  if (error || !data?.length) {
    console.error("Photo delete error:", error || "no row deleted");
    return false;
  }
  const { error: fileError } = await db.storage.from(PHOTO_BUCKET).remove([photo.storage_path]);
  if (fileError) console.warn("Photo file left in storage:", fileError);

  photos = photos.filter(p => p.id !== photo.id);
  chosen.delete(photo.id);
  render();
  emit("photos-changed", { source: "photos" });
  return true;
}

async function saveFavorite(photo, value) {
  const { error } = await db
    .from("photos")
    .update({ is_favorite: value })
    .eq("id", photo.id);

  if (error) {
    console.error("Photo favorite error:", error);
    return false;
  }
  photo.is_favorite = value;
  return true;
}

async function saveDetails(photo, { title, description, meta }) {
  if (title !== photo.title || description !== photo.description) {
    const { error } = await db
      .from("photos")
      .update({ title, description })
      .eq("id", photo.id);
    if (error) {
      console.error("Photo details error:", error);
      return false;
    }
    photo.title = title;
    photo.description = description;
  }

  if (meta && Object.keys(meta).length) {
    try {
      photo.meta = await saveMeta(photo.id, photo.meta, meta);
    } catch (error) {
      console.error("Photo date/place error:", error);
      return false;
    }
  }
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
  const targets = photos.filter(photo => chosen.has(photo.id));
  let saved = 0;
  let failed = 0;
  for (const photo of targets) {
    try {
      photo.meta = await saveMeta(photo.id, photo.meta, result.fields);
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
  if (loaded && source !== "photos") load();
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
    state = { order: "newest", favoritesOnly: false };
    pages = 1;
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
