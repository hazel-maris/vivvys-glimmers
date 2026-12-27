// ============================================================
// LIST HELPERS — searching, sorting, paging, date labels.
// Pure functions with no DOM access, so they can be unit tested.
// ============================================================

// Lowercase and strip accents, so "cafe" finds "Café".
export function normalizeText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim();
}

// Every word typed must appear somewhere in the text.
export function matchesSearch(text, query) {
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = normalizeText(text);
  return words.every(word => haystack.includes(word));
}

// order: "newest" | "oldest". Ties keep a stable order by id.
export function sortByCreated(items, order = "newest") {
  const direction = order === "oldest" ? 1 : -1;
  return [...items].sort((a, b) => {
    const diff = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (diff) return diff * direction;
    return String(a.id).localeCompare(String(b.id)) * direction;
  });
}

// Glimmers matching the search and the favorites filter, in order.
export function filterGlimmers(glimmers, { query = "", favoritesOnly = false, order = "newest" } = {}) {
  return sortByCreated(
    glimmers.filter(glimmer =>
      (!favoritesOnly || glimmer.is_favorite) && matchesSearch(glimmer.content, query)
    ),
    order
  );
}

// Photos for the gallery, in order, optionally favorites only.
export function filterPhotos(photos, { favoritesOnly = false, order = "newest" } = {}) {
  return sortByCreated(
    photos.filter(photo => !favoritesOnly || photo.is_favorite),
    order
  );
}

// How many items to show after pressing "Show more" `pages` times.
export function visibleCount(total, pageSize, pages) {
  return Math.min(total, Math.max(1, pages) * pageSize);
}

// "18 Oct 2026" in the reader's own language and time zone.
export function formatDay(iso, locale = undefined, timeZone = undefined) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric", month: "short", year: "numeric", timeZone
  }).format(date);
}

// "1 glimmer", "3 glimmers"
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

// Trim, and turn an empty string into null (for optional fields).
export function optionalText(value) {
  const text = String(value ?? "").trim();
  return text ? text : null;
}
