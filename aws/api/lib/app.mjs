// ============================================================
// THE API — every route, and the checks that run before them
// ============================================================

import { createAuth } from "./auth.mjs";
import { createDb } from "./db.mjs";
import { createLegacy } from "./legacy.mjs";
import { createPhotos } from "./photos.mjs";
import { createAlbums } from "./albums.mjs";
import { createImports } from "./imports.mjs";
import { createSweeper } from "./sweep.mjs";
import { bad, HttpError, notFound, parseRef, requireList, requireUuid } from "./http.mjs";

export function createApp({ ddb, s3, queue, config, fetch = globalThis.fetch, now = Date.now, backoff, log = () => {} }) {
  const limits = config.limits;
  const db = createDb({ ddb, table: config.table, backoff });
  const auth = createAuth({ ...config, fetch, now });
  const legacy = createLegacy({ ...config, fetch });
  const photos = createPhotos({ db, s3, limits, now });
  const albums = createAlbums({ db, legacy, limits, now });
  const imports = createImports({ db, s3, queue, limits, now });
  const sweep = createSweeper({ db, photos, albums, imports, queue, now, log });

  const uuids = (value, max) => requireList(value, max, id => requireUuid(id), "photos");
  const refs = (value, max) => requireList(value, max, ref => parseRef(ref).ref, "photos");

  // [method, path, handler({ owner, token, id, query, body })]
  const routes = [
    ["GET", "/me", async c => ({ importsEnabled: limits.importsEnabled, maxPhotoBytes: limits.maxPhotoBytes, ...await photos.summary(c.owner) })],

    ["GET", "/photos", c => photos.list(c.owner, { ...c.query, favorites: c.query.favorites === "1" })],
    ["GET", "/photos/random", c => photos.random(c.owner, c.query.exclude)],
    ["POST", "/photos/links", c => photos.links(c.owner, uuids(c.body.ids, 60), c.body.variant, c.body.download === true)],
    ["PATCH", "/photos/:id", c => photos.edit(c.owner, c.id, c.body)],
    ["DELETE", "/photos/:id", c => photos.remove(c.owner, c.id, albums)],
    ["POST", "/legacy/refresh", c => albums.refreshLegacy(c.owner, uuids(c.body.ids, 60), c.token, photos)],

    ["GET", "/albums", c => albums.list(c.owner, c.query)],
    ["POST", "/albums", c => albums.create(c.owner, c.body)],
    ["GET", "/albums/:id", c => albums.get(c.owner, c.id)],
    ["PATCH", "/albums/:id", c => albums.edit(c.owner, c.id, c.body)],
    ["DELETE", "/albums/:id", c => albums.remove(c.owner, c.id)],
    ["GET", "/albums/:id/photos", c => albums.photos(c.owner, c.id, c.query)],
    ["POST", "/albums/:id/photos", c => albums.addMembers(c.owner, c.id, refs(c.body.refs, 200), c.token)],
    ["POST", "/albums/:id/photos/remove", c => albums.removeMembers(c.owner, c.id, refs(c.body.refs, 200))],

    ["GET", "/imports", c => imports.list(c.owner, c.query)],
    ["POST", "/imports", c => imports.create(c.owner, c.body)],
    ["GET", "/imports/:id", c => imports.get(c.owner, c.id)],
    ["GET", "/imports/:id/items", c => imports.items(c.owner, c.id, c.query)],
    ["POST", "/imports/:id/items", c => imports.addItems(c.owner, c.id, c.body)],
    ["POST", "/imports/:id/uploads", c => imports.reserve(c.owner, c.id, c.body)],
    ["POST", "/imports/:id/status", c => imports.setStatus(c.owner, c.id, c.body.status)],
    ["POST", "/uploads/:id/complete", c => imports.complete(c.owner, c.id, c.body)]
  ].map(([method, path, run]) => ({ method, path, parts: path.split("/").slice(1), run }));

  function match(method, path) {
    const parts = path.split("/").slice(1);
    // Fixed paths ("/photos/random") are listed before "/photos/:id".
    return routes.filter(r => r.method === method && r.parts.length === parts.length)
      .find(r => r.parts.every((part, i) => part === ":id" || part === parts[i]));
  }

  async function handle(event) {
    const started = now();
    const method = event.requestContext.http.method;
    const path = event.rawPath.replace(/\/+$/, "") || "/";
    let route;
    let status = 200;
    let body;
    try {
      // Signed in first, for every path, so nothing is revealed to strangers.
      const caller = await auth(event.headers);
      // The public demo never reaches real storage, for reading or writing.
      if (caller.demo) throw new HttpError(403, "demo", "Albums aren't part of the demo.");
      route = match(method, path);
      if (!route) throw notFound("page");
      const parts = path.split("/").slice(1);
      const at = route.parts.indexOf(":id");
      let input = {};
      if (event.body) {
        if (event.body.length > 400000) throw new HttpError(413, "too_large", "That request is too large.");
        try { input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body); } catch { throw bad("invalid_json", "Invalid request."); }
        if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("invalid_json", "Invalid request.");
      }
      body = await route.run({
        owner: caller.owner, token: caller.token, query: event.queryStringParameters || {}, body: input,
        id: at < 0 ? null : requireUuid(parts[at])
      });
    } catch (error) {
      if (error instanceof HttpError) {
        status = error.status;
        body = { code: error.code, message: error.message };
      } else {
        status = ["ThrottlingException", "ProvisionedThroughputExceededException", "SlowDown"].includes(error.name) ? 503 : 500;
        body = { code: status === 503 ? "busy" : "server_error", message: "Something went wrong. Please try again." };
        log({ error: error.name, route: route?.path });
      }
    }
    // Deliberately no user, file names, links or tokens in the logs.
    log({ method, route: route?.path || "none", status, ms: now() - started, ...(status >= 400 ? { code: body.code } : {}) });
    return {
      statusCode: status,
      headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
      body: JSON.stringify(body)
    };
  }

  return { handle, sweep };
}
