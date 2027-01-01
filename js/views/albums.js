// ============================================================
// ALBUMS — every album, and the photos inside one (#/albums/<id>).
// Albums only ever hold links to photos: removing a photo from an
// album, or deleting the album, never deletes the photo.
// ============================================================

import { api, awsReady, awsState, importsOpen, startAws } from "../lib/aws/api.js";
import { isDemo } from "../lib/aws/session.js";
import { ALBUM_ORDERS, albumPage, allAlbums, coverPhotos, sortAlbums } from "../lib/albums-data.js";
import { chooseAlbum } from "../lib/album-picker.js";
import { matchesSearch, plural } from "../lib/collections.js";
import { emit, on } from "../lib/events.js";
import { openImport } from "../lib/import/dialog.js";
import { deletePhoto, originalUrl, pictures, pictureUrl, refOf, saveDetails, saveFavorite } from "../lib/photo-provider.js";
import { drawTiles, fillTiles } from "../lib/photo-tiles.js";
import { confirmDialog, iconSvg, openDialog, setBusy, stateMessage, toast } from "../lib/ui.js";
import { openGallery } from "../lib/viewer.js";

const PAGE_SIZE = 24;
const PHOTO_ORDERS = [["newest", "Recently added"], ["oldest", "First added"], ["taken-newest", "Taken: newest"], ["taken-oldest", "Taken: oldest"]];

const root = document.querySelector('[data-view="albums"]');
const body = root.querySelector(".view-body");
const heading = root.querySelector(".view-heading");

let user = null;
let generation = 0;
let albums = [];
let albumOrder = "recent";
let search = "";
let shownAlbums = 48;
let open = null; // the album on screen: { album, order, photos, missing, next, choosing, chosen }
let els = null;

const openId = () => (location.hash.match(/^#\/albums\/([0-9a-f-]{36})$/) || [])[1] || null;
const problem = error => toast(error.message || "Something went wrong. Please try again.", { tone: "error" });
const find = selector => body.querySelector(selector);
const pick = selector => Object.fromEntries([...body.querySelectorAll(selector)].map(el => [el.dataset.action, el]));
const message = (title, text, icon = "album") => {
  const li = document.createElement("li");
  li.className = "grid-message";
  li.append(stateMessage({ title, message: text, icon }));
  return li;
};
const orderButtons = (orders, chosen, label) => `
  <div class="segmented ${orders.length === 4 ? "segmented-4" : "segmented-3"}" role="group" aria-label="${label}">
    ${orders.map(([value, text]) => `<button type="button" data-order="${value}" aria-pressed="${value === chosen}">${text}</button>`).join("")}
  </div>`;
function onOrder(change) {
  body.querySelectorAll("[data-order]").forEach(button => button.addEventListener("click", () => {
    body.querySelectorAll("[data-order]").forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    change(button.dataset.order);
  }));
}


// ------------------------------------------------------------
// Which screen?
// ------------------------------------------------------------

async function route({ focus = false } = {}) {
  const run = ++generation;
  open = null;
  els = null;
  root.classList.remove("is-choosing");
  await awsReady();
  if (run !== generation || !user) return;

  if (awsState() !== "ready") {
    heading.textContent = "Albums";
    const off = awsState() === "off";
    body.replaceChildren(stateMessage({
      icon: "album", title: off ? (isDemo(user) ? "Albums aren't part of the demo" : "Coming soon ♡") : "Couldn't open your albums",
      message: off ? (isDemo(user) ? "With a real account, this is where photos are gathered into albums." : "Soon you'll be able to gather photos into albums.")
        : "Your photos are safe. Please check the internet connection and try again."
    }));
    if (!off) {
      const again = document.createElement("button");
      again.type = "button";
      again.textContent = "Try again";
      again.addEventListener("click", () => { startAws(user); route(); });
      body.append(again);
    }
    return;
  }
  const id = openId();
  if (id) await showAlbum(id, run);
  else await showList(run);
  if (focus && run === generation) heading.focus({ preventScroll: true });
}

window.addEventListener("hashchange", () => {
  if (user && !root.hidden && /^#\/albums(\/|$)/.test(location.hash)) {
    window.scrollTo(0, 0);
    route({ focus: true });
  }
});


// ------------------------------------------------------------
// All albums
// ------------------------------------------------------------

async function showList(run) {
  heading.textContent = "Albums";
  body.innerHTML = `
    <div class="album-actions">
      <button type="button" data-action="import">${iconSvg("plus")}<span>Bulk upload</span></button>
      <button type="button" class="button-secondary" data-action="create">New album</button>
    </div>
    <p class="list-note" data-paused hidden>Adding new photos is paused right now. Everything you've saved is still here.</p>
    <div class="album-tools">
      <div class="search-field"><label for="album-search">Find an album</label>
        <input id="album-search" type="search" autocomplete="off"></div>
      ${orderButtons(ALBUM_ORDERS, albumOrder, "Order")}
    </div>
    <p class="list-count" role="status" aria-live="polite"></p>
    <ul class="album-grid" role="list"></ul>
    <div class="grid-more"><button type="button" class="button-secondary" data-action="more" hidden>Show more albums</button></div>`;
  els = { ...pick("[data-action]"), grid: find(".album-grid"), count: find(".list-count"), search: find("#album-search") };
  els.import.disabled = !importsOpen();
  find("[data-paused]").hidden = importsOpen();
  els.import.addEventListener("click", () => openImport({ opener: els.import }));
  els.create.addEventListener("click", createAlbum);
  els.search.value = search;
  els.search.addEventListener("input", () => { search = els.search.value; shownAlbums = 48; drawList(); });
  els.more.addEventListener("click", () => {
    const first = shownAlbums;
    shownAlbums += 48;
    drawList();
    els.grid.children[first]?.querySelector("a")?.focus();
  });
  onOrder(order => { albumOrder = order; drawList(); });
  if (albums.length) drawList();
  else els.grid.replaceChildren(message("Loading your albums...", ""));
  await loadList(run);
}

async function loadList(run = generation) {
  try {
    const found = await allAlbums();
    if (run !== generation) return;
    albums = found;
    drawList();
  } catch (error) {
    if (run !== generation || !els) return;
    console.error("Album list error:", error.code);
    els.grid.replaceChildren(message("Couldn't load your albums", "Please check the internet connection and try again."));
  }
}

async function drawList() {
  if (!els?.grid || open) return;
  const run = generation;
  const matches = sortAlbums(albums.filter(album => matchesSearch(album.name, search)), albumOrder);
  const visible = matches.slice(0, shownAlbums);
  els.count.textContent = !albums.length ? "" : search.trim() ? `Showing ${plural(matches.length, "album")} of ${albums.length}` : plural(albums.length, "album");
  els.more.hidden = matches.length <= visible.length;
  if (!visible.length) {
    els.grid.replaceChildren(albums.length ? message("Nothing found", "Try a different word.")
      : message("No albums yet", "Bulk upload photos from your phone, or make a new album."));
    return;
  }
  els.grid.replaceChildren(...visible.map(album => {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.className = "album-card";
    link.href = `#/albums/${album.id}`;
    link.dataset.album = album.id;
    const cover = document.createElement("span");
    cover.className = "album-cover";
    cover.innerHTML = iconSvg("album", 40);
    const name = document.createElement("strong");
    name.textContent = album.name;
    const count = document.createElement("span");
    count.className = "album-count";
    count.textContent = plural(album.count, "photo");
    link.append(cover, name, count);
    li.append(link);
    return li;
  }));

  try {
    const covers = await coverPhotos(visible);
    const found = await pictures([...covers.values()]);
    if (run !== generation || !els?.grid) return;
    for (const album of visible) {
      const url = found.get(covers.get(album.cover)?.id)?.url;
      const cover = els.grid.querySelector(`[data-album="${album.id}"] .album-cover`);
      if (!url || !cover) continue;
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => img.remove());
      img.src = url;
      cover.append(img);
    }
  } catch (error) {
    console.warn("Album covers:", error.code || error);
  }
}


// ------------------------------------------------------------
// Naming (new album, or a new name)
// ------------------------------------------------------------

const nameDialog = document.getElementById("album-name-dialog");
const nameForm = nameDialog.querySelector("form");
const nameTitle = document.getElementById("album-name-title");
const nameInput = document.getElementById("album-name-input");
const nameError = nameDialog.querySelector(".form-error");
const nameSave = nameForm.querySelector('button[type="submit"]');
let onName = null;

function askName({ title, value = "", label, save, returnFocus }) {
  nameTitle.textContent = title;
  nameInput.value = value;
  nameSave.textContent = label;
  nameError.textContent = "";
  onName = save;
  openDialog(nameDialog, { returnFocus });
  nameInput.focus();
  nameInput.select();
}
nameDialog.querySelector("[data-cancel]").addEventListener("click", () => nameDialog.close());
nameForm.addEventListener("submit", async event => {
  event.preventDefault();
  const name = nameInput.value.trim();
  if (!name) { nameError.textContent = "Please type a name."; nameInput.focus(); return; }
  setBusy(nameSave, true, "Saving...");
  nameError.textContent = "";
  try {
    await onName(name);
    nameDialog.close();
  } catch (error) { nameError.textContent = error.message; }
  setBusy(nameSave, false);
});

function createAlbum() {
  const token = crypto.randomUUID();
  askName({
    title: "New album", label: "Make album", returnFocus: els.create,
    save: async name => {
      const { album } = await api.createAlbum(name, `${token}:${name}`);
      albums = [album, ...albums.filter(a => a.id !== album.id)];
      location.hash = `#/albums/${album.id}`;
    }
  });
}


// ------------------------------------------------------------
// One album
// ------------------------------------------------------------

async function showAlbum(id, run) {
  const known = albums.find(album => album.id === id);
  heading.textContent = known?.name || "Album";
  body.replaceChildren(stateMessage({ title: "Opening the album...", icon: "album" }));
  let album;
  try { ({ album } = await api.album(id)); } catch (error) {
    if (run !== generation) return;
    const back = document.createElement("a");
    back.className = "button-link";
    back.href = "#/albums";
    back.textContent = "See all albums";
    body.replaceChildren(stateMessage({
      icon: "album", title: error.status === 404 ? "That album isn't here anymore" : "Couldn't open this album",
      message: error.status === 404 ? "Its photos are still in Photos." : error.message
    }), back);
    return;
  }
  if (run !== generation) return;
  heading.textContent = album.name;
  open = { album, order: "newest", photos: [], missing: [], next: null, choosing: false, chosen: new Set() };

  body.innerHTML = `
    <a class="back-link" href="#/albums">‹ All albums</a>
    <div class="album-actions">
      <button type="button" data-action="add">${iconSvg("plus")}<span>Bulk upload</span></button>
      <button type="button" class="toggle" data-action="choose" aria-pressed="false">Choose photos</button>
      <button type="button" class="button-secondary" data-action="rename">Rename</button>
      <button type="button" class="button-secondary" data-action="delete">Delete album</button>
    </div>
    ${orderButtons(PHOTO_ORDERS, "newest", "Order")}
    <p class="list-count" role="status" aria-live="polite"></p>
    <div class="list-note" data-missing hidden><p></p><button type="button" class="button-secondary" data-action="tidy">Tidy up</button></div>
    <ul class="photo-grid" role="list"></ul>
    <div class="grid-more"><button type="button" class="button-secondary" data-action="more" hidden>Show more photos</button></div>
    <div class="choose-bar choose-bar-album" data-choose-bar hidden>
      <p class="choose-count" role="status" aria-live="polite"></p>
      <button type="button" data-action="copy" disabled>Add to another album</button>
      <button type="button" data-action="move" disabled>Move to an album</button>
      <button type="button" data-action="cover" disabled>Use as cover</button>
      <button type="button" data-action="remove" disabled>Remove from album</button>
      <button type="button" class="button-secondary" data-action="done">Done</button>
    </div>`;
  els = { ...pick("[data-action]"), grid: find(".photo-grid"), count: find(".list-count"), missing: find("[data-missing]"), bar: find("[data-choose-bar]"), chosen: find(".choose-count") };
  els.add.disabled = !importsOpen();
  els.add.addEventListener("click", () => openImport({ opener: els.add, album: open.album }));
  els.rename.addEventListener("click", () => askName({
    title: "Rename album", value: open.album.name, label: "Save name", returnFocus: els.rename,
    save: async name => {
      open.album = (await api.editAlbum(open.album.id, { name })).album;
      heading.textContent = open.album.name;
      toast("The album has a new name ♡", { tone: "success" });
    }
  }));
  els.delete.addEventListener("click", deleteAlbum);
  els.choose.addEventListener("click", () => setChoosing(!open.choosing));
  els.done.addEventListener("click", () => { setChoosing(false); els.choose.focus(); });
  els.copy.addEventListener("click", () => toAnother(false));
  els.move.addEventListener("click", () => toAnother(true));
  els.cover.addEventListener("click", setCover);
  els.remove.addEventListener("click", removeChosen);
  els.tidy.addEventListener("click", tidy);
  els.more.addEventListener("click", async () => {
    const first = open.photos.length;
    setBusy(els.more, true, "Loading...");
    await loadMore().catch(problem);
    if (!els?.more) return;
    setBusy(els.more, false);
    drawAlbum();
    els.grid.children[first]?.querySelector("button")?.focus();
  });
  onOrder(order => { open.order = order; reloadAlbum(); });
  els.grid.addEventListener("click", event => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    if (!open.choosing) return openViewerAt(button.dataset.id);
    const { chosen } = open;
    if (!chosen.delete(button.dataset.id)) chosen.add(button.dataset.id);
    button.setAttribute("aria-pressed", String(chosen.has(button.dataset.id)));
    drawChosen();
  });
  await reloadAlbum();
}

// Load a page, skipping over pages where every photo has since been deleted.
async function loadMore(count = PAGE_SIZE) {
  const mine = open;
  const { order } = mine;
  const goal = mine.photos.length + count;
  do {
    const page = await albumPage(mine.album.id, { order, cursor: mine.next, limit: Math.min(60, goal - mine.photos.length) });
    if (mine !== open || order !== mine.order) return;
    const have = new Set(mine.photos.map(photo => photo.id));
    mine.photos.push(...page.photos.filter(photo => !have.has(photo.id)));
    mine.missing.push(...page.missing);
    mine.next = page.next;
  } while (mine.next && mine.photos.length < goal);
}

async function reloadAlbum({ keep = PAGE_SIZE } = {}) {
  const mine = open;
  Object.assign(mine, { photos: [], missing: [], next: null });
  if (!els.grid.querySelector("button")) els.grid.replaceChildren(message("Loading photos...", "", "photo"));
  try {
    const [{ album }] = await Promise.all([api.album(mine.album.id), loadMore(keep)]);
    if (mine !== open) return;
    mine.album = album;
    drawAlbum();
  } catch (error) {
    if (mine !== open) return;
    els.grid.replaceChildren(message("Couldn't load these photos", error.message, "photo"));
  }
}

function drawAlbum() {
  if (!open || !els?.grid) return;
  const mine = open;
  const gone = mine.missing.length;
  els.count.textContent = plural(mine.album.count, "photo");
  els.missing.hidden = !gone;
  els.missing.querySelector("p").textContent = `${plural(gone, "photo")} in this album ${gone === 1 ? "has" : "have"} since been deleted.`;
  els.more.hidden = !mine.next;
  els.choose.disabled = !mine.photos.length;
  if (!mine.photos.length) {
    els.grid.replaceChildren(message("This album is empty", "Tap “Bulk upload”, or open Photos and choose some to add here.", "photo"));
    return;
  }
  drawTiles(els.grid, mine.photos, mine);
  fillTiles(els.grid, mine.photos, () => mine === open).catch(() => toast("Couldn't load some photos. Please try again.", { tone: "error" }));
}

function openViewerAt(id) {
  const mine = open;
  const index = mine.photos.findIndex(photo => photo.id === id);
  if (index < 0) return;
  openGallery({
    items: mine.photos, index, total: () => Math.max(mine.album.count - mine.missing.length, mine.photos.length),
    loadMore: async () => { if (mine.next) await loadMore(); return { items: mine.photos, more: Boolean(mine.next) }; },
    hasMore: Boolean(mine.next),
    resolveUrl: pictureUrl, resolveOriginal: originalUrl, onFavorite: saveFavorite, onSaveDetails: saveDetails,
    onDelete: async photo => {
      if (!await deletePhoto(photo)) return false;
      mine.photos = mine.photos.filter(p => p.id !== photo.id);
      mine.album.count--;
      emit("photos-changed", { source: "albums" });
      return true;
    },
    returnFocusFor: photo => {
      if (mine !== open) return null;
      drawAlbum();
      return [...els.grid.querySelectorAll("button[data-id]")].find(b => b.dataset.id === photo?.id) || els.add;
    }
  });
}


// ------------------------------------------------------------
// Choosing several
// ------------------------------------------------------------

function setChoosing(value) {
  open.choosing = value;
  open.chosen = new Set();
  els.choose.setAttribute("aria-pressed", String(value));
  els.bar.hidden = !value;
  root.classList.toggle("is-choosing", value);
  drawChosen();
  drawAlbum();
}
function drawChosen() {
  const count = open.chosen.size;
  els.chosen.textContent = count ? `${plural(count, "photo")} chosen` : "Tap photos to choose them";
  for (const button of [els.copy, els.move, els.remove]) button.disabled = !count;
  els.cover.disabled = count !== 1;
}
const chosenRefs = () => open.photos.filter(photo => open.chosen.has(photo.id)).map(refOf);
async function inSteps(refs, run) {
  for (let i = 0; i < refs.length; i += 200) await run(refs.slice(i, i + 200));
}
async function afterChange(text, { leave = true } = {}) {
  const mine = open;
  const keep = Math.max(PAGE_SIZE, mine.photos.length);
  if (leave) setChoosing(false);
  toast(text, { tone: "success" });
  await reloadAlbum({ keep });
  if (mine === open) els.choose.focus();
}

async function toAnother(move) {
  const mine = open;
  const refs = chosenRefs();
  const button = move ? els.move : els.copy;
  const target = await chooseAlbum({
    heading: `${move ? "Move" : "Add"} ${plural(refs.length, "photo")} to...`, exclude: [mine.album.id], returnFocus: button
  });
  if (!target || mine !== open) return;
  try {
    await inSteps(refs, some => api.addToAlbum(target.id, some));
  } catch (error) { return problem(error); }
  // Only leave this album once they're safely in the other one.
  if (move) {
    try { await inSteps(refs, some => api.removeFromAlbum(mine.album.id, some)); } catch {
      return toast(`They're in “${target.name}” now, but are still here too. You can remove them from this album.`, { tone: "error" });
    }
  }
  if (mine === open) await afterChange(`${move ? "Moved" : "Added"} ${plural(refs.length, "photo")} to “${target.name}” ♡`);
}

async function removeChosen() {
  const mine = open;
  const refs = chosenRefs();
  if (!await confirmDialog({
    title: `Remove ${plural(refs.length, "photo")} from this album?`,
    message: "They stay in Photos, and in any other albums they're in.",
    confirmLabel: "Remove from album", cancelLabel: "Keep them here", returnFocus: els.remove
  }) || mine !== open) return;
  try {
    await inSteps(refs, some => api.removeFromAlbum(mine.album.id, some));
    await afterChange(`Removed ${plural(refs.length, "photo")} from the album. They're still in Photos.`);
  } catch (error) { problem(error); }
}

async function setCover() {
  const mine = open;
  try {
    mine.album = (await api.editAlbum(mine.album.id, { cover: chosenRefs()[0] })).album;
    if (mine !== open) return;
    setChoosing(false);
    els.choose.focus();
    toast("That's the album cover now ♡", { tone: "success" });
  } catch (error) { problem(error); }
}

async function tidy() {
  const mine = open;
  setBusy(els.tidy, true, "Tidying...");
  try {
    for (let i = 0; i < mine.missing.length; i += 60) await api.refreshLegacy(mine.missing.slice(i, i + 60));
    if (mine === open) await reloadAlbum({ keep: Math.max(PAGE_SIZE, mine.photos.length) });
  } catch (error) { problem(error); }
  if (els?.tidy) setBusy(els.tidy, false);
}

async function deleteAlbum() {
  const { album } = open;
  if (!await confirmDialog({
    title: `Delete the album “${album.name}”?`,
    message: `Only the album goes away. ${album.count ? `Its ${plural(album.count, "photo")} will still be in Photos.` : ""}`,
    confirmLabel: "Delete album", cancelLabel: "Keep it", danger: true, returnFocus: els.delete
  })) return;
  try {
    await api.deleteAlbum(album.id);
    albums = albums.filter(a => a.id !== album.id);
    toast(`The album “${album.name}” was deleted. Its photos are still in Photos.`, { tone: "success" });
    location.hash = "#/albums";
  } catch (error) { problem(error); }
}


// ------------------------------------------------------------
// View interface
// ------------------------------------------------------------

on("albums-changed", () => {
  if (!user || root.hidden || !els) return;
  if (open) { if (!open.choosing) reloadAlbum({ keep: Math.max(PAGE_SIZE, open.photos.length) }); } else loadList();
});

export const albumsView = {
  title: "Albums",
  async show(currentUser) {
    user = currentUser;
    await route();
  },
  reset() {
    generation++;
    user = null;
    albums = [];
    albumOrder = "recent";
    search = "";
    shownAlbums = 48;
    open = null;
    els = null;
    root.classList.remove("is-choosing");
    heading.textContent = "Albums";
    body.replaceChildren();
  }
};
