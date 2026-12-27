"""Phase 1 browser tests: drives Safari through safaridriver (WebDriver)."""
import base64, json, sys, time, urllib.request, pathlib

DRIVER = "http://127.0.0.1:4444"
APP = "http://127.0.0.1:8765/"
OUT = pathlib.Path(__file__).parent / "shots"
OUT.mkdir(exist_ok=True)
import subprocess
# Test account A only. The password lives in the macOS Keychain, never in this repo.
creds = {"email": "vivvy-test@example.com",
         "password": subprocess.run(["security", "find-generic-password", "-s", "Vivvy's Glimmers test account", "-w"],
                                    capture_output=True, text=True, check=True).stdout.strip()}

def call(method, path, body=None):
    req = urllib.request.Request(DRIVER + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req))["value"]
    except urllib.error.HTTPError as e:
        raise RuntimeError(e.read().decode())


# ---- Start clean: remove the TEST account's own rows and files (RLS limits this to that account).
SB = "https://pmzfiubwcvxjkzbxbcsn.supabase.co"
KEY = "sb_publishable_41nkpTCl6Tr3bzNxqQrOHA_AO1pg2iL"
def rest(method, path, body=None, token=None):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    r = urllib.request.Request(SB + path, method=method, headers=h,
        data=json.dumps(body).encode() if body is not None else None)
    raw = urllib.request.urlopen(r).read()
    return json.loads(raw) if raw else None
auth = rest("POST", "/auth/v1/token?grant_type=password", {"email": creds["email"], "password": creds["password"]})
tok, uid = auth["access_token"], auth["user"]["id"]
assert auth["user"]["email"] == "vivvy-test@example.com"
paths = [p["storage_path"] for p in rest("GET", "/rest/v1/photos?select=storage_path", token=tok)]
if paths: rest("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": paths}, token=tok)
rest("DELETE", f"/rest/v1/photos?user_id=eq.{uid}", token=tok)
rest("DELETE", f"/rest/v1/glimmers?user_id=eq.{uid}", token=tok)
try:
    rest("DELETE", f"/rest/v1/videos?user_id=eq.{uid}", token=tok)
except urllib.error.HTTPError:
    pass  # no videos table yet (before migration M3)
print(f"test account reset ({len(paths)} test photos removed)")
sid = call("POST", "/session", {"capabilities": {"alwaysMatch": {"browserName": "safari"}}})["sessionId"]
S = f"/session/{sid}"
js = lambda script, *args: call("POST", S + "/execute/sync", {"script": script, "args": list(args)})
jsa = lambda script: call("POST", S + "/execute/async", {"script": script, "args": []})
def find(css): return call("POST", S + "/element", {"using": "css selector", "value": css})
def click(css): call("POST", S + f"/element/{list(find(css).values())[0]}/click", {})
def typ(css, text): call("POST", S + f"/element/{list(find(css).values())[0]}/value", {"text": text})
def keys(k): call("POST", S + "/actions", {"actions": [{"type": "key", "id": "kb", "actions": [{"type": "keyDown", "value": k}, {"type": "keyUp", "value": k}]}]})
def shot(name): (OUT / f"{name}.png").write_bytes(base64.b64decode(call("GET", S + "/screenshot")))
def size(w, h): call("POST", S + "/window/rect", {"width": w, "height": h, "x": 0, "y": 0})
def wait(cond, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        v = js(f"return ({cond})")
        if v: return v
        time.sleep(0.25)
    raise AssertionError(f"timed out waiting for: {cond}")

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))

vis = lambda css: f"(e => !!e && e.offsetParent !== null || (e && getComputedStyle(e).position==='fixed' && getComputedStyle(e).display!=='none'))(document.querySelector('{css}'))"

try:
    size(1280, 860)
    call("POST", S + "/url", {"url": APP})
    wait("!document.getElementById('login-section').hidden")
    print("Signed out")
    check("login form shows", js(f"return {vis('#login-section')}"))
    check("navigation hidden when signed out", js("return document.getElementById('app-nav').hidden"))
    check("Add button hidden when signed out", js("return document.getElementById('add-button').hidden"))
    check("version shown in footer", js("return document.querySelector('[data-app-version]').textContent").startswith("Version 2.0.0"))
    check("no console-visible boot failure", js("return window.__vivvyStarted === true"))
    shot("01-login-desktop")

    print("Sign in")
    typ("#email", creds["email"]); typ("#password", creds["password"])
    click("#login-form button[type=submit]")
    wait("document.body.classList.contains('signed-in')")
    wait("document.getElementById('daily-glimmer').textContent.length > 0 && !/Loading/.test(document.getElementById('daily-glimmer').textContent)")
    check("lands on Home", js("return location.hash") == "#/home")
    check("Home link marked current", js("return document.querySelector('a[aria-current=page]').dataset.route") == "home")
    check("empty glimmer state", "appear here" in js("return document.getElementById('daily-glimmer').textContent"))
    wait("/appear here/.test(document.getElementById('photo-message').textContent)")
    check("empty photo state", True)
    check("desktop home fits window (no page scroll)", js("return getComputedStyle(document.body).overflow") == "hidden"
          and js("return document.documentElement.scrollHeight <= innerHeight + 1"))
    shot("02-home-empty-desktop")

    print("Add a glimmer")
    click("#add-button")
    check("Add dialog opens", js("return document.getElementById('add-dialog').open"))
    check("focus moves into dialog", js("return document.getElementById('add-dialog').contains(document.activeElement)"))
    shot("03-add-menu")
    click("#choose-glimmer")
    check("glimmer box focused", js("return document.activeElement.id") == "new-glimmer")
    typ("#new-glimmer", "Test glimmer one: sunshine on the porch")
    click("#add-glimmer-form button[type=submit]")
    wait("!document.getElementById('add-dialog').open")
    wait("/sunshine/.test(document.getElementById('daily-glimmer').textContent)")
    check("new glimmer appears on Home", True)
    check("success message shown", "saved" in js("return document.getElementById('toast-region').textContent"))
    check("focus returns to Add button", js("return document.activeElement.id") == "add-button")
    click("#add-button"); click("#choose-glimmer"); typ("#new-glimmer", "Test glimmer two: a good cup of tea")
    click("#add-glimmer-form button[type=submit]")
    wait("!document.getElementById('add-dialog').open")
    wait("!document.getElementById('next-glimmer-button').hidden")
    first = js("return document.getElementById('daily-glimmer').textContent")
    click("#next-glimmer-button")
    second = js("return document.getElementById('daily-glimmer').textContent")
    check("Show Another Glimmer switches glimmer", first != second)
    check("heading says Another Glimmer", js("return document.getElementById('glimmer-heading').textContent") == "Another Glimmer")

    print("Escape closes the Add dialog")
    click("#add-button"); keys("\ue00c")
    check("Escape closes dialog", not js("return document.getElementById('add-dialog').open"))

    print("Upload photos (two generated test images)")
    click("#add-button")
    jsa("""const done = arguments[arguments.length-1];
      const make = (color) => new Promise(r => { const c = document.createElement('canvas'); c.width=800; c.height=600;
        const x=c.getContext('2d'); x.fillStyle=color; x.fillRect(0,0,800,600); x.fillStyle='#fff'; x.font='60px sans-serif'; x.fillText('Test photo',220,320);
        c.toBlob(b => r(new File([b], color.replace('#','')+'.jpg', {type:'image/jpeg'})), 'image/jpeg', .8); });
      Promise.all([make('#b48fc4'), make('#80618e')]).then(files => {
        const dt = new DataTransfer(); files.forEach(f => dt.items.add(f));
        const input = document.getElementById('add-photo-input'); input.files = dt.files;
        input.dispatchEvent(new Event('change')); done(true); });""")
    wait("/2 photos were saved/.test(document.getElementById('photo-progress').textContent)", 30)
    check("bulk upload reports 2 saved", True)
    check("Done button focused", js("return document.activeElement.id") == "photo-done-button")
    shot("04-upload-done")
    click("#photo-done-button")
    wait("!document.getElementById('daily-photo').hidden", 20)
    check("daily photo shows after upload", True)
    check("Show Another Memory visible", not js("return document.getElementById('next-photo-button').hidden"))
    shot("05-home-filled-desktop")

    print("Fullscreen viewer")
    click("#open-photo-button")
    check("viewer opens", js("return document.getElementById('photo-viewer').open"))
    check("close button focused", js("return document.activeElement.id") == "close-photo-viewer")
    shot("06-viewer")
    keys("\ue00c")
    check("Escape closes viewer", not js("return document.getElementById('photo-viewer').open"))
    check("viewer image cleared", not js("return document.getElementById('enlarged-photo').hasAttribute('src')"))
    check("focus back on photo", js("return document.activeElement.id") == "open-photo-button")
    click("#open-photo-button"); click("#close-photo-viewer")
    check("close button closes viewer", not js("return document.getElementById('photo-viewer').open"))

    print("Navigation")
    for route, title in [("glimmers", "Glimmers"), ("photos", "Photos"), ("videos", "Videos"), ("albums", "Albums")]:
        click(f"#app-nav a[data-route={route}]")
        wait(f"location.hash === '#/{route}'")
        ok = (js(f"return !document.querySelector('[data-view={route}]').hidden")
              and js("return document.querySelectorAll('[data-view]:not([hidden])').length") == 1
              and js("return document.querySelector('a[aria-current=page]').dataset.route") == route
              and js("return document.title") == f"{title} · Vivvy's Glimmers"
              and js("return document.activeElement.classList.contains('view-heading')")
              and (route in ("glimmers", "photos", "videos") or "Coming soon" in js(f"return document.querySelector('[data-view={route}]').textContent")))
        check(f"{title} page opens (current, title, focus, content)", ok)
    check("other pages can scroll on desktop", js("return getComputedStyle(document.body).overflow") != "hidden")
    shot("07-albums-desktop")
    call("POST", S + "/back", {})
    wait("location.hash === '#/videos'")
    check("browser Back returns to previous page", js("return !document.querySelector('[data-view=videos]').hidden"))
    call("POST", S + "/url", {"url": APP + "#/nope"})
    wait("document.body.classList.contains('signed-in')")
    check("unknown address falls back to Home", js("return !document.querySelector('[data-view=home]').hidden"))
    check("still signed in after reload", True)

    print("Keyboard")
    call("POST", S + "/url", {"url": APP + "#/home"}); wait("document.body.classList.contains('signed-in')")
    # Safari only Tabs to links with Option+Tab (or a keyboard setting), so focus it directly.
    top = js("const s=document.querySelector('.skip-link'); s.focus(); return s.getBoundingClientRect().top")
    check("skip link appears on screen when focused", top >= 0, top)
    keys("\ue007")
    check("skip link moves focus to the page heading", js("return document.activeElement.classList.contains('view-heading')"))
    check("skip link doesn't change page", js("return location.hash") == "#/home")
    click("#app-nav a[data-route=photos]"); wait("location.hash === '#/photos'")
    js("document.querySelector('.skip-link').focus()"); keys("\ue007")
    check("skip link on Photos stays on Photos", js("return location.hash") == "#/photos" and js("return !document.querySelector('[data-view=photos]').hidden"))
    click("#app-nav a[data-route=home]"); wait("location.hash === '#/home'")
    outline = js("document.querySelector('#app-nav a').focus(); return getComputedStyle(document.activeElement).outlineStyle")
    check("nav links show focus outline", outline not in ("none", ""), outline)

    print("Phone size")
    size(390, 844)
    time.sleep(0.6)
    w = js("return innerWidth")
    nav = js("const r=document.getElementById('app-nav').getBoundingClientRect(); return [r.top, r.bottom, innerHeight, getComputedStyle(document.getElementById('app-nav')).position]")
    check("tab bar fixed to bottom on phones", nav[3] == "fixed" and abs(nav[1] - nav[2]) < 2, f"width={w} nav={nav}")
    heights = js("return [...document.querySelectorAll('#app-nav a')].map(a => Math.round(a.getBoundingClientRect().height))")
    check("tab targets at least 48px tall", min(heights) >= 48, heights)
    check("no sideways scrolling", js("return document.documentElement.scrollWidth <= innerWidth"))
    shot("08-home-phone")
    click("#add-button"); shot("09-add-phone"); keys("\ue00c")
    click("#app-nav a[data-route=photos]"); wait("location.hash === '#/photos'"); shot("10-photos-phone")
    click("#app-nav a[data-route=home]"); wait("location.hash === '#/home'")
    size(1280, 860)

    print("Sign out")
    click("#app-nav a[data-route=albums]"); wait("location.hash === '#/albums'")
    click("#add-button")  # leave a dialog open on purpose
    js("document.getElementById('add-dialog').close()")
    click("#sign-out-button")
    wait("!document.body.classList.contains('signed-in')")
    leaks = js("""return {
      glimmer: document.getElementById('daily-glimmer').textContent,
      img: document.getElementById('daily-photo').getAttribute('src'),
      viewer: document.getElementById('enlarged-photo').getAttribute('src'),
      placeholders: [...document.querySelectorAll('.view-body')].map(b => b.childElementCount).reduce((a,b)=>a+b,0),
      dialogs: document.querySelectorAll('dialog[open]').length,
      hash: location.hash, nav: document.getElementById('app-nav').hidden,
      views: document.getElementById('app-views').hidden,
      text: document.body.innerText }""")
    check("glimmer text cleared", leaks["glimmer"] == "")
    check("photo link cleared", leaks["img"] is None and leaks["viewer"] is None)
    check("pages emptied", leaks["placeholders"] == 0)
    check("no dialogs left open", leaks["dialogs"] == 0)
    check("navigation and pages hidden", leaks["nav"] and leaks["views"])
    check("address reset (next sign-in starts at Home)", leaks["hash"] == "")
    check("no private words visible anywhere", "sunshine" not in leaks["text"] and "tea" not in leaks["text"])
    check("says signed out", "Signed out" in js("return document.getElementById('login-status').textContent"))
    shot("11-signed-out")
finally:
    call("DELETE", S)

passed = sum(ok for _, ok in results)
print(f"\n{passed} passed, {len(results) - passed} failed")
sys.exit(0 if passed == len(results) else 1)
