// ============================================================
// APP EVENTS — lets pages tell each other that data changed.
//   "glimmers-changed"  { source }
//   "photos-changed"    { source }
//   "videos-changed"    { source }
// ============================================================

const bus = new EventTarget();

export function emit(name, detail = {}) {
  bus.dispatchEvent(new CustomEvent(name, { detail }));
}

export function on(name, handler) {
  bus.addEventListener(name, event => handler(event.detail || {}));
}
