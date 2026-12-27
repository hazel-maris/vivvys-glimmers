// ============================================================
// GLIMMERS — every saved glimmer: search, sort, favorite,
// edit and delete (with confirmation).
// ============================================================

import { db } from "../supabase.js";
import { filterGlimmers, formatDay, plural } from "../lib/collections.js";
import { confirmDialog, toast, stateMessage, iconSvg, setBusy } from "../lib/ui.js";
import { openAddGlimmer } from "../lib/add-dialog.js";
import { emit, on } from "../lib/events.js";

const root = document.querySelector('[data-view="glimmers"]');
const body = root.querySelector(".view-body");

let glimmers = [];
let state = { query: "", order: "newest", favoritesOnly: false };
let loaded = false;
let loading = false;
let editingId = null;
let generation = 0;

let els = null; // built on first show


// ------------------------------------------------------------
// Page skeleton
// ------------------------------------------------------------

function build() {
  body.innerHTML = `
    <div class="toolbar">
      <button type="button" class="toolbar-add" data-action="add">
        ${iconSvg("plus")}<span>Add a glimmer</span>
      </button>
      <div class="search-field">
        <label for="glimmer-search">Search glimmers</label>
        <input id="glimmer-search" type="search" autocomplete="off"
               placeholder="Type a word, like “garden”" enterkeyhint="search">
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
    <div class="glimmer-list"></div>`;

  els = {
    search: body.querySelector("#glimmer-search"),
    count: body.querySelector(".list-count"),
    list: body.querySelector(".glimmer-list"),
    favorites: body.querySelector('[data-action="favorites"]'),
    add: body.querySelector('[data-action="add"]')
  };

  els.add.addEventListener("click", () => openAddGlimmer(els.add));

  let searchTimer = null;
  els.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.search.value;
      render();
    }, 150);
  });

  body.querySelectorAll("[data-order]").forEach(button => {
    button.addEventListener("click", () => {
      state.order = button.dataset.order;
      body.querySelectorAll("[data-order]").forEach(b =>
        b.setAttribute("aria-pressed", String(b === button)));
      render();
    });
  });

  els.favorites.addEventListener("click", () => {
    state.favoritesOnly = !state.favoritesOnly;
    els.favorites.setAttribute("aria-pressed", String(state.favoritesOnly));
    render();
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
  if (!glimmers.length) {
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({ title: "Loading your glimmers...", icon: "sparkle" }));
  }

  const { data, error } = await db
    .from("glimmers")
    .select("id, content, created_at, is_favorite")
    .order("created_at", { ascending: false });

  if (run !== generation) return;
  loading = false;

  if (error) {
    console.error("Glimmer list error:", error);
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({
      title: "Couldn't load your glimmers",
      message: "Please check the internet connection and try again.",
      icon: "sparkle"
    }));
    return;
  }

  glimmers = data || [];
  loaded = true;
  render();
}


// ------------------------------------------------------------
// Drawing the list
// ------------------------------------------------------------

function render() {
  if (!els || loading) return;
  const shown = filterGlimmers(glimmers, state);

  if (!glimmers.length) {
    els.count.textContent = "";
    els.list.replaceChildren(stateMessage({
      title: "No glimmers yet",
      message: "Tap “Add a glimmer” to write down something that made you smile.",
      icon: "sparkle"
    }));
    return;
  }

  if (!shown.length) {
    els.count.textContent = "No glimmers match.";
    els.list.replaceChildren(stateMessage({
      title: state.favoritesOnly && !state.query.trim()
        ? "No favorites yet"
        : "Nothing found",
      message: state.favoritesOnly && !state.query.trim()
        ? "Tap the heart on a glimmer to make it a favorite."
        : "Try a different word, or clear the search.",
      icon: state.favoritesOnly ? "heart" : "sparkle"
    }));
    return;
  }

  const filtered = state.query.trim() || state.favoritesOnly;
  els.count.textContent = filtered
    ? `Showing ${plural(shown.length, "glimmer")} of ${glimmers.length}`
    : plural(shown.length, "glimmer");

  els.list.replaceChildren(...shown.map(card));
}

function card(glimmer) {
  const article = document.createElement("article");
  article.className = "glimmer-card";
  article.dataset.id = glimmer.id;

  if (glimmer.id === editingId) {
    article.append(editForm(glimmer));
    return article;
  }

  const text = document.createElement("p");
  text.className = "glimmer-text";
  text.textContent = glimmer.content;

  const date = document.createElement("p");
  date.className = "glimmer-date";
  const day = formatDay(glimmer.created_at);
  date.textContent = day ? `Added ${day}` : "";

  const actions = document.createElement("div");
  actions.className = "card-actions";
  actions.innerHTML = `
    <button type="button" class="favorite-button" data-action="favorite"
            aria-pressed="${glimmer.is_favorite}">
      ${iconSvg("heart")}<span>Favorite</span>
    </button>
    <button type="button" class="button-secondary" data-action="edit">Edit</button>
    <button type="button" class="button-secondary" data-action="delete">Delete</button>`;

  // Name each button after its glimmer for screen readers.
  const short = glimmer.content.length > 40
    ? `${glimmer.content.slice(0, 40)}…`
    : glimmer.content;
  actions.querySelector('[data-action="favorite"]').setAttribute("aria-label", `Favorite: ${short}`);
  actions.querySelector('[data-action="edit"]').setAttribute("aria-label", `Edit: ${short}`);
  actions.querySelector('[data-action="delete"]').setAttribute("aria-label", `Delete: ${short}`);

  article.append(text, date, actions);
  return article;
}

function editForm(glimmer) {
  const form = document.createElement("form");
  form.className = "glimmer-edit";
  const inputId = `edit-${glimmer.id}`;
  form.innerHTML = `
    <label for="${inputId}">Edit this glimmer</label>
    <textarea id="${inputId}" rows="4" maxlength="500" required></textarea>
    <p class="form-error" role="alert"></p>
    <div class="form-row">
      <button type="submit">Save</button>
      <button type="button" class="button-secondary" data-action="cancel-edit">Cancel</button>
    </div>`;
  form.querySelector("textarea").value = glimmer.content;
  return form;
}

function focusCard(id, selector) {
  const target = els.list.querySelector(`[data-id="${id}"] ${selector}`);
  target?.focus();
}


// ------------------------------------------------------------
// Actions
// ------------------------------------------------------------

async function onListClick(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const id = button.closest("[data-id]")?.dataset.id;
  const glimmer = glimmers.find(item => item.id === id);
  if (!glimmer) return;

  switch (button.dataset.action) {
    case "favorite": return toggleFavorite(glimmer, button);
    case "edit": return startEdit(glimmer);
    case "cancel-edit": return cancelEdit(glimmer);
    case "delete": return remove(glimmer, button);
  }
}

async function toggleFavorite(glimmer, button) {
  const value = !glimmer.is_favorite;
  button.disabled = true;

  const { error } = await db
    .from("glimmers")
    .update({ is_favorite: value })
    .eq("id", glimmer.id);

  if (error) {
    console.error("Favorite error:", error);
    button.disabled = false;
    toast("Couldn't change the favorite. Please try again.", { tone: "error" });
    return;
  }

  glimmer.is_favorite = value;
  render();
  // With "Favorites only" on, an un-favorited card disappears.
  const again = els.list.querySelector(`[data-id="${glimmer.id}"] [data-action="favorite"]`);
  (again || els.favorites).focus();
  toast(value ? "Added to favorites ♡" : "Removed from favorites");
}

function startEdit(glimmer) {
  editingId = glimmer.id;
  render();
  const textarea = els.list.querySelector(`[data-id="${glimmer.id}"] textarea`);
  textarea?.focus();
  textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
}

function cancelEdit(glimmer) {
  editingId = null;
  render();
  focusCard(glimmer.id, '[data-action="edit"]');
}

async function onEditSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const id = form.closest("[data-id]")?.dataset.id;
  const glimmer = glimmers.find(item => item.id === id);
  if (!glimmer) return;

  const content = form.querySelector("textarea").value.trim();
  const errorText = form.querySelector(".form-error");
  if (!content) {
    errorText.textContent = "A glimmer can't be empty.";
    return;
  }
  if (content === glimmer.content) {
    cancelEdit(glimmer);
    return;
  }

  const save = form.querySelector('button[type="submit"]');
  setBusy(save, true, "Saving...");
  errorText.textContent = "";

  const { error } = await db
    .from("glimmers")
    .update({ content })
    .eq("id", glimmer.id);

  setBusy(save, false);

  if (error) {
    console.error("Glimmer edit error:", error);
    errorText.textContent = "Couldn't save your changes. Please try again.";
    return;
  }

  glimmer.content = content;
  editingId = null;
  render();
  focusCard(glimmer.id, '[data-action="edit"]');
  toast("Your glimmer was updated ♡", { tone: "success" });
  emit("glimmers-changed", { source: "glimmers" });
}

async function remove(glimmer, button) {
  const confirmed = await confirmDialog({
    title: "Delete this glimmer?",
    message: `“${glimmer.content}” will be gone for good. This can't be undone.`,
    confirmLabel: "Delete",
    cancelLabel: "Keep it",
    danger: true,
    returnFocus: button
  });
  if (!confirmed) return;

  const { error } = await db.from("glimmers").delete().eq("id", glimmer.id);

  if (error) {
    console.error("Glimmer delete error:", error);
    toast("Couldn't delete the glimmer. Please try again.", { tone: "error" });
    return;
  }

  // Move focus to the next card (or the search box) so it isn't lost.
  const shown = filterGlimmers(glimmers, state);
  const position = shown.findIndex(item => item.id === glimmer.id);
  const neighbor = shown[position + 1] || shown[position - 1];

  glimmers = glimmers.filter(item => item.id !== glimmer.id);
  render();
  if (neighbor) focusCard(neighbor.id, '[data-action="delete"]');
  else els.search.focus();

  toast("The glimmer was deleted.");
  emit("glimmers-changed", { source: "glimmers" });
}

// Glimmers added from the Add dialog.
on("glimmers-changed", ({ source }) => {
  if (loaded && source !== "glimmers") load();
});


// ------------------------------------------------------------
// View interface
// ------------------------------------------------------------

export const glimmersView = {
  title: "Glimmers",

  show() {
    if (!els) build();
    if (!loaded && !loading) load();
  },

  reset() {
    generation++;
    glimmers = [];
    state = { query: "", order: "newest", favoritesOnly: false };
    loaded = false;
    loading = false;
    editingId = null;
    els = null;
    body.replaceChildren();
  }
};
