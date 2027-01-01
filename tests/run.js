// ============================================================
// UNIT TESTS — pure functions only (no DOM, no network).
// Run with macOS's built-in JavaScriptCore (Safari's engine):
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -m tests/run.js
// Also runs under Node: node tests/run.js
// ============================================================

import { localDateKey, shuffleIds, pickDaily, ShuffleQueue, pickRandom } from "../js/lib/random.js";
import { parseRoute, routeHref } from "../js/lib/router.js";
import {
  normalizeText, matchesSearch, sortByCreated, filterGlimmers, filterPhotos,
  visibleCount, formatDay, plural, optionalText
} from "../js/lib/collections.js";
import {
  parseExifDateTime, parseOffsetMinutes, parseGpsCoordinate, normalizeExif,
  formatTaken, formatPlace, takenSortKey, manualDateFields, dateFormValues, backfillPatch
} from "../js/lib/memory-dates.js";
import { nearestPlace, describePlace, distanceKm } from "../js/lib/places.js";
import { sortByTaken, filterVideos } from "../js/lib/collections.js";
import { groupByFolder, groupNotes, photoExtension, problemWith, formatBytes } from "../js/lib/import/plan.js";
import { createMergedPager } from "../js/lib/photo-merge.js";
import { parseYouTubeLink, parseStartTime, watchUrl, thumbnailUrl, formatStart, videoTitle } from "../js/lib/youtube.js";

const log = typeof print === "function" ? print : console.log;
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    log(`  ok   ${name}`);
  } catch (error) {
    failed++;
    log(`  FAIL ${name}\n       ${error.message}`);
  }
}

function equal(actual, expected, message = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message} expected ${b}, got ${a}`);
}

function truthy(value, message) {
  if (!value) throw new Error(message || "expected a truthy value");
}

// Small seeded random so shuffles are repeatable.
function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: key => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: key => { delete data[key]; }
  };
}

const items = ["a", "b", "c", "d", "e"].map(id => ({ id }));


log("random.js");

test("localDateKey pads month and day", () => {
  equal(localDateKey(new Date(2026, 0, 5)), "2026-01-05");
  equal(localDateKey(new Date(2026, 11, 26)), "2026-12-26");
});

test("shuffleIds keeps every id once and drops the excluded one", () => {
  const ids = shuffleIds(items, "c", seeded(7));
  equal(ids.length, 4);
  equal([...ids].sort(), ["a", "b", "d", "e"]);
});

test("shuffleIds on an empty list is empty", () => {
  equal(shuffleIds([], null), []);
});

test("pickDaily remembers the same item for the same day", () => {
  const storage = memoryStorage();
  const first = pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26", random: seeded(3) });
  const second = pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26", random: seeded(99) });
  equal(second.id, first.id);
});

test("pickDaily keeps v1's saved format ({date, id})", () => {
  const storage = memoryStorage({ k: JSON.stringify({ date: "2026-12-26", id: "d" }) });
  equal(pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26" }).id, "d");
});

test("pickDaily picks again on a new day", () => {
  const storage = memoryStorage({ k: JSON.stringify({ date: "2026-12-25", id: "d" }) });
  pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26", random: () => 0 });
  equal(JSON.parse(storage.data.k), { date: "2026-12-26", id: "a" });
});

test("pickDaily picks again if today's item was deleted", () => {
  const storage = memoryStorage({ k: JSON.stringify({ date: "2026-12-26", id: "gone" }) });
  equal(pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26", random: () => 0 }).id, "a");
});

test("pickDaily survives corrupt storage", () => {
  const storage = memoryStorage({ k: "{not json" });
  truthy(pickDaily(items, { storage, storageKey: "k", dateKey: "2026-12-26" }));
});

test("pickDaily survives storage that refuses writes", () => {
  const storage = { getItem: () => null, setItem: () => { throw new Error("full"); }, removeItem() {} };
  truthy(pickDaily(items, { storage, storageKey: "k" }));
});

test("pickDaily returns null for no items", () => {
  equal(pickDaily([], { storage: memoryStorage(), storageKey: "k" }), null);
});

test("ShuffleQueue shows every other item before repeating", () => {
  const queue = new ShuffleQueue(seeded(5));
  queue.setItems(items, { currentId: "a" });
  const seen = [];
  for (let i = 0; i < 4; i++) seen.push(queue.next().id);
  equal([...seen].sort(), ["b", "c", "d", "e"]);
});

test("ShuffleQueue never shows the same item twice in a row", () => {
  const queue = new ShuffleQueue(seeded(11));
  queue.setItems(items, { currentId: "a" });
  let previous = "a";
  for (let i = 0; i < 40; i++) {
    const next = queue.next().id;
    truthy(next !== previous, `repeated ${next}`);
    previous = next;
  }
});

test("ShuffleQueue with keepOrder adds new items without restarting", () => {
  const queue = new ShuffleQueue(seeded(2));
  queue.setItems(items, { currentId: "a" });
  queue.next();
  const remaining = [...queue.queue];
  queue.setItems([...items, { id: "f" }], { currentId: queue.currentId, keepOrder: true });
  equal(queue.queue.slice(0, remaining.length), remaining);
  equal(queue.queue[queue.queue.length - 1], "f");
});

test("ShuffleQueue with keepOrder drops deleted items", () => {
  const queue = new ShuffleQueue(seeded(2));
  queue.setItems(items, { currentId: "a" });
  queue.setItems(items.filter(item => item.id !== "c"), { currentId: "a", keepOrder: true });
  truthy(!queue.queue.includes("c"));
});

test("ShuffleQueue.next returns null with fewer than 2 items", () => {
  const queue = new ShuffleQueue();
  queue.setItems([{ id: "a" }], { currentId: "a" });
  equal(queue.next(), null);
});


log("router.js");

test("parseRoute reads each view", () => {
  for (const name of ["home", "glimmers", "photos", "videos", "albums"]) {
    equal(parseRoute(`#/${name}`), name);
  }
});

test("parseRoute falls back to home", () => {
  equal(parseRoute(""), "home");
  equal(parseRoute("#"), "home");
  equal(parseRoute("#/nope"), "home");
  equal(parseRoute(undefined), "home");
});

test("parseRoute ignores case, extra parts and missing slash", () => {
  equal(parseRoute("#/Photos"), "photos");
  equal(parseRoute("#/albums/123"), "albums");
  equal(parseRoute("#videos"), "videos");
  equal(parseRoute("#/glimmers?sort=old"), "glimmers");
});

test("routeHref builds hash links", () => {
  equal(routeHref("photos"), "#/photos");
});


log("collections.js");

const g = [
  { id: "1", content: "Coffee at the Café with June", created_at: "2026-10-18T10:00:00Z", is_favorite: false },
  { id: "2", content: "The garden roses bloomed", created_at: "2026-12-01T09:00:00Z", is_favorite: true },
  { id: "3", content: "June called to say hello", created_at: "2026-11-05T12:00:00Z", is_favorite: true },
  { id: "4", content: "Grandma's apple pie", created_at: "2026-11-05T12:00:00Z", is_favorite: false }
];

test("normalizeText ignores case, accents and curly apostrophes", () => {
  equal(normalizeText("  Café ÉCLAIR "), "cafe eclair");
  equal(normalizeText("Grandma’s"), "grandma's");
  equal(normalizeText(null), "");
});

test("matchesSearch needs every word, in any order", () => {
  truthy(matchesSearch("Coffee at the Café with June", "june cafe"));
  truthy(!matchesSearch("Coffee at the Café with June", "june tea"));
  truthy(matchesSearch("anything", "   "));
});

test("search finds a straight apostrophe typed against a curly one", () => {
  truthy(matchesSearch("Grandma’s apple pie", "grandma's"));
});

test("sortByCreated newest and oldest, ties stable by id", () => {
  equal(sortByCreated(g, "newest").map(x => x.id), ["2", "4", "3", "1"]);
  equal(sortByCreated(g, "oldest").map(x => x.id), ["1", "3", "4", "2"]);
});

test("sortByCreated doesn't change the original list", () => {
  const before = g.map(x => x.id);
  sortByCreated(g, "oldest");
  equal(g.map(x => x.id), before);
});

test("filterGlimmers combines search, favorites and order", () => {
  equal(filterGlimmers(g, { query: "june" }).map(x => x.id), ["3", "1"]);
  equal(filterGlimmers(g, { favoritesOnly: true }).map(x => x.id), ["2", "3"]);
  equal(filterGlimmers(g, { query: "june", favoritesOnly: true, order: "oldest" }).map(x => x.id), ["3"]);
  equal(filterGlimmers(g, { query: "nothing like this" }), []);
});

test("filterPhotos favorites and order", () => {
  equal(filterPhotos(g, { favoritesOnly: true, order: "oldest" }).map(x => x.id), ["3", "2"]);
  equal(filterPhotos(g).length, 4);
});

test("visibleCount pages through 24 at a time", () => {
  equal(visibleCount(95, 24, 1), 24);
  equal(visibleCount(95, 24, 4), 95);
  equal(visibleCount(10, 24, 1), 10);
  equal(visibleCount(0, 24, 1), 0);
  equal(visibleCount(95, 24, 0), 24);
});

test("formatDay shows a readable day and survives bad input", () => {
  equal(formatDay("2026-10-18T17:35:50Z", "en-GB", "UTC"), "18 Oct 2026");
  equal(formatDay("2026-10-18T23:30:00Z", "en-US", "America/New_York"), "Oct 18, 2026");
  equal(formatDay("not a date"), "");
});

test("plural", () => {
  equal(plural(1, "glimmer"), "1 glimmer");
  equal(plural(56, "glimmer"), "56 glimmers");
  equal(plural(0, "photo"), "0 photos");
});

test("optionalText trims and turns blanks into null", () => {
  equal(optionalText("  Beach day "), "Beach day");
  equal(optionalText("   "), null);
  equal(optionalText(undefined), null);
});


log("memory-dates.js");
const NOW = new Date(Date.UTC(2026, 11, 27, 12, 0, 0));

test("EXIF dates are kept exactly as the camera wrote them", () => {
  equal(parseExifDateTime("2019:07:04 15:30:12", NOW), "2019-07-04T15:30:12");
  equal(parseExifDateTime("2019-07-04T15:30", NOW), "2019-07-04T15:30:00");
});

test("blank, impossible and future camera dates are rejected", () => {
  equal(parseExifDateTime("0000:00:00 00:00:00", NOW), null);
  equal(parseExifDateTime("2019:02:30 10:00:00", NOW), null);
  equal(parseExifDateTime("2019:13:01 10:00:00", NOW), null);
  equal(parseExifDateTime("2030:01:01 10:00:00", NOW), null);
  equal(parseExifDateTime("", NOW), null);
  equal(parseExifDateTime(new Date(), NOW), null);
});

test("a date one day ahead is allowed (time zones), three days is not", () => {
  equal(parseExifDateTime("2026:12:28 10:00:00", NOW), "2026-12-28T10:00:00");
  equal(parseExifDateTime("2026:12:30 12:00:01", NOW), null);
});

test("time zone offsets", () => {
  equal(parseOffsetMinutes("+01:00"), 60);
  equal(parseOffsetMinutes("-05:30"), -330);
  equal(parseOffsetMinutes("Z"), 0);
  equal(parseOffsetMinutes("+15:00"), null);
  equal(parseOffsetMinutes("nonsense"), null);
  equal(parseOffsetMinutes(undefined), null);
});

test("GPS degrees/minutes/seconds with N/S/E/W", () => {
  equal(parseGpsCoordinate([53, 59, 27.6], "N", 90), 53.991);
  equal(parseGpsCoordinate([1, 32, 13.2], "W", 180), -1.537);
  equal(parseGpsCoordinate(33.8688, "S", 90), -33.8688);
  equal(parseGpsCoordinate([91, 0, 0], "N", 90), null);
  equal(parseGpsCoordinate(["x"], "N", 90), null);
  equal(parseGpsCoordinate(undefined, "N", 90), null);
});

test("normalizeExif uses the capture date, never the edit date", () => {
  const out = normalizeExif({ ModifyDate: "2024:01:01 09:00:00" }, NOW);
  equal(out.taken_local, null);
});

test("normalizeExif prefers DateTimeOriginal, then CreateDate", () => {
  equal(normalizeExif({ DateTimeOriginal: "2019:07:04 15:30:12", CreateDate: "2020:01:01 00:00:00", OffsetTimeOriginal: "+01:00" }, NOW),
    { taken_local: "2019-07-04T15:30:12", taken_offset_minutes: 60, latitude: null, longitude: null });
  equal(normalizeExif({ CreateDate: "2020:01:01 08:00:00", OffsetTimeDigitized: "-05:00" }, NOW).taken_offset_minutes, -300);
});

test("normalizeExif ignores the 0,0 'no GPS fix' placeholder", () => {
  const out = normalizeExif({ GPSLatitude: [0, 0, 0], GPSLatitudeRef: "N", GPSLongitude: [0, 0, 0], GPSLongitudeRef: "E" }, NOW);
  equal([out.latitude, out.longitude], [null, null]);
});

test("normalizeExif with nothing gives all nulls (screenshots, collages)", () => {
  equal(normalizeExif(undefined, NOW), { taken_local: null, taken_offset_minutes: null, latitude: null, longitude: null });
});

test("formatTaken shows camera time unchanged, at each precision", () => {
  equal(formatTaken({ taken_local: "2019-07-04T15:30:12", date_precision: "exact", taken_offset_minutes: 60 }, "en-GB"),
    "4 July 2019, 15:30 (UTC+01:00)");
  equal(formatTaken({ taken_local: "2019-07-04T23:30:00", date_precision: "exact", taken_offset_minutes: null }, "en-US"),
    "July 4, 2019, 11:30 PM");
  equal(formatTaken({ taken_local: "1985-07-01T00:00:00", date_precision: "month" }, "en-GB"), "July 1985");
  equal(formatTaken({ taken_local: "1985-01-01T00:00:00", date_precision: "year" }, "en-GB"), "1985");
  equal(formatTaken({ taken_local: "1990-03-09 00:00:00", date_precision: "day" }, "en-GB"), "9 March 1990");
  equal(formatTaken(null), null);
  equal(formatTaken({ taken_local: null }), null);
});

test("formatPlace says 'Near' for GPS places and drops repeats", () => {
  equal(formatPlace({ place_name: "Harrogate", region: "England", country: "United Kingdom", place_source: "gps" }),
    "Near Harrogate, England, United Kingdom");
  equal(formatPlace({ place_name: "Paris", region: "Paris", country: "France", place_source: "gps" }), "Near Paris, France");
  equal(formatPlace({ place_name: "Grandma's garden", place_source: "manual" }), "Grandma's garden");
  equal(formatPlace({ place_source: "manual" }), null);
});

test("manual dates at day, month and year precision", () => {
  equal(manualDateFields({ kind: "day", day: "1990-03-09" }, NOW).fields,
    { taken_local: "1990-03-09T00:00:00", date_precision: "day", taken_offset_minutes: null, date_source: "manual" });
  equal(manualDateFields({ kind: "month", month: "7", year: "1985" }, NOW).fields.taken_local, "1985-07-01T00:00:00");
  equal(manualDateFields({ kind: "year", year: " 1972 " }, NOW).fields.date_precision, "year");
  equal(manualDateFields({ kind: "unknown" }, NOW).fields,
    { taken_local: null, date_precision: null, taken_offset_minutes: null, date_source: "manual" });
});

test("manual dates refuse the future and nonsense, in plain words", () => {
  truthy(manualDateFields({ kind: "year", year: "2031" }, NOW).error.includes("between 1826 and 2026"));
  truthy(manualDateFields({ kind: "year", year: "abc" }, NOW).error);
  truthy(manualDateFields({ kind: "day", day: "2027-01-05" }, NOW).error.includes("hasn't happened"));
  truthy(manualDateFields({ kind: "month", month: "", year: "1990" }, NOW).error.includes("month"));
  truthy(manualDateFields({ kind: "day", day: "" }, NOW).error.includes("day"));
});

test("dateFormValues round-trips saved dates into the form", () => {
  equal(dateFormValues({ taken_local: "1985-07-01T00:00:00", date_precision: "month" }),
    { kind: "month", day: "1985-07-01", month: "7", year: "1985" });
  equal(dateFormValues(null).kind, "unknown");
});

test("takenSortKey is null when unknown", () => {
  equal(takenSortKey({ taken_local: "2019-07-04T15:30:12" }), "2019-07-04T15:30");
  equal(takenSortKey(null), null);
});


log("backfill rules");
const exifFound = { taken_local: "2019-07-04T15:30:12", taken_offset_minutes: 60, latitude: 53.991, longitude: -1.537 };
const harrogate = { place_name: "Harrogate", region: "England", country: "United Kingdom" };

test("fills a brand-new record from the photo", () => {
  equal(backfillPatch(null, exifFound, harrogate, "found"), {
    exif_status: "found", taken_local: "2019-07-04T15:30:12", date_precision: "exact",
    taken_offset_minutes: 60, date_source: "exif", latitude: 53.991, longitude: -1.537,
    place_name: "Harrogate", region: "England", country: "United Kingdom", place_source: "gps"
  });
});

test("never overwrites a date someone typed", () => {
  const patch = backfillPatch({ taken_local: "1985-07-01T00:00:00", date_source: "manual", date_precision: "month" }, exifFound, harrogate, "found");
  truthy(!("taken_local" in patch));
});

test("never refills a date someone cleared", () => {
  const patch = backfillPatch({ taken_local: null, date_source: "manual" }, exifFound, null, "found");
  truthy(!("taken_local" in patch));
});

test("never overwrites or refills a place someone typed or cleared", () => {
  truthy(!("place_name" in backfillPatch({ place_name: "Home", place_source: "manual" }, exifFound, harrogate, "found")));
  truthy(!("latitude" in backfillPatch({ place_source: "manual", latitude: null }, exifFound, harrogate, "found")));
});

test("keeps an existing camera date instead of replacing it", () => {
  const patch = backfillPatch({ taken_local: "2001-01-01T00:00:00", date_source: "exif", date_precision: "exact" }, exifFound, null, "found");
  truthy(!("taken_local" in patch));
});

test("coordinates without a nearby town are kept, with no made-up place", () => {
  const patch = backfillPatch(null, { ...exifFound, taken_local: null }, null, "found");
  equal([patch.latitude, patch.place_name, patch.place_source], [53.991, undefined, undefined]);
});

test("adds a town later for coordinates saved earlier", () => {
  const patch = backfillPatch({ latitude: 53.991, longitude: -1.537, place_source: null }, { taken_local: null, latitude: null }, harrogate, "found");
  equal([patch.place_name, patch.place_source], ["Harrogate", "gps"]);
});

test("a photo with nothing inside only records that it was checked", () => {
  equal(backfillPatch(null, { taken_local: null, latitude: null }, null, "none"), { exif_status: "none" });
});

test("sortByTaken puts undated photos last, never by upload date", () => {
  const list = [
    { id: "a", created_at: "2026-12-01T00:00:00Z", meta: null },
    { id: "b", created_at: "2026-10-01T00:00:00Z", meta: { taken_local: "1990-05-01T00:00:00" } },
    { id: "c", created_at: "2026-11-01T00:00:00Z", meta: { taken_local: "2019-07-04T15:30:12" } },
    { id: "d", created_at: "2026-12-20T00:00:00Z", meta: { taken_local: null, date_source: "manual" } }
  ];
  equal(sortByTaken(list, "taken-newest").map(p => p.id), ["c", "b", "d", "a"]);
  equal(sortByTaken(list, "taken-oldest").map(p => p.id), ["b", "c", "d", "a"]);
});


log("places.js");
const tiny = {
  countries: ["United Kingdom", "France", "Fiji"],
  regions: ["England", "Île-de-France"],
  places: [
    ["Harrogate", 0, 0, 53991, -1537],
    ["Leeds", 0, 0, 53797, -1548],
    ["Paris", 1, 1, 48853, 2349],
    ["Labasa", -1, 2, -16417, 179383]
  ]
};

test("distanceKm London to Paris is about 344 km", () => {
  const km = distanceKm(51.5074, -0.1278, 48.8566, 2.3522);
  truthy(km > 340 && km < 348, km);
});

test("nearest town", () => {
  equal(nearestPlace(tiny, 53.99, -1.54).town, "Harrogate");
  equal(nearestPlace(tiny, 53.80, -1.55).town, "Leeds");
});

test("nearest town works across the date line", () => {
  equal(nearestPlace(tiny, -16.4, -179.9).town, "Labasa");
});

test("describePlace: town when close, region/country further out, nothing when remote", () => {
  equal(describePlace(tiny, 53.99, -1.54), { place_name: "Harrogate", region: "England", country: "United Kingdom" });
  equal(describePlace(tiny, 54.6, -1.54), { place_name: null, region: "England", country: "United Kingdom" });
  equal(describePlace(tiny, 40.0, -30.0), null);
});

test("describePlace with bad input or no data", () => {
  equal(describePlace(tiny, NaN, 1), null);
  equal(describePlace(null, 1, 1), null);
});

if (typeof readFile === "function") {
  const real = JSON.parse(readFile("data/places.json"));
  test("real town list: spot checks", () => {
    equal(describePlace(real, 53.9921, -1.5418).place_name, "Harrogate");
    equal(describePlace(real, 48.8584, 2.2945).country, "France");           // Eiffel Tower
    equal(describePlace(real, 21.3069, -157.8583).place_name, "Honolulu");   // downtown
    equal(describePlace(real, 21.2810, -157.8374).place_name, "Waikīkī");    // the beach
    equal(describePlace(real, 0, -30), null);                               // mid-Atlantic
  });
}


log("youtube.js");
const ZOO = "jNQXAC9IVRw";
const linkId = text => parseYouTubeLink(text).id ?? null;

test("standard watch links", () => {
  equal(linkId(`https://www.youtube.com/watch?v=${ZOO}`), ZOO);
  equal(linkId(`https://youtube.com/watch?v=${ZOO}&ab_channel=jawed`), ZOO);
  equal(linkId(`http://www.youtube.com/watch?feature=share&v=${ZOO}`), ZOO);
  equal(linkId(`https://music.youtube.com/watch?v=${ZOO}&si=abc`), ZOO);
});

test("phone links: m.youtube.com and youtu.be share links", () => {
  equal(linkId(`https://m.youtube.com/watch?v=${ZOO}`), ZOO);
  equal(linkId(`https://youtu.be/${ZOO}`), ZOO);
  equal(linkId(`https://youtu.be/${ZOO}?si=Xy12AbCdEfGh`), ZOO);
});

test("Shorts, live, embed and nocookie links", () => {
  equal(linkId(`https://youtube.com/shorts/${ZOO}?feature=share`), ZOO);
  equal(linkId(`https://www.youtube.com/live/${ZOO}`), ZOO);
  equal(linkId(`https://www.youtube.com/embed/${ZOO}`), ZOO);
  equal(linkId(`https://www.youtube-nocookie.com/embed/${ZOO}?rel=0`), ZOO);
});

test("links without https, with spaces, or inside share text", () => {
  equal(linkId(`youtu.be/${ZOO}`), ZOO);
  equal(linkId(`www.youtube.com/watch?v=${ZOO}`), ZOO);
  equal(linkId(`   https://youtu.be/${ZOO}  `), ZOO);
  equal(linkId(`Watch this! https://youtu.be/${ZOO}?si=abc via YouTube`), ZOO);
  equal(linkId(`(https://youtu.be/${ZOO}).`), ZOO);
  equal(linkId(ZOO), ZOO);
});

test("start times are kept", () => {
  equal(parseYouTubeLink(`https://youtu.be/${ZOO}?t=90`).start, 90);
  equal(parseYouTubeLink(`https://www.youtube.com/watch?v=${ZOO}&t=1m30s`).start, 90);
  equal(parseYouTubeLink(`https://www.youtube.com/watch?v=${ZOO}#t=2m`).start, 120);
  equal(parseYouTubeLink(`https://www.youtube.com/embed/${ZOO}?start=45`).start, 45);
  equal(parseYouTubeLink(`https://youtu.be/${ZOO}`).start, null);
  equal(parseYouTubeLink(`https://youtu.be/${ZOO}?t=0`).start, null);
});

test("parseStartTime formats", () => {
  equal(parseStartTime("90"), 90);
  equal(parseStartTime("90s"), 90);
  equal(parseStartTime("1h2m3s"), 3723);
  equal(parseStartTime("1:30"), 90);
  equal(parseStartTime("abc"), null);
  equal(parseStartTime(""), null);
  equal(parseStartTime("999999"), null);
});

test("not-a-video links get friendly, specific messages", () => {
  truthy(parseYouTubeLink("").error.includes("paste"));
  truthy(parseYouTubeLink("https://vimeo.com/12345").error.includes("doesn't look like a YouTube link"));
  truthy(parseYouTubeLink("hello there").error.includes("doesn't look like"));
  truthy(parseYouTubeLink("https://www.youtube.com/playlist?list=PL123").error.includes("playlist"));
  truthy(parseYouTubeLink("https://www.youtube.com/@jawed").error.includes("channel"));
  truthy(parseYouTubeLink("https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A").error.includes("channel"));
  truthy(parseYouTubeLink("https://www.youtube.com/watch?v=short").error.includes("Couldn't find a video"));
  truthy(parseYouTubeLink("https://youtube.com.evil.example/watch?v=" + ZOO).error);
  truthy(parseYouTubeLink("javascript:alert(1)//youtu.be/" + ZOO).error, "only real web links");
});

test("watch and thumbnail addresses", () => {
  equal(watchUrl(ZOO), `https://www.youtube.com/watch?v=${ZOO}`);
  equal(watchUrl(ZOO, 90), `https://www.youtube.com/watch?v=${ZOO}&t=90s`);
  equal(thumbnailUrl(ZOO), `https://i.ytimg.com/vi/${ZOO}/hqdefault.jpg`);
});

test("formatStart and titles", () => {
  equal(formatStart(90), "1:30");
  equal(formatStart(3725), "1:02:05");
  equal(formatStart(null), "");
  equal(videoTitle({ title: "Our song", youtube_title: "Official video" }), "Our song");
  equal(videoTitle({ title: null, youtube_title: "Official video" }), "Official video");
  equal(videoTitle({}), "A YouTube video");
});

test("filterVideos searches every title, channel and description", () => {
  const list = [
    { id: "1", created_at: "2026-12-01T00:00:00Z", title: "Our wedding song", youtube_title: "Etta James - At Last", channel_name: "Etta", is_favorite: true },
    { id: "2", created_at: "2026-12-05T00:00:00Z", title: null, youtube_title: "Me at the zoo", channel_name: "jawed", description: "The very first one", is_favorite: false }
  ];
  equal(filterVideos(list, { query: "etta" }).map(v => v.id), ["1"]);
  equal(filterVideos(list, { query: "wedding" }).map(v => v.id), ["1"]);
  equal(filterVideos(list, { query: "first" }).map(v => v.id), ["2"]);
  equal(filterVideos(list, { favoritesOnly: true }).map(v => v.id), ["1"]);
  equal(filterVideos(list, {}).map(v => v.id), ["2", "1"]);
  equal(filterVideos(list, { order: "oldest" }).map(v => v.id), ["1", "2"]);
});


log("random photo on each visit");
test("pickRandom never repeats the last photo when there's another", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  for (let i = 0; i < 50; i++) {
    truthy(pickRandom(items, { avoidId: "b" }).id !== "b");
  }
});
test("pickRandom spreads across all the others", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const seen = new Set();
  for (const r of [0, 0.4, 0.6, 0.99]) seen.add(pickRandom(items, { avoidId: "a", random: () => r }).id);
  equal([...seen].sort(), ["b", "c"]);
});
test("pickRandom with one photo, an unknown last photo, or none", () => {
  equal(pickRandom([{ id: "a" }], { avoidId: "a" }).id, "a");
  equal(pickRandom([{ id: "a" }, { id: "b" }], { avoidId: "zzz", random: () => 0 }).id, "a");
  equal(pickRandom([]), null);
});


log("planning an import");
const pic = (path, extra = {}) => ({ name: path.split("/").pop(), webkitRelativePath: path.includes("/") ? path : "", type: "image/jpeg", size: 1000, ...extra });
test("each real folder is its own group; same-named folders stay apart", () => {
  const { groups, loose } = groupByFolder([pic("DCIM/2019/Beach/a.jpg"), pic("DCIM/2021/Beach/a.jpg"), pic("DCIM/Été/a.jpg"), pic("DCIM/Été/b.jpg")]);
  equal(groups.map(g => [g.name, g.count]), [["2019 – Beach", 1], ["2021 – Beach", 1], ["Été", 2]]);
  equal(loose.length, 0);
});
test("photos without a folder are never given an album from their name or date", () => {
  const { groups, loose } = groupByFolder([pic("Beach_2019-07-04.jpg")]);
  equal([groups.length, loose.length], [0, 1]);
});
test("what can't be imported is counted, not hidden", () => {
  const { groups, junk } = groupByFolder([pic("A/a.jpg"), pic("A/v.mp4", { type: "video/mp4" }), pic("A/big.jpg", { size: 2e9 }), pic("A/e.jpg", { size: 0 }), pic("A/.nomedia", { type: "" })], { maxBytes: 1e8 });
  equal(groups[0].problems, { video: 1, too_large: 1, empty_file: 1 });
  equal([groups[0].count, junk], [1, 1]);
});
test("HEIC files with no type are recognized by extension; others aren't trusted", () => {
  equal(photoExtension({ name: "IMG.HEIC", type: "" }), "heic");
  equal(photoExtension({ name: "a.jpeg", type: "" }), "jpg");
  equal(photoExtension({ name: "a.jpg", type: "text/html" }), null);
  equal(problemWith({ name: "a.gif", type: "image/gif", size: 5 }), "unsupported_type");
});
test("repeated album names are pointed out", () => {
  const a = { target: { kind: "new", name: "beach " } };
  const b = { target: { kind: "new", name: "Beach" } };
  equal(groupNotes(a, [a, b], [{ id: 1, name: "BEACH" }]).map(n => n.kind), ["exists", "same-name"]);
  equal(formatBytes(70e9), "70 GB");
});

log("older and newer photos in one list");
const at = (id, day, taken = null) => ({ id, created_at: `2020-01-${String(day).padStart(2, "0")}T00:00:00Z`, meta: taken && { taken_local: `${taken}-01-01T00:00:00`, date_precision: "year" } });
const merged = (order, legacy, aws, pageSize = 2) => createMergedPager({
  order, legacy: [...legacy],
  fetchPage: async cursor => { const from = Number(cursor || 0); return { photos: aws.slice(from, from + pageSize), next: from + pageSize < aws.length ? String(from + pageSize) : null }; }
});
const waiting = [];
const later = (name, fn) => waiting.push([name, fn]);
later("stable order across both, one page at a time, nothing repeated", async () => {
  const pager = merged("newest", [at("l9", 9), at("l5", 5), at("l1", 1)], [at("aws:8", 8), at("aws:5", 5), at("aws:2", 2)]);
  await pager.more(2);
  equal(pager.items.map(p => p.id), ["l9", "aws:8"]);
  await Promise.all([pager.more(2), pager.more(9)]);
  equal(pager.items.map(p => p.id), ["l9", "aws:8", "l5", "aws:5", "aws:2", "l1"]);
  equal(pager.hasMore, false);
});
later("undated photos from both places go last", async () => {
  const pager = merged("taken-oldest", [at("l1", 1, 1990), at("l2", 2)], [at("aws:1", 3, 1985), at("aws:2", 4, 2001), at("aws:3", 5)]);
  await pager.more(10);
  equal(pager.items.map(p => p.id), ["aws:1", "l1", "aws:2", "aws:3", "l2"]);
});
later("deleting while paging skips nothing", async () => {
  const pager = merged("newest", [at("l9", 9), at("l7", 7), at("l5", 5)], [at("aws:8", 8)]);
  await pager.more(2);
  pager.drop("l9");
  await pager.more(5);
  equal(pager.items.map(p => p.id), ["aws:8", "l7", "l5"]);
});

(async () => {
  for (const [name, fn] of waiting) {
    try { await fn(); passed++; log(`  ok   ${name}`); } catch (error) { failed++; log(`  FAIL ${name}\n       ${error.message}`); }
  }
  log(`\n${passed} passed, ${failed} failed`);
  if (failed && typeof process !== "undefined") process.exitCode = 1;
})();
