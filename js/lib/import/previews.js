// ============================================================
// SMALL PREVIEWS of photos still on the device, and a check of whether
// each one says when and where it was taken. One photo at a time, and
// only the ones on show, so thousands of big photos stay manageable.
// ============================================================

import { readPhotoInfo } from "../exif.js";
import { formatTaken } from "../memory-dates.js";
import { photoExtension } from "./plan.js";

const SIZE = 220;
let queue = [];
let busy = false;

// A square for one photo. onInfo({ date, place }) once it's been read.
export function previewTile(file, { onInfo } = {}) {
  const tile = document.createElement("span");
  tile.className = "preview-tile";
  tile.setAttribute("role", "img");
  tile.setAttribute("aria-label", "Photo");
  queue.push({ file, tile, onInfo });
  run();
  return tile;
}

// The dialog closed: forget the rest.
export function clearPreviews() { queue = []; }

async function run() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const { file, tile, onInfo } = queue.shift();
    await draw(file, tile);
    if (!onInfo) continue;
    const info = await readPhotoInfo(file);
    const taken = info.taken_local && formatTaken({ taken_local: info.taken_local, date_precision: "exact" });
    if (taken) tile.setAttribute("aria-label", `Photo taken ${taken}`);
    onInfo({ date: Boolean(info.taken_local), place: info.latitude !== null });
  }
  busy = false;
}

async function draw(file, tile) {
  try {
    // Shrunk while decoding, and turned the right way up.
    const picture = await createImageBitmap(file, { resizeWidth: SIZE, resizeQuality: "medium" });
    const canvas = document.createElement("canvas");
    const side = Math.min(picture.width, picture.height);
    canvas.width = canvas.height = side;
    canvas.getContext("2d").drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, side, side);
    picture.close();
    tile.replaceChildren(canvas);
  } catch {
    const heic = ["heic", "heif"].includes(photoExtension(file));
    tile.classList.add("no-picture");
    tile.textContent = heic ? "HEIC photo" : "No preview";
    tile.setAttribute("aria-label", heic ? "HEIC photo, no preview" : "No preview");
  }
}
