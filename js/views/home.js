// ============================================================
// HOME — today's glimmer and today's memory
// ============================================================

import { db } from "../supabase.js";
import { PHOTO_BUCKET, SIGNED_URL_SECONDS } from "../config.js";
import { pickDaily, ShuffleQueue } from "../lib/random.js";
import { openViewer } from "../lib/viewer.js";

const glimmerText = document.getElementById("daily-glimmer");
const glimmerHeading = document.getElementById("glimmer-heading");
const nextGlimmerButton = document.getElementById("next-glimmer-button");

const photoButton = document.getElementById("open-photo-button");
const photo = document.getElementById("daily-photo");
const photoMessage = document.getElementById("photo-message");
const nextPhotoButton = document.getElementById("next-photo-button");

// Same storage keys as v1, so today's picks survive the upgrade.
const GLIMMER_KEY = "vivvy-daily-glimmer";
const photoKey = userId => `vivvy-daily-photo-${userId}`;

const glimmers = new ShuffleQueue();
const photos = new ShuffleQueue();
let dailyGlimmerId = null;
let user = null;
let loaded = false;

// Each load or reset bumps this; responses from older requests are ignored.
let generation = 0;


// ------------------------------------------------------------
// Glimmers
// ------------------------------------------------------------

function showGlimmer(glimmer) {
  glimmers.currentId = glimmer.id;
  glimmerText.textContent = glimmer.content;
  glimmerHeading.textContent =
    glimmer.id === dailyGlimmerId ? "Today's Glimmer" : "Another Glimmer";
}

async function loadGlimmers({ preserveCurrent = false } = {}) {
  const run = generation;
  const { data, error } = await db
    .from("glimmers")
    .select("id, content")
    .order("id");

  if (run !== generation) return;

  if (error) {
    console.error("Glimmer load error:", error);
    glimmerText.textContent = "Couldn't load your glimmers. Please try again.";
    return;
  }

  if (!data?.length) {
    glimmers.reset();
    dailyGlimmerId = null;
    glimmerHeading.textContent = "Today's Glimmer";
    glimmerText.textContent = "Your glimmers will appear here ♡";
    nextGlimmerButton.hidden = true;
    return;
  }

  const daily = pickDaily(data, { storage: localStorage, storageKey: GLIMMER_KEY });
  dailyGlimmerId = daily.id;

  const current = preserveCurrent
    ? data.find(glimmer => glimmer.id === glimmers.currentId)
    : null;

  const shown = current || daily;
  glimmers.setItems(data, { currentId: shown.id, keepOrder: Boolean(current) });
  showGlimmer(shown);
  nextGlimmerButton.hidden = data.length < 2;
}

nextGlimmerButton.addEventListener("click", () => {
  const next = glimmers.next();
  if (next) showGlimmer(next);
});


// ------------------------------------------------------------
// Photos
// ------------------------------------------------------------

function hidePhoto(message) {
  photo.hidden = true;
  photoButton.hidden = true;
  photo.removeAttribute("src");
  photoMessage.textContent = message;
}

async function showPhoto(item) {
  const run = generation;
  photoMessage.textContent = "Loading your memory...";
  photo.hidden = true;
  photoButton.hidden = true;

  const { data, error } = await db.storage
    .from(PHOTO_BUCKET)
    .createSignedUrl(item.storage_path, SIGNED_URL_SECONDS);

  if (run !== generation) return;

  if (error) {
    console.error("Photo display error:", error);
    photoMessage.textContent = "Couldn't open this memory.";
    return;
  }

  // Reveal the picture only once it has loaded.
  photo.onload = () => {
    if (run !== generation) return;
    photo.hidden = false;
    photoButton.hidden = false;
    photoMessage.textContent = "";
  };
  photo.onerror = () => {
    if (run !== generation) return;
    hidePhoto("Couldn't display this memory.");
  };

  photo.src = data.signedUrl;
  photos.currentId = item.id;
}

async function loadPhotos() {
  const run = generation;
  const { data, error } = await db
    .from("photos")
    .select("id, storage_path")
    .order("id");

  if (run !== generation) return;

  if (error) {
    console.error("Photo load error:", error);
    hidePhoto("Couldn't load your memories.");
    return;
  }

  if (!data?.length) {
    photos.reset();
    hidePhoto("Your happy memories will appear here ♡");
    nextPhotoButton.hidden = true;
    return;
  }

  const daily = pickDaily(data, { storage: localStorage, storageKey: photoKey(user.id) });
  photos.setItems(data, { currentId: daily.id });
  nextPhotoButton.hidden = data.length < 2;
  await showPhoto(daily);
}

nextPhotoButton.addEventListener("click", async () => {
  const next = photos.next();
  if (!next) return;
  nextPhotoButton.disabled = true;
  await showPhoto(next);
  nextPhotoButton.disabled = false;
});

photoButton.addEventListener("click", () => {
  if (!photo.hidden && photo.src) {
    openViewer({
      src: photo.src,
      alt: "Today's memory, enlarged",
      returnFocus: photoButton
    });
  }
});


// ------------------------------------------------------------
// View interface
// ------------------------------------------------------------

export const homeView = {
  title: "Home",

  async show(currentUser) {
    user = currentUser;
    if (loaded) return;
    loaded = true;
    glimmerText.textContent = "Loading your glimmer...";
    photoMessage.textContent = "Loading your memory...";
    await Promise.all([loadGlimmers(), loadPhotos()]);
  },

  // Called when something was added elsewhere.
  async refreshGlimmers() {
    if (loaded) await loadGlimmers({ preserveCurrent: true });
  },

  async refreshPhotos() {
    // Today's pick is remembered, so this keeps the same daily photo.
    if (loaded) await loadPhotos();
  },

  // Sign-out: remove every private thing from the page.
  reset() {
    generation++;
    loaded = false;
    user = null;
    glimmers.reset();
    photos.reset();
    dailyGlimmerId = null;
    glimmerHeading.textContent = "Today's Glimmer";
    glimmerText.textContent = "";
    nextGlimmerButton.hidden = true;
    photo.onload = null;
    photo.onerror = null;
    hidePhoto("");
    nextPhotoButton.hidden = true;
    nextPhotoButton.disabled = false;
  }
};
