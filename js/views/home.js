// ============================================================
// HOME — today's glimmer, today's memory and a video to relive
// ============================================================

import { db } from "../supabase.js";
import { pickDaily, pickRandom, ShuffleQueue } from "../lib/random.js";
import { openViewer } from "../lib/viewer.js";
import { signedUrl } from "../lib/photo-urls.js";
import { on } from "../lib/events.js";
import { openAddVideo } from "../lib/add-dialog.js";
import { watchUrl, thumbnailUrl, videoTitle } from "../lib/youtube.js";
import { fetchVideoInfo } from "../lib/youtube-info.js";
import { VIDEO_COLUMNS } from "../lib/video-data.js";

const glimmerText = document.getElementById("daily-glimmer");
const glimmerHeading = document.getElementById("glimmer-heading");
const nextGlimmerButton = document.getElementById("next-glimmer-button");

const photoButton = document.getElementById("open-photo-button");
const photo = document.getElementById("daily-photo");
const photoMessage = document.getElementById("photo-message");
const nextPhotoButton = document.getElementById("next-photo-button");

const videoLink = document.getElementById("featured-video-link");
const videoImage = document.getElementById("featured-video-image");
const videoTitleText = document.getElementById("featured-video-title");
const videoMessage = document.getElementById("video-message");
const videoAddButton = document.getElementById("video-add-button");

// Same storage keys as v1, so today's picks survive the upgrade.
const GLIMMER_KEY = "vivvy-daily-glimmer";
// The photo is random on every visit; this remembers the last one shown
// so a reload never shows the same photo twice in a row.
const lastPhotoKey = userId => `vivvy-last-photo-${userId}`;

function rememberPhoto(id) {
  try { localStorage.setItem(lastPhotoKey(user.id), id); } catch { /* private browsing */ }
}

function lastPhoto() {
  try { return localStorage.getItem(lastPhotoKey(user.id)); } catch { return null; }
}
const videoKey = userId => `vivvy-daily-video-${userId}`;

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

  let url = null;
  try {
    url = await signedUrl(item.storage_path);
  } catch (error) {
    console.error("Photo display error:", error);
  }

  if (run !== generation) return;

  if (!url) {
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

  photo.src = url;
  photos.currentId = item.id;
  rememberPhoto(item.id);
}

async function loadPhotos({ preserveCurrent = false } = {}) {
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

  nextPhotoButton.hidden = data.length < 2;

  // After adding or deleting photos, keep the one on screen if it's still there.
  const current = preserveCurrent ? data.find(item => item.id === photos.currentId) : null;
  if (current) {
    photos.setItems(data, { currentId: current.id, keepOrder: true });
    return;
  }

  const shown = pickRandom(data, { avoidId: lastPhoto() });
  photos.setItems(data, { currentId: shown.id });
  await showPhoto(shown);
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
// A Moment to Relive: the video she chose for Home, or one a day.
// It's a link to YouTube: nothing plays here.
// ------------------------------------------------------------

function hideVideo(message) {
  videoLink.hidden = true;
  videoLink.removeAttribute("href");
  videoImage.onerror = null;
  videoImage.removeAttribute("src");
  videoTitleText.textContent = "";
  videoMessage.textContent = message;
}

async function loadVideo() {
  const run = generation;
  const { data, error } = await db.from("videos").select(VIDEO_COLUMNS).order("id");
  if (run !== generation) return;

  // If the "Add a video" button has focus, it's about to disappear:
  // move focus to the new video instead of losing it.
  const addHadFocus = document.activeElement === videoAddButton;
  videoAddButton.hidden = true;
  if (error) {
    console.error("Video load error:", error);
    hideVideo("Couldn't load your videos.");
    return;
  }
  if (!data?.length) {
    hideVideo("Save a YouTube video you love, and it will appear here ♡");
    videoAddButton.hidden = false;
    if (addHadFocus) videoAddButton.focus();
    return;
  }

  const video = data.find(item => item.is_featured) ||
    pickDaily(data, { storage: localStorage, storageKey: videoKey(user.id) });
  const title = videoTitle(video);

  videoMessage.textContent = "";
  videoLink.href = watchUrl(video.youtube_id, video.start_seconds);
  videoLink.setAttribute("aria-label", `${title}. Watch on YouTube (opens YouTube)`);
  videoTitleText.textContent = title;
  videoImage.hidden = false;
  videoImage.onerror = () => { videoImage.hidden = true; };
  videoImage.src = thumbnailUrl(video.youtube_id);
  videoLink.hidden = false;
  if (addHadFocus) videoLink.focus();

  const info = await fetchVideoInfo(video.youtube_id);
  if (run !== generation) return;
  if (info.status === "unavailable") {
    videoMessage.textContent = video.is_featured
      ? "This video may not be on YouTube anymore, or it may be private. You can choose another on the Videos page."
      : "This video may not be on YouTube anymore, or it may be private.";
  }
}

videoAddButton.addEventListener("click", () => openAddVideo(videoAddButton));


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
    videoMessage.textContent = "Loading...";
    await Promise.all([loadGlimmers(), loadPhotos(), loadVideo()]);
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
    hideVideo("");
    videoAddButton.hidden = true;
  }
};


// Glimmers added, edited or deleted elsewhere: keep the one on screen
// (with its new text), or pick again if it was deleted.
on("glimmers-changed", () => {
  if (loaded) loadGlimmers({ preserveCurrent: true });
});

// Photos added or deleted elsewhere: keep the one on screen if it's still there.
on("photos-changed", () => {
  if (loaded) loadPhotos({ preserveCurrent: true });
});

// Videos added, removed, or a new one chosen for Home.
on("videos-changed", () => {
  if (loaded) loadVideo();
});
