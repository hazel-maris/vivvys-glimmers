"""Cross-account RLS and storage security tests.

Run: python3 -I tests/rls_test.py   (needs both test-account passwords in the macOS
Keychain: "Vivvy's Glimmers test account" and "Vivvy's Glimmers test account B").

Uses two test accounts (A and B) and disposable records created here.
Every write is aimed at a record or path created by this script; the
guard() check refuses anything else. Real user data is never targeted.
"""
import json, subprocess, sys, urllib.request, urllib.error, uuid

SB = "https://pmzfiubwcvxjkzbxbcsn.supabase.co"
KEY = "sb_publishable_41nkpTCl6Tr3bzNxqQrOHA_AO1pg2iL"
RUN = uuid.uuid4().hex[:8]          # tags every disposable record
TAG = f"[rls-test {RUN}]"

def keychain(service):
    return subprocess.run(["security", "find-generic-password", "-s", service, "-w"],
                          capture_output=True, text=True, check=True).stdout.strip()

def req(method, path, body=None, token=None, raw=None, ctype="application/json", prefer="return=representation"):
    headers = {"apikey": KEY, "Content-Type": ctype}
    if prefer: headers["Prefer"] = prefer
    if token: headers["Authorization"] = "Bearer " + token
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(SB + path, method=method, headers=headers, data=data)
    try:
        resp = urllib.request.urlopen(r)
        text = resp.read().decode(errors="replace")
        return resp.status, (json.loads(text) if text.strip()[:1] in "[{" else text)
    except urllib.error.HTTPError as e:
        text = e.read().decode(errors="replace")
        try: return e.code, json.loads(text)
        except ValueError: return e.code, text

def sign_in(email, service):
    code, data = req("POST", "/auth/v1/token?grant_type=password",
                     {"email": email, "password": keychain(service)}, prefer=None)
    assert code == 200 and data["user"]["email"] == email, (code, data)
    return data["access_token"], data["user"]["id"]

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + ("" if ok else f"\n       -> {detail}"))

# ---------------------------------------------------------------- setup
A_tok, A = sign_in("vivvy-test@example.com", "Vivvy's Glimmers test account")
B_tok, B = sign_in("vivvy-test-b@example.com", "Vivvy's Glimmers test account B")
assert A != B
TEST_USERS = {A, B}
created = {"glimmers": set(), "photos": set(), "files": set()}

def guard(table=None, row_id=None, path=None):
    """Refuse to aim a request at anything this run didn't create."""
    if row_id is not None: assert row_id in created[table], f"refusing to touch {table} {row_id}"
    if path is not None: assert path.split("/")[0] in TEST_USERS, f"refusing to touch {path}"

print(f"Run {RUN}: A={A[:8]}…  B={B[:8]}…")

# Disposable records owned by A (glimmer, photo row, photo file).
code, rows = req("POST", "/rest/v1/glimmers", {"content": f"{TAG} A's private glimmer"}, A_tok)
assert code == 201, (code, rows); a_glimmer = rows[0]["id"]; created["glimmers"].add(a_glimmer)

png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360f8cf00000301010018dd8db00000000049454e44ae426082")
a_path = f"{A}/rls-test-{RUN}.png"; created["files"].add(a_path)
code, up = req("POST", f"/storage/v1/object/vivvy-photos/{a_path}", token=A_tok, raw=png, ctype="image/png", prefer=None)
assert code == 200, (code, up)
code, rows = req("POST", "/rest/v1/photos", {"storage_path": a_path}, A_tok)
assert code == 201, (code, rows); a_photo = rows[0]["id"]; created["photos"].add(a_photo)

# B's own disposable glimmer (used for "change owner" attempts).
code, rows = req("POST", "/rest/v1/glimmers", {"content": f"{TAG} B's glimmer"}, B_tok)
assert code == 201, (code, rows); b_glimmer = rows[0]["id"]; created["glimmers"].add(b_glimmer)

# ---------------------------------------------------------------- owners can use their own data
print("\nOwners can use their own records")
code, rows = req("GET", f"/rest/v1/glimmers?id=eq.{a_glimmer}&select=id", token=A_tok)
check("A reads own glimmer", code == 200 and len(rows) == 1, (code, rows))
code, rows = req("PATCH", f"/rest/v1/glimmers?id=eq.{a_glimmer}", {"is_favorite": True}, A_tok)
check("A favorites own glimmer", code == 200 and len(rows) == 1 and rows[0]["is_favorite"], (code, rows))
code, rows = req("PATCH", f"/rest/v1/photos?id=eq.{a_photo}", {"title": f"{TAG} A's title"}, A_tok)
check("A titles own photo", code == 200 and len(rows) == 1, (code, rows))
code, signed = req("POST", f"/storage/v1/object/sign/vivvy-photos/{a_path}", {"expiresIn": 60}, A_tok, prefer=None)
check("A gets a signed link to own file", code == 200 and "signedURL" in signed, (code, signed))

# ---------------------------------------------------------------- B attacks A's records
print("\nAccount B cannot read A's records")
guard("glimmers", a_glimmer); guard("photos", a_photo); guard(path=a_path)
code, rows = req("GET", f"/rest/v1/glimmers?id=eq.{a_glimmer}&select=id,content", token=B_tok)
check("B can't read A's glimmer", code == 200 and rows == [], (code, rows))
code, rows = req("GET", f"/rest/v1/photos?id=eq.{a_photo}&select=id,storage_path,title", token=B_tok)
check("B can't read A's photo row", code == 200 and rows == [], (code, rows))
code, rows = req("GET", "/rest/v1/glimmers?select=user_id", token=B_tok)
check("B's full glimmer list holds only B's rows", code == 200 and {r["user_id"] for r in rows} <= {B}, (code, rows))
code, rows = req("GET", "/rest/v1/photos?select=user_id", token=B_tok)
check("B's full photo list holds only B's rows", code == 200 and {r["user_id"] for r in rows} <= {B}, (code, rows))

print("\nAccount B cannot change or delete A's records")
code, rows = req("PATCH", f"/rest/v1/glimmers?id=eq.{a_glimmer}", {"content": f"{TAG} changed by B"}, B_tok)
check("B can't edit A's glimmer", code == 200 and rows == [], (code, rows))
code, rows = req("PATCH", f"/rest/v1/glimmers?id=eq.{a_glimmer}", {"is_favorite": False}, B_tok)
check("B can't un-favorite A's glimmer", code == 200 and rows == [], (code, rows))
code, rows = req("PATCH", f"/rest/v1/photos?id=eq.{a_photo}", {"title": f"{TAG} changed by B", "description": "x"}, B_tok)
check("B can't edit A's photo details", code == 200 and rows == [], (code, rows))
code, rows = req("DELETE", f"/rest/v1/glimmers?id=eq.{a_glimmer}", token=B_tok)
check("B can't delete A's glimmer", code == 200 and rows == [], (code, rows))
code, rows = req("DELETE", f"/rest/v1/photos?id=eq.{a_photo}", token=B_tok)
check("B can't delete A's photo row", code == 200 and rows == [], (code, rows))

print("\nAccount B cannot create or move records into A's account")
code, rows = req("POST", "/rest/v1/glimmers", {"content": f"{TAG} planted by B", "user_id": A}, B_tok)
check("B can't add a glimmer as A", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
code, rows = req("POST", "/rest/v1/photos", {"storage_path": f"{A}/planted-{RUN}.png", "user_id": A}, B_tok)
check("B can't add a photo row as A", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
code, rows = req("POST", "/rest/v1/photos", {"storage_path": f"{A}/planted-{RUN}.png"}, B_tok)
check("B can't point a photo row at A's folder", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
if code == 201: created["photos"].add(rows[0]["id"])
guard("glimmers", b_glimmer)
code, rows = req("PATCH", f"/rest/v1/glimmers?id=eq.{b_glimmer}", {"user_id": A}, B_tok)
check("B can't hand own glimmer to A (owner column locked)", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
code, rows = req("PATCH", f"/rest/v1/glimmers?id=eq.{b_glimmer}", {"created_at": "2000-01-01T00:00:00Z"}, B_tok)
check("B can't rewrite a glimmer's date (column locked)", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))

print("\nAccount B cannot reach A's photo files")
code, body = req("GET", f"/storage/v1/object/authenticated/vivvy-photos/{a_path}", token=B_tok, prefer=None)
check("B can't download A's file", code in (400, 403, 404), (code, str(body)[:120]))
code, body = req("POST", f"/storage/v1/object/sign/vivvy-photos/{a_path}", {"expiresIn": 60}, B_tok, prefer=None)
check("B can't get a signed link to A's file", code in (400, 403, 404), (code, body))
code, body = req("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{A}/", "limit": 100}, B_tok, prefer=None)
check("B can't list A's folder", code == 200 and body == [], (code, body))
b_into_a = f"{A}/planted-by-b-{RUN}.png"; created["files"].add(b_into_a)
code, body = req("POST", f"/storage/v1/object/vivvy-photos/{b_into_a}", token=B_tok, raw=png, ctype="image/png", prefer=None)
check("B can't upload into A's folder", code in (400, 403), (code, body))
code, body = req("PUT", f"/storage/v1/object/vivvy-photos/{a_path}", token=B_tok, raw=png, ctype="image/png", prefer=None)
check("B can't overwrite A's file", code in (400, 403, 404), (code, body))
code, body = req("POST", "/storage/v1/object/move", {"bucketId": "vivvy-photos", "sourceKey": a_path, "destinationKey": f"{B}/stolen-{RUN}.png"}, B_tok, prefer=None)
created["files"].add(f"{B}/stolen-{RUN}.png")
check("B can't move A's file", code in (400, 403, 404), (code, body))
code, body = req("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": [a_path]}, B_tok, prefer=None)
check("B's delete of A's file removes nothing", code == 200 and body == [], (code, body))

print("\nPhoto dates and places (photo_metadata)")
meta_ok = req("GET", "/rest/v1/photo_metadata?select=photo_id&limit=0", token=A_tok)[0] == 200
if not meta_ok:
    print("  (skipped: photo_metadata table not present yet)")
else:
    code, rows = req("POST", "/rest/v1/photo_metadata", {
        "photo_id": a_photo, "taken_local": "2019-07-04T15:30:12", "date_precision": "exact", "date_source": "exif",
        "latitude": 53.991, "longitude": -1.537, "place_name": f"{TAG} town", "place_source": "gps", "exif_status": "found"}, A_tok)
    check("A adds dates/places to own photo", code == 201 and rows[0]["user_id"] == A, (code, rows))
    code, rows = req("GET", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}&select=photo_id", token=B_tok)
    check("B can't read A's photo dates/places", code == 200 and rows == [], (code, rows))
    code, rows = req("GET", f"/rest/v1/photos?id=eq.{a_photo}&select=id,photo_metadata(latitude)", token=B_tok)
    check("B can't see them through the photo list either", code == 200 and rows == [], (code, rows))
    code, rows = req("PATCH", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}", {"place_name": f"{TAG} changed by B", "place_source": "manual"}, B_tok)
    check("B can't change A's photo dates/places", code == 200 and rows == [], (code, rows))
    code, rows = req("POST", "/rest/v1/photo_metadata", {"photo_id": a_photo, "date_source": "manual"}, B_tok)
    check("B can't attach dates/places to A's photo", code in (401, 403, 409) or (isinstance(rows, dict) and rows.get("code") in ("42501", "23503", "23505")), (code, rows))
    code, rows = req("POST", "/rest/v1/photo_metadata", {"photo_id": a_photo, "user_id": A, "date_source": "manual"}, B_tok)
    check("B can't add them pretending to be A", code in (401, 403, 409) or (isinstance(rows, dict) and rows.get("code") in ("42501", "23505")), (code, rows))
    code, rows = req("PATCH", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}", {"user_id": B}, A_tok)
    check("owner column is locked", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
    code, rows = req("DELETE", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}", token=A_tok)
    check("nobody can delete them directly (only with the photo)", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
    code, rows = req("PATCH", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}", {"latitude": 91}, A_tok)
    check("impossible coordinates refused", code == 400 and isinstance(rows, dict) and rows.get("code") == "23514", (code, rows))
    code, body = req("GET", "/rest/v1/photo_metadata?select=photo_id&limit=1")
    check("visitors can't read photo dates/places", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
    code, rows = req("GET", f"/rest/v1/photo_metadata?photo_id=eq.{a_photo}&select=place_name", token=A_tok)
    check("A's dates/places survived B's attempts", rows == [{"place_name": f"{TAG} town"}], rows)

print("\nSaved YouTube videos (videos)")
videos_ok = req("GET", "/rest/v1/videos?select=id&limit=0", token=A_tok)[0] == 200
if not videos_ok:
    print("  (skipped: videos table not present yet)")
else:
    code, rows = req("POST", "/rest/v1/videos", {"youtube_id": "jNQXAC9IVRw", "title": f"{TAG} A's video", "is_featured": True}, A_tok)
    check("A saves a video", code == 201 and rows[0]["user_id"] == A, (code, rows))
    a_video = rows[0]["id"] if code == 201 else None
    code, rows = req("GET", f"/rest/v1/videos?id=eq.{a_video}&select=id", token=B_tok)
    check("B can't see A's video", code == 200 and rows == [], (code, rows))
    code, rows = req("GET", "/rest/v1/videos?select=user_id", token=B_tok)
    check("B's video list holds only B's", code == 200 and all(r["user_id"] == B for r in rows), rows)
    code, rows = req("PATCH", f"/rest/v1/videos?id=eq.{a_video}", {"title": f"{TAG} changed by B", "is_featured": False}, B_tok)
    check("B can't change A's video", code == 200 and rows == [], (code, rows))
    code, rows = req("DELETE", f"/rest/v1/videos?id=eq.{a_video}", token=B_tok)
    check("B can't remove A's video", code == 200 and rows == [], (code, rows))
    code, rows = req("POST", "/rest/v1/videos", {"youtube_id": "dQw4w9WgXcQ", "user_id": A}, B_tok)
    check("B can't save a video into A's account", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
    code, rows = req("PATCH", f"/rest/v1/videos?id=eq.{a_video}", {"user_id": B}, A_tok)
    check("owner can't be changed", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
    code, rows = req("PATCH", f"/rest/v1/videos?id=eq.{a_video}", {"youtube_id": "dQw4w9WgXcQ"}, A_tok)
    check("a saved link can't be swapped for another", code in (401, 403) or (isinstance(rows, dict) and rows.get("code") == "42501"), (code, rows))
    code, rows = req("POST", "/rest/v1/videos", {"youtube_id": "jNQXAC9IVRw", "is_featured": True}, B_tok)
    check("B can save the same video and feature it in B's own account", code == 201, (code, rows))
    code, rows = req("POST", "/rest/v1/videos", {"youtube_id": "javascript:x"}, A_tok)
    check("anything but a YouTube ID refused", code == 400 and isinstance(rows, dict) and rows.get("code") == "23514", (code, rows))
    code, body = req("GET", "/rest/v1/videos?select=id&limit=1")
    check("visitors can't read videos", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
    code, body = req("POST", "/rest/v1/videos", {"youtube_id": "dQw4w9WgXcQ"})
    check("visitors can't save videos", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
    code, rows = req("GET", f"/rest/v1/videos?id=eq.{a_video}&select=title,is_featured", token=A_tok)
    check("A's video survived B's attempts", rows == [{"title": f"{TAG} A's video", "is_featured": True}], rows)

print("\nSigned-out visitors get nothing")
code, body = req("GET", "/rest/v1/glimmers?select=id&limit=1")
check("visitor can't read glimmers", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
code, body = req("GET", "/rest/v1/photos?select=id&limit=1")
check("visitor can't read photos", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
code, body = req("PATCH", f"/rest/v1/glimmers?id=eq.{a_glimmer}", {"is_favorite": False})
check("visitor can't edit", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
code, body = req("POST", "/rest/v1/glimmers", {"content": f"{TAG} visitor"})
check("visitor can't add", code in (401, 403) or (isinstance(body, dict) and body.get("code") == "42501"), (code, body))
code, body = req("GET", f"/storage/v1/object/public/vivvy-photos/{a_path}", prefer=None)
check("visitor can't open a file by public link", code in (400, 403, 404), (code, str(body)[:120]))
code, body = req("GET", f"/storage/v1/object/authenticated/vivvy-photos/{a_path}", prefer=None)
check("visitor can't download a file", code in (400, 401, 403, 404), (code, str(body)[:120]))
code, body = req("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": "", "limit": 100}, prefer=None)
check("visitor can't list files", code in (400, 401, 403) or body == [], (code, body))
code, body = req("POST", f"/storage/v1/object/vivvy-photos/{A}/visitor-{RUN}.png", raw=png, ctype="image/png", prefer=None)
created["files"].add(f"{A}/visitor-{RUN}.png")
check("visitor can't upload", code in (400, 401, 403), (code, body))
code, body = req("POST", "/auth/v1/signup", {"email": f"stranger-{RUN}@example.com", "password": uuid.uuid4().hex}, prefer=None)
check("strangers can't sign up", code in (400, 403, 422) and "signup" in json.dumps(body).lower(), (code, body))

print("\nA's records survived B's attempts")
code, rows = req("GET", f"/rest/v1/glimmers?id=eq.{a_glimmer}&select=content,is_favorite", token=A_tok)
check("A's glimmer unchanged", rows == [{"content": f"{TAG} A's private glimmer", "is_favorite": True}], rows)
code, rows = req("GET", f"/rest/v1/photos?id=eq.{a_photo}&select=title,description,storage_path", token=A_tok)
check("A's photo row unchanged", rows == [{"title": f"{TAG} A's title", "description": None, "storage_path": a_path}], rows)
code, body = req("GET", f"/storage/v1/object/authenticated/vivvy-photos/{a_path}", token=A_tok, prefer=None)
check("A's file still there", code == 200, code)
code, body = req("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{A}/", "limit": 1000}, A_tok, prefer=None)
names = {f"{A}/{o['name']}" for o in body}
check("nothing planted in A's folder", not any(n in names for n in (b_into_a, f"{A}/visitor-{RUN}.png")), names)

# ---------------------------------------------------------------- cleanup (owners remove their own)
print("\nCleanup")
for tok in (A_tok, B_tok):
    code, rows = req("GET", "/rest/v1/photos?select=id,storage_path", token=tok)
    paths = [r["storage_path"] for r in rows]
    for p in paths: guard(path=p)
    if paths:
        req("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": paths}, tok, prefer=None)
    code, body = req("POST", "/storage/v1/object/list/vivvy-photos",
                     {"prefix": f"{A if tok == A_tok else B}/", "limit": 1000}, tok, prefer=None)
    stray = [f"{A if tok == A_tok else B}/{o['name']}" for o in body]
    if stray:
        req("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": stray}, tok, prefer=None)
    uid = A if tok == A_tok else B
    req("DELETE", f"/rest/v1/photos?user_id=eq.{uid}", token=tok)
    req("DELETE", f"/rest/v1/glimmers?user_id=eq.{uid}", token=tok)
    if videos_ok:
        req("DELETE", f"/rest/v1/videos?user_id=eq.{uid}", token=tok)

for tok, uid, who in ((A_tok, A, "A"), (B_tok, B, "B")):
    if videos_ok:
        v = req("GET", "/rest/v1/videos?select=id", token=tok)[1]
        check(f"test account {who} has no videos left", v == [], v)
    if meta_ok:
        m = req("GET", "/rest/v1/photo_metadata?select=photo_id", token=tok)[1]
        check(f"test account {who} has no photo dates/places left", m == [], m)
    g = req("GET", "/rest/v1/glimmers?select=id", token=tok)[1]
    p = req("GET", "/rest/v1/photos?select=id", token=tok)[1]
    f = req("POST", "/storage/v1/object/list/vivvy-photos", {"prefix": f"{uid}/", "limit": 1000}, tok, prefer=None)[1]
    check(f"test account {who} left empty", g == [] and p == [] and f == [], (g, p, f))

passed = sum(ok for _, ok in results)
print(f"\n{passed} passed, {len(results) - passed} failed")
sys.exit(0 if passed == len(results) else 1)
