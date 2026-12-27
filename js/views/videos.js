// ============================================================
// VIDEOS — saved YouTube links: search, sort, favorites,
// choose the one shown on Home, edit and remove (with confirmation).
// Videos always open in YouTube; nothing plays inside the app.
// ============================================================

import { db } from "../supabase.js";
import { filterVideos, visibleCount, formatDay, plural, optionalText } from "../lib/collections.js";
import { confirmDialog, toast, stateMessage, iconSvg, setBusy } from "../lib/ui.js";
import { openAddVideo } from "../lib/add-dialog.js";
import { emit, on } from "../lib/events.js";
import { watchUrl, thumbnailUrl, formatStart, videoTitle } from "../lib/youtube.js";
import { fetchVideoInfo } from "../lib/youtube-info.js";
import { VIDEO_COLUMNS, setFeatured } from "../lib/video-data.js";

export const PAGE_SIZE = 24;

const root = document.querySelector('[data-view="videos"]');
const body = root.querySelector(".view-body");

let videos = [];
let state = { query: "", order: "newest", favoritesOnly: false };
let pages = 1;
let loaded = false;
let loading = false;
let editingId = null;
let generation = 0;
let els = null;

// Videos whose picture wouldn't load (usually private or removed).
const missing = new Set();


// ------------------------------------------------------------
// Page skeleton
// ------------------------------------------------------------

function build() {
  body.innerHTML = `
    <div class="toolbar">
      <button type="button" class="toolbar-add" data-action="add">
        ${iconSvg("plus")}<span>Add a video</span>
      </button>
      <div class="search-field">
        <label for="video-search">Search videos</label>
        <input id="video-search" type="search" autocomplete="off"
               placeholder="Type a word, like “wedding”" enterkeyhint="search">
      </div>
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
    <div class="video-list"></div>
    <div class="grid-more">
      <button type="button" class="button-secondary" data-action="more" hidden>Show more videos</button>
    </div>`;

  els = {
    search: body.querySelector("#video-search"),
    count: body.querySelector(".list-count"),
    list: body.querySelector(".video-list"),
    favorites: body.querySelector('[data-action="favorites"]'),
    add: body.querySelector('[data-action="add"]'),
    more: body.querySelector('[data-action="more"]')
  };

  els.add.addEventListener("click", () => openAddVideo(els.add));

  let searchTimer = null;
  els.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.search.value;
      pages = 1;
      render();
    }, 150);
  });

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
    const before = visibleCount(filterVideos(videos, state).length, PAGE_SIZE, pages);
    pages++;
    render();
    // Move focus to the first new video so keyboard users keep their place.
    els.list.querySelectorAll(".video-card")[before]?.querySelector(".video-thumb")?.focus();
  });

  els.list.addEventListener("click", onListClick);
  els.list.addEventListener("submit", onEditSubmit);
}


// ------------------------------------------------------------
// Loading
// ------------------------------------------------------------

async function load() {
  const run = ++generation;
  loading = true;
  if (!videos.length) {
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({ title: "Loading your videos...", icon: "video" }));
  }

  const { data, error } = await db
    .from("videos")
    .select(VIDEO_COLUMNS)
    .order("created_at", { ascending: false });

  if (run !== generation) return;
  loading = false;

  if (error) {
    console.error("Video list error:", error);
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({
      title: "Couldn't load your videos",
      message: "Please check the internet connection and try again.",
      icon: "video"
    }));
    return;
  }

  videos = data || [];
  loaded = true;
  render();
  fillMissingTitles(run);
}

// A video saved while YouTube didn't answer has no title yet: try again
// quietly, one at a time, and keep the title once found.
async function fillMissingTitles(run) {
  for (const video of videos.filter(v => !v.youtube_title)) {
    const info = await fetchVideoInfo(video.youtube_id);
    if (run !== generation) return;
    if (info.status === "unavailable") {
      missing.add(video.id);
      redrawCard(video);
    }
    if (info.status !== "ok" || !info.title) continue;
    const { error } = await db.from("videos")
      .update({ youtube_title: info.title, channel_name: info.channel })
      .eq("id", video.id);
    if (run !== generation || error) continue;
    video.youtube_title = info.title;
    video.channel_name = info.channel;
    redrawCard(video);
  }
}


// ------------------------------------------------------------
// Drawing the list
// ------------------------------------------------------------

function render() {
  if (!els || loading) return;
  const shown = filterVideos(videos, state);
  els.more.hidden = true;

  if (!videos.length) {
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({
      title: "No videos yet",
      message: "Tap “Add a video” and paste a link from YouTube.",
      icon: "video"
    }));
    return;
  }

  if (!shown.length) {
    const noQuery = !state.query.trim();
    els.count.textContent = "No videos match.";
    els.list.replaceChildren(stateMessage({
      title: state.favoritesOnly && noQuery ? "No favorite videos yet" : "Nothing found",
      message: state.favoritesOnly && noQuery
        ? "Tap the heart on a video to make it a favorite."
        : "Try a different word, or clear the search.",
      icon: state.favoritesOnly ? "heart" : "video"
    }));
    return;
  }

  const count = visibleCount(shown.length, PAGE_SIZE, pages);
  const filtered = state.query.trim() || state.favoritesOnly;
  els.count.textContent = filtered
    ? `Showing ${plural(shown.length, "video")} of ${videos.length}`
    : plural(shown.length, "video");

  els.list.replaceChildren(...shown.slice(0, count).map(card));

  const remaining = shown.length - count;
  if (remaining > 0) {
    els.more.hidden = false;
    els.more.textContent = `Show more videos (${remaining} more)`;
  }
}

function redrawCard(video) {
  const old = els?.list.querySelector(`.video-card[data-id="${video.id}"]`);
  if (!old || video.id === editingId) return;
  const hadFocus = old.contains(document.activeElement)
    ? document.activeElement.dataset.action || "thumb"
    : null;
  const fresh = card(video);
  old.replaceWith(fresh);
  if (hadFocus) {
    (hadFocus === "thumb"
      ? fresh.querySelector(".video-thumb")
      : fresh.querySelector(`[data-action="${hadFocus}"]`))?.focus();
  }
}

function card(video) {
  const article = document.createElement("article");
  article.className = "video-card";
  article.dataset.id = video.id;

  const title = videoTitle(video);
  const href = watchUrl(video.youtube_id, video.start_seconds);

  const thumb = document.createElement("a");
  thumb.className = "video-thumb";
  thumb.href = href;
  thumb.target = "_blank";
  thumb.rel = "noopener noreferrer";
  thumb.referrerPolicy = "no-referrer";
  thumb.setAttribute("aria-label", `Watch “${title}” on YouTube (opens YouTube)`);
  const img = document.createElement("img");
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => {
    missing.add(video.id);
    thumb.classList.add("broken");
    article.querySelector("[data-missing]")?.removeAttribute("hidden");
  }, { once: true });
  img.src = thumbnailUrl(video.youtube_id);
  thumb.append(img);
  thumb.insertAdjacentHTML("beforeend",
    '<span class="play-badge" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></span>');
  if (missing.has(video.id)) thumb.classList.add("broken");

  const info = document.createElement("div");
  info.className = "video-info";

  if (video.id === editingId) {
    info.append(editForm(video));
    article.append(thumb, info);
    return article;
  }

  const heading = document.createElement("h3");
  heading.className = "video-title";
  heading.textContent = title;
  info.append(heading);

  if (video.is_featured) {
    const featured = document.createElement("p");
    featured.className = "video-featured-note";
    featured.textContent = "★ Showing on Home";
    info.append(featured);
  }

  const details = [
    video.title && video.youtube_title && video.title !== video.youtube_title ? `On YouTube: “${video.youtube_title}”` : null,
    video.channel_name ? `From ${video.channel_name}` : null,
    video.start_seconds ? `Starts at ${formatStart(video.start_seconds)}` : null,
    formatDay(video.created_at) ? `Added ${formatDay(video.created_at)}` : null
  ].filter(Boolean);
  const meta = document.createElement("p");
  meta.className = "video-meta";
  meta.textContent = details.join(" · ");
  info.append(meta);

  if (video.description) {
    const description = document.createElement("p");
    description.className = "video-description";
    description.textContent = video.description;
    info.append(description);
  }

  const gone = document.createElement("p");
  gone.className = "video-missing";
  gone.dataset.missing = "";
  gone.textContent = "This video may not be on YouTube anymore, or it may be private.";
  gone.hidden = !missing.has(video.id);
  info.append(gone);

  const actions = document.createElement("div");
  actions.className = "card-actions video-actions";
  actions.innerHTML = `
    <a class="button-link" href="${href}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"
       data-action="watch">${iconSvg("video")}<span>Watch on YouTube</span></a>
    <button type="button" class="favorite-button" data-action="favorite" aria-pressed="${video.is_favorite}">
      ${iconSvg("heart")}<span>Favorite</span>
    </button>
    <button type="button" class="toggle" data-action="feature" aria-pressed="${video.is_featured}">
      <span>${video.is_featured ? "On Home ★" : "Show on Home"}</span>
    </button>
    <button type="button" class="button-secondary" data-action="edit">Edit</button>
    <button type="button" class="button-secondary" data-action="remove">Remove</button>`;

  const short = title.length > 40 ? `${title.slice(0, 40)}…` : title;
  actions.querySelector('[data-action="watch"]').setAttribute("aria-label", `Watch on YouTube: ${short}`);
  actions.querySelector('[data-action="favorite"]').setAttribute("aria-label", `Favorite: ${short}`);
  actions.querySelector('[data-action="feature"]').setAttribute("aria-label", `Show on Home: ${short}`);
  actions.querySelector('[data-action="edit"]').setAttribute("aria-label", `Edit: ${short}`);
  actions.querySelector('[data-action="remove"]').setAttribute("aria-label", `Remove: ${short}`);

  info.append(actions);
  article.append(thumb, info);
  return article;
}

function editForm(video) {
  const form = document.createElement("form");
  form.className = "video-edit";
  const id = `edit-video-${video.id}`;
  form.innerHTML = `
    <label for="${id}-title">Your own title <span class="optional">(optional)</span></label>
    <input id="${id}-title" type="text" maxlength="120">
    <p class="field-note" data-youtube-title hidden></p>
    <label for="${id}-description">Description <span class="optional">(optional)</span></label>
    <textarea id="${id}-description" rows="3" maxlength="2000"></textarea>
    <p class="form-error" role="alert"></p>
    <div class="form-row">
      <button type="submit">Save</button>
      <button type="button" class="button-secondary" data-action="cancel-edit">Cancel</button>
    </div>`;
  form.querySelector("input").value = video.title || "";
  form.querySelector("textarea").value = video.description || "";
  if (video.youtube_title) {
    const note = form.querySelector("[data-youtube-title]");
    note.textContent = `Leave it empty to use YouTube's title: “${video.youtube_title}”`;
    note.hidden = false;
  }
  return form;
}

function focusCard(id, selector) {
  els.list.querySelector(`.video-card[data-id="${id}"] ${selector}`)?.focus();
}


// ------------------------------------------------------------
// Actions
// ------------------------------------------------------------

function onListClick(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const id = button.closest("[data-id]")?.dataset.id;
  const video = videos.find(item => item.id === id);
  if (!video) return;

  switch (button.dataset.action) {
    case "favorite": return toggleFavorite(video, button);
    case "feature": return toggleFeatured(video, button);
    case "edit": return startEdit(video);
    case "cancel-edit": return cancelEdit(video);
    case "remove": return remove(video, button);
  }
}

async function toggleFavorite(video, button) {
  const value = !video.is_favorite;
  button.disabled = true;
  const { error } = await db.from("videos").update({ is_favorite: value }).eq("id", video.id);

  if (error) {
    console.error("Video favorite error:", error);
    button.disabled = false;
    toast("Couldn't change the favorite. Please try again.", { tone: "error" });
    return;
  }

  video.is_favorite = value;
  render();
  const again = els.list.querySelector(`.video-card[data-id="${video.id}"] [data-action="favorite"]`);
  (again || els.favorites).focus();
  toast(value ? "Added to favorites ♡" : "Removed from favorites");
}

async function toggleFeatured(video, button) {
  const value = !video.is_featured;
  button.disabled = true;
  const { error } = await setFeatured(value ? video.id : null);

  if (error) {
    console.error("Feature error:", error);
    button.disabled = false;
    toast("Couldn't change what's on Home. Please try again.", { tone: "error" });
    return;
  }

  videos.forEach(item => { item.is_featured = value && item.id === video.id; });
  render();
  focusCard(video.id, '[data-action="feature"]');
  toast(value
    ? "This video will show on Home as “A Moment to Relive” ♡"
    : "Taken off Home. Home will show a different video each day.");
  emit("videos-changed", { source: "videos" });
}

function startEdit(video) {
  editingId = video.id;
  render();
  focusCard(video.id, "input");
}

function cancelEdit(video) {
  editingId = null;
  render();
  focusCard(video.id, '[data-action="edit"]');
}

async function onEditSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const id = form.closest("[data-id]")?.dataset.id;
  const video = videos.find(item => item.id === id);
  if (!video) return;

  const title = optionalText(form.querySelector("input").value);
  const description = optionalText(form.querySelector("textarea").value);
  if (title === (video.title || null) && description === (video.description || null)) {
    cancelEdit(video);
    return;
  }

  const save = form.querySelector('button[type="submit"]');
  const errorText = form.querySelector(".form-error");
  setBusy(save, true, "Saving...");
  errorText.textContent = "";

  const { error } = await db.from("videos").update({ title, description }).eq("id", video.id);
  setBusy(save, false);

  if (error) {
    console.error("Video edit error:", error);
    errorText.textContent = "Couldn't save your changes. Please try again.";
    return;
  }

  video.title = title;
  video.description = description;
  editingId = null;
  render();
  focusCard(video.id, '[data-action="edit"]');
  toast("Your video was updated ♡", { tone: "success" });
  emit("videos-changed", { source: "videos" });
}

async function remove(video, button) {
  const confirmed = await confirmDialog({
    title: "Remove this video?",
    message: `“${videoTitle(video)}” will be removed from Vivvy's Glimmers. The video itself stays on YouTube, so you can add it again later.`,
    confirmLabel: "Remove",
    cancelLabel: "Keep it",
    danger: true,
    returnFocus: button
  });
  if (!confirmed) return;

  const { error } = await db.from("videos").delete().eq("id", video.id);
  if (error) {
    console.error("Video remove error:", error);
    toast("Couldn't remove the video. Please try again.", { tone: "error" });
    return;
  }

  const shown = filterVideos(videos, state);
  const position = shown.findIndex(item => item.id === video.id);
  const neighbor = shown[position + 1] || shown[position - 1];

  videos = videos.filter(item => item.id !== video.id);
  render();
  if (neighbor) focusCard(neighbor.id, '[data-action="remove"]');
  else els.add.focus();

  toast("The video was removed.");
  emit("videos-changed", { source: "videos" });
}

// Videos added from the Add dialog or changed on Home.
on("videos-changed", ({ source }) => {
  if (loaded && source !== "videos") load();
});


// ------------------------------------------------------------
// View interface
// ------------------------------------------------------------

export const videosView = {
  title: "Videos",

  show() {
    if (!els) build();
    if (!loaded && !loading) load();
  },

  reset() {
    generation++;
    videos = [];
    state = { query: "", order: "newest", favoritesOnly: false };
    pages = 1;
    loaded = false;
    loading = false;
    editingId = null;
    missing.clear();
    els = null;
    body.replaceChildren();
  }
};
