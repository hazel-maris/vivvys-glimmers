// ============================================================
// Stand-ins for AWS and Supabase, strict enough to catch mistakes:
//   * DynamoDB: really evaluates the expressions; rejects reserved-style
//     bare names, unused values, duplicate transaction items, oversized
//     batches, missing keys.
//   * S3: checks the signature, size, checksum and "never overwrite".
//   * Supabase: signs real ES256 tokens and applies ownership.
// ============================================================

import { createHash, generateKeyPairSync, sign as signData } from "node:crypto";
import { createApp } from "../api/lib/app.mjs";
import { presign } from "../api/lib/sigv4.mjs";

const named = (name, message, extra) => {
  // The API hides details from callers, so show our own mistakes here.
  if (name === "ValidationException") console.error(new Error(`DynamoDB would reject this: ${message}`).stack.split("\n").slice(0, 7).join("\n"));
  return Object.assign(new Error(message || name), { name }, extra);
};
const clone = value => (value === undefined ? undefined : structuredClone(value));
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ------------------------------------------------------------ DynamoDB

function tokenize(text) { return text.match(/#\w+|:\w+|<=|>=|<>|[=<>(),+-]|\w+/g) || []; }

class Expression {
  constructor(params, used) { Object.assign(this, { names: params.ExpressionAttributeNames || {}, values: params.ExpressionAttributeValues || {}, used }); }
  name(token) {
    if (!token?.startsWith("#")) throw named("ValidationException", `Bare attribute name "${token}"`);
    if (!(token in this.names)) throw named("ValidationException", `Undefined name ${token}`);
    this.used.add(token);
    return this.names[token];
  }
  value(token) {
    if (!(token in this.values)) throw named("ValidationException", `Undefined value ${token}`);
    this.used.add(token);
    return this.values[token];
  }
  test(text, item) {
    const t = tokenize(text);
    let i = 0;
    const operand = () => (t[i].startsWith(":") ? this.value(t[i++]) : (item || {})[this.name(t[i++])]);
    const primary = () => {
      if (t[i] === "(") { i++; const v = or(); if (t[i++] !== ")") throw named("ValidationException", "Missing )"); return v; }
      if (t[i] === "NOT") { i++; return !primary(); }
      if (t[i + 1] === "(") {
        const fn = t[i]; i += 2;
        const attr = (item || {})[this.name(t[i++])];
        let arg;
        if (t[i] === ",") { i++; arg = this.value(t[i++]); }
        i++;
        if (fn === "attribute_exists") return attr !== undefined;
        if (fn === "attribute_not_exists") return attr === undefined;
        if (fn === "begins_with") return typeof attr === "string" && attr.startsWith(arg);
        throw named("ValidationException", `Unknown function ${fn}`);
      }
      const left = operand();
      const op = t[i++];
      if (op === "BETWEEN") { const a = operand(); i++; const b = operand(); return left >= a && left <= b; }
      const right = operand();
      if (left === undefined || right === undefined) return false;
      return { "=": left === right, "<>": left !== right, "<": left < right, ">": left > right, "<=": left <= right, ">=": left >= right }[op];
    };
    const and = () => { let v = primary(); while (t[i] === "AND") { i++; const r = primary(); v = v && r; } return v; };
    const or = () => { let v = and(); while (t[i] === "OR") { i++; const r = and(); v = v || r; } return v; };
    const result = or();
    if (i !== t.length) throw named("ValidationException", `Couldn't parse: ${text}`);
    return Boolean(result);
  }
  update(text, item) {
    const next = { ...item };
    for (const [, verb, rest] of text.matchAll(/\b(SET|ADD|REMOVE)\b\s+(.*?)(?=\s+\b(?:SET|ADD|REMOVE)\b|$)/g)) {
      for (const clause of rest.split(/,(?![^(]*\))/).map(s => s.trim())) {
        if (verb === "REMOVE") delete next[this.name(clause)];
        else if (verb === "ADD") {
          const [name, value] = clause.split(/\s+/);
          const n = this.value(value);
          if (typeof n !== "number") throw named("ValidationException", "ADD needs a number");
          const key = this.name(name);
          next[key] = (item?.[key] ?? 0) + n;
        } else {
          const [, name, value] = clause.match(/^(\S+)\s*=\s*(.+)$/);
          const fallback = value.match(/^if_not_exists\((\S+),\s*(\S+)\)$/);
          next[this.name(name)] = fallback ? (this.value(fallback[2]), (item || {})[this.name(fallback[1])] ?? this.value(fallback[2])) : this.value(value);
        }
      }
    }
    return next;
  }
}

export function fakeDdb({ jitter = false } = {}) {
  const rows = new Map();
  const id = key => {
    if (typeof key?.pk !== "string" || typeof key?.sk !== "string") throw named("ValidationException", "Bad key");
    return `${key.pk}\u0000${key.sk}`;
  };
  const stats = { calls: {}, scans: 0, maxQuery: 0, conflicts: 0 };
  const count = name => { stats.calls[name] = (stats.calls[name] || 0) + 1; };
  const pause = () => (jitter ? new Promise(r => setImmediate(r)) : undefined);
  const check = (params, item, run) => {
    const used = new Set();
    const ex = new Expression(params, used);
    const ok = params.ConditionExpression ? ex.test(params.ConditionExpression, item) : true;
    const result = run?.(ex);
    for (const key of [...Object.keys(params.ExpressionAttributeValues || {}), ...Object.keys(params.ExpressionAttributeNames || {})]) {
      if (!used.has(key)) throw named("ValidationException", `Unused ${key}`);
    }
    return { ok, result };
  };
  const validate = item => {
    for (const g of ["g1", "g2", "g3", "g4"]) for (const part of ["pk", "sk"]) {
      const v = item[g + part];
      if (v !== undefined && (typeof v !== "string" || !v)) throw named("ValidationException", `Bad index key ${g}${part}`);
    }
    if (Object.values(item).some(v => v === undefined || Number.isNaN(v))) throw named("ValidationException", "Undefined attribute");
    if (JSON.stringify(item).length > 400000) throw named("ValidationException", "Too big");
    return clone(item);
  };
  const plan = (kind, params) => {
    const key = kind === "Put" ? { pk: params.Item.pk, sk: params.Item.sk } : params.Key;
    const old = rows.get(id(key));
    const { ok, result } = check(params, old, ex => (kind === "Update" ? ex.update(params.UpdateExpression, old || { ...key }) : null));
    return { key: id(key), ok, apply() {
      if (kind === "Put") rows.set(id(key), validate(params.Item));
      if (kind === "Update") rows.set(id(key), validate({ ...result, ...key }));
      if (kind === "Delete") rows.delete(id(key));
    } };
  };
  const single = kind => async params => {
    count(kind); await pause();
    const step = plan(kind, params);
    if (!step.ok) throw named("ConditionalCheckFailedException");
    step.apply();
    return {};
  };
  return {
    rows, stats, conflictRate: 0,
    get: async ({ Key }) => { count("Get"); await pause(); return { Item: clone(rows.get(id(Key))) }; },
    put: single("Put"), update: single("Update"), delete: single("Delete"),
    async batchGet({ RequestItems }) {
      count("BatchGet"); await pause();
      const [table, { Keys }] = Object.entries(RequestItems)[0];
      if (!Keys.length || Keys.length > 100 || new Set(Keys.map(id)).size !== Keys.length) throw named("ValidationException", "Bad batch");
      return { Responses: { [table]: Keys.map(k => clone(rows.get(id(k)))).filter(Boolean) }, UnprocessedKeys: {} };
    },
    async transactWrite({ TransactItems }) {
      count("Transact"); await pause();
      if (!TransactItems.length || TransactItems.length > 100) throw named("ValidationException", "Too many");
      if (this.conflictRate && Math.random() < this.conflictRate) {
        stats.conflicts++;
        throw named("TransactionCanceledException", "", { CancellationReasons: TransactItems.map((_, i) => ({ Code: i ? "None" : "TransactionConflict" })) });
      }
      const steps = TransactItems.map(op => { const [kind, params] = Object.entries(op)[0]; return plan(kind, params); });
      if (new Set(steps.map(s => s.key)).size !== steps.length) throw named("ValidationException", "Same item twice in a transaction");
      if (steps.some(s => !s.ok)) throw named("TransactionCanceledException", "", { CancellationReasons: steps.map(s => ({ Code: s.ok ? "None" : "ConditionalCheckFailed" })) });
      steps.forEach(s => s.apply());
      return {};
    },
    async query(params) {
      count("Query"); await pause();
      const [hash, sort] = params.IndexName ? [`${params.IndexName}pk`, `${params.IndexName}sk`] : ["pk", "sk"];
      // Find the partition value without walking the expression for every row.
      const pkToken = params.KeyConditionExpression.match(/^(#\w+) = (:\w+)/);
      if (!pkToken || params.ExpressionAttributeNames[pkToken[1]] !== hash) throw named("ValidationException", "Query must start with the partition key");
      const partition = params.ExpressionAttributeValues[pkToken[2]];
      const used = { ...params, ConditionExpression: undefined };
      let list = [];
      const ex = new Expression(used, new Set());
      for (const row of rows.values()) if (row[hash] === partition && row[sort] !== undefined && ex.test(params.KeyConditionExpression, row)) list.push(row);
      const order = (a, b) => cmp(a[sort], b[sort]) || cmp(id(a), id(b));
      list.sort(order);
      if (params.ScanIndexForward === false) list.reverse();
      const start = params.ExclusiveStartKey;
      if (start) {
        if (start[hash] !== partition) throw named("ValidationException", "Start key outside partition");
        list = list.filter(row => (params.ScanIndexForward === false ? order(row, start) < 0 : order(row, start) > 0));
      }
      const limit = params.Limit ?? 1000;
      const Items = list.slice(0, limit).map(clone);
      stats.maxQuery = Math.max(stats.maxQuery, Items.length);
      const last = Items.at(-1);
      // Like DynamoDB: a full page always gets a key, even if nothing follows.
      return { Items, ...(Items.length === limit ? { LastEvaluatedKey: { pk: last.pk, sk: last.sk, [hash]: last[hash], [sort]: last[sort] } } : {}) };
    }
  };
}

// ------------------------------------------------------------ S3

const CREDENTIALS = { accessKeyId: "ASIATESTTESTTESTTEST", secretAccessKey: "test/secret", sessionToken: "test+session/token=" };
export function fakeS3({ host = "photos-test.s3.us-east-2.amazonaws.com", now = Date.now, rewrite = url => url } = {}) {
  const objects = new Map();
  const stats = { puts: 0, overwrites: 0, refused: 0 };
  const sign = (method, key, expires, extra) => rewrite(presign({
    method, host, key, region: "us-east-2", credentials: CREDENTIALS, expires, now: new Date(now()), ...extra
  }));
  const s3 = {
    objects, stats, host,
    presignPut: (key, expires, headers) => sign("PUT", key, expires, { headers }),
    presignGet: (key, expires, query) => sign("GET", key, expires, { query }),
    head: async key => { const o = objects.get(key); return o ? { size: o.size ?? o.body.length, sha256: o.sha256 } : null; },
    read: async (key, bytes) => Buffer.from(objects.get(key).body.subarray(0, bytes)),
    remove: async list => { list.forEach(key => objects.delete(key)); },

    // What the browser's request does. Returns { status, body? }.
    request(method, url, headers = {}, body = null) {
      const u = new URL(url);
      const q = Object.fromEntries(u.searchParams);
      const key = decodeURIComponent(u.pathname.slice(1));
      const given = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      if (body) given["content-length"] = String(body.length);
      if (!q["X-Amz-Signature"]) { stats.refused++; return { status: 403 }; } // nothing is public
      const names = q["X-Amz-SignedHeaders"].split(";");
      const stamp = q["X-Amz-Date"].replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, "$1-$2-$3T$4:$5:$6Z");
      const extra = Object.fromEntries(Object.entries(q).filter(([k]) => !k.startsWith("X-Amz-")));
      const expected = presign({
        method, host, key, region: "us-east-2", credentials: CREDENTIALS, expires: Number(q["X-Amz-Expires"]), now: new Date(stamp), query: extra,
        headers: Object.fromEntries(names.filter(n => n !== "host").map(n => [n, given[n] ?? ""]))
      });
      if (new URL(expected).searchParams.get("X-Amz-Signature") !== q["X-Amz-Signature"] ||
        now() > Date.parse(stamp) + Number(q["X-Amz-Expires"]) * 1000) { stats.refused++; return { status: 403 }; }
      if (method === "GET") return objects.has(key) ? { status: 200, object: objects.get(key) } : { status: 404 };
      if (given["if-none-match"] === "*" && objects.has(key)) return { status: 412 };
      const sha256 = createHash("sha256").update(body).digest("base64");
      if (given["x-amz-checksum-sha256"] && given["x-amz-checksum-sha256"] !== sha256) return { status: 400 };
      if (objects.has(key)) stats.overwrites++;
      stats.puts++;
      objects.set(key, { body, sha256, type: given["content-type"] });
      return { status: 200 };
    }
  };
  return s3;
}

// ------------------------------------------------------------ Supabase

export const SUPABASE_URL = "https://testproject.supabase.co";
export function fakeSupabase({ now = Date.now } = {}) {
  const make = kid => { const pair = generateKeyPairSync("ec", { namedCurve: "P-256" }); return { kid, ...pair }; };
  const state = { keys: [make("k1")], photos: [], down: false, calls: [] };
  const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
  const api = {
    state, rotate() { state.keys = [make(`k${state.keys.length + Math.random()}`)]; },
    token(sub, claims = {}, { key = state.keys[0], header = {} } = {}) {
      const t = Math.floor(now() / 1000);
      const body = `${b64({ alg: "ES256", kid: key.kid, typ: "JWT", ...header })}.${b64({
        iss: `${SUPABASE_URL}/auth/v1`, aud: "authenticated", role: "authenticated", sub, iat: t, exp: t + 3600, ...claims })}`;
      return `${body}.${signData("sha256", Buffer.from(body), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    },
    async fetch(url, { headers = {} } = {}) {
      state.calls.push(String(url));
      const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
      if (state.down) return json({}, 503);
      if (url.endsWith("/.well-known/jwks.json")) return json({ keys: state.keys.map(k => ({ ...k.publicKey.export({ format: "jwk" }), kid: k.kid, alg: "ES256", use: "sig" })) });
      const sub = JSON.parse(Buffer.from(headers.authorization.split(".")[1], "base64url")).sub;
      if (url.endsWith("/auth/v1/user")) return json({ id: sub }, state.rejectUser ? 401 : 200);
      // Row-level security: only ever the caller's own rows.
      const ids = url.match(/id=in\.\(([^)]*)\)/)[1].split(",");
      return json(state.photos.filter(p => p.user_id === sub && ids.includes(p.id)).map(p => ({ id: p.id, user_id: p.user_id, photo_metadata: p.taken ? { taken_local: p.taken } : null })));
    }
  };
  return api;
}

// ------------------------------------------------------------ The whole backend

export const LIMITS = {
  importsEnabled: true, maxPhotoBytes: 100 * 1048576, maxUserBytes: 200 * 2 ** 30, maxDailyBytes: 100 * 2 ** 30,
  maxDailyUploads: 20000, maxReservesPerMinute: 1e9, maxAlbums: 2000, maxJobItems: 50000, uploadSeconds: 900, linkSeconds: 900
};
export function fakeBackend({ limits = {}, now = Date.now, rewrite, jitter } = {}) {
  const ddb = fakeDdb({ jitter });
  const s3 = fakeS3({ now, rewrite });
  const supabase = fakeSupabase({ now });
  const thumbs = [];
  const logs = [];
  const inForce = { ...LIMITS, ...limits };
  const app = createApp({
    ddb, s3, now, fetch: supabase.fetch, backoff: async () => {}, log: entry => logs.push(entry),
    queue: { thumbnail: async m => { thumbs.push(m); } },
    config: { table: "t", supabaseUrl: SUPABASE_URL, supabaseKey: "sb_publishable_test", limits: inForce }
  });
  async function call(token, method, path, body) {
    const u = new URL(path, "https://api.test");
    const out = await app.handle({
      rawPath: u.pathname, queryStringParameters: Object.fromEntries(u.searchParams),
      requestContext: { http: { method } }, headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: out.statusCode, body: JSON.parse(out.body) };
  }
  return { app, limits: inForce, ddb, s3, supabase, thumbs, logs, call };
}
