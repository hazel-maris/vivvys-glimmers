// ============================================================
// IMPORT PLAN — turning chosen files into albums to review.
// Pure functions (no DOM, no network) so they can be unit tested.
//
// Album membership only ever comes from a real folder path. It is
// never guessed from file names or dates.
// ============================================================

export const IMPORT_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
// The picker also gets extensions: some phones give HEIC files no type.
export const IMPORT_ACCEPT = [...new Set(Object.values(IMPORT_TYPES)), ".heic", ".heif"].join(",");

const extensionOf = name => (String(name).match(/\.([a-z0-9]{1,5})$/i)?.[1] || "").toLowerCase();

// "jpg" | "png" | ... or null when it can't be saved.
export function photoExtension(file) {
  const byType = Object.entries(IMPORT_TYPES).find(([, type]) => type === file.type)?.[0];
  if (byType) return byType;
  if (file.type && file.type !== "application/octet-stream") return null;
  const ext = extensionOf(file.name);
  return Object.hasOwn(IMPORT_TYPES, ext) ? (ext === "jpeg" ? "jpg" : ext) : null;
}

// Why a file can't be imported, or null when it can.
export function problemWith(file, maxBytes) {
  if (!photoExtension(file)) return /^video\//.test(file.type) ? "video" : "unsupported_type";
  if (!file.size) return "empty_file";
  if (maxBytes && file.size > maxBytes) return "too_large";
  return null;
}

// Tiny system files that aren't photos at all (.nomedia, Thumbs.db...).
const isJunk = file => /^(\.|thumbs\.db$|desktop\.ini$)/i.test(file.name);

export function folderOf(file) {
  const path = file.webkitRelativePath || "";
  const cut = path.lastIndexOf("/");
  return cut > 0 ? path.slice(0, cut) : "";
}

// Files -> one group per real folder, plus the files that came without one.
// Returns { groups: [{ path, name, files, count, bytes, problems, hidden }], loose: [...], junk }
export function groupByFolder(files, { maxBytes } = {}) {
  const byPath = new Map();
  const loose = [];
  let junk = 0;
  for (const file of files) {
    if (isJunk(file)) { junk++; continue; }
    const path = folderOf(file);
    if (!path) { loose.push(file); continue; }
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push(file);
  }
  const groups = [...byPath].sort(([a], [b]) => a.localeCompare(b)).map(([path, list]) => describeGroup(path, list, maxBytes))
    .sort((a, b) => a.hidden - b.hidden); // hidden folders last
  nameGroups(groups);
  return { groups, loose, junk };
}

export function describeGroup(path, files, maxBytes) {
  const problems = {};
  let count = 0;
  let bytes = 0;
  for (const file of files) {
    const problem = problemWith(file, maxBytes);
    if (problem) problems[problem] = (problems[problem] || 0) + 1;
    else { count++; bytes += file.size; }
  }
  return { path, name: "", files, count, bytes, problems, hidden: path.split("/").some(part => part.startsWith(".")) };
}

// Suggest the folder's own name. When two different folders share it,
// add enough of the path to tell them apart; they stay separate albums.
function nameGroups(groups) {
  const parts = groups.map(group => group.path.split("/"));
  const label = (i, depth) => parts[i].slice(-depth).join(" – ");
  groups.forEach((group, i) => {
    let depth = 1;
    const clash = () => groups.some((_, j) => j !== i && label(j, depth).toLowerCase() === label(i, depth).toLowerCase());
    while (depth < parts[i].length && clash()) depth++;
    group.name = [...label(i, depth)].slice(0, 120).join("");
  });
}

// Things to point out before uploading.
// albums: existing [{ id, name }]; group.target: { kind: "new"|"album"|"same"|"unfiled"|"skip", ... }
export function groupNotes(group, groups, albums) {
  const notes = [];
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  if (group.target.kind === "new") {
    const twin = albums.find(album => same(album.name, group.target.name));
    if (twin) notes.push({ kind: "exists", album: twin });
    if (groups.some(other => other !== group && other.target.kind === "new" && same(other.target.name, group.target.name))) {
      notes.push({ kind: "same-name" });
    }
  }
  return notes;
}

const PROBLEM_TEXT = {
  video: ["video (videos can't be uploaded)", "videos (videos can't be uploaded)"],
  unsupported_type: ["file that isn't a JPG, PNG, WEBP or HEIC photo", "files that aren't JPG, PNG, WEBP or HEIC photos"],
  empty_file: ["empty file", "empty files"],
  too_large: ["photo that's too large", "photos that are too large"]
};
export const describeProblems = problems => Object.entries(problems)
  .map(([kind, n]) => `${n.toLocaleString()} ${PROBLEM_TEXT[kind][n === 1 ? 0 : 1]}`).join(", ");

// What went wrong with one photo, and what to do about it.
const REASONS = {
  unsupported_type: "This isn't a JPG, PNG, WEBP or HEIC photo, so it can't be saved here.",
  video: "Videos can't be uploaded. Videos can be added as YouTube links.",
  empty_file: "This file is empty. Check that it opens on your phone.",
  too_large: "This photo is too large. Try saving a smaller copy.",
  not_an_image: "This file is damaged or isn't really a photo. Check that it opens on your phone.",
  checksum_mismatch: "It was damaged on the way. Tap “Try failed photos again”.",
  unreadable: "Your phone wouldn't let us read it. It may have been moved or still be in the cloud. Choose it again.",
  file_changed: "The file changed since you chose it. Please choose it again.",
  album_gone: "Saved, but its album was deleted. You'll find it in Photos.",
  library_full: "The photo library is full.",
  network: "The connection dropped. Tap “Try failed photos again”.",
  busy: "The photo service was busy. Tap “Try failed photos again”."
};
export const describeReason = reason => REASONS[reason] || "Something went wrong. Tap “Try failed photos again”.";

export function formatBytes(bytes) {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3)).toLocaleString()} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toLocaleString(undefined, { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;
  return `${(bytes / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })} GB`;
}
