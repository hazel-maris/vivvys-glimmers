// ============================================================
// VIVVY'S GLIMMERS — APP STARTUP
// Sign-in, navigation between views, sign-out.
// ============================================================

import { APP_VERSION } from "./config.js";
import { db, getCurrentUser } from "./supabase.js";
import { parseRoute, routeHref, DEFAULT_ROUTE } from "./lib/router.js";
import { toast, clearToast, setBusy, closeAllDialogs } from "./lib/ui.js";
import { initAddDialog, openAddMenu, resetAddDialog } from "./lib/add-dialog.js";
import { clearPictures } from "./lib/photo-provider.js";
import { startAws, stopAws } from "./lib/aws/api.js";
import { startImports, stopImports } from "./lib/import/manager.js";
import { resetImportDialog } from "./lib/import/dialog.js";
import "./lib/import/panel.js";
import { clearVideoInfo } from "./lib/youtube-info.js";
import { homeView } from "./views/home.js";
import { glimmersView } from "./views/glimmers.js";
import { photosView } from "./views/photos.js";
import { videosView } from "./views/videos.js";
import { albumsView } from "./views/albums.js";

window.__vivvyStarted = true;

// Public demo account for visitors (for example, people reading a resume).
// It holds only made-up data and resets every night. The database keeps
// visitors from changing its email or password; see
// supabase/migrations/20261228000000_demo_account.sql.
// (Kept here, not in config.js: main.js is versioned in index.html, so a
// cached old config.js can't break the app right after a deploy.)
const DEMO_EMAIL = "demo.vivvy@example.com";
const DEMO_PASSWORD = "try-vivvys-glimmers";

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
const appFooter = document.getElementById("app-footer");

// Sign Out sits under the menu on wide screens, and at the bottom of the
// page on phones, where the menu is the tab bar.
const wideScreen = window.matchMedia("(min-width: 768px)");
function placeSignOut() {
  if (wideScreen.matches) appNav.append(signOutButton);
  else appFooter.prepend(signOutButton);
}
const demoButton = document.getElementById("demo-button");
const demoBanner = document.getElementById("demo-banner");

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
  const isDemo = signedInUser.app_metadata?.demo === true;
  document.body.classList.toggle("is-demo", isDemo);
  demoBanner.hidden = !isDemo;
  bootMessage.hidden = true;
  loginSection.hidden = true;
  loginStatus.textContent = "";
  appNav.hidden = false;
  appViews.hidden = false;
  addButton.hidden = false;
  signOutButton.hidden = false;
  document.body.classList.add("signed-in");
  startAws(signedInUser).then(() => { if (user === signedInUser) startImports(signedInUser); });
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
  // Stop uploads and requests, and forget everything about this person.
  stopImports();
  resetImportDialog();
  stopAws();
  clearPictures();
  clearVideoInfo();

  appNav.hidden = true;
  appViews.hidden = true;
  addButton.hidden = true;
  signOutButton.hidden = true;
  document.body.classList.remove("signed-in", "is-demo");
  demoBanner.hidden = true;
  delete document.body.dataset.route;
  document.title = "Vivvy's Glimmers";

  // Start at Home next time instead of the last page visited.
  history.replaceState(null, "", location.pathname + location.search);

  loginForm.reset();
  showLogin();
}

async function signIn(email, password, button, busyText) {
  setBusy(button, true, busyText);
  loginStatus.textContent = "";

  const { data, error } = await db.auth.signInWithPassword({ email, password });

  setBusy(button, false);

  if (error) {
    console.error("Supabase login error:", error);
    loginStatus.textContent = error.message;
    return;
  }

  loginForm.reset();
  enterApp(data.user);
}

loginForm.addEventListener("submit", event => {
  event.preventDefault();
  signIn(
    document.getElementById("email").value,
    document.getElementById("password").value,
    loginForm.querySelector('button[type="submit"]'),
    "Signing in..."
  );
});

demoButton.addEventListener("click", () => {
  signIn(DEMO_EMAIL, DEMO_PASSWORD, demoButton, "Opening the demo...");
});

placeSignOut();
wideScreen.addEventListener("change", placeSignOut);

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
