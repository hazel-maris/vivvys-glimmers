// ============================================================
// IMPORT DIALOG — choose photos, see exactly which albums will be
// made, change anything, then start.
// ============================================================

import { api, awsInfo } from "../aws/api.js";
import { allAlbums, sortAlbums } from "../albums-data.js";
import { plural } from "../collections.js";
import { openDialog, setBusy } from "../ui.js";
import { rememberedFolders, startImport } from "./manager.js";
import { describeGroup, describeProblems, formatBytes, groupByFolder, groupNotes, IMPORT_ACCEPT } from "./plan.js";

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
  title.textContent = job ? "Carry on with your import" : album ? `Add photos to “${album.name}”` : "Import photos";
  intro.textContent = job
    ? "Choose the same folders or photos again. Anything already saved is recognized and won't be uploaded twice."
    : "Your photos stay on your device. This saves a copy of each one here.";
  folderButton.hidden = !FOLDERS;
  render();
  openDialog(dialog, { returnFocus: opener });
  (FOLDERS ? folderButton : photosButton).focus();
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
  if (preset) return { kind: "album", id: preset.id, name: group.name };
  if (group.hidden || !group.count) return { kind: "skip", name: group.name };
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
photosButton.addEventListener("click", () => { addTo = null; photoInput.click(); });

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
    ? "Your phone gave us these photos without saying which folder they're in, so we can't tell which album they belong to. " +
      "Choose one album's photos at a time: type the album's name below, then keep adding photos to it."
    : "Photos chosen this way don't say which album they came from. Type the album's name below. " +
      "You can keep adding more photos to the same album.";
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
    ["new", "Make a new album"],
    ["unfiled", "No album (just Photos)"],
    ["skip", "Don't import these"]
  ];
  const others = groups.filter(other => other !== group && other.target.kind === "new" && other.target.name.trim());
  return [
    ...list.map(([value, label]) => element("option", { value, text: label })),
    ...(others.length ? [element("optgroup", { label: "Put together with" },
      ...others.map(other => element("option", { value: `same:${other.uid}`, text: other.target.name })))] : []),
    ...(albums.length ? [element("optgroup", { label: "Your albums" },
      ...albums.map(album => element("option", { value: `album:${album.id}`, text: album.name })))] : [])
  ];
}
const targetValue = target => (target.kind === "album" ? `album:${target.id}` : target.kind === "same" ? `same:${target.uid}` : target.kind);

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
        ? `You already have an album called “${note.album.name}”. This will make a second one.`
        : "Another folder here has the same album name. They'll be two separate albums." });
      notes.append(line);
      if (note.kind === "exists") {
        const merge = element("button", { type: "button", className: "button-secondary", text: "Add to the album I have" });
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

  const facts = `${plural(group.count, "photo")} · ${formatBytes(group.bytes)}`;
  const problems = describeProblems(group.problems);
  const li = element("li", { className: `import-group${group.target.kind === "skip" ? " is-skipped" : ""}`, "data-uid": group.uid },
    element("h3", { text: group.path || "Photos you chose" }),
    element("p", { className: "import-facts", text: group.count ? facts : "No photos that can be imported" }),
    ...(problems ? [element("p", { className: "import-problem", text: `Will be left out: ${problems}.` })] : []),
    ...(group.hidden ? [element("p", { className: "field-note", text: "This is a hidden folder, usually small copies your phone makes. It's left out unless you choose an album." })] : []),
    element("div", { className: "field" }, element("label", { for: select.id, text: "Save to" }), select),
    nameField, notes);
  if (!group.path) {
    const more = element("button", { type: "button", className: "button-secondary", text: "Add more photos to this one" });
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
    ? `Ready to import ${plural(count, "photo")} (${formatBytes(going.reduce((sum, group) => sum + group.bytes, 0))})` +
      `${made ? `. ${plural(made, "new album")} will be made` : ""}.`
    : "Nothing chosen to import yet.";
  startButton.hidden = !groups.length;
  startButton.disabled = !count;
  folderButton.textContent = groups.length ? "Choose another folder" : "Choose folders";
  photosButton.textContent = groups.length ? "Choose photos for another album" : "Choose photos";
  folderButton.classList.toggle("button-secondary", groups.length > 0);
  photosButton.classList.toggle("button-secondary", FOLDERS || groups.length > 0);
}


// ------------------------------------------------------------
// Start
// ------------------------------------------------------------

startButton.addEventListener("click", async () => {
  const going = kept();
  const unnamed = going.find(group => group.target.kind === "new" && !group.target.name.trim());
  if (unnamed) {
    errorText.textContent = "Please give this album a name.";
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
dialog.addEventListener("close", () => { opening++; groups = []; list.replaceChildren(); });
