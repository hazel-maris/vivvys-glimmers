// ============================================================
// READING DATES AND GPS FROM PHOTO FILES
// Uses exifr (vendored in js/vendor, MIT licence), loaded only when
// needed. Reads the ORIGINAL file, before any resizing, because
// resizing strips this information.
//
// Never throws: a photo with no information, or one that can't be
// read, just comes back with empty fields and a status.
// ============================================================

import { normalizeExif } from "./memory-dates.js";
import { loadPlaces, describePlace } from "./places.js";

let exifrModule = null;
const loadExifr = () =>
  (exifrModule ??= import("../vendor/exifr-7.1.3.full.esm.mjs").then(m => m.default || m));

const PARSE_OPTIONS = {
  // Only the parts that hold dates and GPS.
  tiff: true, exif: true, gps: true,
  ifd1: false, interop: false, xmp: false, icc: false, iptc: false,
  jfif: false, ihdr: false, makerNote: false, userComment: false,
  // Keep raw values: dates as written, GPS as degrees/minutes/seconds.
  reviveValues: false, translateValues: false, translateKeys: true,
  mergeOutput: true
};

const EMPTY = { taken_local: null, taken_offset_minutes: null, latitude: null, longitude: null };

// file: a File or Blob. Returns { status, ...fields }
//   status "found"       a date and/or position was found
//          "none"        the file holds neither (screenshots, collages,
//                        edited or AI images, saved web pictures...)
//          "unsupported" a file type exifr can't read
//          "error"       something went wrong reading it
export async function readPhotoInfo(file) {
  try {
    const exifr = await loadExifr();
    const raw = await exifr.parse(file, PARSE_OPTIONS);
    const found = normalizeExif(raw);
    const any = found.taken_local || found.latitude !== null;
    return { status: any ? "found" : "none", ...found };
  } catch (error) {
    const message = String(error?.message || error);
    if (/unknown file format|not supported|invalid input/i.test(message)) {
      return { status: "unsupported", ...EMPTY };
    }
    console.warn("Couldn't read photo info:", error);
    return { status: "error", ...EMPTY };
  }
}

// Town, region and country for a position, or null. Never throws.
export async function placeFor(latitude, longitude) {
  if (latitude == null || longitude == null) return null;
  try {
    return describePlace(await loadPlaces(), latitude, longitude);
  } catch (error) {
    console.warn("Couldn't look up the place:", error);
    return null;
  }
}
