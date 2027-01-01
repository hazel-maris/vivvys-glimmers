// "Which album?" — choose an existing album or name a new one.
// Resolves to { id, name }, or null when cancelled.

import { api } from "./aws/api.js";
import { allAlbums, sortAlbums } from "./albums-data.js";
import { openDialog, setBusy } from "./ui.js";
import { plural } from "./collections.js";

const dialog = document.getElementById("album-dialog");
const title = document.getElementById("album-dialog-title");
const list = document.getElementById("album-dialog-list");
const form = document.getElementById("album-dialog-form");
const input = document.getElementById("album-dialog-name");
const errorText = document.getElementById("album-dialog-error");
const save = form.querySelector('button[type="submit"]');

let finish = null;
let token = null;

export function chooseAlbum({ heading, exclude = [], returnFocus } = {}) {
  title.textContent = heading;
  form.reset();
  errorText.textContent = "";
  list.textContent = "Loading your albums...";
  token = crypto.randomUUID();
  openDialog(dialog, { returnFocus });
  allAlbums().then(albums => {
    const choices = sortAlbums(albums, "name").filter(album => !exclude.includes(album.id));
    list.replaceChildren(...choices.map(album => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button-secondary album-choice";
      const name = document.createElement("strong");
      name.textContent = album.name;
      const count = document.createElement("span");
      count.textContent = plural(album.count, "photo");
      button.append(name, count);
      button.addEventListener("click", () => done({ id: album.id, name: album.name }));
      return button;
    }));
  }).catch(error => { list.textContent = ""; errorText.textContent = error.message; });
  return new Promise(resolve => { finish = resolve; });
}

function done(value) {
  const resolve = finish;
  finish = null;
  if (dialog.open) dialog.close();
  resolve?.(value);
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const name = input.value.trim();
  if (!name) {
    errorText.textContent = "Please type a name, or choose an album above.";
    input.focus();
    return;
  }
  setBusy(save, true, "Creating...");
  errorText.textContent = "";
  try {
    const { album } = await api.createAlbum(name, token);
    done({ id: album.id, name: album.name });
  } catch (error) {
    errorText.textContent = error.message;
  }
  setBusy(save, false);
});
dialog.querySelector("[data-cancel]").addEventListener("click", () => done(null));
dialog.addEventListener("close", () => done(null));
