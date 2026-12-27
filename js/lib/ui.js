// ============================================================
// SHARED UI PIECES
// Toasts, confirmation dialog, busy buttons, empty/loading states.
// ============================================================

const toastRegion = document.getElementById("toast-region");
let toastTimer = null;

// Show a short message. tone: "info" | "success" | "error".
// Errors stay until dismissed; other messages fade after a few seconds.
export function toast(message, { tone = "info", persist = false } = {}) {
  clearTimeout(toastTimer);
  toastRegion.replaceChildren();
  if (!message) return;

  const box = document.createElement("div");
  box.className = `toast toast-${tone}`;

  const text = document.createElement("p");
  text.textContent = message;
  box.append(text);

  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Dismiss message");
  close.innerHTML = iconSvg("close");
  close.addEventListener("click", () => toast(""));
  box.append(close);

  toastRegion.append(box);

  if (!persist && tone !== "error") {
    toastTimer = setTimeout(() => toast(""), 6000);
  }
}

export function clearToast() {
  toast("");
}


// ------------------------------------------------------------
// Confirmation dialog: resolves true when confirmed.
// ------------------------------------------------------------

const confirmEl = document.getElementById("confirm-dialog");

export function confirmDialog({
  title = "Are you sure?",
  message = "",
  confirmLabel = "Yes",
  cancelLabel = "Cancel",
  danger = false,
  returnFocus
} = {}) {
  confirmEl.querySelector("[data-confirm-title]").textContent = title;
  confirmEl.querySelector("[data-confirm-message]").textContent = message;

  const yes = confirmEl.querySelector("[data-confirm-yes]");
  const no = confirmEl.querySelector("[data-confirm-no]");
  yes.textContent = confirmLabel;
  no.textContent = cancelLabel;
  yes.classList.toggle("button-danger", danger);

  return new Promise(resolve => {
    const done = value => {
      yes.removeEventListener("click", onYes);
      no.removeEventListener("click", onNo);
      confirmEl.removeEventListener("close", onClose);
      if (confirmEl.open) confirmEl.close();
      resolve(value);
    };
    const onYes = () => done(true);
    const onNo = () => done(false);
    const onClose = () => done(false);

    yes.addEventListener("click", onYes);
    no.addEventListener("click", onNo);
    confirmEl.addEventListener("close", onClose);

    openDialog(confirmEl, { returnFocus });
    // Safer default: focus "Cancel" so Enter never deletes by accident.
    no.focus();
  });
}


// ------------------------------------------------------------
// Dialogs: native <dialog> gives a focus trap and Escape to close.
// Focus goes back to whatever opened the dialog.
// ------------------------------------------------------------

// Safari doesn't focus buttons when clicked, so callers pass the
// opening button as returnFocus rather than relying on activeElement.
// returnFocus: false means the caller restores focus itself.
export function openDialog(dialog, { returnFocus } = {}) {
  if (dialog.open) return;
  if (returnFocus !== false) {
    // Safari focuses <main> (not the button) on click, so ignore that.
    const active = document.activeElement;
    const opener = returnFocus ||
      (active && active !== document.body && active.id !== "main" ? active : null);
    dialog.addEventListener("close", () => {
      if (opener && document.contains(opener)) opener.focus();
    }, { once: true });
  }
  dialog.showModal();
}

export function closeAllDialogs() {
  document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
}


// ------------------------------------------------------------
// Buttons
// ------------------------------------------------------------

// Disable a button while work runs, optionally with a temporary label.
export function setBusy(button, busy, busyLabel) {
  if (busy) {
    button.dataset.idleLabel ??= button.textContent;
    if (busyLabel) button.textContent = busyLabel;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  } else {
    if (button.dataset.idleLabel !== undefined) {
      button.textContent = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
    }
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}


// ------------------------------------------------------------
// Empty and loading states
// ------------------------------------------------------------

export function stateMessage({ title, message = "", icon = "sparkle" }) {
  const box = document.createElement("div");
  box.className = "state-message";
  box.innerHTML = iconSvg(icon, 40);

  const heading = document.createElement("p");
  heading.className = "state-title";
  heading.textContent = title;
  box.append(heading);

  if (message) {
    const body = document.createElement("p");
    body.textContent = message;
    box.append(body);
  }
  return box;
}


// ------------------------------------------------------------
// Icons (inline SVG, decorative: labels always sit beside them)
// ------------------------------------------------------------

const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/>',
  sparkle: '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z"/><path d="M19 15.5l.8 2 2 .7-2 .8-.8 2-.7-2-2-.8 2-.7z"/>',
  photo: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="m21 16-5-5-8.5 8.5"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor"/>',
  album: '<path d="M5 4h11a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z"/><path d="M5 18a2 2 0 0 1 2-2h11"/><path d="M9 8h5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'
};

export function iconSvg(name, size = 24) {
  return `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" ` +
    `fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ""}</svg>`;
}
