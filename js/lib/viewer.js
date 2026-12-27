// ============================================================
// FULLSCREEN PHOTO VIEWER
// Simple mode (Home): one picture.
// Gallery mode (Photos): Previous/Next, swipe, arrow keys,
// favorite, and an optional title and description.
// Tapping the dark backdrop or pressing Escape closes it.
// ============================================================

import { openDialog, confirmDialog } from "./ui.js";
import { optionalText, formatDay } from "./collections.js";
import { formatTaken, formatPlace } from "./memory-dates.js";
import { createWhenWhereFields } from "./when-where.js";

const viewer = document.getElementById("photo-viewer");
const stage = viewer.querySelector(".photo-viewer-stage");
const image = document.getElementById("enlarged-photo");
const loading = document.getElementById("viewer-loading");
const closeButton = document.getElementById("close-photo-viewer");
const counter = document.getElementById("viewer-counter");
const prevButton = document.getElementById("viewer-prev");
const nextButton = document.getElementById("viewer-next");
const info = document.getElementById("viewer-info");
const caption = document.getElementById("viewer-caption");
const titleText = document.getElementById("viewer-title");
const descriptionText = document.getElementById("viewer-description");
const favoriteButton = document.getElementById("viewer-favorite");
const editButton = document.getElementById("viewer-edit");
const deleteButton = document.getElementById("viewer-delete");
const actions = viewer.querySelector(".viewer-actions");
const form = document.getElementById("viewer-details-form");
const titleInput = document.getElementById("viewer-title-input");
const descriptionInput = document.getElementById("viewer-description-input");
const formError = document.getElementById("viewer-details-error");
const cancelButton = document.getElementById("viewer-details-cancel");
const viewerStatus = document.getElementById("viewer-status");
const whenText = document.getElementById("viewer-when");
const whereText = document.getElementById("viewer-where");
const addedText = document.getElementById("viewer-added");
const whenWhere = createWhenWhereFields({ mode: "single" });
document.getElementById("viewer-when-where").append(whenWhere.el);

let gallery = null;  // { items, index, resolveUrl, onFavorite, onSaveDetails, onDelete, returnFocusFor }
let showToken = 0;


// ------------------------------------------------------------
// Opening and closing
// ------------------------------------------------------------

function setGalleryControls(visible) {
  counter.hidden = !visible;
  prevButton.hidden = !visible;
  nextButton.hidden = !visible;
  info.hidden = !visible;
}

export function openViewer({ src, alt = "An enlarged memory", returnFocus }) {
  if (!src) return;
  gallery = null;
  setGalleryControls(false);
  deleteButton.hidden = true;
  loading.hidden = true;
  image.hidden = false;
  image.src = src;
  image.alt = alt;
  document.body.classList.add("photo-viewer-open");
  openDialog(viewer, { returnFocus });
  closeButton.focus();
}

export function openGallery({
  items, index = 0, resolveUrl, onFavorite, onSaveDetails, onDelete, returnFocusFor
}) {
  if (!items?.length) return;
  gallery = { items: [...items], index, resolveUrl, onFavorite, onSaveDetails, onDelete, returnFocusFor };
  setGalleryControls(true);
  deleteButton.hidden = !onDelete;
  document.body.classList.add("photo-viewer-open");
  // Focus returns to the last photo viewed (see the close handler).
  openDialog(viewer, { returnFocus: false });
  showItem(index);
  closeButton.focus();
}

export function closeViewer() {
  if (viewer.open) viewer.close();
}

export function isViewerOpen() {
  return viewer.open;
}

let deletedLast = false;

viewer.addEventListener("close", () => {
  showToken++;
  const returnTo = gallery?.returnFocusFor?.(deletedLast ? null : gallery.items[gallery.index]);
  deletedLast = false;
  gallery = null;
  image.removeAttribute("src");
  image.alt = "";
  closeForm();
  document.body.classList.remove("photo-viewer-open");
  if (returnTo && document.contains(returnTo)) returnTo.focus();
});

closeButton.addEventListener("click", closeViewer);

// A click on the dark area around the picture closes the viewer.
viewer.addEventListener("click", event => {
  if (event.target === viewer || event.target === stage) closeViewer();
});


// ------------------------------------------------------------
// Gallery: showing a photo
// ------------------------------------------------------------

function describe(item, index, total) {
  return item.title
    ? `${item.title} (photo ${index + 1} of ${total})`
    : `Photo ${index + 1} of ${total}`;
}

async function showItem(index) {
  if (!gallery) return;
  const total = gallery.items.length;
  gallery.index = (index + total) % total;
  const item = gallery.items[gallery.index];
  const token = ++showToken;

  closeForm();
  viewerStatus.textContent = "";
  renderInfo();
  counter.textContent = `${gallery.index + 1} of ${total}`;
  prevButton.disabled = total < 2;
  nextButton.disabled = total < 2;

  image.hidden = true;
  loading.textContent = "Loading...";
  loading.hidden = false;

  let src = null;
  try {
    src = await gallery.resolveUrl(item);
  } catch (error) {
    console.error("Viewer link error:", error);
  }
  if (token !== showToken) return;

  if (!src) {
    loading.textContent = "Couldn't open this photo.";
    return;
  }

  image.onload = () => {
    if (token !== showToken) return;
    loading.hidden = true;
    image.hidden = false;
  };
  image.onerror = () => {
    if (token !== showToken) return;
    loading.textContent = "Couldn't display this photo.";
  };
  image.alt = describe(item, gallery.index, total);
  image.src = src;

  preload(gallery.index + 1);
}

// Warm up the next picture so Next feels instant.
async function preload(index) {
  if (!gallery || gallery.items.length < 2) return;
  const item = gallery.items[index % gallery.items.length];
  try {
    const src = await gallery.resolveUrl(item);
    if (src) new Image().src = src;
  } catch {
    // Not important; it will load when shown.
  }
}

function renderInfo() {
  if (!gallery) return;
  const item = gallery.items[gallery.index];
  titleText.textContent = item.title || "";
  titleText.hidden = !item.title;
  descriptionText.textContent = item.description || "";
  descriptionText.hidden = !item.description;

  // When / where, always saying where the information came from.
  const meta = item.meta;
  const when = formatTaken(meta);
  whenText.textContent = when
    ? `Taken ${when}${meta.date_source === "exif" ? " · from the photo" : " · added by you"}`
    : "Date taken: not known";
  const where = formatPlace(meta);
  whereText.textContent = where
    ? `${where}${meta.place_source === "gps" ? " · from the photo" : " · added by you"}`
    : "Place: not known";
  const added = formatDay(item.created_at);
  addedText.textContent = added ? `Added to Vivvy's Glimmers on ${added}` : "";
  caption.hidden = false;

  favoriteButton.setAttribute("aria-pressed", String(Boolean(item.is_favorite)));
  favoriteButton.querySelector("span").textContent =
    item.is_favorite ? "Favorite" : "Add to favorites";
  editButton.textContent = "Edit details";
}

export function step(delta) {
  if (gallery && gallery.items.length > 1) showItem(gallery.index + delta);
}

prevButton.addEventListener("click", () => step(-1));
nextButton.addEventListener("click", () => step(1));

viewer.addEventListener("keydown", event => {
  if (!gallery || !form.hidden) return;
  if (event.target.closest("input, textarea")) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
  if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
});

// Swipe left/right on a touch screen.
let swipeStart = null;
stage.addEventListener("pointerdown", event => {
  if (gallery && event.pointerType !== "mouse") {
    swipeStart = { x: event.clientX, y: event.clientY };
  }
});
stage.addEventListener("pointerup", event => {
  if (!swipeStart) return;
  const dx = event.clientX - swipeStart.x;
  const dy = event.clientY - swipeStart.y;
  swipeStart = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    step(dx < 0 ? 1 : -1);
  }
});
stage.addEventListener("pointercancel", () => { swipeStart = null; });


// ------------------------------------------------------------
// Gallery: favorite and details
// ------------------------------------------------------------

favoriteButton.addEventListener("click", async () => {
  if (!gallery) return;
  const item = gallery.items[gallery.index];
  favoriteButton.disabled = true;
  viewerStatus.textContent = "";
  const value = !item.is_favorite;
  const ok = await gallery.onFavorite(item, value);
  favoriteButton.disabled = false;
  renderInfo();
  viewerStatus.textContent = ok
    ? (value ? "Added to favorites ♡" : "Removed from favorites")
    : "Couldn't change the favorite. Please try again.";
});

function closeForm() {
  form.hidden = true;
  formError.textContent = "";
  actions.hidden = false;
  caption.hidden = false;
}

editButton.addEventListener("click", () => {
  if (!gallery) return;
  const item = gallery.items[gallery.index];
  titleInput.value = item.title || "";
  descriptionInput.value = item.description || "";
  whenWhere.set(item.meta);
  formError.textContent = "";
  actions.hidden = true;
  caption.hidden = true;
  form.hidden = false;
  titleInput.focus();
});

cancelButton.addEventListener("click", () => {
  closeForm();
  editButton.focus();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!gallery) return;
  const item = gallery.items[gallery.index];
  const save = form.querySelector('button[type="submit"]');
  save.disabled = true;
  formError.textContent = "";

  const whenWhereResult = whenWhere.read();
  if (whenWhereResult.error) {
    save.disabled = false;
    formError.textContent = whenWhereResult.error;
    return;
  }

  const ok = await gallery.onSaveDetails(item, {
    title: optionalText(titleInput.value),
    description: optionalText(descriptionInput.value),
    meta: whenWhereResult.fields
  });

  save.disabled = false;
  if (!ok) {
    formError.textContent = "Couldn't save the details. Please try again.";
    return;
  }
  closeForm();
  renderInfo();
  image.alt = describe(item, gallery.index, gallery.items.length);
  editButton.focus();
});

// ------------------------------------------------------------
// Gallery: delete (always asks first)
// ------------------------------------------------------------

deleteButton.addEventListener("click", async () => {
  if (!gallery?.onDelete) return;
  const item = gallery.items[gallery.index];
  const confirmed = await confirmDialog({
    title: "Delete this photo?",
    message: "It will be removed from Vivvy's Glimmers for good, along with its title, date and place. This can't be undone.",
    confirmLabel: "Delete photo",
    cancelLabel: "Keep it",
    danger: true,
    returnFocus: deleteButton
  });
  if (!confirmed || !gallery) return;

  deleteButton.disabled = true;
  viewerStatus.textContent = "Deleting...";
  const ok = await gallery.onDelete(item);
  deleteButton.disabled = false;
  if (!gallery) return;

  if (!ok) {
    viewerStatus.textContent = "Couldn't delete the photo. Please try again.";
    deleteButton.focus();
    return;
  }

  gallery.items.splice(gallery.index, 1);
  if (!gallery.items.length) {
    deletedLast = true;
    closeViewer();
    return;
  }
  await showItem(Math.min(gallery.index, gallery.items.length - 1));
  viewerStatus.textContent = "The photo was deleted.";
  (nextButton.disabled ? closeButton : nextButton).focus();
});

// Escape while editing closes the form, not the whole viewer.
viewer.addEventListener("cancel", event => {
  if (!form.hidden) {
    event.preventDefault();
    closeForm();
    editButton.focus();
  }
});
