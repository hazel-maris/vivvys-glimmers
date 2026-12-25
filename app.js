
// ============================================================
// VIVVY'S GLIMMERS
// Version 0.1.0
// Authentication + Daily Glimmer
// ============================================================


// ============================================================
// SUPABASE CONFIGURATION
// ============================================================

const SUPABASE_URL =
  "https://pmzfiubwcvxjkzbxbcsn.supabase.co";

const SUPABASE_KEY =
  "sb_publishable_41nkpTCl6Tr3bzNxqQrOHA_AO1pg2iL";

const db = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_KEY
);


// ============================================================
// ELEMENTS
// ============================================================

const loginSection =
  document.getElementById("login-section");

const loginForm =
  document.getElementById("login-form");

const glimmerSection =
  document.getElementById("glimmer-section");

const dailyGlimmer =
  document.getElementById("daily-glimmer");

const glimmerHeading =
  glimmerSection.querySelector("h3");

const nextGlimmerButton =
  document.getElementById("next-glimmer-button");

const statusElement =
  document.getElementById("status");


// ============================================================
// PHOTO VIEWER ELEMENTS
// ============================================================

const openPhotoButton =
  document.getElementById("open-photo-button");

const photoViewer =
  document.getElementById("photo-viewer");

const closePhotoViewerButton =
  document.getElementById("close-photo-viewer");

const enlargedPhoto =
  document.getElementById("enlarged-photo");


// ============================================================
// HELPERS
// ============================================================

function setStatus(message) {
  statusElement.textContent = message;
}


// ============================================================
// DAILY SELECTION
// ============================================================


// ============================================================
// DAILY GLIMMER SELECTION
// ============================================================

function getDailyGlimmer(glimmers) {
  const today = new Date();

  const dateKey = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0")
  ].join("-");

  const storageKey = "vivvy-daily-glimmer";

  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(storageKey) || "null");
  } catch {
    localStorage.removeItem(storageKey);
  }

  if (saved?.date === dateKey) {
    const existing = glimmers.find(
      (glimmer) => glimmer.id === saved.id
    );

    if (existing) {
      return existing;
    }
  }

  const index = Math.floor(
    Math.random() * glimmers.length
  );

  const selected = glimmers[index];

  localStorage.setItem(
    storageKey,
    JSON.stringify({
      date: dateKey,
      id: selected.id
    })
  );

  return selected;
}



// ============================================================
// LOAD GLIMMERS
// ============================================================

let availableGlimmers = [];
let glimmerQueue = [];
let currentGlimmerId = null;
let dailyGlimmerId = null;
let glimmerLoadVersion = 0;

function displayGlimmer(glimmer) {
  currentGlimmerId = glimmer.id;
  dailyGlimmer.textContent = glimmer.content;
  glimmerHeading.textContent = glimmer.id === dailyGlimmerId
    ? "Today's Glimmer"
    : "Another Glimmer";
}

function clearGlimmers() {
  glimmerLoadVersion++;
  availableGlimmers = [];
  glimmerQueue = [];
  currentGlimmerId = null;
  dailyGlimmerId = null;
  glimmerHeading.textContent = "Today's Glimmer";
  dailyGlimmer.textContent = "";
  if (nextGlimmerButton) nextGlimmerButton.hidden = true;
}

async function loadGlimmer({ preserveCurrent = false } = {}) {
  const version = ++glimmerLoadVersion;

  const { data, error } = await db
    .from("glimmers")
    .select("id, content")
    .order("id");

  // A sign-out or a more recent load may have superseded this request.
  if (version !== glimmerLoadVersion) return;

  if (error) {
    setStatus(error.message);
    return;
  }

  if (!data || data.length === 0) {
    clearGlimmers();
    dailyGlimmer.textContent = "Your glimmers will appear here ♡";
    return;
  }

  const previousIds = new Set(availableGlimmers.map(glimmer => glimmer.id));
  const daily = getDailyGlimmer(data);
  dailyGlimmerId = daily.id;
  const current = preserveCurrent
    ? data.find(glimmer => glimmer.id === currentGlimmerId)
    : null;

  availableGlimmers = data;
  displayGlimmer(current || daily);

  if (current) {
    // Keep the existing shuffled queue and add newly saved glimmers.
    const availableIds = new Set(data.map(glimmer => glimmer.id));
    glimmerQueue = glimmerQueue.filter(id => availableIds.has(id));
    const added = data.filter(glimmer => !previousIds.has(glimmer.id));
    glimmerQueue.push(...shuffleIds(added, currentGlimmerId));
  } else {
    glimmerQueue = shuffleIds(data, currentGlimmerId);
  }

  if (nextGlimmerButton) nextGlimmerButton.hidden = data.length < 2;
}

nextGlimmerButton?.addEventListener("click", () => {
  if (availableGlimmers.length < 2) return;
  if (glimmerQueue.length === 0) {
    glimmerQueue = shuffleIds(availableGlimmers, currentGlimmerId);
  }

  const nextId = glimmerQueue.shift();
  const nextGlimmer = availableGlimmers.find(glimmer => glimmer.id === nextId);
  if (nextGlimmer) displayGlimmer(nextGlimmer);
});


// ============================================================
// SHOW APP
// ============================================================

async function showApp() {
  setStatus("");
  loginSection.hidden = true;
  glimmerSection.hidden = false;
  document.getElementById("photo-card").hidden = false;
  signOutButton.hidden = false;

  document.getElementById(
    "add-memories-section"
  ).hidden = false;

  // Temporary development tool
  bulkUploadSection.hidden = true;

  await Promise.all([
    loadGlimmer(),
    loadPhoto()
  ]);
}


// ============================================================
// SIGN OUT (IMPORTANT FOR SHARED / WORK COMPUTERS)
// ============================================================

const signOutButton =
  document.getElementById("sign-out-button");

signOutButton?.addEventListener("click", async () => {
  signOutButton.disabled = true;
  setStatus("Signing out...");

  const { error } = await db.auth.signOut();

  signOutButton.disabled = false;

  if (error) {
    console.error("Sign out error:", error);
    setStatus("Couldn't sign out. Please try again.");
    return;
  }

  // Clear private content from the current page.
  if (photoViewer && !photoViewer.hidden) {
    closePhotoViewer();
  }

  glimmerSection.hidden = true;
  document.getElementById("photo-card").hidden = true;
  signOutButton.hidden = true;
  document.getElementById("add-memories-section").hidden = true;
  bulkUploadSection.hidden = true;
  toggleBulkUploadButton.setAttribute("aria-expanded", "false");
  loginSection.hidden = false;

  loginForm.reset();
  addGlimmerForm.reset();
  addGlimmerForm.hidden = true;
  addGlimmerButton.hidden = false;

  clearGlimmers();
  dailyPhoto.removeAttribute("src");
  dailyPhoto.hidden = true;
  if (openPhotoButton) openPhotoButton.hidden = true;
  photoMessage.textContent = "";
  nextPhotoButton.hidden = true;
  availablePhotos = [];
  photoQueue = [];
  currentPhotoId = null;

  setStatus("Signed out successfully.");
});


// ============================================================
// LOGIN
// ============================================================

loginForm.addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    setStatus("Signing in...");

    const email =
      document.getElementById("email").value;

    const password =
      document.getElementById("password").value;

    const { error } =
      await db.auth.signInWithPassword({
        email,
        password
      });

    if (error) {
      console.error("Supabase login error:", error);
      setStatus(error.message);
      return;
    }

    await showApp();
  }
);



// ============================================================
// INITIALIZE
// ============================================================

async function initialize() {
  const { data, error } =
    await db.auth.getUser();

  if (!error && data.user) {
    await showApp();
  }
}


// ============================================================
// ADD GLIMMER
// ============================================================

const addGlimmerButton =
  document.getElementById("add-glimmer-button");

const addGlimmerForm =
  document.getElementById("add-glimmer-form");

const cancelGlimmerButton =
  document.getElementById("cancel-glimmer-button");

const newGlimmerInput =
  document.getElementById("new-glimmer");


// ============================================================
// SHOW / HIDE FORM
// ============================================================

addGlimmerButton.addEventListener(
  "click",
  () => {
    addGlimmerButton.hidden = true;
    addGlimmerForm.hidden = false;

    newGlimmerInput.focus();
  }
);


cancelGlimmerButton.addEventListener(
  "click",
  () => {
    addGlimmerForm.reset();

    addGlimmerForm.hidden = true;
    addGlimmerButton.hidden = false;
  }
);


// ============================================================
// SAVE GLIMMER
// ============================================================

addGlimmerForm.addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    const content =
      newGlimmerInput.value.trim();

    if (!content) {
      return;
    }

    const saveButton =
      addGlimmerForm.querySelector(
        'button[type="submit"]'
      );

    saveButton.disabled = true;

    setStatus("Saving your glimmer...");

    const { error } = await db
      .from("glimmers")
      .insert({
        content
      });

    saveButton.disabled = false;

    if (error) {
      console.error("Glimmer save error:", error);

      setStatus(
        "Couldn't save your glimmer. Please try again."
      );

      return;
    }

    addGlimmerForm.reset();
    addGlimmerForm.hidden = true;
    addGlimmerButton.hidden = false;

    setStatus(`Your glimmer was saved! ♡ "${content}"`);
    await loadGlimmer({ preserveCurrent: true });
    }
);


// ============================================================
// VIVVY'S GLIMMERS — PHOTOS
// ============================================================


// ============================================================
// ELEMENTS
// ============================================================

const dailyPhoto =
  document.getElementById("daily-photo");

const photoMessage =
  document.getElementById("photo-message");

const addPhotoButton =
  document.getElementById("add-photo-button");

const photoInput =
  document.getElementById("photo-input");


// ============================================================
// DAILY PHOTO SELECTION
// ============================================================


// ============================================================
// FULLSCREEN PHOTO VIEWER
// ============================================================

let photoViewerPreviouslyFocused = null;

function openPhotoViewer() {
  if (!photoViewer || !enlargedPhoto ||
      !dailyPhoto.src || dailyPhoto.hidden) {
    return;
  }

  photoViewerPreviouslyFocused =
    document.activeElement;

  enlargedPhoto.src = dailyPhoto.src;

  photoViewer.hidden = false;

  document.body.classList.add(
    "photo-viewer-open"
  );

  closePhotoViewerButton.focus();
}


function closePhotoViewer() {
  if (!photoViewer) return;

  photoViewer.hidden = true;

  enlargedPhoto.removeAttribute("src");

  document.body.classList.remove(
    "photo-viewer-open"
  );

  photoViewerPreviouslyFocused?.focus();
}


// The HTML must contain the preview button and viewer.
// Optional chaining prevents an incomplete markup update from
// breaking the rest of the application.
openPhotoButton?.addEventListener("click", openPhotoViewer);
closePhotoViewerButton?.addEventListener("click", closePhotoViewer);

// Tapping the dark backdrop closes the viewer.
// Tapping the photo itself does nothing.
photoViewer?.addEventListener("click", (event) => {
  if (event.target === photoViewer) {
    closePhotoViewer();
  }
});


// Close with Escape on desktop
document.addEventListener(
  "keydown",
  (event) => {
    if (
      event.key === "Escape" &&
      photoViewer && !photoViewer.hidden
    ) {
      closePhotoViewer();
    }
  }
);


// ============================================================
// PHOTO SELECTION
// ============================================================

let photoQueue = [];
let currentPhotoId = null;

function shuffleIds(items, excludeId = null) {
  const ids = items
    .filter(item => item.id !== excludeId)
    .map(item => item.id);

  // Fisher-Yates shuffle
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(
      Math.random() * (i + 1)
    );

    [ids[i], ids[j]] = [ids[j], ids[i]];
  }

  return ids;
}

function getDailyPhoto(photos, userId) {
  const today = new Date();

  const dateKey = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0")
  ].join("-");

  const storageKey =
    `vivvy-daily-photo-${userId}`;

  let saved = null;

  try {
    saved = JSON.parse(
      localStorage.getItem(storageKey) || "null"
    );
  } catch {
    localStorage.removeItem(storageKey);
  }

  if (saved?.date === dateKey) {
    const existing = photos.find(
      photo => photo.id === saved.id
    );

    if (existing) {
      return existing;
    }
  }

  const selected =
    photos[Math.floor(Math.random() * photos.length)];

  localStorage.setItem(
    storageKey,
    JSON.stringify({
      date: dateKey,
      id: selected.id
    })
  );

  return selected;
}


// ============================================================
// LOAD DAILY PHOTO
// ============================================================


// ============================================================
// LOAD PHOTOS
// ============================================================

let availablePhotos = [];

const nextPhotoButton =
  document.getElementById("next-photo-button");

async function displayPhoto(photo) {
  photoMessage.textContent = "Loading your memory...";
  dailyPhoto.hidden = true;
  if (openPhotoButton) openPhotoButton.hidden = true;

  const { data, error } = await db.storage
    .from("vivvy-photos")
    .createSignedUrl(photo.storage_path, 3600);

  if (error) {
    console.error("Photo display error:", error);
    photoMessage.textContent = "Couldn't open this memory.";
    return;
  }

  // Reveal the thumbnail only when the new photo is ready.
  dailyPhoto.onload = () => {
    dailyPhoto.hidden = false;
    if (openPhotoButton) openPhotoButton.hidden = false;
    photoMessage.textContent = "";
  };

  dailyPhoto.onerror = () => {
    dailyPhoto.hidden = true;
    if (openPhotoButton) openPhotoButton.hidden = true;
    photoMessage.textContent = "Couldn't display this memory.";
  };

  dailyPhoto.src = data.signedUrl;
  currentPhotoId = photo.id;
}


async function loadPhoto() {
  const { data: userData, error: userError } =
    await db.auth.getUser();

  if (userError || !userData.user) {
    photoMessage.textContent =
      "Please sign in to see your memories.";
    dailyPhoto.hidden = true;
    if (openPhotoButton) openPhotoButton.hidden = true;
    return;
  }

  const { data: photos, error } = await db
    .from("photos")
    .select("id, storage_path")
    .order("id");

  if (error) {
    console.error("Photo load error:", error);
    photoMessage.textContent =
      "Couldn't load your memories.";
    return;
  }

  availablePhotos = photos || [];

  if (availablePhotos.length === 0) {
    photoMessage.textContent =
      "Your happy memories will appear here ♡";

    dailyPhoto.hidden = true;
    if (openPhotoButton) openPhotoButton.hidden = true;
    nextPhotoButton.hidden = true;
    return;
  }

  const selected = getDailyPhoto(
    availablePhotos,
    userData.user.id
  );

  await displayPhoto(selected);

  photoQueue = shuffleIds(
    availablePhotos,
    selected.id
  );

  nextPhotoButton.hidden =
    availablePhotos.length < 2;
}


// ============================================================
// SHOW ANOTHER MEMORY
// ============================================================

nextPhotoButton.addEventListener(
  "click",
  async () => {
    if (availablePhotos.length < 2) {
      return;
    }

    nextPhotoButton.disabled = true;

    if (photoQueue.length === 0) {
      photoQueue = shuffleIds(
        availablePhotos,
        currentPhotoId
      );
    }

    const nextId = photoQueue.shift();

    const nextPhoto = availablePhotos.find(
      photo => photo.id === nextId
    );

    if (nextPhoto) {
      await displayPhoto(nextPhoto);
    }

    nextPhotoButton.disabled = false;
  }
);



// ============================================================
// OPEN PHOTO PICKER
// ============================================================

addPhotoButton.addEventListener(
  "click",
  () => {
    photoInput.click();
  }
);


// ============================================================
// PREPARE PHOTOS FOR UPLOAD
// ============================================================

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic"
};

// Keep small photos untouched; resize oversized photos on the
// device before uploading so phone camera images fit the limit.
async function preparePhoto(file) {
  if (!Object.prototype.hasOwnProperty.call(PHOTO_EXTENSIONS, file.type)) {
    throw new Error("Please choose a JPG, PNG, WEBP, or HEIC photo.");
  }

  if (file.size <= MAX_PHOTO_BYTES) {
    return file;
  }

  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");

  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(
        "Couldn't resize this photo. Try saving it as a JPEG first."
      ));
      img.src = url;
    });

    let scale = Math.min(
      1, 2560 / Math.max(image.naturalWidth, image.naturalHeight)
    );

    // Retry at smaller dimensions if the first JPEG still exceeds the limit.
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

      const context = canvas.getContext("2d");
      if (!context) throw new Error("Couldn't resize this photo.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise(resolve =>
        canvas.toBlob(resolve, "image/jpeg", 0.88)
      );

      if (blob && blob.size > 0 && blob.size <= MAX_PHOTO_BYTES) {
        return blob;
      }

      scale *= 0.7;
    }

    throw new Error("Couldn't make this photo small enough. Try a smaller copy.");
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}


// ============================================================
// UPLOAD PHOTO
// ============================================================

photoInput.addEventListener(
  "change",
  async () => {
    const file = photoInput.files[0];

    if (!file) {
      return;
    }

    addPhotoButton.disabled = true;

    setStatus("Saving your photo...");

    try {
      const { data: userData, error: userError } =
        await db.auth.getUser();

      if (userError || !userData.user) {
        throw new Error("Please sign in again.");
      }

      if (file.size > MAX_PHOTO_BYTES) {
        setStatus("Resizing your photo...");
      }

      const uploadFile = await preparePhoto(file);
      const fileExtension = PHOTO_EXTENSIONS[uploadFile.type];

      setStatus("Saving your photo...");

      const storagePath = [
        userData.user.id,
        `${crypto.randomUUID()}.${fileExtension}`
      ].join("/");

      const { error: uploadError } =
        await db.storage
          .from("vivvy-photos")
          .upload(storagePath, uploadFile, {
            contentType: uploadFile.type,
            upsert: false
          });

      if (uploadError) {
        throw uploadError;
      }

      const { error: databaseError } =
        await db
          .from("photos")
          .insert({
            storage_path: storagePath
          });

      if (databaseError) {
        await db.storage
          .from("vivvy-photos")
          .remove([storagePath]);

        throw databaseError;
      }

      setStatus("Your photo was saved! ♡");

      await loadPhoto();

    } catch (error) {
      console.error("Photo upload error:", error);

      setStatus(
        error.message ||
        "Couldn't save your photo. Please try again."
      );

    } finally {
      addPhotoButton.disabled = false;
      photoInput.value = "";
    }
  }
);


// ============================================================
// DEVELOPMENT ONLY — BULK PHOTO PRELOADING
// Remove before Christmas
// ============================================================

const bulkUploadSection =
  document.getElementById("bulk-upload-section");

const bulkPhotoInput =
  document.getElementById("bulk-photo-input");

const bulkUploadButton =
  document.getElementById("bulk-upload-button");

const bulkUploadStatus =
  document.getElementById("bulk-upload-status");

const toggleBulkUploadButton =
  document.getElementById("toggle-bulk-upload-button");

toggleBulkUploadButton.addEventListener("click", () => {
  const opening = bulkUploadSection.hidden;
  bulkUploadSection.hidden = !opening;
  toggleBulkUploadButton.setAttribute(
    "aria-expanded",
    String(opening)
  );

  if (opening) {
    bulkPhotoInput.focus();
  }
});



// ============================================================
// UPLOAD MULTIPLE PHOTOS
// ============================================================

bulkUploadButton.addEventListener(
  "click",
  async () => {
    const files = Array.from(bulkPhotoInput.files);

    if (files.length === 0) {
      bulkUploadStatus.textContent =
        "Choose some photos first.";
      return;
    }

    bulkUploadButton.disabled = true;

    let successful = 0;
    let failed = 0;
    let firstFailure = "";

    const { data: userData, error: userError } =
      await db.auth.getUser();

    if (userError || !userData.user) {
      bulkUploadStatus.textContent =
        "Please sign in again.";
      bulkUploadButton.disabled = false;
      return;
    }

    const userId = userData.user.id;

    // Upload sequentially to keep things simple.
    for (const [index, file] of files.entries()) {
      bulkUploadStatus.textContent =
        `Uploading ${index + 1} of ${files.length}...`;

      try {
        if (file.size > MAX_PHOTO_BYTES) {
          bulkUploadStatus.textContent =
            `Resizing photo ${index + 1} of ${files.length}...`;
        }

        const uploadFile = await preparePhoto(file);
        const extension = PHOTO_EXTENSIONS[uploadFile.type];

        bulkUploadStatus.textContent =
          `Uploading ${index + 1} of ${files.length}...`;

        const storagePath =
          `${userId}/${crypto.randomUUID()}.${extension}`;

        const { error: uploadError } =
          await db.storage
            .from("vivvy-photos")
            .upload(storagePath, uploadFile, {
              contentType: uploadFile.type,
              upsert: false
            });

        if (uploadError) {
          throw uploadError;
        }

        const { error: databaseError } =
          await db
            .from("photos")
            .insert({
              storage_path: storagePath
            });

        if (databaseError) {
          await db.storage
            .from("vivvy-photos")
            .remove([storagePath]);

          throw databaseError;
        }

        successful++;

      } catch (error) {
        console.error(
          `Failed to upload ${file.name}:`,
          error
        );

        failed++;
        if (!firstFailure) firstFailure = error.message || "Upload failed.";
      }
    }

    bulkUploadStatus.textContent =
      `${successful} photos added! ` +
      `${failed} failed.` + (firstFailure ? ` ${firstFailure}` : "");

    bulkPhotoInput.value = "";
    bulkUploadButton.disabled = false;

    // Keep today's selected photo unchanged.
    await loadPhoto();
  }
);

initialize();
