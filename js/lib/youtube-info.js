// ============================================================
// YOUTUBE DETAILS — ask YouTube for a video's title and channel.
// Uses YouTube's public oEmbed address: no key, nothing secret.
// Only the video's link is sent, never anything about Vivvy.
// Never throws: every problem becomes a status.
//   { status: "ok", title, channel }
//   { status: "unavailable" }  private, removed, or never existed
//   { status: "unknown" }      no internet, slow, or YouTube had a hiccup
// ============================================================

import { watchUrl } from "./youtube.js";

const cache = new Map();
const TIMEOUT_MS = 8000;

export async function fetchVideoInfo(id) {
  if (cache.has(id)) return cache.get(id);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let result;
  try {
    const address = "https://www.youtube.com/oembed?format=json&url=" +
      encodeURIComponent(watchUrl(id));
    const response = await fetch(address, {
      signal: controller.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer"
    });
    if (response.ok) {
      const data = await response.json();
      result = {
        status: "ok",
        title: typeof data.title === "string" ? data.title.slice(0, 300) : null,
        channel: typeof data.author_name === "string" ? data.author_name.slice(0, 200) : null
      };
    } else if ([400, 401, 403, 404].includes(response.status)) {
      result = { status: "unavailable" };
    } else {
      result = { status: "unknown" };
    }
  } catch {
    result = { status: "unknown" };
  } finally {
    clearTimeout(timer);
  }

  // Remember answers, but ask again next time if YouTube didn't answer.
  if (result.status !== "unknown") cache.set(id, result);
  return result;
}

export function clearVideoInfo() {
  cache.clear();
}
