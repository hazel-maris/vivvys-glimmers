// ============================================================
// ADD DIALOG — add a glimmer or photos from any page
// ============================================================

import { db } from "../supabase.js";
import { setBusy, toast, openDialog } from "./ui.js";
import { PHOTO_ACCEPT, uploadPhotos } from "./upload.js";
import { awsReady, awsState } from "./aws/api.js";
import { quickUpload } from "./import/manager.js";
import { IMPORT_ACCEPT } from "./import/plan.js";
import { emit } from "./events.js";
import { parseYouTubeLink, thumbnailUrl, videoTitle } from "./youtube.js";
import { fetchVideoInfo } from "./youtube-info.js";
import { setFeatured } from "./video-data.js";
import { optionalText } from "./collections.js";

const dialog = document.getElementById("add-dialog");
const panels = {
  menu: dialog.querySelector('[data-panel="menu"]'),
  glimmer: dialog.querySelector('[data-panel="glimmer"]'),
  photos: dialog.querySelector('[data-panel="photos"]'),
  video: dialog.querySelector('[data-panel="video"]')
};
const glimmerForm = document.getElementById("add-glimmer-form");
const glimmerInput = document.getElementById("new-glimmer");
const glimmerError = document.getElementById("glimmer-error");
const photoInput = document.getElementById("add-photo-input");
const photoProgress = document.getElementById("photo-progress");
const photoDoneButton = document.getElementById("photo-done-button");
const glimmerBack = glimmerForm.querySelector("[data-back]");

const videoForm = document.getElementById("add-video-form");
const videoLink = document.getElementById("new-video-link");
const videoTitleInput = document.getElementById("new-video-title");
const videoDescription = document.getElementById("new-video-description");
const videoFeatured = document.getElementById("new-video-featured");
const videoError = document.getElementById("video-error");
const videoPreview = document.getElementById("video-preview");
const videoPreviewImage = document.getElementById("video-preview-image");
const videoPreviewText = document.getElementById("video-preview-text");
const videoBack = videoForm.querySelector("[data-back]");
let previewFor = null;  // the video ID the preview shows
let previewInfo = null; // what YouTube said about it

let getUser = () => null;
let uploading = false;
let pickerOpener = null;

photoInput.accept = PHOTO_ACCEPT;
// Where new photos go: AWS once it's set up (originals kept exactly as they
// are). Supabase is only used before that, and by the public demo.
const usesAws = () => awsState() !== "off";

export function initAddDialog({ currentUser }) {
  getUser = currentUser;
}

function showPanel(name) {
  Object.entries(panels).forEach(([key, panel]) => {
    panel.hidden = key !== name;
  });
}

export function resetAddDialog() {
  glimmerForm.reset();
  glimmerError.textContent = "";
  photoInput.value = "";
  photoProgress.textContent = "";
  photoDoneButton.hidden = true;
  glimmerBack.hidden = false;
  resetVideoForm();
  showPanel("menu");
}

function resetVideoForm() {
  videoForm.reset();
  videoError.textContent = "";
  videoBack.hidden = false;
  videoPreview.hidden = true;
  videoPreviewImage.removeAttribute("src");
  videoPreviewText.textContent = "";
  previewFor = null;
  previewInfo = null;
}

function setUploading(value) {
  uploading = value;
  dialog.querySelectorAll("[data-close-dialog], [data-back]").forEach(button => {
    button.disabled = value;
  });
}

// The menu: "A glimmer" or "Photos".
export function openAddMenu(opener) {
  resetAddDialog();
  openDialog(dialog, { returnFocus: opener });
  panels.menu.querySelector("button").focus();
}

// Straight to the glimmer box (no Back button: nothing to go back to).
export function openAddGlimmer(opener) {
  resetAddDialog();
  glimmerBack.hidden = true;
  showPanel("glimmer");
  openDialog(dialog, { returnFocus: opener });
  glimmerInput.focus();
}

// Straight to the video form.
export function openAddVideo(opener) {
  resetAddDialog();
  videoBack.hidden = true;
  showPanel("video");
  openDialog(dialog, { returnFocus: opener });
  videoLink.focus();
}

// Straight to the photo picker. Must be called inside a click
// so phones allow the picker to open.
export function openPhotoPicker(opener) {
  resetAddDialog();
  photoInput.accept = usesAws() ? IMPORT_ACCEPT : PHOTO_ACCEPT;
  pickerOpener = opener;
  photoInput.click();
}

dialog.addEventListener("click", event => {
  // Tapping outside the box closes it (but not mid-upload).
  if (event.target === dialog && !uploading) dialog.close();
});

dialog.addEventListener("cancel", event => {
  if (uploading) event.preventDefault();
});

dialog.querySelectorAll("[data-close-dialog]").forEach(button => {
  button.addEventListener("click", () => dialog.close());
});

dialog.querySelectorAll("[data-back]").forEach(button => {
  button.addEventListener("click", () => {
    showPanel("menu");
    panels.menu.querySelector("button").focus();
  });
});

document.getElementById("choose-glimmer").addEventListener("click", () => {
  showPanel("glimmer");
  glimmerInput.focus();
});

document.getElementById("choose-video").addEventListener("click", () => {
  showPanel("video");
  videoLink.focus();
});

document.getElementById("choose-photos").addEventListener("click", () => {
  photoInput.accept = usesAws() ? IMPORT_ACCEPT : PHOTO_ACCEPT;
  pickerOpener = null;
  photoInput.click();
});

glimmerForm.addEventListener("submit", async event => {
  event.preventDefault();
  const content = glimmerInput.value.trim();
  if (!content) return;

  const save = glimmerForm.querySelector('button[type="submit"]');
  setBusy(save, true, "Saving...");
  glimmerError.textContent = "";
  const { error } = await db.from("glimmers").insert({ content });
  setBusy(save, false);

  if (error) {
    // Shown inside the dialog: a toast would sit behind it.
    console.error("Glimmer save error:", error);
    glimmerError.textContent = "Couldn't save your glimmer. Please try again.";
    return;
  }

  dialog.close();
  toast(`Your glimmer was saved! ♡ "${content}"`, { tone: "success" });
  emit("glimmers-changed", { source: "add" });
});

photoInput.addEventListener("change", async () => {
  const files = Array.from(photoInput.files);
  const user = getUser();
  if (!files.length || !user) return;

  // From a page's "Add photos" button the dialog isn't open yet.
  if (!dialog.open) openDialog(dialog, { returnFocus: pickerOpener });
  showPanel("photos");
  setUploading(true);
  photoDoneButton.hidden = true;
  photoProgress.focus();

  await awsReady();
  const say = (index, total) => {
    photoProgress.textContent = total === 1 ? "Saving your photo..." : `Saving photo ${index + 1} of ${total}...`;
  };
  say(0, files.length);
  let result;
  let already = 0;
  if (usesAws()) {
    try {
      const out = await quickUpload(files, { onProgress: ({ done, total }) => say(Math.min(done, total - 1), total) });
      already = out.present;
      result = { saved: Array(out.saved), failed: out.failed, firstFailure: out.firstFailure };
    } catch (error) {
      result = { saved: [], failed: files.length, firstFailure: error.message };
    }
  } else {
    result = await uploadPhotos(files, user.id, { onProgress: ({ index, total }) => say(index, total) });
  }
  // Signed out while saving: the dialog is already closed and cleared.
  if (getUser() !== user) return setUploading(false);

  setUploading(false);
  photoInput.value = "";

  const saved = result.saved.length;
  if (already) {
    photoProgress.textContent = [
      saved ? `${saved} saved.` : "",
      `${already === 1 ? "1 photo was" : `${already} photos were`} already here ♡`,
      result.failed ? `${result.failed} couldn't be saved. ${result.firstFailure}` : ""
    ].filter(Boolean).join(" ");
  } else if (result.failed === 0) {
    photoProgress.textContent = saved === 1
      ? "Your photo was saved! ♡"
      : `${saved} photos were saved! ♡`;
  } else {
    photoProgress.textContent =
      `${saved} saved, ${result.failed} couldn't be saved. ${result.firstFailure}`;
  }

  photoDoneButton.hidden = false;
  photoDoneButton.focus();

  if (saved) emit("photos-changed", { source: "add" });
});


// ------------------------------------------------------------
// A YouTube video
// ------------------------------------------------------------

function describeInfo(info) {
  if (info.status === "ok") return info.title || "A YouTube video";
  if (info.status === "unavailable") {
    return "YouTube didn't share this video's details. It may be private or removed. You can still save it.";
  }
  return "Couldn't get the title right now. You can still save it, or add your own title.";
}

// Show the thumbnail and title as soon as a usable link is pasted.
async function updatePreview() {
  const parsed = parseYouTubeLink(videoLink.value);
  if (parsed.error) {
    videoPreview.hidden = true;
    previewFor = null;
    previewInfo = null;
    return;
  }
  videoError.textContent = "";
  if (parsed.id === previewFor) return;

  previewFor = parsed.id;
  previewInfo = null;
  videoPreview.hidden = false;
  videoPreviewImage.hidden = false;
  videoPreviewImage.onerror = () => { videoPreviewImage.hidden = true; };
  videoPreviewImage.src = thumbnailUrl(parsed.id);
  videoPreviewText.textContent = "Finding the video...";

  const info = await fetchVideoInfo(parsed.id);
  if (previewFor !== parsed.id) return; // the link changed meanwhile
  previewInfo = info;
  videoPreviewText.textContent = describeInfo(info);
}

let previewTimer = null;
videoLink.addEventListener("input", () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 300);
});

videoForm.addEventListener("submit", async event => {
  event.preventDefault();
  const parsed = parseYouTubeLink(videoLink.value);
  if (parsed.error) {
    videoError.textContent = parsed.error;
    videoLink.focus();
    return;
  }

  const save = videoForm.querySelector('button[type="submit"]');
  setBusy(save, true, "Saving...");
  videoError.textContent = "";

  const info = previewFor === parsed.id && previewInfo
    ? previewInfo
    : await fetchVideoInfo(parsed.id);

  const row = {
    youtube_id: parsed.id,
    start_seconds: parsed.start,
    youtube_title: info.status === "ok" ? info.title : null,
    channel_name: info.status === "ok" ? info.channel : null,
    title: optionalText(videoTitleInput.value),
    description: optionalText(videoDescription.value)
  };

  const { data, error } = await db.from("videos").insert(row).select("id").single();

  if (error) {
    setBusy(save, false);
    console.error("Video save error:", error);
    videoError.textContent = error.code === "23505"
      ? "This video is already saved ♡ You'll find it on the Videos page."
      : "Couldn't save the video. Please try again.";
    return;
  }

  let featureFailed = false;
  if (videoFeatured.checked) {
    featureFailed = Boolean((await setFeatured(data.id)).error);
  }

  setBusy(save, false);
  dialog.close();
  toast(featureFailed
    ? "Your video was saved, but couldn't be put on Home. You can do that from the Videos page."
    : `Your video was saved! ♡ “${videoTitle(row)}”`,
  { tone: featureFailed ? "error" : "success" });
  emit("videos-changed", { source: "add" });
});
