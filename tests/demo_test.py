"""Demo account tests against the live project. Touches only the demo
account and disposable rows in test account A (cleaned up at the end).
Run: python3 tests/demo_test.py
Afterwards, reset the demo (see supabase/demo/README.md) so its starter
data is back to normal."""
import json, subprocess, sys, urllib.request, urllib.error, uuid, base64

SB = "https://pmzfiubwcvxjkzbxbcsn.supabase.co"
KEY = "sb_publishable_41nkpTCl6Tr3bzNxqQrOHA_AO1pg2iL"
DEMO = {"email": "demo.vivvy@example.com", "password": "try-vivvys-glimmers"}
TEST_A = {"email": "vivvy-test@example.com",
          "password": subprocess.run(["security", "find-generic-password", "-s", "Vivvy's Glimmers test account", "-w"],
                                     capture_output=True, text=True, check=True).stdout.strip()}

failures = 0
def check(name, ok, detail=""):
    global failures
    print(("  ok   " if ok else "  FAIL ") + name + (f"  ({detail})" if detail and not ok else ""))
    if not ok: failures += 1

def req(method, path, body=None, token=None, headers=None, raw=None):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    h.update(headers or {})
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(SB + path, method=method, headers=h, data=data)
    try:
        resp = urllib.request.urlopen(r)
        text = resp.read()
        try: return resp.status, (json.loads(text) if text else None)
        except ValueError: return resp.status, text
    except urllib.error.HTTPError as e:
        text = e.read()
        try: return e.code, json.loads(text)
        except Exception: return e.code, text.decode(errors="replace")

def sign_in(creds):
    status, body = req("POST", "/auth/v1/token?grant_type=password", creds)
    return status, body

def claims(token):
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))

TINY_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==")

print("Demo sign-in")
status, auth = sign_in(DEMO)
check("demo signs in", status == 200, status)
tok, uid = auth["access_token"], auth["user"]["id"]
check("demo flag is in the session", claims(tok).get("app_metadata", {}).get("demo") is True)

print("Demo sees only its own data")
_, rows = req("GET", "/rest/v1/glimmers?select=user_id", token=tok)
check("23 starter glimmers", len(rows) == 23, len(rows))
check("every glimmer belongs to the demo", all(r["user_id"] == uid for r in rows))
_, photos = req("GET", "/rest/v1/photos?select=storage_path", token=tok)
check("15 starter photos", len(photos) == 15, len(photos))

print("Limits")
status, body = req("POST", "/rest/v1/glimmers", {"content": "A test glimmer from the demo test."},
                   token=tok, headers={"Prefer": "return=representation"})
check("demo can add a glimmer", status == 201, status)
added_id = body[0]["id"] if status == 201 else None
status, _ = req("POST", "/rest/v1/glimmers", {"content": "x" * 5000}, token=tok)
check("a very long glimmer is refused", status >= 400, status)
status, _ = req("POST", "/rest/v1/glimmers", [{"content": f"bulk {i}"} for i in range(200)], token=tok)
check("200 glimmers at once are refused (cap 150)", status >= 400, status)
_, rows = req("GET", "/rest/v1/glimmers?select=id", token=tok)
check("nothing from the refused bulk insert was saved", len(rows) == 24, len(rows))
status, _ = req("DELETE", f"/rest/v1/glimmers?id=eq.{added_id}", token=tok)
check("demo can delete a glimmer", status in (200, 204), status)

print("Photo files")
upload_path = f"{uid}/{uuid.uuid4()}.jpg"
status, _ = req("POST", f"/storage/v1/object/vivvy-photos/{upload_path}", token=tok,
                headers={"Content-Type": "image/jpeg"}, raw=TINY_JPEG)
check("demo can upload a photo", status == 200, status)
status, _ = req("POST", f"/storage/v1/object/vivvy-photos/{uid}/seed/99.jpg", token=tok,
                headers={"Content-Type": "image/jpeg"}, raw=TINY_JPEG)
check("demo can't add files to the starter folder", status >= 400, status)
status, _ = req("POST", f"/storage/v1/object/vivvy-photos/{uid}/seed/01.jpg", token=tok,
                headers={"Content-Type": "image/jpeg", "x-upsert": "true"}, raw=TINY_JPEG)
check("demo can't replace a starter file", status >= 400, status)
status, body = req("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": [f"{uid}/seed/01.jpg"]}, token=tok)
check("deleting a starter file removes nothing", status == 200 and body == [], f"{status} {body}")
status, _ = req("GET", f"/storage/v1/object/authenticated/vivvy-photos/{uid}/seed/01.jpg", token=tok)
check("the starter file is still there", status == 200, status)

print("The demo login can't be changed")
status, _ = req("PUT", "/auth/v1/user", {"password": "someone-else-was-here-1"}, token=tok)
check("password change request returns", status in (200, 400, 422), status)
status, _ = sign_in({"email": DEMO["email"], "password": "someone-else-was-here-1"})
check("the new password does not work", status == 400, status)
status, again = sign_in(DEMO)
check("the public password still works", status == 200, status)
tok = again["access_token"] if status == 200 else tok
req("PUT", "/auth/v1/user", {"data": {"name": "changed"}}, token=tok)
status, again = sign_in(DEMO)
check("user metadata stays unchanged", status == 200 and again["user"].get("user_metadata", {}) == {},
      again.get("user", {}).get("user_metadata") if isinstance(again, dict) else again)

print("Real accounts are unaffected (test account A, disposable rows)")
status, a = sign_in(TEST_A)
check("test account A signs in", status == 200, status)
atok = a["access_token"]
check("test account A has no demo flag", claims(atok).get("app_metadata", {}).get("demo") is None)
status, body = req("POST", "/rest/v1/glimmers", {"content": "x" * 5000}, token=atok,
                   headers={"Prefer": "return=representation"})
check("a long glimmer still works for a real account", status == 201, status)
if status == 201:
    req("DELETE", f"/rest/v1/glimmers?id=eq.{body[0]['id']}", token=atok)
a_path = f"{a['user']['id']}/seed/{uuid.uuid4()}.jpg"
status, _ = req("POST", f"/storage/v1/object/vivvy-photos/{a_path}", token=atok,
                headers={"Content-Type": "image/jpeg"}, raw=TINY_JPEG)
check("a real account can still use any folder name", status == 200, status)
status, body = req("DELETE", "/storage/v1/object/vivvy-photos", {"prefixes": [a_path]}, token=atok)
check("and delete it again", status == 200 and len(body) == 1, f"{status} {body}")
_, rows = req("GET", "/rest/v1/glimmers?select=user_id", token=atok)
check("test account A sees none of the demo's glimmers", all(r["user_id"] != uid for r in rows))

print("The reset function refuses strangers")
status, _ = req("POST", "/functions/v1/demo-reset", {}, headers={"x-demo-reset-secret": "x" * 64})
check("wrong secret is refused", status == 403, status)
status, _ = req("POST", "/functions/v1/demo-reset", {}, token=tok)
check("a demo session is refused", status == 403, status)

print(f"\n{'all passed' if not failures else f'{failures} failed'}")
print(f"left for the reset to clean up: {upload_path}")
sys.exit(1 if failures else 0)
