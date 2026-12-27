// ============================================================
// UNIT TESTS — pure functions only (no DOM, no network).
// Run with macOS's built-in JavaScriptCore (Safari's engine):
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -m tests/run.js
// Also runs under Node: node tests/run.js
// ============================================================

import { localDateKey, shuffleIds, pickDaily, ShuffleQueue } from "../js/lib/random.js";
import { parseRoute, routeHref } from "../js/lib/router.js";
import {
  normalizeText, matchesSearch, sortByCreated, filterGlimmers, filterPhotos,
  visibleCount, formatDay, plural, optionalText
} from "../js/lib/collections.js";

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


log(`\n${passed} passed, ${failed} failed`);
if (failed && typeof process !== "undefined") process.exitCode = 1;
