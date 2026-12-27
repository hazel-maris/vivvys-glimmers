"""Phase 3 browser tests: dates and places (test account A only)."""
import base64, pathlib, uuid
HERE = pathlib.Path(__file__).parent
exec((HERE / "phase1.py").read_text().split("results = []")[0])
FIX = HERE / "fixtures"

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))

def meta_rows():
    return {r["photo_id"]: r for r in rest("GET", "/rest/v1/photo_metadata?select=*", token=tok)}

def photo_rows():
    return rest("GET", "/rest/v1/photos?select=id,storage_path,title", token=tok)

def go(route):
    click(f"#app-nav a[data-route={route}]"); wait(f"location.hash === '#/{route}'")

def upload_in_page(names):
    files = [[base64.b64encode((FIX / n).read_bytes()).decode(), n,
              "image/heic" if n.endswith(".heic") else "image/jpeg"] for n in names]
    jsa("""const done = arguments[arguments.length-1]; const files = %s;
      const dt = new DataTransfer();
      for (const [b64, name, type] of files) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], name, { type }));
      const input = document.getElementById('add-photo-input'); input.files = dt.files;
      input.dispatchEvent(new Event('change')); done(true);""" % json.dumps(files))

def storage_upload(name):
    """An 'older' photo: file + row, but no dates/places (like v1 uploads). Returns its id."""
    heic = name.endswith(".heic")
    path = f"{uid}/{uuid.uuid4()}.{'heic' if heic else 'jpg'}"
    r = urllib.request.Request(f"{SB}/storage/v1/object/vivvy-photos/{path}", method="POST",
        data=(FIX / name).read_bytes(),
        headers={"apikey": KEY, "Authorization": "Bearer " + tok, "Content-Type": "image/heic" if heic else "image/jpeg"})
    urllib.request.urlopen(r).read()
    rest("POST", "/rest/v1/photos", {"storage_path": path}, token=tok)
    return rest("GET", f"/rest/v1/photos?storage_path=eq.{path}&select=id", token=tok)[0]["id"]

def open_photo_with(text):
    """Open the viewer on the tile whose label contains text."""
    click(f".photo-tile[aria-label*=\"{text}\"]")
    wait("document.getElementById('photo-viewer').open")
    wait("!document.getElementById('enlarged-photo').hidden", 20)

def viewer_lines():
    return js("return ['viewer-when','viewer-where','viewer-added'].map(id => document.getElementById(id).textContent)")

try:
    size(1280, 860)
    call("POST", S + "/url", {"url": APP})
    wait("!document.getElementById('login-section').hidden")
    typ("#email", creds["email"]); typ("#password", creds["password"])
    click("#login-form button[type=submit]")
    wait("document.body.classList.contains('signed-in')")
    check("version shows phase 3", js("return document.querySelector('[data-app-version]').textContent") == "Version 2.0.0-phase-3")
    check("GeoNames credit in footer", "GeoNames" in js("return document.querySelector('.app-footer').textContent"))
    go("photos")
    wait("/No photos yet/.test(document.querySelector('[data-view=photos]').textContent)")

    print("Upload reads dates and places from the original files")
    upload_in_page(["IMG_20180725_163423.jpg", "heic-iphone7.heic", "canon-dslr.jpg", "noexif.jpg"])
    wait("/4 photos were saved/.test(document.getElementById('photo-progress').textContent)", 120)
    click("#photo-done-button")
    wait("document.querySelectorAll('.photo-tile').length === 4", 20)
    metas = meta_rows()
    by_date = {m["taken_local"]: m for m in metas.values()}
    check("4 date/place records saved", len(metas) == 4, len(metas))
    phone = by_date.get("2018-07-25T16:34:23")
    check("phone photo: date + GPS + town", phone and phone["date_source"] == "exif" and phone["place_name"] == "Mladá Boleslav"
          and phone["place_source"] == "gps" and abs(float(phone["latitude"]) - 50.299603) < 1e-5, phone)
    heic = by_date.get("2019-10-20T18:34:30")
    check("iPhone HEIC: date, +02:00 offset, Sicily", heic and heic["taken_offset_minutes"] == 120 and heic["region"] == "Sicily", heic)
    canon = by_date.get("2019-10-26T16:07:24")
    check("camera photo: date but no place (none invented)", canon and canon["latitude"] is None and canon["place_name"] is None, canon)
    none = [m for m in metas.values() if m["taken_local"] is None]
    check("no-EXIF photo: nothing invented, upload date not used", len(none) == 1 and none[0]["exif_status"] == "none"
          and none[0]["date_source"] is None and none[0]["place_source"] is None, none)
    check("no check card for new uploads", js("return document.querySelector('[data-check]').hidden"))

    print("Viewer shows when and where, and where it came from")
    open_photo_with("2018")
    when, where, added = viewer_lines()
    check("when line", when.startswith("Taken ") and "2018" in when and "4:34" in when and "from the photo" in when, when)
    check("where line says Near … from the photo", where == "Near Mladá Boleslav, Central Bohemia, Czechia · from the photo", where)
    check("upload date labelled as 'Added', not 'Taken'", added.startswith("Added to Vivvy's Glimmers on"), added)
    shot("p3-01-viewer-gps")
    keys("\ue00c")
    open_photo_with("Photo, added")
    when, where, _ = viewer_lines()
    check("no-EXIF photo says not known", when == "Date taken: not known" and where == "Place: not known", (when, where))

    print("Edit date and place by hand")
    click("#viewer-edit")
    check("date question defaults to 'not sure' for an undated photo", js("return document.querySelector('#viewer-when-where [data-kind]').value") == "unknown")
    # Saving only a title must NOT lock the date as 'unknown'
    typ("#viewer-title-input", "Mystery picnic")
    click("#viewer-details-form button[type=submit]")
    wait("document.getElementById('viewer-details-form').hidden")
    m = [m for m in meta_rows().values() if m["taken_local"] is None][0]
    check("saving just a title leaves the date open for later", m["date_source"] is None, m)
    click("#viewer-edit")
    js("const k=document.querySelector('#viewer-when-where [data-kind]'); k.value='month'; k.dispatchEvent(new Event('change'))")
    js("const s=document.querySelector('#viewer-when-where [data-month]'); s.value='7'")
    typ("#viewer-when-where [data-month-year]", "2031")
    click("#viewer-details-form button[type=submit]")
    check("future year refused in plain words", "between 1826" in js("return document.getElementById('viewer-details-error').textContent"))
    js("document.querySelector('#viewer-when-where [data-month-year]').value=''")
    typ("#viewer-when-where [data-month-year]", "1985")
    typ("#viewer-when-where [data-place]", "Grandma's garden")
    click("#viewer-details-form button[type=submit]")
    wait("document.getElementById('viewer-details-form').hidden")
    when, where, _ = viewer_lines()
    check("hand-entered month shows", when == "Taken July 1985 · added by you", when)
    check("hand-entered place shows (no 'Near')", where == "Grandma's garden · added by you", where)
    m = [m for m in meta_rows().values() if m["place_name"] == "Grandma's garden"]
    check("saved as manual, month precision", m and m[0]["date_precision"] == "month" and m[0]["date_source"] == "manual" and m[0]["place_source"] == "manual", m)
    shot("p3-02-viewer-manual")
    keys("\ue00c")

    print("Clearing a GPS place forgets the coordinates")
    open_photo_with("2018")
    click("#viewer-edit")
    check("camera date offered as 'The date from the photo'", js("return document.querySelector('#viewer-when-where [data-kind]').value") == "camera")
    check("place box shows the found town", js("return document.querySelector('#viewer-when-where [data-place]').value") == "Mladá Boleslav, Central Bohemia, Czechia")
    shot("p3-03-edit-form")
    js("document.querySelector('#viewer-when-where [data-place]').value=''")
    click("#viewer-details-form button[type=submit]")
    wait("document.getElementById('viewer-details-form').hidden")
    phone = [m for m in meta_rows().values() if m["taken_local"] == "2018-07-25T16:34:23"][0]
    check("place and coordinates cleared, camera date kept", phone["latitude"] is None and phone["place_name"] is None
          and phone["place_source"] == "manual" and phone["date_source"] == "exif", phone)
    check("viewer now says place not known", viewer_lines()[1] == "Place: not known")
    keys("\ue00c")

    print("Sort by date taken")
    click("[data-order=taken-oldest]")
    labels = js("return [...document.querySelectorAll('.photo-tile')].map(b => b.getAttribute('aria-label'))")
    check("oldest taken first, undated never mixed in", "July 1985" in labels[0] and "2018" in labels[1] and "2019" in labels[2] and "2019" in labels[3], labels)
    click("[data-order=newest]")

    print("Set date & place for several photos")
    click("[data-action=choose]")
    check("choose bar appears", not js("return document.querySelector('[data-choose-bar]').hidden"))
    check("Set date & place disabled until a photo is chosen", js("return document.querySelector('[data-action=bulk-edit]').disabled"))
    tiles = js("return [...document.querySelectorAll('.photo-tile')].map(b => b.dataset.id)")
    click(f".photo-tile[data-id='{tiles[0]}']"); click(f".photo-tile[data-id='{tiles[1]}']")
    check("2 chosen", js("return document.querySelector('[data-choose-count]').textContent") == "2 photos chosen")
    check("chosen tiles marked pressed", js("return document.querySelectorAll('.photo-tile[aria-pressed=true]').length") == 2)
    click("[data-action=bulk-edit]")
    wait("document.getElementById('bulk-dialog').open")
    click("#bulk-save")
    check("saving with nothing chosen explains why", "Nothing to change" in js("return document.getElementById('bulk-error').textContent"))
    js("const k=document.querySelector('#bulk-fields [data-kind]'); k.value='year'; k.dispatchEvent(new Event('change'))")
    check("warns it replaces dates from the photos", not js("return document.querySelector('#bulk-fields .field-note').hidden"))
    typ("#bulk-fields [data-year]", "1990")
    js("const p=document.querySelector('#bulk-fields [data-place-kind]'); p.value='set'; p.dispatchEvent(new Event('change'))")
    typ("#bulk-fields [data-place]", "Lake District")
    shot("p3-04-bulk")
    click("#bulk-save")
    wait("!document.getElementById('bulk-dialog').open", 20)
    metas = meta_rows()
    check("both chosen photos updated", all(metas[t]["taken_local"] == "1990-01-01T00:00:00" and metas[t]["date_precision"] == "year"
          and metas[t]["place_name"] == "Lake District" and metas[t]["place_source"] == "manual" for t in tiles[:2]), [metas[t] for t in tiles[:2]])
    check("other photos untouched", all(metas[t]["taken_local"] != "1990-01-01T00:00:00" for t in tiles[2:]))
    check("choose mode ends after saving", js("return document.querySelector('[data-choose-bar]').hidden"))

    print("Checking older photos (backfill)")
    storage_upload("IMG_20180725_163423.jpg")      # older photo with date + GPS
    storage_upload("noexif.jpg")                   # older photo with nothing inside
    # An older photo someone already dated by hand (must not be overwritten):
    p = {"id": storage_upload("heic-iphone7.heic")}
    rest("POST", "/rest/v1/photo_metadata", {"photo_id": p["id"], "taken_local": "1970-06-01T00:00:00", "date_precision": "month",
         "date_source": "manual", "exif_status": "not_checked"}, token=tok)
    call("POST", S + "/url", {"url": APP + "#/photos"})
    wait("document.body.classList.contains('signed-in') && document.querySelectorAll('.photo-tile').length === 7", 20)
    check("check card appears for 3 unchecked photos", not js("return document.querySelector('[data-check]').hidden")
          and "3 photos haven't been checked" in js("return document.querySelector('[data-check-text]').textContent"),
          js("return document.querySelector('[data-check-text]').textContent"))
    check("says nothing will be changed", "nothing in them is changed" in js("return document.querySelector('[data-check-text]').textContent"))
    files_before = sorted(o["name"] + str(o.get("updated_at")) for o in rest("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{uid}/", "limit": 100}, token=tok))
    click("[data-action=check]")
    wait("/Found|No new dates/.test(document.querySelector('[data-check-progress]').textContent)", 60)
    summary = js("return document.querySelector('[data-check-progress]').textContent")
    check("summary in plain words", "Found the date for 1 photo and the place for 2 photos." in summary and "didn't have this information" in summary, summary)
    shot("p3-05-backfill-done")
    metas = meta_rows()
    hand = metas[p["id"]]
    check("hand-entered date kept (not overwritten by the file's date)", hand["taken_local"] == "1970-06-01T00:00:00" and hand["date_source"] == "manual", hand)
    check("…but its missing place was filled from the file's GPS", hand["place_source"] == "gps" and hand["region"] == "Sicily", hand)
    found = [m for m in metas.values() if m["taken_local"] == "2018-07-25T16:34:23" and m["place_source"] == "gps"]
    check("older phone photo got its date and town", len(found) == 1 and found[0]["place_name"] == "Mladá Boleslav", found)
    check("every photo now checked", all(m["exif_status"] != "not_checked" for m in metas.values()) and len(metas) == 7, len(metas))
    files_after = sorted(o["name"] + str(o.get("updated_at")) for o in rest("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{uid}/", "limit": 100}, token=tok))
    check("photo files untouched by the check", files_before == files_after)
    check("check button hidden when nothing is left", js("return document.querySelector('[data-action=check]').hidden"))

    print("Phone size")
    size(390, 844); time.sleep(0.6)
    check("no sideways scrolling", js("return document.documentElement.scrollWidth <= innerWidth"))
    shot("p3-06-photos-phone")
    js("document.querySelector('.photo-tile').scrollIntoView({block: 'center'})")
    click(".photo-tile")
    wait("!document.getElementById('enlarged-photo').hidden", 20)
    click("#viewer-edit")
    time.sleep(0.3)
    check("edit form scrolls inside the viewer", js("const i=document.getElementById('viewer-info'); return getComputedStyle(i).overflowY") == "auto")
    js("const k=document.querySelector('#viewer-when-where [data-kind]'); k.value='month'; k.dispatchEvent(new Event('change'))")
    hs = js("return [...document.querySelectorAll('#viewer-details-form select, #viewer-details-form input, #viewer-details-form button')].filter(e => e.offsetParent).map(e => Math.round(e.getBoundingClientRect().height))")
    check("form controls at least 48px tall", min(hs) >= 48, hs)
    check("arrows hidden while editing", js("return [...document.querySelectorAll('.viewer-nav')].every(b => !b.offsetParent)"))
    shot("p3-07-edit-phone")
    keys("\ue00c"); keys("\ue00c")
    size(1280, 860)

    print("Sign out")
    click("#sign-out-button")
    wait("!document.body.classList.contains('signed-in')")
    text = js("return document.body.innerText")
    check("no dates or places left on the page", all(w not in text for w in ["Mladá", "Grandma", "Lake District", "1985"]))
    check("bulk dialog closed", not js("return document.getElementById('bulk-dialog').open"))
finally:
    call("DELETE", S)

passed = sum(ok for _, ok in results)
print(f"\n{passed} passed, {len(results) - passed} failed")
sys.exit(0 if passed == len(results) else 1)
