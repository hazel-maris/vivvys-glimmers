// ============================================================
// PHOTO DATES AND PLACES — reading, checking and describing them.
// Pure functions (no DOM, no network) so they can be unit tested.
//
// Honesty rules:
//   * Never guess. Anything missing or implausible becomes null.
//   * Camera times are kept exactly as recorded ("wall clock"),
//     never shifted into the viewer's own time zone.
//   * Upload dates are never presented as "taken" dates.
// ============================================================

const pad = n => String(n).padStart(2, "0");

// "2019:07:04 15:30:12" -> "2019-07-04T15:30:12" (or null).
// Rejects blank camera dates ("0000:00:00 00:00:00") and impossible
// values. `now` lets tests pin the clock.
export function parseExifDateTime(value, now = new Date()) {
  if (typeof value !== "string") return null;
  const m = value.trim().match(
    /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/
  );
  if (!m) return null;
  const [year, month, day, hour, minute, second = "00"] = m.slice(1);
  const y = +year, mo = +month, d = +day, h = +hour, mi = +minute, s = +second;
  if (y < 1826 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > daysInMonth) return null;
  // More than two days in the future can't be a real capture time
  // (two days covers any time zone difference).
  if (Date.UTC(y, mo - 1, d, h, mi, s) > now.getTime() + 2 * 86400000) return null;
  return `${year}-${month}-${day}T${hour}:${minute}:${pad(s)}`;
}

// "+01:00" / "-05:30" / "Z" -> minutes east of UTC (or null).
export function parseOffsetMinutes(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "Z") return 0;
  const m = text.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return null;
  const minutes = (+m[2]) * 60 + (+m[3]);
  if (+m[2] > 14 || +m[3] > 59 || minutes > 840) return null;
  return (m[1] === "-" ? -1 : 1) * minutes;
}

// EXIF GPS value ([deg, min, sec] or a number) + "N"/"S"/"E"/"W".
export function parseGpsCoordinate(value, ref, max) {
  let decimal = null;
  if (Array.isArray(value) && value.length >= 1) {
    const [d, m = 0, s = 0] = value.map(Number);
    if ([d, m, s].some(n => !Number.isFinite(n) || n < 0)) return null;
    decimal = d + m / 60 + s / 3600;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    decimal = value;
  } else {
    return null;
  }
  const r = typeof ref === "string" ? ref.trim().toUpperCase() : "";
  if (r === "S" || r === "W") decimal = -Math.abs(decimal);
  if (Math.abs(decimal) > max) return null;
  return Math.round(decimal * 1e6) / 1e6;
}

// Pick the useful, trustworthy parts of an exifr result.
// Only the original capture time is used: never "ModifyDate", which
// is when a photo was last edited, not when it was taken.
export function normalizeExif(raw, now = new Date()) {
  const out = {
    taken_local: null,
    taken_offset_minutes: null,
    latitude: null,
    longitude: null
  };
  if (!raw || typeof raw !== "object") return out;

  const original = parseExifDateTime(raw.DateTimeOriginal, now);
  const digitized = original ? null : parseExifDateTime(raw.CreateDate ?? raw.DateTimeDigitized, now);
  out.taken_local = original || digitized;
  if (out.taken_local) {
    out.taken_offset_minutes = parseOffsetMinutes(
      original ? raw.OffsetTimeOriginal : raw.OffsetTimeDigitized
    );
  }

  const lat = parseGpsCoordinate(raw.GPSLatitude, raw.GPSLatitudeRef, 90);
  const lon = parseGpsCoordinate(raw.GPSLongitude, raw.GPSLongitudeRef, 180);
  // 0,0 is a common "no fix" placeholder in the Atlantic Ocean.
  if (lat !== null && lon !== null && !(lat === 0 && lon === 0)) {
    out.latitude = lat;
    out.longitude = lon;
  }
  return out;
}


// ------------------------------------------------------------
// Describing dates
// ------------------------------------------------------------

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];

// Split "2019-07-04T15:30:12" (or with a space) into numbers.
function parts(local) {
  const m = String(local || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  return { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] };
}

function offsetLabel(minutes) {
  if (minutes === null || minutes === undefined) return "";
  const sign = minutes < 0 ? "−" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// "4 July 2019, 3:30 pm" / "4 July 2019" / "July 1985" / "1985" / null
export function formatTaken(meta, locale = undefined) {
  const p = parts(meta?.taken_local);
  if (!p) return null;
  // Format the recorded clock time as-is: treat it as UTC and format in
  // UTC so the viewer's own time zone never shifts it.
  const date = new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute));
  const opts = { timeZone: "UTC" };
  switch (meta.date_precision) {
    case "year":
      return String(p.year);
    case "month":
      return new Intl.DateTimeFormat(locale, { ...opts, month: "long", year: "numeric" }).format(date);
    case "day":
      return new Intl.DateTimeFormat(locale, { ...opts, day: "numeric", month: "long", year: "numeric" }).format(date);
    case "exact": {
      const day = new Intl.DateTimeFormat(locale, { ...opts, day: "numeric", month: "long", year: "numeric" }).format(date);
      const time = new Intl.DateTimeFormat(locale, { ...opts, hour: "numeric", minute: "2-digit" }).format(date);
      const zone = offsetLabel(meta.taken_offset_minutes);
      return `${day}, ${time}${zone ? ` (${zone})` : ""}`;
    }
    default:
      return null;
  }
}

export function takenYear(meta) {
  return parts(meta?.taken_local)?.year ?? null;
}

// Sort key: "YYYY-MM-DDTHH:MM" or null when unknown.
export function takenSortKey(meta) {
  const p = parts(meta?.taken_local);
  return p ? `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}` : null;
}


// ------------------------------------------------------------
// Describing places
// ------------------------------------------------------------

export function formatPlace(meta) {
  if (!meta) return null;
  const text = [meta.place_name, meta.region, meta.country]
    .filter(Boolean)
    // "Paris, Paris, France" -> "Paris, France"
    .filter((value, index, list) => list.indexOf(value) === index)
    .join(", ");
  if (!text) return null;
  return meta.place_source === "gps" ? `Near ${text}` : text;
}


// ------------------------------------------------------------
// Dates typed in by a person
// ------------------------------------------------------------

// kind: "unknown" | "day" | "month" | "year"
// Returns { fields } ready to save, or { error } in plain words.
export function manualDateFields({ kind, day = "", month = "", year = "" }, now = new Date()) {
  const thisYear = now.getFullYear();
  const checkYear = value => {
    const y = Number(String(value).trim());
    if (!Number.isInteger(y) || y < 1826 || y > thisYear) {
      return { error: `Please enter a year between 1826 and ${thisYear}.` };
    }
    return { y };
  };

  if (kind === "unknown") {
    return { fields: { taken_local: null, date_precision: null, taken_offset_minutes: null, date_source: "manual" } };
  }

  if (kind === "day") {
    const m = String(day).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { error: "Please choose the day." };
    if (Date.UTC(+m[1], +m[2] - 1, +m[3]) > now.getTime()) return { error: "That day hasn't happened yet." };
    const year = checkYear(m[1]);
    if (year.error) return year;
    return { fields: { taken_local: `${m[1]}-${m[2]}-${m[3]}T00:00:00`, date_precision: "day", taken_offset_minutes: null, date_source: "manual" } };
  }

  if (kind === "month") {
    const mo = Number(month);
    if (!Number.isInteger(mo) || mo < 1 || mo > 12) return { error: "Please choose the month." };
    const y = checkYear(year);
    if (y.error) return y;
    if (y.y === thisYear && mo > now.getMonth() + 1) return { error: "That month hasn't happened yet." };
    return { fields: { taken_local: `${y.y}-${pad(mo)}-01T00:00:00`, date_precision: "month", taken_offset_minutes: null, date_source: "manual" } };
  }

  if (kind === "year") {
    const y = checkYear(year);
    if (y.error) return y;
    return { fields: { taken_local: `${y.y}-01-01T00:00:00`, date_precision: "year", taken_offset_minutes: null, date_source: "manual" } };
  }

  return { error: "Please choose when it was taken." };
}

// The reverse: fill the form from a saved record.
export function dateFormValues(meta) {
  const p = parts(meta?.taken_local);
  if (!p || !meta.date_precision) return { kind: "unknown", day: "", month: "", year: "" };
  const kind = meta.date_precision === "exact" ? "day" : meta.date_precision;
  return {
    kind,
    day: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    month: String(p.month),
    year: String(p.year)
  };
}

export { MONTHS };


// ------------------------------------------------------------
// Backfill merge: what to fill in from a photo file without ever
// overwriting anything a person typed or cleared.
// ------------------------------------------------------------

// existing: the saved row (or null). found: normalizeExif() output.
// place: describePlace() output for found coordinates (or null).
// Returns the fields to write (always includes exif_status).
export function backfillPatch(existing, found, place, status) {
  const patch = { exif_status: status };
  const has = existing || {};

  const dateLocked = has.date_source === "manual";
  if (!dateLocked && !has.taken_local && found?.taken_local) {
    patch.taken_local = found.taken_local;
    patch.date_precision = "exact";
    patch.taken_offset_minutes = found.taken_offset_minutes ?? null;
    patch.date_source = "exif";
  }

  const placeLocked = has.place_source === "manual";
  if (!placeLocked && has.latitude == null && found?.latitude != null) {
    patch.latitude = found.latitude;
    patch.longitude = found.longitude;
    if (place) {
      patch.place_name = place.place_name;
      patch.region = place.region;
      patch.country = place.country;
      patch.place_source = "gps";
    }
  } else if (!placeLocked && has.latitude != null && !has.place_source && place) {
    // Coordinates saved earlier, but the town couldn't be looked up then.
    patch.place_name = place.place_name;
    patch.region = place.region;
    patch.country = place.country;
    patch.place_source = "gps";
  }

  return patch;
}
