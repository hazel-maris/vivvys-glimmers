// ============================================================
// FULLSCREEN PHOTO VIEWER
// One shared viewer for Home and (later) the gallery.
// Tapping the dark backdrop or pressing Escape closes it.
// ============================================================

import { openDialog } from "./ui.js";

const viewer = document.getElementById("photo-viewer");
const image = document.getElementById("enlarged-photo");
const closeButton = document.getElementById("close-photo-viewer");

export function openViewer({ src, alt = "An enlarged memory", returnFocus }) {
  if (!src) return;
  image.src = src;
  image.alt = alt;
  document.body.classList.add("photo-viewer-open");
  openDialog(viewer, { returnFocus });
  closeButton.focus();
}

export function closeViewer() {
  if (viewer.open) viewer.close();
}

viewer.addEventListener("close", () => {
  image.removeAttribute("src");
  image.alt = "";
  document.body.classList.remove("photo-viewer-open");
});

closeButton.addEventListener("click", closeViewer);

// A click on the backdrop lands on the <dialog> element itself,
// or on the padding around the picture.
viewer.addEventListener("click", event => {
  if (event.target === viewer || event.target.classList.contains("photo-viewer-stage")) {
    closeViewer();
  }
});
