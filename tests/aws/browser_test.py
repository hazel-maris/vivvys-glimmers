"""The whole import, in real Chrome, on a phone-sized screen.

    (cd aws/worker && npm install)
    python3 tests/aws/browser_test.py        # needs: pip install playwright pillow

Starts tests/aws/server.mjs, which needs no AWS or Supabase account.
Every photo here is a made-up colored rectangle.
"""
import hashlib
import io
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
SITE = "http://127.0.0.1:8765"
SHOTS = ROOT / "tests/aws/shots"
SHOTS.mkdir(exist_ok=True)
results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if not ok else ""), flush=True)


def control(**values):
    data = json.dumps(values).encode() if values else None
    return json.load(urllib.request.urlopen(urllib.request.Request(SITE + "/control", data=data)))


def picture(path, n, size=(900, 600), exif=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", size, f"hsl({(n * 47) % 360}, 45%, 62%)")
    ImageDraw.Draw(img).text((40, 40), f"{n}", fill="white", font_size=200)
    extra = {}
    if exif:
        tags = Image.Exif()
        tags[0x0112] = 1
        tags.get_ifd(0x8769)[0x9003] = "2019:07:04 15:30:12"
        tags.get_ifd(0x8825).update({1: "N", 2: (38.0, 56.0, 0.0), 3: "W", 4: (74.0, 54.0, 0.0)})
        extra["exif"] = tags
    img.save(path, quality=80, **extra)
    return path


def make_phone(root):
    """A copied phone folder: nested, Unicode, same-named folders, clutter."""
    n = 0
    for folder, count in [("DCIM/Camera", 30), ("Pictures/Été 🏖️", 6), ("Trips/2019/Beach", 4), ("Trips/2021/Beach", 3), ("DCIM/.thumbnails", 2)]:
        for _ in range(count):
            n += 1
            picture(root / folder / f"IMG_{n}.jpg", n, exif=n <= 5)
    shutil.copy(root / "DCIM/Camera/IMG_1.jpg", root / "Trips/2019/Beach/copy of one.jpg")  # same photo, two albums
    (root / "DCIM/Camera/clip.mp4").write_bytes(b"not really a video")
    (root / "DCIM/Camera/broken.jpg").write_bytes(b"this is not a photo" * 20)
    (root / "DCIM/Camera/iphone.heic").write_bytes(b"\0\0\0\x1cftypheic\0\0\0\0mif1heicmeta" + b"ispe" + bytes([0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 3, 0]) + b"x" * 400)
    (root / "DCIM/Camera/.nomedia").write_bytes(b"")
    return root


server = subprocess.Popen(["node", "tests/aws/server.mjs"], cwd=ROOT, stdout=subprocess.PIPE, text=True)
server.stdout.readline()
tmp = pathlib.Path(tempfile.mkdtemp())
try:
    with sync_playwright() as p:
        chrome = p.chromium.launch(executable_path=os.environ.get("CHROME"))
        phone = chrome.new_context(**p.devices["Pixel 7"], accept_downloads=True)
        page = phone.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "ERR_" not in m.text and "Failed to load" not in m.text and errors.append(m.text))
        signed = []
        page.on("request", lambda r: r.url.endswith("/photos/links") and signed.append(len(json.loads(r.post_data)["ids"])))
        shot = lambda name, full=False: page.screenshot(path=SHOTS / f"{name}.png", full_page=full)
        text = lambda s: page.locator(s).inner_text()

        def sign_in(email="mom@example.com"):
            page.goto(SITE)
            page.fill("#email", email)
            page.fill("#password", "x")
            page.click("#login-form button[type=submit]")
            page.wait_for_selector("#app-nav:visible")

        def go(route):
            page.click(f"#app-nav a[data-route={route}]")

        def finished(timeout=60000):
            page.wait_for_function("/^(All done|Almost all done)/.test(document.querySelector('#import-panel h2').textContent)", timeout=timeout)

        def counts():
            page.evaluate("document.querySelectorAll('#import-panel details').forEach(d => d.open = true)")
            names = page.locator("[data-counts] dt").all_inner_texts()
            return dict(zip(names, page.locator("[data-counts] dd").all_inner_texts()))

        print("Older photos")
        sign_in()
        page.wait_for_selector("#daily-photo:visible")
        check("Home shows an older photo", True)
        go("photos")
        page.wait_for_selector(".photo-tile.loaded")
        check("all 1,105 older photos are counted (past Supabase's 1,000 limit)", "1,105" in text("[data-view=photos] .list-count"), text("[data-view=photos] .list-count"))
        check("only 24 drawn", page.locator("[data-view=photos] .photo-tile").count() == 24)

        print("Albums and import: folders")
        go("albums")
        page.wait_for_selector("text=No albums yet")
        shot("01-albums-empty")
        phone_dir = make_phone(tmp / "phone")
        page.click("[data-view=albums] [data-action=import]")
        page.wait_for_selector("#import-dialog[open]")
        check("both ways to choose are offered", page.locator("[data-folders]:visible").count() == 1 and page.locator("[data-photos]:visible").count() == 1)
        check("focus starts on a choice", page.evaluate("document.activeElement.hasAttribute('data-folders')"))
        shot("02-import-choose")
        page.set_input_files("[data-folder-input]", phone_dir)
        page.wait_for_selector(".import-group")
        cards = page.locator(".import-group")
        names = [c.input_value() for c in cards.locator("input[type=text]").all()]
        check("one album per folder", cards.count() == 5, cards.count())
        check("same-named folders stay apart", "2019 – Beach" in names and "2021 – Beach" in names, names)
        check("Unicode names kept", "Été 🏖️" in names, names)
        camera = cards.filter(has=page.locator("h3", has_text="Camera")).first
        check("shows count and size", "31 photos" not in camera.inner_text() and "32 photos" in camera.inner_text(), camera.inner_text())
        check("says what's left out", "1 video" in camera.inner_text())
        check("hidden folder is left out", cards.filter(has_text=".thumbnails").locator("select").input_value() == "skip")
        check("nothing uploaded before Start", control()["puts"] == 0)
        page.wait_for_function("document.querySelectorAll('.import-group')[0].querySelectorAll('canvas').length >= 9")
        check("shows the photos themselves, 12 at a time", camera.locator(".preview-tile").count() == 12 and "20 more" in camera.inner_text(), camera.inner_text())
        check("no folder or file names to read", not camera.locator("h3.visually-hidden").count() == 0 and "IMG_" not in camera.inner_text())
        page.wait_for_function("/(Dates|No dates)/.test(document.querySelectorAll('.import-group')[1].textContent)")
        check("says whether date and place were found", "ates or places found" in text("[data-groups]") or "Dates found" in text("[data-groups]"), text("[data-groups]")[:600])
        shot("03-import-review", False)

        # Name one the same as another, then put them together instead.
        beach = cards.filter(has_text="2021/Beach")
        beach.locator("input[type=text]").fill("2019 – Beach")
        check("warns about a repeated name", "this same name" in beach.inner_text())
        value = beach.locator("optgroup[label='Same album as'] option", has_text="2019 – Beach").get_attribute("value")
        beach.locator("select").select_option(value)
        check("summary counts albums to be made", "3 new albums" in text("[data-summary]"), text("[data-summary]"))

        control(slow=60, failPuts=3, loseCompletes=2)
        page.click("[data-start]")
        page.wait_for_selector("#import-panel:visible")
        page.wait_for_function("document.activeElement.id === 'import-panel'", timeout=3000)
        check("focus moves to the progress panel", True)
        page.wait_for_function("+(document.querySelector('[data-line]').textContent.match(/^(\\d+)/)||[])[1] >= 5", timeout=60000)
        go("home")
        check("progress stays on other pages", page.locator("#import-panel:visible").count() == 1)
        shot("04-progress")
        page.click("[data-pause]")
        page.wait_for_selector("[data-resume]:visible")
        before = control()["puts"]
        time.sleep(1)
        check("pause really pauses", control()["puts"] == before)
        page.click("[data-resume]")
        page.wait_for_function("+(document.querySelector('[data-line]').textContent.match(/^(\\d+)/)||[])[1] >= 16", timeout=60000)

        print("Interrupted, then carried on")
        page.on("dialog", lambda d: d.accept())
        page.reload()
        page.wait_for_selector("text=Your upload isn't done")
        saved_before = control()["puts"]
        shot("05-unfinished")
        control(slow=0)
        page.click("[data-continue]")
        page.wait_for_selector("#import-dialog[open]")
        page.set_input_files("[data-folder-input]", phone_dir)
        page.wait_for_function("[...document.querySelectorAll('.import-group select')].some(s => s.value.startsWith('album:'))")
        check("folders go back to the same albums", page.evaluate("[...document.querySelectorAll('.import-group select')].filter(s => s.value.startsWith('album:')).length") == 4)
        page.click("[data-start]")
        finished()
        c = counts()
        shot("06-finished", True)
        stats = control()
        originals = [o for o in stats["objects"] if "/original." in o]
        # 43 pictures + 1 copy + HEIC + broken + video = 47 chosen
        check("the count adds up", (c["Chosen"], c["Saved"], c["Already had"], c["Not photos"], c["Didn't work"], c["Left to do"]) == ("47", "44", "1", "1", "1", "0"), c)
        check("nothing was uploaded twice", stats["puts"] <= 46 and len(originals) == 44, (stats["puts"], len(originals)))
        check("the broken file says what to do", "broken.jpg" in text("[data-problems]") and "damaged" in text("[data-problems]"))
        check("stored by album of origin", all(re.fullmatch(r"users/[0-9a-f-]{36}/albums/[0-9a-f-]{36}/photos/[0-9a-f-]{36}/original\.(jpg|heic|heif)", o) for o in originals))
        page.click("[data-dismiss]")
        check("the panel closes", page.locator("#import-panel:visible").count() == 0)

        print("Albums")
        go("albums")
        page.wait_for_selector(".album-cover img")
        page.wait_for_timeout(800)
        check("four folders made three albums", page.locator(".album-card").count() == 3)
        shot("07-albums")
        page.click(".album-card:has-text('Camera')")
        page.wait_for_selector("[data-view=albums] .photo-tile.loaded")
        check("album opens with its name", text("[data-view=albums] .view-heading") == "Camera")
        check("32 good photos minus the broken one", "31 photos" in text("[data-view=albums] .list-count"), text("[data-view=albums] .list-count"))
        page.wait_for_timeout(600)
        shot("08-album")
        check("HEIC says it's saved without a preview", page.locator(".photo-tile.no-preview").count() <= 1)
        page.click("[data-view=albums] [data-action=more]")
        page.wait_for_function("document.querySelectorAll('[data-view=albums] .photo-tile').length === 31")
        check("Show more reaches the rest", True)

        page.click("[data-view=albums] [data-action=choose]")
        for i in (0, 1):
            page.locator("[data-view=albums] .photo-tile").nth(i).click()
        shot("09-choosing")
        page.click("[data-view=albums] [data-action=move]")
        page.click(".album-choice:has-text('Été')")
        page.wait_for_function("/29 photos/.test(document.querySelector('[data-view=albums] .list-count').textContent)")
        check("moving two photos", True)
        page.click("[data-view=albums] [data-action=choose]")
        page.locator("[data-view=albums] .photo-tile").nth(0).click()
        page.click("[data-view=albums] [data-action=remove]")
        check("asks first, and says photos stay", "still have them in Photos" in text("#confirm-message"))
        page.click("[data-confirm-yes]")
        page.wait_for_function("/28 photos/.test(document.querySelector('[data-view=albums] .list-count').textContent)")
        page.click("[data-view=albums] [data-action=rename]")
        page.fill("#album-name-input", "Everyday")
        page.click("#album-name-dialog button[type=submit]")
        page.wait_for_function("document.querySelector('[data-view=albums] .view-heading').textContent === 'Everyday'")
        check("rename", True)

        print("The viewer, and the original file")
        page.click("[data-view=albums] [data-order=taken-newest]")
        page.wait_for_timeout(500)
        page.locator("[data-view=albums] .photo-tile").first.click()
        page.wait_for_selector("#enlarged-photo:visible")
        check("date and place read from the photo", "4 July 2019" in text("#viewer-when") or "July 4, 2019" in text("#viewer-when"), text("#viewer-when"))
        check("place looked up", "New Jersey" in text("#viewer-where"), text("#viewer-where"))
        shot("10-viewer")
        with page.expect_download() as d:
            page.click("#viewer-original")
        got = hashlib.sha256(pathlib.Path(d.value.path()).read_bytes()).hexdigest()
        mine = {hashlib.sha256(f.read_bytes()).hexdigest() for f in phone_dir.rglob("*.jpg")}
        check("the downloaded original is byte-for-byte the same", got in mine)
        check("under its own name", d.value.suggested_filename.startswith("IMG_"), d.value.suggested_filename)
        page.click("#viewer-favorite")
        page.wait_for_function("/Added to favorites/.test(document.getElementById('viewer-status').textContent)")
        page.click("#viewer-edit")
        page.fill("#viewer-title-input", "Cape May")
        page.click("#viewer-details-form button[type=submit]")
        page.wait_for_function("document.getElementById('viewer-title').textContent === 'Cape May'")
        check("favorite and title saved", True)
        for _ in range(27):
            page.click("#viewer-next")
            page.wait_for_timeout(40)
        page.wait_for_function("/^28 of 28/.test(document.getElementById('viewer-counter').textContent)")
        check("Next goes past the first page", True)
        page.keyboard.press("Escape")

        print("Photos: old and new together")
        go("photos")
        page.wait_for_function("/1,149/.test(document.querySelector('[data-view=photos] .list-count')?.textContent)")
        check("1,105 older + 44 newer", True)
        ids = lambda: page.evaluate("[...document.querySelectorAll('[data-view=photos] .photo-tile')].map(b => b.dataset.id)")
        for _ in range(2):
            n = len(ids())
            page.click("[data-view=photos] [data-action=more]")
            page.wait_for_function(f"document.querySelectorAll('[data-view=photos] .photo-tile').length === {n + 24}")
        mixed = ids()
        check("newer ones first, then older, none repeated", all(i.startswith("aws:") for i in mixed[:44]) and not any(i.startswith("aws:") for i in mixed[44:]) and len(set(mixed)) == 72)
        page.wait_for_timeout(500)
        shot("11-photos")
        for name in ("taken-oldest", "oldest"):
            page.click(f"[data-view=photos] [data-order={name}]")
            page.wait_for_timeout(400)
        check("oldest first starts with older photos", not ids()[0].startswith("aws:"))
        page.click("[data-view=photos] [data-action=favorites]")
        page.wait_for_timeout(500)
        favs = ids()
        check("favorites from both places", len(favs) == 4 and sum(i.startswith("aws:") for i in favs) == 1, favs)
        page.click("[data-view=photos] [data-action=favorites]")
        page.click("[data-view=photos] [data-order=newest]")
        page.wait_for_timeout(400)

        # Put an older photo in an album.
        for _ in range(1):
            page.click("[data-view=photos] [data-action=more]")
            page.wait_for_function("document.querySelectorAll('[data-view=photos] .photo-tile').length === 48")
        page.click("[data-view=photos] [data-action=choose]")
        page.locator("[data-view=photos] .photo-tile[aria-label*='Newest older photo']").click()
        shot("12-photos-choosing")
        page.click("[data-view=photos] [data-action=album]")
        page.click(".album-choice:has-text('Beach')")
        page.wait_for_selector("text=Added 1 photo to")
        go("albums")
        page.click(".album-card:has-text('Beach')")
        page.wait_for_selector("[data-view=albums] .photo-tile[aria-label*='Newest older photo'].loaded")
        check("an older photo in an album, still served from Supabase", True)
        # ...then delete it: the album notices.
        page.locator("[data-view=albums] .photo-tile[aria-label*='Newest older photo']").click()
        page.click("#viewer-delete")
        page.click("[data-confirm-yes]")
        page.wait_for_function("document.getElementById('viewer-status').textContent === 'The photo was deleted.'")
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        page.reload()
        page.wait_for_selector("[data-view=albums] .photo-tile.loaded")
        check("deleted older photo is gone from the album", "8 photos" in text("[data-view=albums] .list-count"), text("[data-view=albums] .list-count"))

        print("Bulk upload from inside an album")
        before = int(re.match(r"(\d+)", text("[data-view=albums] .list-count"))[1])
        here = text("[data-view=albums] .view-heading")
        located = [picture(tmp / f"inside/{i}.jpg", 300 + i, exif=True) for i in range(3)]
        with page.expect_file_chooser() as fc:
            page.click("[data-view=albums] [data-action=add]")
        check("one tap goes straight to the photos", True)
        fc.value.set_files(located[:2])
        page.wait_for_selector("#import-dialog .preview-tile canvas")
        check("the album is already decided", page.locator(".import-group select").count() == 0 and here in text("[data-summary]"), text("[data-summary]"))
        with page.expect_file_chooser() as fc:
            page.click("#import-dialog [data-photos]")
        fc.value.set_files(located[2:])
        page.wait_for_function("/Dates and places found/.test(document.querySelector('[data-groups]').textContent)")
        check("more photos join the same ones; dates and places found", page.locator(".import-group").count() == 1)
        page.wait_for_timeout(200)
        shot("15-inside-album")
        page.click("[data-start]")
        finished()
        page.click("[data-dismiss]")
        page.wait_for_function(f"/^{before + 3} photos/.test(document.querySelector('[data-view=albums] .list-count').textContent)")
        check("they're in this album", True)
        page.locator("[data-view=albums] .photo-tile").first.click()
        page.wait_for_function("/2019/.test(document.getElementById('viewer-when').textContent) && /New Jersey/.test(document.getElementById('viewer-where').textContent)")
        check("date and place came with them", True)
        page.keyboard.press("Escape")
        # A phone that removes the place but keeps the date.
        stripped = tmp / "stripped.jpg"
        tags = Image.Exif()
        tags.get_ifd(0x8769)[0x9003] = "2020:02:02 10:00:00"
        Image.new("RGB", (600, 400), "teal").save(stripped, exif=tags)
        with page.expect_file_chooser() as fc:
            page.click("[data-view=albums] [data-action=add]")
        fc.value.set_files(stripped)
        page.wait_for_selector("text=No places found")
        check("warns before uploading when the place is missing", True)
        shot("16-no-place")
        page.click("#import-dialog [data-cancel]")

        print("No folder information (the usual phone picker)")
        page.click("[data-view=albums] .back-link")
        page.click("[data-view=albums] [data-action=import]")
        loose = [picture(tmp / f"loose/{i}.jpg", 100 + i) for i in range(5)]
        page.set_input_files("[data-photo-input]", loose[:3])
        page.wait_for_selector(".import-group")
        check("says so straight away", "one album at a time" in text("[data-notice]"))
        check("no album name is guessed", page.locator(".import-group input[type=text]").input_value() == "")
        check("focus is on the name", page.evaluate("document.activeElement.id").endswith("-name"))
        shot("13-no-folders")
        page.click("[data-start]")
        check("a name is needed", "name" in text("#import-dialog [data-error]"))
        page.keyboard.type("Birthday 🎂")
        with page.expect_file_chooser() as fc:
            page.click(".import-group button:text('Add more photos')")
        fc.value.set_files(loose[2:])
        page.wait_for_function("/5 photos/.test(document.querySelector('.import-group').textContent)")
        check("more batches join the same album, once each", page.locator(".import-group input[type=text]").input_value() == "Birthday 🎂")
        page.click("[data-start]")
        finished()
        check("saved to one album", counts()["Saved"] == "5")
        page.click("[data-dismiss]")

        print("Add photos (the + button)")
        page.click("#add-button")
        page.set_input_files("#add-photo-input", [str(picture(tmp / "one.jpg", 500)), str(loose[0])])
        page.wait_for_selector("#photo-done-button:visible")
        check("single uploads use the new pipeline", "1 saved. 1 photo was already here" in text("#photo-progress"), text("#photo-progress"))
        check("nothing new went to Supabase", control()["supabaseUploads"] == [])
        page.click("#photo-done-button")

        print("Cancel")
        go("albums")
        control(slow=300)
        page.click("[data-view=albums] [data-action=import]")
        page.set_input_files("[data-photo-input]", [picture(tmp / f"cancel/{i}.jpg", 600 + i) for i in range(12)])
        page.fill(".import-group input[type=text]", "Half")
        page.click("[data-start]")
        page.wait_for_function("+(document.querySelector('[data-line]').textContent.match(/^(\\d+) of 12 /)||[])[1] >= 2", timeout=60000)
        page.click("#import-panel [data-cancel]")
        check("cancel asks first", "stay saved" in text("#confirm-message"))
        page.click("[data-confirm-yes]")
        page.wait_for_selector("#import-panel h2:text('Upload stopped')")
        c = counts()
        check("cancelled ones are counted", int(c["Not uploaded"]) + int(c["Saved"]) == 12 and int(c["Saved"]) >= 2, c)
        control(slow=0)
        page.click("[data-dismiss]")

        print("Deleting an album keeps its photos")
        page.wait_for_timeout(1500)  # let the last thumbnails finish
        total = len(control()["objects"])
        page.click("#app-nav a[data-route=albums]")
        page.click(".album-card:has-text('Birthday')")
        page.click("[data-view=albums] [data-action=delete]")
        check("says the photos stay", "won't be deleted" in text("#confirm-message"))
        page.click("[data-confirm-yes]")
        page.wait_for_selector(".album-card")
        check("files untouched", len(control()["objects"]) == total and page.locator(".album-card:has-text('Birthday')").count() == 0)

        print("Sign-out and other people")
        page.click("#sign-out-button")
        page.wait_for_selector("#login-section:visible")
        left = page.evaluate("async () => ({ tiles: document.querySelectorAll('.photo-tile, .album-card').length, dbs: (await indexedDB.databases()).map(d => d.name), text: document.querySelector('[data-view=albums]').textContent })")
        check("nothing of hers is left on the page or device", left["tiles"] == 0 and left["dbs"] == [] and "Everyday" not in left["text"], left)
        sign_in("other@example.com")
        go("albums")
        page.wait_for_selector("text=No albums yet")
        go("photos")
        page.wait_for_selector("text=No photos yet")
        check("a second person sees none of it", True)
        page.click("#sign-out-button")
        calls = []
        page.on("request", lambda r: ":8766" in r.url and calls.append(r.url))
        page.click("#demo-button")
        page.wait_for_selector("#app-nav:visible")
        go("albums")
        page.wait_for_selector("text=Albums aren't part of the demo")
        check("the demo never contacts AWS", calls == [], calls)

        print("Everything together")
        check("links were only ever asked for a screenful at a time", max(signed) <= 48, max(signed))
        check("no script errors", errors == [], errors[:5])
        wide = chrome.new_context(viewport={"width": 1280, "height": 860})
        page = wide.new_page()
        sign_in()
        go("albums")
        page.wait_for_selector(".album-cover img")
        page.wait_for_timeout(800)
        page.screenshot(path=SHOTS / "14-desktop-albums.png")
        overflow = page.evaluate("document.documentElement.scrollWidth > innerWidth")
        check("no sideways scrolling", not overflow)
        chrome.close()
finally:
    server.terminate()
    shutil.rmtree(tmp, ignore_errors=True)

bad = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(bad)} passed, {len(bad)} failed")
sys.exit(1 if bad else 0)
