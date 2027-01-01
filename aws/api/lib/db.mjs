// ============================================================
// DYNAMODB KEYS AND HELPERS — one table, four indexes (g1..g4).
// See aws/README.md for the table of access patterns.
// ============================================================

import { createHash } from "node:crypto";
import { bad, HttpError } from "./http.mjs";

export const userPk = owner => `U#${owner}`;
export const albumPk = (owner, albumId) => `U#${owner}#A#${albumId}`;
export const jobPk = (owner, jobId) => `U#${owner}#J#${jobId}`;
export const reversePk = (owner, ref) => `U#${owner}#R#${ref}`;
export const PENDING = "PENDING"; // g1pk of everything the sweeper must finish

export const keys = {
  meta: owner => ({ pk: userPk(owner), sk: "META" }),
  photo: (owner, id) => ({ pk: userPk(owner), sk: `PHOTO#${id}` }),
  album: (owner, id) => ({ pk: userPk(owner), sk: `ALBUM#${id}` }),
  job: (owner, id) => ({ pk: userPk(owner), sk: `JOB#${id}` }),
  hash: (owner, sha) => ({ pk: userPk(owner), sk: `HASH#${sha}` }),
  upload: (owner, id) => ({ pk: userPk(owner), sk: `UP#${id}` }),
  thumb: (owner, id) => ({ pk: userPk(owner), sk: `THUMB#${id}` }),
  clean: (owner, id) => ({ pk: userPk(owner), sk: `CLEAN#${id}` }),
  rate: (owner, window) => ({ pk: userPk(owner), sk: `RATE#${window}` }),
  member: (owner, albumId, ref) => ({ pk: albumPk(owner, albumId), sk: `M#${ref}` }),
  item: (owner, jobId, itemId) => ({ pk: jobPk(owner, jobId), sk: `I#${itemId}` })
};

// The same request token always gives the same id, so a retry after a
// lost response finds the first result instead of making a second one.
export function idFromToken(owner, kind, token) {
  const h = createHash("sha256").update(`${owner}|${kind}|${token}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const BUSY = new Set(["TransactionConflict", "ThrottlingError", "ProvisionedThroughputExceeded"]);

// Thrown when a condition in a transaction didn't hold. `failed` lists
// the positions, so callers can re-read and decide.
export class ConditionFailed extends Error {
  constructor(failed) { super("Condition failed"); this.failed = failed; }
}

// DynamoDB has hundreds of reserved words ("total", "state", "name"...).
// Give every attribute in an expression an alias so none can clash.
const WORDS = new Set(["AND", "OR", "NOT", "BETWEEN", "SET", "ADD", "REMOVE", "DELETE",
  "begins_with", "attribute_exists", "attribute_not_exists", "if_not_exists"]);
export function aliased(params) {
  const names = { ...params.ExpressionAttributeNames };
  const out = { ...params };
  for (const field of ["KeyConditionExpression", "ConditionExpression", "UpdateExpression"]) {
    if (!out[field]) continue;
    out[field] = out[field].replace(/(^|[^:#\w])([A-Za-z_]\w*)/g, (all, before, word) => {
      if (WORDS.has(word)) return all;
      names[`#_${word}`] = word;
      return `${before}#_${word}`;
    });
  }
  if (Object.keys(names).length) out.ExpressionAttributeNames = names;
  return out;
}

export function createDb({ ddb, table, backoff = sleep }) {
  const T = { TableName: table };
  const db = {
    get: async (key, strong = true) => (await ddb.get({ ...T, Key: key, ConsistentRead: strong })).Item,
    put: (Item, extra = {}) => ddb.put(aliased({ ...T, Item, ...extra })),
    update: (Key, extra) => ddb.update(aliased({ ...T, Key, ...extra })),
    remove: (Key, extra = {}) => ddb.delete(aliased({ ...T, Key, ...extra })),
    query: params => ddb.query(aliased({ ...T, ...params })),

    async getMany(list) {
      const found = [];
      for (let i = 0; i < list.length; i += 100) {
        let todo = list.slice(i, i + 100);
        for (let attempt = 0; todo.length; attempt++) {
          const out = await ddb.batchGet({ RequestItems: { [table]: { Keys: todo, ConsistentRead: true } } });
          found.push(...(out.Responses?.[table] || []));
          todo = out.UnprocessedKeys?.[table]?.Keys || [];
          if (todo.length) {
            if (attempt > 7) throw new HttpError(503, "busy", "Busy right now. Please try again.");
            await backoff(50 * 2 ** attempt * Math.random());
          }
        }
      }
      return found;
    },

    // ops: [{ Put|Update|Delete|ConditionCheck: {...} }] without TableName.
    // Retries when another request touched the same item at the same time.
    async transact(ops) {
      const TransactItems = ops.map(op => {
        const [kind, params] = Object.entries(op)[0];
        return { [kind]: aliased({ ...T, ...params }) };
      });
      for (let attempt = 0; ; attempt++) {
        try {
          return await ddb.transactWrite({ TransactItems });
        } catch (error) {
          if (error.name !== "TransactionCanceledException") throw error;
          const reasons = (error.CancellationReasons || []).map(r => r?.Code || "None");
          const failed = reasons.flatMap((code, i) => (code === "ConditionalCheckFailed" ? [i] : []));
          if (failed.length) throw new ConditionFailed(failed);
          if (!reasons.some(code => BUSY.has(code))) throw error;
          if (attempt > 9) throw new HttpError(503, "busy", "Busy right now. Please try again.");
          await backoff(25 * 2 ** Math.min(attempt, 6) * (0.5 + Math.random()));
        }
      }
    },

    // One page across several index partitions read one after another
    // (dated photos first, then undated ones). Never scans.
    async page({ phases, cursor, limit, tag }) {
      let { phase, start } = readCursor(cursor, phases, tag);
      const items = [];
      while (phase < phases.length && items.length < limit) {
        const { index, pk, forward, prefix } = phases[phase];
        const attr = index ? `${index}pk` : "pk";
        const out = await db.query({
          ...(index ? { IndexName: index } : {}),
          KeyConditionExpression: prefix ? "#pk = :pk AND begins_with(#sk, :prefix)" : "#pk = :pk",
          ExpressionAttributeNames: { "#pk": attr, ...(prefix ? { "#sk": index ? `${index}sk` : "sk" } : {}) },
          ExpressionAttributeValues: { ":pk": pk, ...(prefix ? { ":prefix": prefix } : {}) },
          ScanIndexForward: forward,
          Limit: limit - items.length,
          ...(start ? { ExclusiveStartKey: start } : {})
        });
        items.push(...out.Items);
        start = out.LastEvaluatedKey;
        if (!start) phase++;
        else if (items.length >= limit) break;
      }
      const next = phase < phases.length
        ? Buffer.from(JSON.stringify({ t: tag, p: phase, k: start || null })).toString("base64url")
        : null;
      return { items, next };
    }
  };
  return db;
}

// Cursors come back from the browser, so they are checked: they can only
// continue the same list, in a partition belonging to the caller.
function readCursor(cursor, phases, tag) {
  if (!cursor) return { phase: 0, start: undefined };
  let value;
  try { value = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8")); } catch { value = null; }
  const spec = phases[value?.p];
  const k = value?.k;
  const attr = spec?.index ? `${spec.index}pk` : "pk";
  const valid = spec && value.t === tag && (k === null || (
    typeof k === "object" && k[attr] === spec.pk &&
    Object.keys(k).length <= 4 && Object.values(k).every(v => typeof v === "string" && v.length < 400)));
  if (!valid) throw bad("invalid_cursor", "That page link isn't valid anymore. Please reload.");
  return { phase: value.p, start: k || undefined };
}

export const clampLimit = (value, fallback = 24, max = 60) =>
  Math.min(max, Math.max(1, Number.parseInt(value, 10) || fallback));
