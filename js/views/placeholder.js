// ============================================================
// PLACEHOLDER VIEWS
// Glimmers, Photos, Videos and Albums are filled in by later phases.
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

export const glimmersView = placeholderView({
  id: "glimmers",
  title: "Glimmers",
  icon: "sparkle",
  message: "Soon every glimmer you've saved will be here to read, search and favorite."
});

export const photosView = placeholderView({
  id: "photos",
  title: "Photos",
  icon: "photo",
  message: "Soon all of your photos will be here in one big gallery."
});

export const videosView = placeholderView({
  id: "videos",
  title: "Videos",
  icon: "video",
  message: "Soon you'll be able to save favorite YouTube videos here."
});

export const albumsView = placeholderView({
  id: "albums",
  title: "Albums",
  icon: "album",
  message: "Soon you'll be able to gather photos and videos into albums."
});
