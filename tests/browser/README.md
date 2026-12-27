# Browser tests (Safari)

They sign in as **test account A only** (`vivvy-test@example.com`) and wipe that account's data at the start. The password comes from the macOS Keychain entry "Vivvy's Glimmers test account". The tests never touch any other account.

1. In Safari, turn on Settings → Developer → "Allow remote automation".
2. `safaridriver -p 4444 &`
3. Serve the app at http://127.0.0.1:8765 (any no-cache static server, from the repo root).
4. Phase 3 needs sample photos in `tests/browser/fixtures/` (git-ignored), from exifr's test fixtures (MIT):
   ```
   mkdir -p tests/browser/fixtures && cd tests/browser/fixtures
   for n in IMG_20180725_163423.jpg heic-iphone7.heic heic-single.heic canon-dslr.jpg noexif.jpg img_1771.jpg broken1.jpg; do
     curl -sO "https://raw.githubusercontent.com/MikeKovarik/exifr/master/test/fixtures/$n"; done
   ```
5. `python3 -I tests/browser/phase1.py` (and so on). Screenshots go to `tests/browser/shots/` (git-ignored).

Afterwards, run `python3 -I tests/rls_test.py`, which also empties both test accounts.
