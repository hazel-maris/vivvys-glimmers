// ============================================================
// PLACEHOLDER VIEWS
// Albums (phase 5) is filled in later.
// Each one already has its page, heading and an empty state.
// ============================================================

import { stateMessage } from "../lib/ui.js";

function placeholderView({ id, title, icon, message }) {
  const body = document.querySelector(`[data-view="${id}"] .view-body`);
  return {
    title,
    show() {
      if (!body.hasChildNodes()) {
        body.append(stateMessage({ title: "Coming soon ♡", message, icon }));
      }
    },
    reset() {
      body.replaceChildren();
    }
  };
}

export const albumsView = placeholderView({
  id: "albums",
  title: "Albums",
  icon: "album",
  message: "Soon you'll be able to gather photos and videos into albums."
});
