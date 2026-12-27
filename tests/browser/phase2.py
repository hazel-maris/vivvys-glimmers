"""Phase 2 browser tests: Glimmers journal and Photos gallery (test account only)."""
import pathlib
HERE = pathlib.Path(__file__).parent
# Shared helpers, test-account reset and the Safari session from the phase 1 suite.
exec((HERE / "phase1.py").read_text().split("results = []")[0])

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("  ok   " if ok else "  FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))

def db_rows(table, select):
    return rest("GET", f"/rest/v1/{table}?select={select}", token=tok)

def cards():
    return js("return [...document.querySelectorAll('.glimmer-card .glimmer-text')].map(p => p.textContent)")

def go(route):
    click(f"#app-nav a[data-route={route}]")
    wait(f"location.hash === '#/{route}'")

def add_glimmer_from_page(text):
    click('[data-view=glimmers] [data-action=add]')
    wait("document.getElementById('add-dialog').open")
    typ("#new-glimmer", text)
    click("#add-glimmer-form button[type=submit]")
    wait("!document.getElementById('add-dialog').open")

try:
    size(1280, 860)
    call("POST", S + "/url", {"url": APP})
    wait("!document.getElementById('login-section').hidden")
    typ("#email", creds["email"]); typ("#password", creds["password"])
    click("#login-form button[type=submit]")
    wait("document.body.classList.contains('signed-in')")
    check("version shown", js("return document.querySelector('[data-app-version]').textContent").startswith("Version 2.0.0"))

    # ---------------------------------------------------------- Glimmers
    print("Glimmers page")
    go("glimmers")
    wait("/No glimmers yet|Couldn/.test(document.querySelector('[data-view=glimmers]').textContent)")
    check("empty state", "No glimmers yet" in js("return document.querySelector('[data-view=glimmers]').textContent"))

    click('[data-view=glimmers] [data-action=add]')
    wait("document.getElementById('add-dialog').open")
    check("'Add a glimmer' opens straight to the text box", js("return document.activeElement.id") == "new-glimmer")
    check("no Back button when opened directly", js("return document.querySelector('#add-glimmer-form [data-back]').hidden"))
    keys("\ue00c")
    for text in ["Coffee at the Café with June", "The garden roses bloomed", "Grandma’s apple pie"]:
        add_glimmer_from_page(text)
        time.sleep(0.4)
    wait("document.querySelectorAll('.glimmer-card').length === 3")
    check("new glimmers appear in the list", True)
    check("newest first", cards()[0] == "Grandma’s apple pie", cards())
    check("count shows 3", js("return document.querySelector('[data-view=glimmers] .list-count').textContent") == "3 glimmers")
    check("cards show 'Added' date", js("return document.querySelector('.glimmer-date').textContent").startswith("Added "))
    shot("p2-01-glimmers-desktop")

    click('[data-view=glimmers] [data-order=oldest]')
    check("oldest first", cards()[0] == "Coffee at the Café with June", cards())
    click('[data-view=glimmers] [data-order=newest]')

    typ("#glimmer-search", "cafe")
    wait("document.querySelectorAll('.glimmer-card').length === 1")
    check("search ignores accents (cafe finds Café)", "Café" in cards()[0])
    check("count says 1 of 3", js("return document.querySelector('[data-view=glimmers] .list-count').textContent") == "Showing 1 glimmer of 3")
    js("const s=document.getElementById('glimmer-search'); s.value='grandma\\'s'; s.dispatchEvent(new Event('input'))")
    wait("document.querySelectorAll('.glimmer-card').length === 1 && /Grandma/.test(document.querySelector('.glimmer-card').textContent)")
    check("straight apostrophe finds curly one", "Grandma" in cards()[0])
    js("const s=document.getElementById('glimmer-search'); s.value='zebra'; s.dispatchEvent(new Event('input'))")
    wait("document.querySelector('[data-view=glimmers] .state-message')")
    check("no-match message", "Nothing found" in js("return document.querySelector('[data-view=glimmers] .glimmer-list').textContent"))
    js("const s=document.getElementById('glimmer-search'); s.value=''; s.dispatchEvent(new Event('input'))")
    wait("document.querySelectorAll('.glimmer-card').length === 3")

    print("Favorites")
    roses = "document.querySelector('.glimmer-card:nth-child(2)')"
    check("second card is roses", "roses" in js(f"return {roses}.textContent"))
    click(".glimmer-card:nth-child(2) [data-action=favorite]")
    wait(f"{roses}.querySelector('[data-action=favorite]').getAttribute('aria-pressed') === 'true'")
    check("heart is pressed", True)
    check("focus stays on the heart", js("return document.activeElement.dataset.action") == "favorite")
    favs = [r for r in db_rows("glimmers", "content,is_favorite") if r["is_favorite"]]
    check("favorite saved in database", len(favs) == 1 and "roses" in favs[0]["content"], favs)
    click('[data-view=glimmers] [data-action=favorites]')
    check("favorites only shows 1", len(cards()) == 1 and "roses" in cards()[0])
    click(".glimmer-card [data-action=favorite]")
    wait("document.querySelector('[data-view=glimmers] .state-message')")
    check("un-favoriting in filter shows 'No favorites yet'", "No favorites yet" in js("return document.querySelector('[data-view=glimmers] .glimmer-list').textContent"))
    check("focus moves to the filter button", js("return document.activeElement.dataset.action") == "favorites")
    click('[data-view=glimmers] [data-action=favorites]')
    wait("document.querySelectorAll('.glimmer-card').length === 3")

    print("Edit")
    click(".glimmer-card:nth-child(1) [data-action=edit]")
    check("edit box focused with the text", js("return document.activeElement.tagName === 'TEXTAREA' && document.activeElement.value") == "Grandma’s apple pie")
    js("document.activeElement.value = ''")
    click(".glimmer-edit button[type=submit]")
    check("blank edit is refused", js("return document.querySelector('.glimmer-edit') !== null"))
    click("[data-action=cancel-edit]")
    check("Cancel keeps the original", cards()[0] == "Grandma’s apple pie")
    check("focus back on Edit after cancel", js("return document.activeElement.dataset.action") == "edit")
    click(".glimmer-card:nth-child(1) [data-action=edit]")
    js("document.activeElement.value = ''"); typ(".glimmer-edit textarea", "Grandma’s apple pie, warm from the oven")
    click(".glimmer-edit button[type=submit]")
    wait("!document.querySelector('.glimmer-edit')")
    check("edited text shown", cards()[0] == "Grandma’s apple pie, warm from the oven", cards())
    check("edit saved in database", any(r["content"] == "Grandma’s apple pie, warm from the oven" for r in db_rows("glimmers", "content")))
    check("success message", "updated" in js("return document.getElementById('toast-region').textContent"))

    print("Delete")
    click(".glimmer-card:nth-child(3) [data-action=delete]")
    wait("document.getElementById('confirm-dialog').open")
    check("asks before deleting", "Coffee" in js("return document.getElementById('confirm-message').textContent"))
    check("'Keep it' is focused (safe default)", js("return document.activeElement.textContent") == "Keep it")
    shot("p2-02-confirm-delete")
    keys("\ue00c")
    check("Escape keeps the glimmer", len(cards()) == 3 and len(db_rows("glimmers", "id")) == 3)
    check("focus back on Delete", js("return document.activeElement.dataset.action") == "delete")
    click(".glimmer-card:nth-child(3) [data-action=delete]")
    wait("document.getElementById('confirm-dialog').open")
    click("[data-confirm-yes]")
    wait("document.querySelectorAll('.glimmer-card').length === 2")
    check("deleted from list and database", len(db_rows("glimmers", "id")) == 2 and not any("Coffee" in c for c in cards()))
    check("focus lands on a neighboring card", js("return document.activeElement.dataset.action") == "delete")

    print("Home follows changes")
    go("home")
    wait("!/Loading/.test(document.getElementById('daily-glimmer').textContent)")
    home_text = js("return document.getElementById('daily-glimmer').textContent")
    check("Home shows a current glimmer (never the deleted one)", home_text in ["The garden roses bloomed", "Grandma’s apple pie, warm from the oven"], home_text)

    # ---------------------------------------------------------- Photos
    print("Photos page")
    go("photos")
    wait("document.querySelector('[data-view=photos] .state-message') && !/Loading/.test(document.querySelector('[data-view=photos]').textContent)")
    check("empty state", "No photos yet" in js("return document.querySelector('[data-view=photos]').textContent"))

    jsa("""const done = arguments[arguments.length-1];
      const make = (i) => new Promise(r => { const c = document.createElement('canvas'); c.width=600; c.height=450;
        const x=c.getContext('2d'); x.fillStyle=`hsl(${(i*37)%360} 45% 62%)`; x.fillRect(0,0,600,450);
        x.fillStyle='#fff'; x.font='bold 120px sans-serif'; x.fillText(String(i+1), 230, 270);
        c.toBlob(b => r(new File([b], `t${i+1}.jpg`, {type:'image/jpeg'})), 'image/jpeg', .7); });
      Promise.all(Array.from({length: 30}, (_, i) => make(i))).then(files => {
        const dt = new DataTransfer(); files.forEach(f => dt.items.add(f));
        const input = document.getElementById('add-photo-input'); input.files = dt.files;
        input.dispatchEvent(new Event('change')); done(true); });""")
    wait("document.getElementById('add-dialog').open")
    check("upload dialog opens from the page", True)
    wait("/30 photos were saved/.test(document.getElementById('photo-progress').textContent)", 180)
    check("30 photos uploaded", True)
    click("#photo-done-button")
    wait("document.querySelectorAll('.photo-tile').length === 24", 20)
    check("first 24 shown", True)
    check("count says 30 photos", js("return document.querySelector('[data-view=photos] .list-count').textContent") == "30 photos")
    check("'Show more' says 6 more", js("return document.querySelector('[data-action=more]').textContent") == "Show more photos (6 more)")
    check("thumbnails lazy-load", js("return [...document.querySelectorAll('.photo-tile img')].every(i => i.loading === 'lazy')"))
    wait("document.querySelectorAll('.photo-tile.loaded').length >= 8", 20)
    check("thumbnails on screen load", True)
    check("photos page scrolls on desktop", js("return document.documentElement.scrollHeight > innerHeight && getComputedStyle(document.body).overflow !== 'hidden'"))
    shot("p2-03-gallery-desktop")
    click("[data-action=more]")
    wait("document.querySelectorAll('.photo-tile').length === 30")
    check("Show more reveals the rest", js("return document.querySelector('[data-action=more]').hidden"))
    check("focus on first new photo", js("return [...document.querySelectorAll('.photo-tile')].indexOf(document.activeElement)") == 24)

    newest_first = js("return document.querySelector('.photo-tile').dataset.id")
    click('[data-view=photos] [data-order=oldest]')
    wait(f"document.querySelector('.photo-tile').dataset.id !== '{newest_first}'")
    check("oldest first changes order and resets to 24", js("return document.querySelectorAll('.photo-tile').length") == 24)
    click('[data-view=photos] [data-order=newest]')
    wait(f"document.querySelector('.photo-tile').dataset.id === '{newest_first}'")

    print("Viewer")
    click(".photo-tile")
    wait("document.getElementById('photo-viewer').open")
    wait("!document.getElementById('enlarged-photo').hidden", 15)
    check("opens on the photo tapped", js("return document.getElementById('viewer-counter').textContent") == "1 of 30")
    check("close button focused", js("return document.activeElement.id") == "close-photo-viewer")
    click("#viewer-next")
    check("Next goes to 2", js("return document.getElementById('viewer-counter').textContent") == "2 of 30")
    keys("\ue014")  # ArrowRight
    check("Right arrow goes to 3", js("return document.getElementById('viewer-counter').textContent") == "3 of 30")
    keys("\ue012")  # ArrowLeft
    keys("\ue012")
    check("Left arrow back to 1", js("return document.getElementById('viewer-counter').textContent") == "1 of 30")
    click("#viewer-prev")
    check("Previous from 1 wraps to 30", js("return document.getElementById('viewer-counter').textContent") == "30 of 30")
    click("#viewer-next")
    wait("!document.getElementById('enlarged-photo').hidden", 15)
    check("photo has a useful description for screen readers", js("return document.getElementById('enlarged-photo').alt") == "Photo 1 of 30")

    click("#viewer-favorite")
    wait("document.getElementById('viewer-favorite').getAttribute('aria-pressed') === 'true'")
    check("favorite from viewer", "Added to favorites" in js("return document.getElementById('viewer-status').textContent"))
    click("#viewer-edit")
    check("details form opens with title focused", js("return document.activeElement.id") == "viewer-title-input")
    typ("#viewer-title-input", "Beach day")
    typ("#viewer-description-input", "Everyone got sandy.")
    click("#viewer-details-form button[type=submit]")
    wait("document.getElementById('viewer-details-form').hidden")
    check("title and description shown", js("return document.getElementById('viewer-title').textContent") == "Beach day"
          and js("return document.getElementById('viewer-description').textContent") == "Everyone got sandy.")
    check("button now says Edit details", js("return document.getElementById('viewer-edit').textContent") == "Edit details")
    check("alt text uses the title", js("return document.getElementById('enlarged-photo').alt") == "Beach day (photo 1 of 30)")
    row = [r for r in db_rows("photos", "id,title,description,is_favorite") if r["id"] == newest_first][0]
    check("saved in database", row == {"id": newest_first, "title": "Beach day", "description": "Everyone got sandy.", "is_favorite": True}, row)
    shot("p2-04-viewer-details")

    click("#viewer-edit")
    js("document.getElementById('viewer-description-input').value = '   '")
    click("#viewer-details-form button[type=submit]")
    wait("document.getElementById('viewer-details-form').hidden")
    row = [r for r in db_rows("photos", "id,description") if r["id"] == newest_first][0]
    check("blank description saved as empty (not spaces)", row["description"] is None, row)

    click("#viewer-edit")
    keys("\ue00c")
    check("Escape closes the form, not the viewer", js("return document.getElementById('photo-viewer').open && document.getElementById('viewer-details-form').hidden"))
    click("#viewer-next")
    keys("\ue00c")
    check("Escape closes the viewer", not js("return document.getElementById('photo-viewer').open"))
    check("focus returns to the last photo viewed", js("return [...document.querySelectorAll('.photo-tile')].indexOf(document.activeElement)") == 1)
    check("viewer picture cleared", not js("return document.getElementById('enlarged-photo').hasAttribute('src')"))

    check("favorite heart badge on tile", not js(f"return document.querySelector('.photo-tile[data-id=\"{newest_first}\"] .tile-favorite').hidden"))
    check("tile label uses title", "Beach day" in js(f"return document.querySelector('.photo-tile[data-id=\"{newest_first}\"]').getAttribute('aria-label')"))
    click('[data-view=photos] [data-action=favorites]')
    check("favorites only shows 1 photo", js("return document.querySelectorAll('.photo-tile').length") == 1)
    click('[data-view=photos] [data-action=favorites]')

    print("Phone size")
    size(390, 844); time.sleep(0.6)
    cols = js("return getComputedStyle(document.querySelector('.photo-grid')).gridTemplateColumns.split(' ').length")
    check("3 photos across on phones", cols == 3, cols)
    check("no sideways scrolling", js("return document.documentElement.scrollWidth <= innerWidth"))
    shot("p2-05-gallery-phone")
    click(".photo-tile")
    wait("!document.getElementById('enlarged-photo').hidden", 15)
    nav = js("return ['viewer-prev','viewer-next','viewer-favorite','viewer-edit','close-photo-viewer'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().height))")
    check("viewer buttons at least 48px", min(nav) >= 48, nav)
    shot("p2-06-viewer-phone")
    keys("\ue00c")
    go("glimmers"); time.sleep(0.4); shot("p2-07-glimmers-phone")
    size(1280, 860)

    print("Sign out")
    go("photos")
    click("#sign-out-button")
    wait("!document.body.classList.contains('signed-in')")
    leftovers = js("""return {
      bodies: [...document.querySelectorAll('[data-view=glimmers] .view-body, [data-view=photos] .view-body')].map(b => b.childElementCount),
      signed: document.querySelectorAll('img[src*="token="]').length,
      text: document.body.innerText }""")
    check("journal and gallery emptied", leftovers["bodies"] == [0, 0])
    check("no photo links left on the page", leftovers["signed"] == 0)
    check("no private words left", all(w not in leftovers["text"] for w in ["roses", "Grandma", "Beach day"]))
finally:
    call("DELETE", S)

passed = sum(ok for _, ok in results)
print(f"\n{passed} passed, {len(results) - passed} failed")
sys.exit(0 if passed == len(results) else 1)
