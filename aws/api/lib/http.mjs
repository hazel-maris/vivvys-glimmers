// Errors that are safe to show to the browser, and input helpers.

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const bad = (code, message) => new HttpError(400, code, message);
export const notFound = (what = "item") => new HttpError(404, "not_found", `That ${what} isn't here anymore.`);

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

export function requireUuid(value, name = "id") {
  if (typeof value !== "string" || !UUID.test(value)) throw bad("invalid_id", `Invalid ${name}.`);
  return value;
}

// A list of 1..max unique values, each passed through `check`.
export function requireList(value, max, check, name) {
  if (!Array.isArray(value) || !value.length) throw bad("invalid_list", `${name} must be a list.`);
  if (value.length > max) throw bad("too_many", `At most ${max} ${name} at a time.`);
  return [...new Set(value.map(check))];
}

// Trimmed text without control characters, or null when empty.
export function cleanText(value, max, name) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw bad("invalid_text", `${name} must be text.`);
  // eslint-disable-next-line no-control-regex
  const text = value.normalize("NFC").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if ([...text].length > max) throw bad("too_long", `${name} can be at most ${max} characters.`);
  return text || null;
}

// "aws:<uuid>" (a photo stored here) or "legacy:<uuid>" (one in Supabase).
export function parseRef(value) {
  const match = typeof value === "string" && value.match(/^(aws|legacy):(.+)$/);
  if (!match || !UUID.test(match[2])) throw bad("invalid_ref", "Invalid photo reference.");
  return { ref: value, provider: match[1], id: match[2] };
}
