// ============================================================
// BULK UPLOAD DIALOG — choose photos, see them, pick their album, then
// start. Opened from inside an album, everything goes to that album.
// ============================================================

import { api, awsInfo } from "../aws/api.js";
import { allAlbums, sortAlbums } from "../albums-data.js";
import { plural } from "../collections.js";
import { openDialog, setBusy } from "../ui.js";
import { rememberedFolders, startImport } from "./manager.js";
import { describeGroup, describeProblems, groupByFolder, groupNotes, IMPORT_ACCEPT, problemWith } from "./plan.js";
import { clearPreviews, previewTile } from "./previews.js";

const dialog = document.getElementById("import-dialog");
const q = selector => dialog.querySelector(selector);
const title = document.getElementById("import-title");
const intro = q("[data-intro]");
const notice = q("[data-notice]");
const list = q("[data-groups]");
const summary = q("[data-summary]");
const errorText = q("[data-error]");
const startButton = q("[data-start]");
const folderButton = q("[data-folders]");
const photosButton = q("[data-photos]");
const folderInput = q("[data-folder-input]");
const photoInput = q("[data-photo-input]");
const reading = q("[data-reading]");

// Older phones and some browsers can't choose a folder.
const FOLDERS = "webkitdirectory" in document.createElement("input");
photoInput.accept = IMPORT_ACCEPT;

let groups = [];
let albums = [];
let plan = null;      // a token, so a repeated "Start" can't make albums twice
let resume = null;    // { id, folders: Map } when carrying on
let preset = null;    // the album this was opened from
let addTo = null;     // the group the next loose photos belong to
let nextId = 1;
let opening = 0;

export async function openImport({ opener, album = null, job = null } = {}) {
  const run = ++opening;
  groups = [];
  plan = crypto.randomUUID();
  resume = null;
  preset = album;
  addTo = null;
  errorText.textContent = "";
  notice.hidden = true;
  title.textContent = job ? "Finish your upload" : album ? `Add to “${album.name}”` : "Bulk upload";
  intro.textContent = job
    ? "Pick the same photos again. We'll skip the ones you already saved."
    : album
      ? "Pick the photos you want in this album."
      : "Pick your photos. They stay on your phone too.";
  folderButton.hidden = !FOLDERS;
  render();
  openDialog(dialog, { returnFocus: opener });
  (FOLDERS && !album ? folderButton : photosButton).focus();
  // Inside an album there's nothing to decide first: go straight to the photos.
  if (album) photoInput.click();
  try {
    const [found, folders] = await Promise.all([allAlbums(), job ? rememberedFolders(job.id) : null]);
    if (run !== opening) return;
    albums = sortAlbums(found, "name");
    if (job) resume = { id: job.id, folders };
    // Photos may have been chosen while this was loading.
    groups.forEach(group => { if (!group.touched) group.target = firstTarget(group); });
    render();
  } catch (error) {
    if (run === opening) errorText.textContent = error.message;
  }
}

export function resetImportDialog() {
  opening++;
  clearPreviews();
  groups = [];
  albums = [];
  resume = preset = addTo = null;
  list.replaceChildren();
  folderInput.value = photoInput.value = "";
}

function firstTarget(group) {
  const before = resume?.folders.get(group.path);
  if (before && (!before.id || albums.some(album => album.id === before.id))) {
    return before.id ? { kind: "album", id: before.id, name: group.name } : { kind: "unfiled", name: group.name };
  }
  if (group.hidden || !group.count) return { kind: "skip", name: group.name };
  if (preset) return { kind: "album", id: preset.id, name: group.name };
  return { kind: "new", name: group.name };
}

function addGroup(group) {
  group.uid = nextId++;
  group.target = firstTarget(group);
  groups.push(group);
  return group;
}

const sameFile = file => `${file.webkitRelativePath || ""}|${file.name}|${file.size}|${file.lastModified}`;
function addFiles(group, files) {
  const have = new Set(group.files.map(sameFile));
  const fresh = files.filter(file => !have.has(sameFile(file)));
  Object.assign(group, describeGroup(group.path, [...group.files, ...fresh], awsInfo()?.maxPhotoBytes), { name: group.name });
}


// ------------------------------------------------------------
// Choosing
// ------------------------------------------------------------

folderButton.addEventListener("click", () => folderInput.click());
photosButton.addEventListener("click", () => {
  // Inside an album, more photos simply join the ones already chosen.
  addTo = preset ? groups.find(group => !group.path) || null : null;
  photoInput.click();
});

function take(input, wantedFolders) {
  const files = Array.from(input.files);
  input.value = "";
  if (!files.length) return;
  errorText.textContent = "";
  const found = groupByFolder(files, { maxBytes: awsInfo()?.maxPhotoBytes });

  for (const group of found.groups) {
    const same = groups.find(g => g.path === group.path);
    if (same) addFiles(same, group.files);
    else addGroup(group);
  }

  let focusGroup = null;
  if (found.loose.length) {
    let group = addTo && groups.includes(addTo) ? addTo : null;
    if (!group) group = addGroup(describeGroup("", [], null));
    addFiles(group, found.loose);
    if (!group.touched) group.target = firstTarget({ ...group, hidden: false });
    focusGroup = group;
  }

  notice.hidden = !(found.loose.length && !preset);
  notice.textContent = wantedFolders
    ? "We couldn't see your albums. Pick one album at a time."
    : "Pick one album at a time. Type its name below.";
  addTo = null;
  render();
  const input2 = focusGroup && list.querySelector(`[data-uid="${focusGroup.uid}"] input[type="text"]`);
  if (input2 && !input2.closest("[hidden]") && !input2.value) input2.focus();
  else summary.focus();
}

// Reading a big folder can take the phone a while.
folderInput.addEventListener("change", () => take(folderInput, true));
photoInput.addEventListener("change", () => take(photoInput, false));
for (const input of [folderInput, photoInput]) {
  input.addEventListener("click", () => { reading.hidden = false; });
  input.addEventListener("change", () => { reading.hidden = true; });
  input.addEventListener("cancel", () => { reading.hidden = true; });
}


// ------------------------------------------------------------
// Review
// ------------------------------------------------------------

const element = (tag, { text, className, ...rest } = {}, ...children) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  for (const [name, value] of Object.entries(rest)) if (value !== false && value !== null) el.setAttribute(name, value === true ? "" : value);
  el.append(...children);
  return el;
};

function options(group) {
  const list = [
    ["new", "A new album"],
    ["unfiled", "No album"],
    ["skip", "Don't upload these"]
  ];
  const others = groups.filter(other => other !== group && other.target.kind === "new" && other.target.name.trim());
  return [
    ...list.map(([value, label]) => element("option", { value, text: label })),
    ...(others.length ? [element("optgroup", { label: "Same album as" },
      ...others.map(other => element("option", { value: `same:${other.uid}`, text: other.target.name })))] : []),
    ...(albums.length ? [element("optgroup", { label: "Your albums" },
      ...albums.map(album => element("option", { value: `album:${album.id}`, text: album.name })))] : [])
  ];
}
const targetValue = target => (target.kind === "album" ? `album:${target.id}` : target.kind === "same" ? `same:${target.uid}` : target.kind);

// The photos themselves, a few at a time. Kept on the group, so choosing an
// album doesn't draw them all again.
const FIRST = 12;
function previews(group) {
  const usable = group.files.filter(file => !problemWith(file, awsInfo()?.maxPhotoBytes));
  group.show ??= FIRST;
  if (!group.previews) {
    const grid = element("div", { className: "preview-grid" });
    const more = element("button", { type: "button", className: "button-secondary preview-more" });
    const info = element("p", { className: "field-note", role: "status" });
    const advice = element("p", { className: "import-notice", hidden: true });
    group.previews = { grid, more, info, advice, drawn: new Set(), read: 0, dates: 0, places: 0 };
    more.addEventListener("click", () => { group.show += 24; previews(group); if (more.hidden) grid.lastElementChild?.scrollIntoView({ block: "nearest" }); });
  }
  const p = group.previews;
  for (const file of usable.slice(0, group.show)) {
    if (p.drawn.has(file)) continue;
    p.drawn.add(file);
    p.grid.append(previewTile(file, { onInfo: found => {
      p.read++;
      p.dates += found.date;
      p.places += found.place;
      describeInfo(group);
    } }));
  }
  const left = usable.length - p.drawn.size;
  p.more.hidden = left <= 0;
  p.more.textContent = `Show ${left.toLocaleString()} more`;
  describeInfo(group);
  return [p.grid, p.more, p.info, p.advice];
}

// Say whether the phone passed on when and where the photos were taken.
// Once they're uploaded without it, it's too late to get it back.
function describeInfo(group) {
  const { info, advice, drawn, read, dates, places } = group.previews;
  info.hidden = !drawn.size;
  if (read < drawn.size) { info.textContent = "Looking for dates and places..."; return; }
  const part = n => `${n.toLocaleString()} of ${read.toLocaleString()}`;
  info.textContent = dates === read && places === read ? "Dates and places found ♡"
    : !dates && !places ? "No dates or places found."
      : `Dates found: ${part(dates)}. Places found: ${part(places)}.`;
  advice.hidden = !(dates && !places);
  // Only a copy made over a cable is sure to keep the place (see docs/import-guide.md).
  advice.textContent = "No places found. Want them? Ask for help before you upload.";
}

function card(group) {
  const id = `import-group-${group.uid}`;
  const select = element("select", { id: `${id}-to` }, ...options(group));
  select.value = targetValue(group.target);
  const name = element("input", { id: `${id}-name`, type: "text", maxlength: 120, autocomplete: "off", placeholder: "Like “Summer 2019”" });
  name.value = group.target.name || "";
  const nameField = element("div", { className: "field", hidden: group.target.kind !== "new" },
    element("label", { for: name.id, text: "Album name" }), name);
  const notes = element("div", { className: "import-notes", role: "status" });

  const drawNotes = () => {
    notes.replaceChildren();
    for (const note of groupNotes(group, groups, albums)) {
      const line = element("p", { text: note.kind === "exists"
        ? `You already have an album called “${note.album.name}”.`
        : "Two albums have this same name." });
      notes.append(line);
      if (note.kind === "exists") {
        const merge = element("button", { type: "button", className: "button-secondary", text: "Use that album" });
        merge.addEventListener("click", () => { setTarget({ kind: "album", id: note.album.id }); });
        notes.append(merge);
      }
    }
  };
  const setTarget = target => {
    group.touched = true;
    group.target = { name: group.target.name, ...target };
    render();
    document.getElementById(select.id)?.focus();
  };

  select.addEventListener("change", () => {
    const [kind, value] = select.value.split(/:(.*)/);
    setTarget(kind === "album" ? { kind, id: value } : kind === "same" ? { kind, uid: Number(value) } : { kind });
  });
  name.addEventListener("input", () => { group.touched = true; group.target.name = name.value; drawNotes(); });
  name.addEventListener("change", () => { if (groups.length > 1) queueMicrotask(refreshOptions); });

  const facts = plural(group.count, "photo");
  const problems = describeProblems(group.problems);
  const li = element("li", { className: `import-group${group.target.kind === "skip" ? " is-skipped" : ""}`, "data-uid": group.uid },
    // Pictures say more than folder and file names; screen readers still get the name.
    element("h3", { className: "visually-hidden", text: group.path || "Photos you chose" }),
    ...previews(group),
    element("p", { className: "import-facts", text: group.count ? facts : "No photos here" }),
    ...(problems ? [element("p", { className: "import-problem", text: `Skipping ${problems}.` })] : []),
    ...(group.hidden ? [element("p", { className: "field-note", text: "These are small copies. You can skip them." })] : []),
    // Opened from an album: it's already decided.
    ...(preset ? [] : [element("div", { className: "field" }, element("label", { for: select.id, text: "Put them in" }), select), nameField, notes]));
  if (!group.path && !preset) {
    const more = element("button", { type: "button", className: "button-secondary", text: "Add more photos" });
    more.addEventListener("click", () => { addTo = group; photoInput.click(); });
    li.append(more);
  }
  drawNotes();
  return li;
}

// Names changed: keep the "Put together with" choices up to date without
// redrawing the box being typed in.
function refreshOptions() {
  for (const group of groups) {
    const select = document.getElementById(`import-group-${group.uid}-to`);
    if (!select) continue;
    select.replaceChildren(...options(group));
    select.value = targetValue(group.target);
  }
}

const kept = () => groups.filter(group => group.target.kind !== "skip" && group.files.length);

function render() {
  // "Together with" a folder that is no longer a new album: back to its own.
  for (const group of groups) {
    if (group.target.kind === "same" && !groups.some(g => g.uid === group.target.uid && g.target.kind === "new")) group.target = { kind: "new", name: group.target.name };
  }
  list.replaceChildren(...groups.map(card));
  const going = kept();
  const count = going.reduce((sum, group) => sum + group.count, 0);
  const made = going.filter(group => group.target.kind === "new").length;
  summary.hidden = !groups.length;
  summary.textContent = count
    ? `Ready: ${plural(count, "photo")}` +
      `${preset ? ` to “${preset.name}”` : made ? `, ${plural(made, "new album")}` : ""}.`
    : "No photos picked yet.";
  startButton.hidden = !groups.length;
  startButton.disabled = !count;
  folderButton.textContent = groups.length ? "Pick another folder" : "Pick a folder";
  photosButton.textContent = groups.length ? (preset ? "Pick more photos" : "Start another album") : "Pick photos";
  folderButton.classList.toggle("button-secondary", Boolean(preset) || groups.length > 0);
  photosButton.classList.toggle("button-secondary", (FOLDERS && !preset) || groups.length > 0);
}


// ------------------------------------------------------------
// Start
// ------------------------------------------------------------

startButton.addEventListener("click", async () => {
  const going = kept();
  const unnamed = going.find(group => group.target.kind === "new" && !group.target.name.trim());
  if (unnamed) {
    errorText.textContent = "Type a name for this album.";
    document.getElementById(`import-group-${unnamed.uid}-name`).focus();
    return;
  }
  const run = opening;
  errorText.textContent = "";
  setBusy(startButton, true, "Getting ready...");
  try {
    const made = new Map();
    const albumFor = async group => {
      const { target } = group;
      if (target.kind === "unfiled") return null;
      if (target.kind === "album") return { id: target.id, name: albums.find(a => a.id === target.id)?.name || preset?.name || "Album" };
      if (target.kind === "same") return albumFor(groups.find(g => g.uid === target.uid));
      if (!made.has(group.uid)) made.set(group.uid, (await api.createAlbum(target.name.trim(), `${plan}:${group.uid}:${target.name.trim()}`)).album);
      return made.get(group.uid);
    };
    const ready = [];
    for (const group of going) ready.push({ path: group.path, files: group.files, album: await albumFor(group) });
    if (run !== opening) return;
    await startImport(ready, { jobId: resume?.id, token: plan });
    // After the dialog has handed focus back to its opener.
    dialog.addEventListener("close", () => setTimeout(() => {
      const panel = document.getElementById("import-panel");
      panel.hidden = false;
      panel.focus();
    }), { once: true });
    dialog.close();
  } catch (error) {
    errorText.textContent = error.message;
  } finally {
    setBusy(startButton, false);
  }
});

dialog.querySelectorAll("[data-cancel]").forEach(button => button.addEventListener("click", () => dialog.close()));
dialog.addEventListener("close", () => { opening++; groups = []; clearPreviews(); list.replaceChildren(); });
