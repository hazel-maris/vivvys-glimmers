// ============================================================
// The whole app on one computer, with no AWS and no Supabase:
// the real site, the real API code and the real thumbnail maker, on
// stand-ins for DynamoDB, S3 and Supabase (aws/tests/fakes.mjs).
//   node tests/aws/server.mjs   ->  http://127.0.0.1:8765
// The API and S3 run on their own ports, so cross-origin rules apply
// the way they will in production.
// ============================================================

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { derive } from "../../aws/worker/derive.mjs";
import { fakeBackend } from "../../aws/tests/fakes.mjs";
import { ANA, BEN } from "../../aws/tests/helpers.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SITE = "http://127.0.0.1:8765";
const API = 8766;
const S3 = 8767;
const DEMO = "33333333-3333-4333-8333-333333333333";

const backend = fakeBackend({ rewrite: url => url.replace(`https://photos-test.s3.us-east-2.amazonaws.com`, `http://127.0.0.1:${S3}`) });
const control = { failPuts: 0, loseCompletes: 0, slow: 0, puts: 0, supabaseUploads: [], log: [] };
const people = { "mom@example.com": { id: ANA }, "other@example.com": { id: BEN }, "demo.vivvy@example.com": { id: DEMO, app_metadata: { demo: true } } };

// More than 1,000 older photos, as Supabase would hold them.
const OLD = 1105;
const older = Array.from({ length: OLD }, (_, i) => ({
  id: `${String(i).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, user_id: ANA, storage_path: `${ANA}/${i}.jpg`,
  created_at: new Date(Date.UTC(2024, 0, 1) + i * 3600000).toISOString(), title: i === OLD - 1 ? "Newest older photo" : null,
  description: null, is_favorite: i % 500 === 0
}));
const tables = {
  photos: older, glimmers: [{ id: 1, user_id: ANA, content: "A nice day", created_at: new Date().toISOString() }], videos: [],
  photo_metadata: older.filter((_, i) => i % 3 === 0).map((p, i) => ({ photo_id: p.id, user_id: ANA, taken_local: `20${String(10 + (i % 9)).padStart(2, "0")}-06-01T10:00:00`, date_precision: "day", date_source: "manual", exif_status: "none" }))
};
backend.supabase.state.photos = older;

const read = async req => { const parts = []; for await (const part of req) parts.push(part); return Buffer.concat(parts); };
const json = (res, body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const session = user => ({ user, access_token: backend.supabase.token(user.id, { app_metadata: user.app_metadata || {} }) });
const caller = req => { try { return JSON.parse(Buffer.from(req.headers.authorization.split(".")[1], "base64url")).sub; } catch { return null; } };

function query(owner, q) {
  const all = tables[q.table];
  const mine = all.filter(r => r.user_id === owner && q.filters.every(([c, v]) => v.includes(r[c])));
  if (q.op === "insert") {
    const row = { id: crypto.randomUUID(), user_id: owner, created_at: new Date().toISOString(), is_favorite: false, ...q.row };
    all.push(row);
    return { data: q.single ? row : [row], error: null };
  }
  if (q.op === "update") mine.forEach(r => Object.assign(r, q.row));
  if (q.op === "delete") tables[q.table] = all.filter(r => !mine.includes(r));
  if (q.table === "photos") backend.supabase.state.photos = tables.photos;
  let rows = [...mine];
  for (const [c, up] of [...q.orders].reverse()) rows.sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (up ? 1 : -1));
  if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
  rows = rows.slice(0, 1000); // Supabase's own limit
  if (q.columns?.includes("photo_metadata(")) rows = rows.map(r => ({ ...r, photo_metadata: tables.photo_metadata.find(m => m.photo_id === r.id) || null }));
  return { data: q.single ? rows[0] : rows, error: null };
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".jpg": "image/jpeg" };
createServer(async (req, res) => {
  const path = new URL(req.url, SITE).pathname;
  if (path === "/sb/sign-in") { const user = people[JSON.parse(await read(req)).email]; return json(res, user ? session({ email: "x", ...user }) : {}); }
  if (path === "/sb/refresh") return json(res, session(Object.values(people).find(p => p.id === caller(req))));
  if (path === "/sb/query") return json(res, query(caller(req), JSON.parse(await read(req))));
  if (path === "/sb/note") { control.supabaseUploads.push(JSON.parse(await read(req)).upload); return json(res, {}); }
  if (path.startsWith("/sb/file/")) { const n = Number(path.match(/(\d+)\.jpg/)?.[1] || 0); res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(await readFile(join(ROOT, `supabase/demo/photos/${String(n % 15 + 1).padStart(2, "0")}.jpg`))); }
  if (path === "/control") { if (req.method === "POST") Object.assign(control, JSON.parse(await read(req))); return json(res, { ...control, puts: backend.s3.stats.puts, objects: [...backend.s3.objects.keys()], log: undefined }); }
  const file = normalize(join(ROOT, path === "/" ? "index.html" : path));
  if (!file.startsWith(ROOT)) return json(res, {}, 403);
  try {
    let body = await readFile(file);
    if (file.endsWith("index.html")) {
      body = body.toString().replace(/https:\/\/cdn\.jsdelivr\.net[^"]+/, "tests/aws/supabase-stub.js")
        .replace("<head>", `<head><script>window.__vivvyApiUrl=${process.env.NO_AWS ? '""' : `"http://127.0.0.1:${API}"`}</script>`);
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch { json(res, {}, 404); }
}).listen(8765, "127.0.0.1");

// The same CORS answers the template gives.
function cors(req, res, methods, headers) {
  if (req.headers.origin === SITE) res.setHeader("access-control-allow-origin", SITE);
  if (req.method !== "OPTIONS") return false;
  res.setHeader("access-control-allow-methods", methods);
  res.setHeader("access-control-allow-headers", headers);
  res.writeHead(204);
  res.end();
  return true;
}

createServer(async (req, res) => {
  if (cors(req, res, "GET, POST, PATCH, DELETE", "authorization, content-type")) return;
  const url = new URL(req.url, `http://127.0.0.1:${API}`);
  const body = await read(req);
  const out = await backend.app.handle({
    rawPath: url.pathname, queryStringParameters: Object.fromEntries(url.searchParams),
    requestContext: { http: { method: req.method } }, headers: req.headers, body: body.length ? body.toString() : undefined
  });
  if (url.pathname.endsWith("/complete") && control.loseCompletes > 0) { control.loseCompletes--; return req.socket.destroy(); }
  res.writeHead(out.statusCode, out.headers);
  res.end(out.body);
}).listen(API, "127.0.0.1");

createServer(async (req, res) => {
  if (cors(req, res, "GET, PUT", "content-type, if-none-match, x-amz-checksum-sha256")) return;
  const body = req.method === "PUT" ? await read(req) : null;
  if (control.slow) await new Promise(r => setTimeout(r, control.slow));
  if (body && control.failPuts > 0) { control.failPuts--; return req.socket.destroy(); }
  const url = `https://photos-test.s3.us-east-2.amazonaws.com${req.url}`;
  const out = backend.s3.request(req.method, url, req.headers, body);
  if (out.object) {
    res.writeHead(200, { "content-type": out.object.type || "image/webp", ...(url.includes("response-content-disposition") ? { "content-disposition": new URL(url).searchParams.get("response-content-disposition") } : {}) });
    return res.end(out.object.body);
  }
  res.writeHead(out.status);
  res.end();
}).listen(S3, "127.0.0.1");

// The thumbnail worker, using its real image code.
setInterval(async () => {
  for (const { owner, photoId, key } of backend.thumbs.splice(0)) {
    const made = await derive(backend.s3.objects.get(key).body, key.split(".").pop());
    const folder = key.slice(0, key.lastIndexOf("/") + 1);
    if (made.status === "ready") for (const name of ["thumb", "preview"]) backend.s3.objects.set(`${folder}${name}.webp`, { body: made[name], type: "image/webp" });
    const row = backend.ddb.rows.get(`U#${owner}\u0000PHOTO#${photoId}`);
    if (row) Object.assign(row, { thumbStatus: made.status, rev: row.rev + 1 });
  }
}, 100);
console.log(SITE);
