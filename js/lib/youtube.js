// ============================================================
// YOUTUBE LINKS — understand the many ways a link can be shared,
// keep only the video's ID (and a start time, if the link has one).
// Pure functions with no network or DOM access, for unit tests.
// ============================================================

const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
  "youtu.be", "www.youtu.be",
  "youtube-nocookie.com", "www.youtube-nocookie.com"
]);
// Paths whose next part is the video ID: /shorts/ID, /live/ID, ...
const ID_PATHS = new Set(["shorts", "live", "embed", "v", "e"]);

const MESSAGES = {
  empty: "Please paste a YouTube link.",
  notYouTube: "That doesn't look like a YouTube link. In YouTube, tap Share, then Copy link, and paste it here.",
  playlist: "That's a link to a playlist. Please open one video, tap Share, then Copy link.",
  channel: "That's a link to a YouTube channel, not a video. Please open one video, tap Share, then Copy link.",
  noVideo: "Couldn't find a video in that link. In YouTube, tap Share, then Copy link, and paste it here."
};

// Find the first link-like piece of text. Share text from phones can
// look like "Look at this! https://youtu.be/abc… via YouTube".
function findLink(text) {
  const withScheme = text.match(/https?:\/\/[^\s<>"']+/i);
  if (withScheme) return withScheme[0];
  const bare = text.match(/(?:^|\s)((?:www\.|m\.|music\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s<>"']*)/i);
  return bare ? `https://${bare[1]}` : null;
}

// Split "https://host/path?query#hash" without the browser's URL class
// (so the same code runs in tests). Only http(s) web addresses count.
function splitUrl(link) {
  const match = link.match(/^https?:\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i);
  if (!match) return null;
  const host = match[1].toLowerCase().replace(/:\d+$/, "");
  if (host.includes("@")) return null; // "user@host" tricks
  return { host, path: match[2] || "/", query: params(match[3]), hash: params(match[4]) };
}

function params(text) {
  const map = new Map();
  for (const pair of String(text || "").replace(/^[?#]/, "").split("&")) {
    if (!pair) continue;
    const [key, ...rest] = pair.split("=");
    let value = rest.join("=");
    try { value = decodeURIComponent(value.replace(/\+/g, " ")); } catch { /* keep as is */ }
    if (!map.has(key)) map.set(key, value);
  }
  return map;
}

// "90", "90s", "1m30s", "1h2m3s", "1:30" -> seconds. Null if not usable.
export function parseStartTime(value) {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  let seconds = null;
  if (/^\d+s?$/.test(text)) {
    seconds = parseInt(text, 10);
  } else if (/^(\d+h)?(\d+m)?(\d+s)?$/.test(text) && text) {
    const part = unit => Number((text.match(new RegExp(`(\\d+)${unit}`)) || [0, 0])[1]);
    seconds = part("h") * 3600 + part("m") * 60 + part("s");
  } else if (/^(\d+:)?\d{1,2}:\d{2}$/.test(text)) {
    seconds = text.split(":").reduce((total, n) => total * 60 + Number(n), 0);
  }
  return seconds && seconds > 0 && seconds < 86400 ? seconds : null;
}

// Paste anything; get { id, start } or { error } with friendly words.
export function parseYouTubeLink(input) {
  const text = String(input ?? "").trim();
  if (!text) return { error: MESSAGES.empty };

  // A bare 11-character ID on its own.
  if (ID.test(text)) return { id: text, start: null };

  const link = findLink(text);
  if (!link) return { error: MESSAGES.notYouTube };

  const url = splitUrl(link.replace(/[).,!?]+$/, ""));
  if (!url || !HOSTS.has(url.host)) return { error: MESSAGES.notYouTube };

  const parts = url.path.split("/").filter(Boolean);
  let id = null;

  if (url.host.endsWith("youtu.be")) {
    id = parts[0] || null;
  } else if (parts[0] === "watch" || url.query.has("v")) {
    id = url.query.get("v");
  } else if (ID_PATHS.has(parts[0])) {
    id = parts[1] || null;
  } else if (parts[0] === "playlist") {
    return { error: MESSAGES.playlist };
  } else if (parts[0]?.startsWith("@") || ["channel", "c", "user"].includes(parts[0])) {
    return { error: MESSAGES.channel };
  }

  if (!id || !ID.test(id)) {
    return { error: url.query.has("list") ? MESSAGES.playlist : MESSAGES.noVideo };
  }

  const start = parseStartTime(url.query.get("t"))
    ?? parseStartTime(url.query.get("start"))
    ?? parseStartTime(url.hash.get("t"));

  return { id, start };
}

// The link that opens the video in YouTube (or the YouTube app).
export function watchUrl(id, start = null) {
  const base = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  return start ? `${base}&t=${start}s` : base;
}

export function thumbnailUrl(id) {
  return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;
}

// 90 -> "1:30", 3725 -> "1:02:05"
export function formatStart(seconds) {
  if (!seconds) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// Her own title first, then YouTube's, then a plain fallback.
export function videoTitle(video) {
  return video?.title || video?.youtube_title || "A YouTube video";
}
