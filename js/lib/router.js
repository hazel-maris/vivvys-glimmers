// ============================================================
// HASH ROUTER
// #/home, #/glimmers, #/photos, #/videos, #/albums
// Hash routes work on GitHub Pages without server rewrites.
// ============================================================

export const ROUTES = ["home", "glimmers", "photos", "videos", "albums"];
export const DEFAULT_ROUTE = "home";

// "#/photos" -> "photos". Anything unknown falls back to home.
export function parseRoute(hash) {
  const name = String(hash || "").replace(/^#\/?/, "").split(/[/?]/)[0].toLowerCase();
  return ROUTES.includes(name) ? name : DEFAULT_ROUTE;
}

export function routeHref(name) {
  return `#/${name}`;
}
