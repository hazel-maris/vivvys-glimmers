// ============================================================
// SHUFFLING AND "TODAY'S PICK"
// Pure functions with no DOM access, so they can be unit tested.
// ============================================================

// The local calendar date as YYYY-MM-DD.
export function localDateKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

// Fisher-Yates shuffle of item ids, leaving out excludeId.
export function shuffleIds(items, excludeId = null, random = Math.random) {
  const ids = items
    .filter(item => item.id !== excludeId)
    .map(item => item.id);

  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }

  return ids;
}

// Returns the same item for the whole day: the pick is remembered in
// storage under storageKey and kept while that item still exists.
export function pickDaily(items, {
  storage,
  storageKey,
  dateKey = localDateKey(),
  random = Math.random
}) {
  if (!items.length) return null;

  let saved = null;
  try {
    saved = JSON.parse(storage.getItem(storageKey) || "null");
  } catch {
    storage.removeItem(storageKey);
  }

  if (saved?.date === dateKey) {
    const existing = items.find(item => item.id === saved.id);
    if (existing) return existing;
  }

  const selected = items[Math.floor(random() * items.length)];
  try {
    storage.setItem(storageKey, JSON.stringify({ date: dateKey, id: selected.id }));
  } catch {
    // Private browsing can refuse storage; the pick still works for this visit.
  }
  return selected;
}

// A random item, never `avoidId` (the one shown last time) when there
// is any other choice. Null for an empty list.
export function pickRandom(items, { avoidId = null, random = Math.random } = {}) {
  if (!items.length) return null;
  const choices = items.length > 1 ? items.filter(item => item.id !== avoidId) : items;
  const pool = choices.length ? choices : items;
  return pool[Math.floor(random() * pool.length)];
}

// A shuffled "show another" sequence that never repeats until every
// item has been seen, and can take in new items without starting over.
export class ShuffleQueue {
  constructor(random = Math.random) {
    this.random = random;
    this.items = [];
    this.queue = [];
    this.currentId = null;
  }

  reset() {
    this.items = [];
    this.queue = [];
    this.currentId = null;
  }

  // Replace the item list. With keepOrder, the remaining queue is kept,
  // deleted items are dropped and new ones are shuffled onto the end.
  setItems(items, { currentId = null, keepOrder = false } = {}) {
    const previousIds = new Set(this.items.map(item => item.id));
    this.items = items;
    this.currentId = currentId;

    if (keepOrder) {
      const ids = new Set(items.map(item => item.id));
      this.queue = this.queue.filter(id => ids.has(id) && id !== currentId);
      const added = items.filter(item => !previousIds.has(item.id));
      this.queue.push(...shuffleIds(added, currentId, this.random));
    } else {
      this.queue = shuffleIds(items, currentId, this.random);
    }
  }

  next() {
    if (this.items.length < 2) return null;
    if (this.queue.length === 0) {
      this.queue = shuffleIds(this.items, this.currentId, this.random);
    }
    const nextId = this.queue.shift();
    const item = this.items.find(entry => entry.id === nextId) || null;
    if (item) this.currentId = item.id;
    return item;
  }
}
