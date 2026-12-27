// ============================================================
// PHOTOS — gallery of every photo, 24 at a time, with the
// fullscreen viewer, favorites, and optional titles/descriptions.
// ============================================================

import { db } from "../supabase.js";
import { filterPhotos, visibleCount, formatDay, plural } from "../lib/collections.js";
import { stateMessage, iconSvg, toast } from "../lib/ui.js";
import { signedUrls, signedUrl } from "../lib/photo-urls.js";
import { openGallery } from "../lib/viewer.js";
import { openPhotoPicker } from "../lib/add-dialog.js";
import { on } from "../lib/events.js";

export const PAGE_SIZE = 24;

const root = document.querySelector('[data-view="photos"]');
const body = root.querySelector(".view-body");

let photos = [];
let state = { order: "newest", favoritesOnly: false };
let pages = 1;
let loaded = false;
let loading = false;
let generation = 0;
let els = null;


// ------------------------------------------------------------
// Page skeleton
// ------------------------------------------------------------

function build() {
  body.innerHTML = `
    <div class="toolbar">
      <button type="button" class="toolbar-add" data-action="add">
        ${iconSvg("plus")}<span>Add photos</span>
      </button>
      <div class="toolbar-row">
        <div class="segmented" role="group" aria-label="Order">
          <button type="button" data-order="newest" aria-pressed="true">Newest first</button>
          <button type="button" data-order="oldest" aria-pressed="false">Oldest first</button>
        </div>
        <button type="button" class="toggle" data-action="favorites" aria-pressed="false">
          ${iconSvg("heart")}<span>Favorites only</span>
        </button>
      </div>
    </div>
    <p class="list-count" role="status" aria-live="polite"></p>
    <ul class="photo-grid" role="list"></ul>
    <div class="grid-more">
      <button type="button" class="button-secondary" data-action="more" hidden>Show more photos</button>
    </div>`;

  els = {
    count: body.querySelector(".list-count"),
    grid: body.querySelector(".photo-grid"),
    more: body.querySelector('[data-action="more"]'),
    favorites: body.querySelector('[data-action="favorites"]'),
    add: body.querySelector('[data-action="add"]')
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

  els.more.addEventListener("click", () => {
    const firstNew = visibleCount(filterPhotos(photos, state).length, PAGE_SIZE, pages);
    pages++;
    render();
    // Put focus on the first newly shown photo.
    els.grid.children[firstNew]?.querySelector("button")?.focus();
  });

  els.grid.addEventListener("click", event => {
    const button = event.target.closest("button[data-id]");
    if (button) openAt(button.dataset.id);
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
    .select("id, storage_path, created_at, title, description, is_favorite")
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

  photos = data || [];
  loaded = true;
  render();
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
  if (photo.title) return photo.title;
  const day = formatDay(photo.created_at);
  return day ? `Photo added ${day}` : "Photo";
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

  // Reuse existing tiles so pictures don't flash when adding more.
  const existing = new Map(
    [...els.grid.querySelectorAll("button[data-id]")].map(b => [b.dataset.id, b.closest("li")])
  );
  els.grid.replaceChildren(...visible.map(photo => tile(photo, existing.get(photo.id))));

  const remaining = shown.length - count;
  els.more.hidden = remaining <= 0;
  els.more.textContent = remaining > 0
    ? `Show more photos (${remaining} more)`
    : "Show more photos";

  // Sign links for the tiles on screen, in one request.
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

    button.append(img, badge);
    li.append(button);
  }

  button.setAttribute("aria-label", `Open ${labelFor(photo)}${photo.is_favorite ? " (favorite)" : ""}`);
  button.querySelector(".tile-favorite").hidden = !photo.is_favorite;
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
    returnFocusFor: photo => {
      // Show enough pages to include the last photo viewed, then focus it.
      const list = filterPhotos(photos, state);
      const position = list.findIndex(p => p.id === photo?.id);
      if (position >= 0 && position >= visibleCount(list.length, PAGE_SIZE, pages)) {
        pages = Math.ceil((position + 1) / PAGE_SIZE);
      }
      render();
      return els?.grid.querySelector(`button[data-id="${photo?.id}"]`) || els?.favorites;
    }
  });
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

async function saveDetails(photo, { title, description }) {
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
  return true;
}

// New photos from the Add dialog.
on("photos-changed", () => {
  if (loaded) load();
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
    els = null;
    body.replaceChildren();
  }
};
