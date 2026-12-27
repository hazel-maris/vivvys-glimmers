// ============================================================
// VIVVY'S GLIMMERS — APP STARTUP
// Sign-in, navigation between views, sign-out.
// ============================================================

import { APP_VERSION } from "./config.js";
import { db, getCurrentUser } from "./supabase.js";
import { parseRoute, routeHref, DEFAULT_ROUTE } from "./lib/router.js";
import { toast, clearToast, setBusy, closeAllDialogs } from "./lib/ui.js";
import { initAddDialog, openAddMenu, resetAddDialog } from "./lib/add-dialog.js";
import { clearSignedUrls } from "./lib/photo-urls.js";
import { clearVideoInfo } from "./lib/youtube-info.js";
import { homeView } from "./views/home.js";
import { glimmersView } from "./views/glimmers.js";
import { photosView } from "./views/photos.js";
import { videosView } from "./views/videos.js";
import { albumsView } from "./views/placeholder.js";

window.__vivvyStarted = true;

// The app decides where each page starts, not the browser's memory of
// an earlier visit.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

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
const signOutButton = document.getElementById("sign-out-button");

document.querySelectorAll("[data-app-version]").forEach(el => {
  el.textContent = `Version ${APP_VERSION}`;
});

let user = null;
let currentRoute = null;

initAddDialog({ currentUser: () => user });
addButton.addEventListener("click", () => openAddMenu(addButton));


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

  // Desktop Home can't scroll (it fits the window), so never leave it
  // part-way down: a stray scroll there would be stuck.
  if (route === "home" && !moveFocus) window.scrollTo(0, 0);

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
  clearSignedUrls();
  clearVideoInfo();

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
