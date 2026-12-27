"""Deleting photos from the viewer (test account A only)."""
import base64, pathlib
HERE = pathlib.Path(__file__).parent
exec((HERE / "phase1.py").read_text().split("results = []")[0])
FIX = HERE / "fixtures"

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))

def rows(): return rest("GET", "/rest/v1/photos?select=id,storage_path", token=tok)
def metas(): return rest("GET", "/rest/v1/photo_metadata?select=photo_id", token=tok)
def files(): return [o["name"] for o in rest("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{uid}/", "limit": 100}, token=tok)]
def text(css): return js(f"return document.querySelector(\"{css}\")?.textContent.trim() ?? null")

try:
    size(1280, 860)
    call("POST", S + "/url", {"url": APP})
    wait("!document.getElementById('login-section').hidden")
    typ("#email", creds["email"]); typ("#password", creds["password"])
    js("document.getElementById('login-form').requestSubmit()")
    wait("document.body.classList.contains('signed-in')")

    names = ["IMG_20180725_163423.jpg", "canon-dslr.jpg", "noexif.jpg"]
    data = [[base64.b64encode((FIX / n).read_bytes()).decode(), n] for n in names]
    jsa("""const done = arguments[arguments.length-1]; const dt = new DataTransfer();
      for (const [b64, name] of %s) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], name, { type: 'image/jpeg' }));
      const i = document.getElementById('add-photo-input'); i.files = dt.files; i.dispatchEvent(new Event('change')); done(1);""" % json.dumps(data))
    wait("/3 photos were saved/.test(document.getElementById('photo-progress').textContent)", 120)
    click("#photo-done-button")
    check("3 test photos with their dates/places", len(rows()) == 3 and len(metas()) == 3 and len(files()) == 3)

    print("Home's simple viewer has no delete")
    wait("!document.getElementById('open-photo-button').hidden", 20)
    click("#open-photo-button"); wait("document.getElementById('photo-viewer').open")
    check("no Delete button on Home", js("return document.getElementById('viewer-delete').hidden"))
    keys("\ue00c"); wait("!document.getElementById('photo-viewer').open")

    print("Delete from the Photos viewer")
    click("#app-nav a[data-route=photos]"); wait("document.querySelectorAll('.photo-tile').length === 3", 20)
    first = js("return document.querySelector('.photo-tile').dataset.id")
    click(".photo-tile"); wait("!document.getElementById('enlarged-photo').hidden", 20)
    check("Delete photo button shown", not js("return document.getElementById('viewer-delete').hidden") and text("#viewer-delete") == "Delete photo")
    shot("del-01-viewer")
    click("#viewer-delete"); wait("document.getElementById('confirm-dialog').open")
    check("asks first, says it can't be undone", "can't be undone" in text("#confirm-message"))
    check("'Keep it' focused (Enter won't delete)", js("return document.activeElement.textContent") == "Keep it")
    shot("del-02-confirm")
    keys("\ue00c")  # Escape
    wait("!document.getElementById('confirm-dialog').open")
    check("Escape keeps the photo and the viewer open", len(rows()) == 3 and js("return document.getElementById('photo-viewer').open"))
    check("focus back on Delete", js("return document.activeElement.id") == "viewer-delete")
    click("#viewer-delete"); wait("document.getElementById('confirm-dialog').open")
    click("[data-confirm-no]"); wait("!document.getElementById('confirm-dialog').open")
    check("Keep it: nothing deleted", len(rows()) == 3)

    click("#viewer-delete"); wait("document.getElementById('confirm-dialog').open")
    click("[data-confirm-yes]")
    wait("document.getElementById('viewer-status').textContent === 'The photo was deleted.'", 20)
    left = rows()
    check("photo record deleted", first not in [r["id"] for r in left] and len(left) == 2)
    check("its file deleted", len(files()) == 2)
    check("its date/place deleted with it", len(metas()) == 2)
    check("viewer moves on to the next photo", text("#viewer-counter") == "1 of 2" and js("return document.getElementById('photo-viewer').open"))
    check("focus kept inside the viewer", js("return document.getElementById('photo-viewer').contains(document.activeElement)"))
    keys("\ue00c"); wait("!document.getElementById('photo-viewer').open")
    check("gallery shows 2 photos", js("return document.querySelectorAll('.photo-tile').length") == 2)
    check("deleted photo gone from the grid", js(f"return !document.querySelector('.photo-tile[data-id=\"{first}\"]')"))

    print("Deleting the last photos")
    click(".photo-tile"); wait("!document.getElementById('enlarged-photo').hidden", 20)
    click("#viewer-delete"); wait("document.getElementById('confirm-dialog').open")
    click("[data-confirm-yes]")
    wait("document.getElementById('viewer-counter').textContent === '1 of 1'", 20)
    check("one left: viewer shows it", js("return document.getElementById('photo-viewer').open"))
    wait("!document.getElementById('enlarged-photo').hidden", 20)
    click("#viewer-delete"); wait("document.getElementById('confirm-dialog').open")
    click("[data-confirm-yes]")
    wait("!document.getElementById('photo-viewer').open", 20)
    check("viewer closes after the last photo", True)
    check("all records, files and dates/places gone", rows() == [] and files() == [] and metas() == [])
    wait("/No photos yet/.test(document.querySelector('[data-view=photos]').textContent)", 15)
    check("friendly empty page", True)
    check("focus on Add photos", js("return document.activeElement.dataset.action") == "add")
    click("#app-nav a[data-route=home]")
    wait("/memories will appear here/.test(document.getElementById('photo-message').textContent)", 15)
    check("Home no longer shows a deleted photo", js("return document.getElementById('open-photo-button').hidden"))

    print("Phone size")
    size(390, 844)
    jsa("""const done = arguments[arguments.length-1]; const c=document.createElement('canvas'); c.width=60; c.height=40;
      c.toBlob(b => { const dt=new DataTransfer(); dt.items.add(new File([b],'x.jpg',{type:'image/jpeg'}));
      const i=document.getElementById('add-photo-input'); i.files=dt.files; i.dispatchEvent(new Event('change')); done(1); }, 'image/jpeg')""")
    wait("/saved/.test(document.getElementById('photo-progress').textContent)", 30); click("#photo-done-button")
    click("#app-nav a[data-route=photos]"); wait("document.querySelectorAll('.photo-tile').length === 1", 20)
    js("document.querySelector('.photo-tile').scrollIntoView({block:'center'})"); click(".photo-tile")
    wait("!document.getElementById('enlarged-photo').hidden", 20)
    r = js("const b=document.getElementById('viewer-delete').getBoundingClientRect(); return [Math.round(b.height), Math.round(b.bottom), innerHeight]")
    check("Delete button big enough and on screen", r[0] >= 48 and r[1] <= r[2], r)
    shot("del-03-phone")
finally:
    call("DELETE", S)
    paths = [p["storage_path"] for p in rows()]
    if paths: rest("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": paths}, token=tok)
    rest("DELETE", f"/rest/v1/photos?user_id=eq.{uid}", token=tok)

passed = sum(ok for _, ok in results)
print(f"\n{passed} passed, {len(results) - passed} failed")
sys.exit(0 if passed == len(results) else 1)
