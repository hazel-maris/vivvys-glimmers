// ============================================================
// "WHEN WAS IT TAKEN?" / "WHERE WAS IT TAKEN?" FORM FIELDS
// Shared by the photo viewer (one photo) and bulk editing (many).
// ============================================================

import { formatTaken, formatPlace, manualDateFields, dateFormValues, MONTHS } from "./memory-dates.js";

let counter = 0;

// mode: "single" (one photo) or "bulk" (adds "Leave as they are").
export function createWhenWhereFields({ mode = "single" } = {}) {
  const id = `ww${++counter}`;
  const bulk = mode === "bulk";
  const el = document.createElement("div");
  el.className = "when-where";

  const monthOptions = MONTHS
    .map((name, i) => `<option value="${i + 1}">${name}</option>`).join("");

  el.innerHTML = `
    <div class="field">
      <label for="${id}-kind">When was ${bulk ? "they" : "it"} taken?</label>
      <select id="${id}-kind" data-kind>
        ${bulk ? `<option value="leave">Leave the dates as they are</option>` : ""}
        <option value="camera" data-camera hidden>The date from the photo</option>
        <option value="day">On a particular day</option>
        <option value="month">In a particular month</option>
        <option value="year">Sometime in a year</option>
        <option value="unknown">I'm not sure</option>
      </select>
    </div>
    <div class="field" data-show="day" hidden>
      <label for="${id}-day">Which day?</label>
      <input id="${id}-day" type="date" data-day>
    </div>
    <div class="field-row" data-show="month" hidden>
      <div class="field">
        <label for="${id}-month">Month</label>
        <select id="${id}-month" data-month><option value="">Choose…</option>${monthOptions}</select>
      </div>
      <div class="field">
        <label for="${id}-month-year">Year</label>
        <input id="${id}-month-year" type="text" inputmode="numeric" maxlength="4" placeholder="1985" data-month-year>
      </div>
    </div>
    <div class="field" data-show="year" hidden>
      <label for="${id}-year">Year</label>
      <input id="${id}-year" type="text" inputmode="numeric" maxlength="4" placeholder="1985" data-year>
    </div>
    ${bulk ? `<p class="field-note" data-show="day month year unknown" hidden>
      This replaces the date on every photo you chose, including dates read from the photos.</p>` : ""}

    <div class="field">
      <label for="${id}-place-kind" ${bulk ? "" : "hidden"}>Where were they taken?</label>
      ${bulk ? `<select id="${id}-place-kind" data-place-kind>
        <option value="leave">Leave the places as they are</option>
        <option value="set">Set the place…</option>
        <option value="unknown">I'm not sure</option>
      </select>` : ""}
    </div>
    <div class="field" data-place-field ${bulk ? "hidden" : ""}>
      <label for="${id}-place">${bulk ? "Place" : "Where was it taken?"} <span class="optional">(optional)</span></label>
      <input id="${id}-place" type="text" maxlength="200" autocomplete="off"
             placeholder="Like “Grandma's garden” or “Paris”" data-place>
      <p class="field-note" data-place-note hidden></p>
    </div>`;

  const q = sel => el.querySelector(sel);
  const kind = q("[data-kind]");
  const cameraOption = q("[data-camera]");
  const day = q("[data-day]");
  const month = q("[data-month]");
  const monthYear = q("[data-month-year]");
  const year = q("[data-year]");
  const placeKind = q("[data-place-kind]");
  const placeField = q("[data-place-field]");
  const place = q("[data-place]");
  const placeNote = q("[data-place-note]");

  day.max = new Date().toISOString().slice(0, 10);

  let original = null;      // the saved record when the form was filled
  let originalPlace = "";   // the place text shown at that time

  function syncKind() {
    el.querySelectorAll("[data-show]").forEach(block => {
      block.hidden = !block.dataset.show.split(" ").includes(kind.value);
    });
  }
  kind.addEventListener("change", syncKind);
  placeKind?.addEventListener("change", () => {
    placeField.hidden = placeKind.value !== "set";
  });

  function set(meta) {
    original = meta || null;
    const values = dateFormValues(meta);
    const fromCamera = meta?.date_source === "exif" && meta?.taken_local;
    cameraOption.hidden = !fromCamera || bulk;
    cameraOption.disabled = !fromCamera || bulk;
    if (fromCamera && !bulk) {
      cameraOption.textContent = `The date from the photo (${formatTaken(meta)})`;
    }
    kind.value = bulk ? "leave" : (fromCamera ? "camera" : values.kind);
    day.value = values.kind === "day" ? values.day : "";
    month.value = values.kind === "month" ? values.month : "";
    monthYear.value = values.kind === "month" ? values.year : "";
    year.value = values.kind === "year" ? values.year : "";
    syncKind();

    if (bulk) {
      placeKind.value = "leave";
      place.value = "";
      placeField.hidden = true;
      return;
    }
    const placeText = formatPlace(meta);
    // Show the place itself, without the "Near" prefix.
    originalPlace = placeText ? placeText.replace(/^Near /, "") : "";
    place.value = originalPlace;
    placeNote.hidden = meta?.place_source !== "gps";
    placeNote.textContent = meta?.place_source === "gps"
      ? "Found from the photo's own location information."
      : "";
  }

  // Returns { error } or { fields } (fields may be {} for "no change").
  function read() {
    const fields = {};

    // ---- date
    if (kind.value !== "leave" && kind.value !== "camera") {
      const neverHadDate = !original?.taken_local;
      if (!bulk && kind.value === "unknown" && neverHadDate) {
        // Nothing to change. (Saving "unknown" here would also stop the
        // backfill from ever finding the photo's date.)
      } else {
        const result = manualDateFields({
          kind: kind.value,
          day: day.value,
          month: month.value,
          year: kind.value === "month" ? monthYear.value : year.value
        });
        if (result.error) return { error: result.error };
        const sameAsSaved = !bulk && original?.date_source === "manual" &&
          original.date_precision === result.fields.date_precision &&
          String(original.taken_local).slice(0, 10) === String(result.fields.taken_local).slice(0, 10);
        if (!sameAsSaved) Object.assign(fields, result.fields);
      }
    }

    // ---- place
    const placeChoice = bulk ? placeKind.value : "single";
    const text = place.value.trim();
    if (placeChoice === "unknown" || (placeChoice === "single" && !text && originalPlace)) {
      // Clearing the place also forgets the photo's coordinates.
      Object.assign(fields, {
        place_name: null, region: null, country: null,
        latitude: null, longitude: null, place_source: "manual"
      });
    } else if ((placeChoice === "set" && text) || (placeChoice === "single" && text && text !== originalPlace)) {
      Object.assign(fields, { place_name: text, region: null, country: null, place_source: "manual" });
    } else if (placeChoice === "set" && !text) {
      return { error: "Please type the place, or choose “Leave the places as they are”." };
    }

    return { fields };
  }

  function focusFirst() {
    kind.focus();
  }

  return { el, set, read, focusFirst };
}
