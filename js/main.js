// ============================================================
// VIVVY'S GLIMMERS — APP STARTUP
// Sign-in, navigation between views, the Add dialog, sign-out.
// ============================================================

import { APP_VERSION } from "./config.js";
import { db, getCurrentUser } from "./supabase.js";
import { parseRoute, routeHref, DEFAULT_ROUTE } from "./lib/router.js";
import { toast, clearToast, setBusy, openDialog, closeAllDialogs } from "./lib/ui.js";
import { PHOTO_ACCEPT, uploadPhotos } from "./lib/upload.js";
import { homeView } from "./views/home.js";
import { glimmersView, photosView, videosView, albumsView } from "./views/placeholder.js";

window.__vivvyStarted = true;

const views = {
  home: homeView,
  glimmers: glimmersView,
  photos: photosView,
  videos: videosView,
  albums: albumsView
};

const bootMessage = document.getElementById("boot-message");
const loginSection = document.getElementById("login-section");
const loginForm = document.getElementById("login-form");
const loginStatus = document.getElementById("login-status");
const appNav = document.getElementById("app-nav");
const appViews = document.getElementById("app-views");
const addButton = document.getElementById("add-button");
const appFooter = document.getElementById("app-footer");
const signOutButton = document.getElementById("sign-out-button");

document.querySelectorAll("[data-app-version]").forEach(el => {
  el.textContent = `Version ${APP_VERSION}`;
});

let user = null;
let currentRoute = null;


// ============================================================
// NAVIGATION
// ============================================================

function render(route, { moveFocus = false } = {}) {
  if (!user) return;
  currentRoute = route;

  document.querySelectorAll("[data-view]").forEach(section => {
    section.hidden = section.dataset.view !== route;
  });

  appNav.querySelectorAll("a[data-route]").forEach(link => {
    if (link.dataset.route === route) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  // The Home dashboard fits the window on desktop; other views scroll.
  document.body.dataset.route = route;
  document.title = route === "home"
    ? "Vivvy's Glimmers"
    : `${views[route].title} · Vivvy's Glimmers`;

  if (moveFocus) {
    window.scrollTo(0, 0);
    document.querySelector(`[data-view="${route}"] .view-heading`)?.focus({ preventScroll: true });
  }

  Promise.resolve(views[route].show?.(user)).catch(error => {
    console.error(`Couldn't open ${route}:`, error);
    toast("Something went wrong opening this page. Please try again.", { tone: "error" });
  });
}

// The skip link can't change the address (that would switch pages),
// so it moves focus to the content directly.
document.querySelector(".skip-link").addEventListener("click", event => {
  event.preventDefault();
  const target = currentRoute
    ? document.querySelector(`[data-view="${currentRoute}"] .view-heading`)
    : null;
  (target || document.getElementById("main")).focus();
});

window.addEventListener("hashchange", () => {
  const route = parseRoute(location.hash);
  if (route !== currentRoute) render(route, { moveFocus: true });
});


// ============================================================
// SIGNED IN / SIGNED OUT
// ============================================================

function enterApp(signedInUser) {
  user = signedInUser;
  bootMessage.hidden = true;
  loginSection.hidden = true;
  loginStatus.textContent = "";
  appNav.hidden = false;
  appViews.hidden = false;
  addButton.hidden = false;
  signOutButton.hidden = false;
  document.body.classList.add("signed-in");
  render(parseRoute(location.hash));
}

function showLogin() {
  bootMessage.hidden = true;
  loginSection.hidden = false;
}

// Remove every private memory from the page.
function clearPrivateContent() {
  user = null;
  currentRoute = null;
  closeAllDialogs();
  clearToast();
  Object.values(views).forEach(view => view.reset?.());
  resetAddDialog();

  appNav.hidden = true;
  appViews.hidden = true;
  addButton.hidden = true;
  signOutButton.hidden = true;
  document.body.classList.remove("signed-in");
  delete document.body.dataset.route;
  document.title = "Vivvy's Glimmers";

  // Start at Home next time instead of the last page visited.
  history.replaceState(null, "", location.pathname + location.search);

  loginForm.reset();
  showLogin();
}

loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = loginForm.querySelector('button[type="submit"]');
  setBusy(submit, true, "Signing in...");
  loginStatus.textContent = "";

  const { data, error } = await db.auth.signInWithPassword({
    email: document.getElementById("email").value,
    password: document.getElementById("password").value
  });

  setBusy(submit, false);

  if (error) {
    console.error("Supabase login error:", error);
    loginStatus.textContent = error.message;
    return;
  }

  loginForm.reset();
  enterApp(data.user);
});

signOutButton.addEventListener("click", async () => {
  setBusy(signOutButton, true, "Signing out...");
  const { error } = await db.auth.signOut();
  setBusy(signOutButton, false);

  if (error) {
    console.error("Sign out error:", error);
    toast("Couldn't sign out. Please try again.", { tone: "error" });
    return;
  }

  clearPrivateContent();
  loginStatus.textContent = "Signed out successfully.";
});

// Also clear the page if the session ends some other way
// (for example, signing out in another tab).
db.auth.onAuthStateChange(event => {
  if (event === "SIGNED_OUT" && user) {
    setTimeout(() => {
      if (user) clearPrivateContent();
    }, 0);
  }
});


// ============================================================
// ADD DIALOG — glimmer or photos, from any page
// ============================================================

const addDialog = document.getElementById("add-dialog");
const addPanels = {
  menu: addDialog.querySelector('[data-panel="menu"]'),
  glimmer: addDialog.querySelector('[data-panel="glimmer"]'),
  photos: addDialog.querySelector('[data-panel="photos"]')
};
const addGlimmerForm = document.getElementById("add-glimmer-form");
const newGlimmerInput = document.getElementById("new-glimmer");
const glimmerError = document.getElementById("glimmer-error");
const photoInput = document.getElementById("add-photo-input");
const photoProgress = document.getElementById("photo-progress");
const photoDoneButton = document.getElementById("photo-done-button");
let uploading = false;

photoInput.accept = PHOTO_ACCEPT;

function showPanel(name) {
  Object.entries(addPanels).forEach(([key, panel]) => {
    panel.hidden = key !== name;
  });
}

function resetAddDialog() {
  addGlimmerForm.reset();
  glimmerError.textContent = "";
  photoInput.value = "";
  photoProgress.textContent = "";
  photoDoneButton.hidden = true;
  showPanel("menu");
}

addButton.addEventListener("click", () => {
  resetAddDialog();
  openDialog(addDialog, { returnFocus: addButton });
  addPanels.menu.querySelector("button").focus();
});

addDialog.addEventListener("click", event => {
  // Tapping outside the box closes it (but not mid-upload).
  if (event.target === addDialog && !uploading) addDialog.close();
});

function setUploading(value) {
  uploading = value;
  addDialog.querySelectorAll("[data-close-dialog], [data-back]").forEach(button => {
    button.disabled = value;
  });
}

addDialog.addEventListener("cancel", event => {
  // Keep the dialog open while photos are still uploading.
  if (uploading) event.preventDefault();
});

addDialog.querySelectorAll("[data-close-dialog]").forEach(button => {
  button.addEventListener("click", () => addDialog.close());
});

addDialog.querySelectorAll("[data-back]").forEach(button => {
  button.addEventListener("click", () => {
    showPanel("menu");
    addPanels.menu.querySelector("button").focus();
  });
});

document.getElementById("choose-glimmer").addEventListener("click", () => {
  showPanel("glimmer");
  newGlimmerInput.focus();
});

document.getElementById("choose-photos").addEventListener("click", () => {
  // Must run inside the click so phones allow the photo picker.
  photoInput.click();
});

addGlimmerForm.addEventListener("submit", async event => {
  event.preventDefault();
  const content = newGlimmerInput.value.trim();
  if (!content) return;

  const save = addGlimmerForm.querySelector('button[type="submit"]');
  setBusy(save, true, "Saving...");
  glimmerError.textContent = "";
  const { error } = await db.from("glimmers").insert({ content });
  setBusy(save, false);

  if (error) {
    // Shown inside the dialog: a toast would sit behind it.
    console.error("Glimmer save error:", error);
    glimmerError.textContent = "Couldn't save your glimmer. Please try again.";
    return;
  }

  addDialog.close();
  toast(`Your glimmer was saved! ♡ "${content}"`, { tone: "success" });
  await homeView.refreshGlimmers();
});

photoInput.addEventListener("change", async () => {
  const files = Array.from(photoInput.files);
  if (!files.length || !user) return;

  showPanel("photos");
  setUploading(true);
  photoDoneButton.hidden = true;
  photoProgress.focus();

  const result = await uploadPhotos(files, user.id, {
    onProgress: ({ index, total }) => {
      photoProgress.textContent = total === 1
        ? "Saving your photo..."
        : `Saving photo ${index + 1} of ${total}...`;
    }
  });

  setUploading(false);
  photoInput.value = "";

  const saved = result.saved.length;
  if (result.failed === 0) {
    photoProgress.textContent = saved === 1
      ? "Your photo was saved! ♡"
      : `${saved} photos were saved! ♡`;
  } else {
    photoProgress.textContent =
      `${saved} saved, ${result.failed} couldn't be saved. ${result.firstFailure}`;
  }

  photoDoneButton.hidden = false;
  photoDoneButton.focus();

  if (saved) await homeView.refreshPhotos();
});


// ============================================================
// START
// ============================================================

async function initialize() {
  if (!location.hash) {
    history.replaceState(null, "", routeHref(DEFAULT_ROUTE));
  }

  const currentUser = await getCurrentUser();
  if (currentUser) enterApp(currentUser);
  else showLogin();
}

initialize();
