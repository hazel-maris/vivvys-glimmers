// ============================================================
// PHOTO GRID TILES — shared by Photos and Albums
// ============================================================

import { iconSvg } from "./ui.js";
import { formatDay } from "./collections.js";
import { formatTaken } from "./memory-dates.js";
import { forgetPicture, pictures } from "./photo-provider.js";

export function labelFor(photo) {
  const parts = [photo.title || "Photo"];
  const taken = formatTaken(photo.meta);
  if (taken) parts.push(`taken ${taken}`);
  else {
    const day = formatDay(photo.created_at);
    if (day) parts.push(`added ${day}`);
  }
  return parts.join(", ");
}

const CHECK = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function photoTile(photo, { reuse, choosing, chosen }) {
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
    img.addEventListener("load", () => { button.classList.add("loaded"); button.classList.remove("broken"); });
    img.addEventListener("error", async () => {
      // Links expire after a while: try once with a new one.
      if (button.dataset.retried) return button.classList.add("broken");
      button.dataset.retried = "1";
      forgetPicture(photo);
      const fresh = await pictures([photo]).catch(() => null);
      const url = fresh?.get(photo.id)?.url;
      if (url) img.src = url;
      else button.classList.add("broken");
    });

    const badge = document.createElement("span");
    badge.className = "tile-favorite";
    badge.innerHTML = iconSvg("heart", 20);

    const check = document.createElement("span");
    check.className = "tile-check";
    check.innerHTML = CHECK;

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

export function drawTiles(grid, photos, { choosing = false, chosen = new Set() } = {}) {
  const existing = new Map([...grid.querySelectorAll("button[data-id]")].map(b => [b.dataset.id, b.closest("li")]));
  grid.replaceChildren(...photos.map(photo => photoTile(photo, { reuse: existing.get(photo.id), choosing, chosen })));
}

const findTile = (grid, id) => grid.querySelector(`button[data-id="${CSS.escape(id)}"]`);

// Ask for links for tiles that don't have a picture yet. Brand-new photos
// may still be having their small picture made: look again a few times.
export async function fillTiles(grid, photos, stillCurrent, attempt = 0) {
  const waiting = photos.filter(photo => {
    const tile = findTile(grid, photo.id);
    return tile && !tile.querySelector("img").getAttribute("src") && !tile.classList.contains("no-preview");
  });
  if (!waiting.length) return;
  const found = await pictures(waiting);
  if (!stillCurrent()) return;
  const pending = [];
  for (const photo of waiting) {
    const tile = findTile(grid, photo.id);
    const picture = found.get(photo.id);
    if (!tile) continue;
    tile.classList.toggle("pending", picture?.status === "pending");
    if (picture?.url) tile.querySelector("img").src = picture.url;
    else if (picture?.status === "pending") pending.push(photo);
    else tile.classList.add(picture?.status === "missing" ? "broken" : "no-preview");
  }
  if (pending.length && attempt < 6) {
    setTimeout(() => {
      if (stillCurrent()) fillTiles(grid, pending, stillCurrent, attempt + 1).catch(() => {});
    }, 2000 * 1.6 ** attempt);
  }
}
