import base64, json, pathlib, sys, time, urllib.request
DRIVER = "http://127.0.0.1:4444"; APP = "http://127.0.0.1:8765/"
FIX = pathlib.Path(__file__).parent / "fixtures"
def call(method, path, body=None):
    r = urllib.request.Request(DRIVER + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
    try: return json.load(urllib.request.urlopen(r))["value"]
    except urllib.error.HTTPError as e: raise RuntimeError(e.read().decode())
sid = call("POST", "/session", {"capabilities": {"alwaysMatch": {"browserName": "safari"}}})["sessionId"]; S = f"/session/{sid}"
# answer key from macOS ImageIO
expected = {
  "IMG_20180725_163423.jpg": ("2018-07-25T16:34:23", None, 50.299603, 14.820295),
  "heic-iphone7.heic": ("2019-10-20T18:34:30", 120, 38.046642, 12.994412),
  "canon-dslr.jpg": ("2019-10-26T16:07:24", None, None, None),
  "img_1771.jpg": ("2003-12-14T12:01:44", None, None, None),
  "broken1.jpg": ("2007-08-15T10:13:13", None, None, None),   # GPS 0,0 = no fix
  "heic-single.heic": (None, None, None, None),
  "noexif.jpg": (None, None, None, None),
}
types = {".jpg": "image/jpeg", ".heic": "image/heic"}
ok = fail = 0
try:
    call("POST", S + "/url", {"url": APP + "tests/blank.html"})
    for name, (date, offset, lat, lon) in expected.items():
        data = base64.b64encode((FIX / name).read_bytes()).decode()
        res = call("POST", S + "/execute/async", {"args": [data, name, types[pathlib.Path(name).suffix]], "script": """
          const [b64, name, type, done] = arguments;
          const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const file = new File([bytes], name, { type });
          const t0 = performance.now();
          import('/js/lib/exif.js').then(async m => {
            const info = await m.readPhotoInfo(file);
            const place = await m.placeFor(info.latitude, info.longitude);
            done({ info, place, ms: Math.round(performance.now() - t0) });
          }).catch(e => done({ error: String(e) }));"""})
        if "error" in res: print("FAIL", name, res["error"]); fail += 1; continue
        i = res["info"]
        good = (i["taken_local"] == date and i["taken_offset_minutes"] == offset and
                (lat is None and i["latitude"] is None or lat is not None and abs(i["latitude"] - lat) < 1e-5) and
                (lon is None and i["longitude"] is None or lon is not None and abs(i["longitude"] - lon) < 1e-5))
        ok += good; fail += not good
        print(("  ok   " if good else "  FAIL ") + f"{name:26} {i['status']:6} date={i['taken_local']} offset={i['taken_offset_minutes']} "
              f"gps={i['latitude']},{i['longitude']} place={res['place']} ({res['ms']} ms)")
finally:
    call("DELETE", S)
print(f"\n{ok} matched macOS ImageIO, {fail} did not"); sys.exit(1 if fail else 0)
