// ============================================================
// PHOTO API CLIENT
// ============================================================

import { AWS_API_URL } from "./config.js";
import { accessToken, isDemo } from "./session.js";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// "off"   not set up, or the public demo: the site works as before
// "ready" connected
// "error" set up, but can't be reached right now
// Local tests (tests/aws) point this at a server on the same computer.
const apiUrl = () => (location.hostname === "127.0.0.1" ? globalThis.__vivvyApiUrl ?? AWS_API_URL : AWS_API_URL);

let state = "off";
let info = null;
let controller = new AbortController();
let starting = Promise.resolve();

export const awsState = () => state;
export const awsInfo = () => info;
export const awsReady = () => starting;
export const importsOpen = () => state === "ready" && info.importsEnabled;

export function startAws(user) {
  stopAws();
  const baseUrl = apiUrl();
  if (!baseUrl || isDemo(user)) return (starting = Promise.resolve());
  starting = refreshInfo();
  return starting;
}

export async function refreshInfo() {
  const signal = controller.signal;
  try {
    const found = await request("GET", "/me");
    if (!signal.aborted) { info = found; state = "ready"; }
  } catch (error) {
    if (signal.aborted) return;
    console.error("Photo service error:", error.code || error);
    if (!info) state = "error";
  }
}

// Sign-out: stop every request and forget everything.
export function stopAws() {
  controller.abort();
  controller = new AbortController();
  state = "off";
  info = null;
  starting = Promise.resolve();
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function request(method, path, body, { retries = method === "GET" ? 2 : 0 } = {}) {
  const signal = controller.signal;
  const baseUrl = apiUrl();
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      const token = await accessToken();
      if (!token) throw new ApiError(401, "unauthorized", "Please sign in again.");
      response = await fetch(baseUrl + path, {
        method, signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    } catch (error) {
      if (signal.aborted) throw new ApiError(0, "stopped", "Stopped.");
      if (error instanceof ApiError) throw error;
      if (attempt < retries) { await wait(400 * 2 ** attempt); continue; }
      throw new ApiError(0, "network", "Couldn't connect. Please check the internet connection.");
    }
    if (response.status === 401 && !renewed) {
      renewed = true;
      if (await accessToken({ renew: true }).catch(() => null)) continue;
    }
    const data = await response.json().catch(() => ({}));
    if (signal.aborted) throw new ApiError(0, "stopped", "Stopped.");
    if (response.ok) return data;
    if ((response.status >= 500 || response.status === 429) && attempt < retries) { await wait(400 * 2 ** attempt); continue; }
    throw new ApiError(response.status, data.code || "server_error", data.message || "Something went wrong. Please try again.");
  }
}

const query = params => {
  const text = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
  return text ? `?${text}` : "";
};

export const api = {
  photos: params => request("GET", `/photos${query(params)}`),
  randomPhoto: exclude => request("GET", `/photos/random${query({ exclude })}`),
  links: (ids, variant, download) => request("POST", "/photos/links", { ids, variant, download }, { retries: 2 }),
  editPhoto: (id, changes) => request("PATCH", `/photos/${id}`, changes),
  deletePhoto: id => request("DELETE", `/photos/${id}`, undefined, { retries: 2 }),
  refreshLegacy: ids => request("POST", "/legacy/refresh", { ids }, { retries: 1 }),

  albums: cursor => request("GET", `/albums${query({ cursor })}`),
  album: id => request("GET", `/albums/${id}`),
  createAlbum: (name, token) => request("POST", "/albums", { name, token }, { retries: 3 }),
  editAlbum: (id, changes) => request("PATCH", `/albums/${id}`, changes, { retries: 1 }),
  deleteAlbum: id => request("DELETE", `/albums/${id}`, undefined, { retries: 2 }),
  albumPhotos: (id, params) => request("GET", `/albums/${id}/photos${query(params)}`),
  addToAlbum: (id, refs) => request("POST", `/albums/${id}/photos`, { refs }, { retries: 2 }),
  removeFromAlbum: (id, refs) => request("POST", `/albums/${id}/photos/remove`, { refs }, { retries: 2 }),

  // Used by the import engine, which has its own patient retries.
  imports: cursor => request("GET", `/imports${query({ cursor })}`),
  import: id => request("GET", `/imports/${id}`),
  importItems: (id, cursor) => request("GET", `/imports/${id}/items${query({ cursor, limit: 500 })}`),
  createImport: token => request("POST", "/imports", { token }, { retries: 3 }),
  addItems: (id, items) => request("POST", `/imports/${id}/items`, { items }),
  reserve: (id, item) => request("POST", `/imports/${id}/uploads`, { items: [item] }).then(out => out.items[0]),
  complete: (photoId, jobId, itemId) => request("POST", `/uploads/${photoId}/complete`, { jobId, itemId }),
  setImportStatus: (id, status) => request("POST", `/imports/${id}/status`, { status }, { retries: 3 })
};
