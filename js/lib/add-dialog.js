// ============================================================
// ADD DIALOG — add a glimmer or photos from any page
// ============================================================

import { db } from "../supabase.js";
import { setBusy, toast, openDialog } from "./ui.js";
import { PHOTO_ACCEPT, uploadPhotos } from "./upload.js";
import { emit } from "./events.js";

const dialog = document.getElementById("add-dialog");
const panels = {
  menu: dialog.querySelector('[data-panel="menu"]'),
  glimmer: dialog.querySelector('[data-panel="glimmer"]'),
  photos: dialog.querySelector('[data-panel="photos"]')
};
const glimmerForm = document.getElementById("add-glimmer-form");
const glimmerInput = document.getElementById("new-glimmer");
const glimmerError = document.getElementById("glimmer-error");
const photoInput = document.getElementById("add-photo-input");
const photoProgress = document.getElementById("photo-progress");
const photoDoneButton = document.getElementById("photo-done-button");
const glimmerBack = glimmerForm.querySelector("[data-back]");

let getUser = () => null;
let uploading = false;
let pickerOpener = null;

photoInput.accept = PHOTO_ACCEPT;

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
  showPanel("menu");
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

// Straight to the photo picker. Must be called inside a click
// so phones allow the picker to open.
export function openPhotoPicker(opener) {
  resetAddDialog();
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

document.getElementById("choose-photos").addEventListener("click", () => {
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

  const result = await uploadPhotos(files, user.id, {
    onProgress: ({ index, total }) => {
      photoProgress.textContent = total === 1
        ? "Saving your photo..."
        : `Saving photo ${index + 1} of ${total}...`;
    }
  });

  setUploading(false);
  photoInput.value = "";

  const saved = result.saved.length;
  if (result.failed === 0) {
    photoProgress.textContent = saved === 1
      ? "Your photo was saved! ♡"
      : `${saved} photos were saved! ♡`;
  } else {
    photoProgress.textContent =
      `${saved} saved, ${result.failed} couldn't be saved. ${result.firstFailure}`;
  }

  photoDoneButton.hidden = false;
  photoDoneButton.focus();

  if (saved) emit("photos-changed", { source: "add", saved: result.saved });
});
