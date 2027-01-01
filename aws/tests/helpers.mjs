import { createHash } from "node:crypto";
import { ImportEngine } from "../../js/lib/import/engine.js";

export const ANA = "11111111-1111-4111-8111-111111111111";
export const BEN = "22222222-2222-4222-8222-222222222222";

// A tiny but structurally real JPEG: signature, size, unique comment.
export function jpeg(seed, { width = 4000, height = 3000, pad = 0 } = {}) {
  const text = Buffer.from(String(seed));
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, text.length + 2]), text]);
  const frame = Buffer.from([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), comment, frame, Buffer.alloc(pad), Buffer.from([0xff, 0xd9])]);
}
export const sha = body => createHash("sha256").update(body).digest("hex");

// A stand-in for a browser File; bytes are made only when read.
export const file = (name, seed, { type = "image/jpeg", lastModified = 1, body } = {}) => {
  const make = () => body ?? jpeg(seed);
  return { name, type, lastModified, size: make().length, make };
};
export const entry = (f, path, albumId = null) => ({ file: f, path, name: f.name, size: f.size, albumId, ext: "jpg" });

// The page's API client, wired straight to the backend. `fault` can
// break a request before or after the server handles it.
export function client(backend, token, fault = () => null) {
  const call = async (name, method, path, body) => {
    const kind = fault(name, body);
    if (kind === "before") throw Object.assign(new Error("network"), { status: 0, code: "network" });
    const out = await backend.call(typeof token === "function" ? token() : token, method, path, body);
    if (kind === "after") throw Object.assign(new Error("network"), { status: 0, code: "network" });
    if (out.status >= 400) throw Object.assign(new Error(out.body.message), { status: out.status, code: out.body.code });
    return out.body;
  };
  return {
    call,
    album: async (name, key = name) => (await call("album", "POST", "/albums", { name, token: `album-token-${key}` })).album,
    job: async (key = "job-token-1") => (await call("job", "POST", "/imports", { token: key })).job,
    getJob: async id => (await call("getJob", "GET", `/imports/${id}`)).job,
    addItems: (id, items) => call("addItems", "POST", `/imports/${id}/items`, { items }),
    reserve: async (id, item) => (await call("reserve", "POST", `/imports/${id}/uploads`, { items: [item] })).items[0],
    complete: (photoId, jobId, itemId) => call("complete", "POST", `/uploads/${photoId}/complete`, { jobId, itemId })
  };
}

export function engine(backend, api, jobId, { fault = () => null, ...options } = {}) {
  return new ImportEngine({
    jobId, api, sleep: () => new Promise(setImmediate), random: () => 0.5,
    hash: async f => { if (f.unreadable) throw new Error("NotReadableError"); return sha(f.make()); },
    upload: async (url, headers, f) => {
      const kind = fault("put", f);
      if (kind === "before") return 0;
      if (kind === "expired") return backend.s3.request("PUT", url.replace(/X-Amz-Signature=./, "X-Amz-Signature=x"), headers, f.make()).status;
      const { status } = backend.s3.request("PUT", url, headers, f.make());
      return kind === "after" ? 0 : status;
    },
    ...options
  });
}

// The facts that must always hold, however rough the import was.
export function audit(backend, owner) {
  const rows = [...backend.ddb.rows.values()].filter(r => r.pk.startsWith(`U#${owner}`));
  const of = type => rows.filter(r => r.type === type);
  const photos = of("photo");
  const problems = [];
  const originals = [...backend.s3.objects.keys()].filter(k => k.startsWith(`users/${owner}/`) && /original\./.test(k));
  const pending = new Set(of("upload").map(u => u.key));
  if (new Set(photos.map(p => p.sha256)).size !== photos.length) problems.push("duplicate photo content");
  if (originals.filter(k => !pending.has(k)).length !== photos.length) problems.push(`${originals.length} files for ${photos.length} photos`);
  for (const p of photos) if (backend.s3.objects.get(p.key)?.sha256 !== Buffer.from(p.sha256, "hex").toString("base64")) problems.push("stored bytes differ");
  const meta = rows.find(r => r.sk === "META");
  if ((meta?.photos ?? 0) !== photos.length) problems.push(`photo total ${meta?.photos} vs ${photos.length}`);
  if ((meta?.bytes ?? 0) !== photos.reduce((s, p) => s + p.size, 0)) problems.push("byte total");
  if ((meta?.favorites ?? 0) !== photos.filter(p => p.favorite).length) problems.push("favorite total");
  for (const album of of("album")) {
    const members = of("member").filter(m => m.albumId === album.id);
    if (album.photos !== members.length) problems.push(`album ${album.name}: ${album.photos} vs ${members.length}`);
  }
  for (const m of of("member")) if (m.ref.startsWith("aws:") && !photos.some(p => p.id === m.ref.slice(4))) problems.push("dangling membership");
  for (const job of of("job")) {
    const items = rows.filter(r => r.type === "item" && r.pk.endsWith(job.id));
    if (job.total !== items.length) problems.push("job total");
    for (const s of ["saved", "present", "unsupported", "failed", "cancelled"]) {
      if ((job[s] || 0) !== items.filter(i => i.state === s).length) problems.push(`job ${s}: ${job[s]} vs ${items.filter(i => i.state === s).length}`);
    }
  }
  return problems;
}
