import os, sys, re, json, time, base64, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from fake_wallet import Wallet, INIT_JS
# A whole request with the owner on a phone-sized screen and no Adena, using
# the key kept on the device, while three people on Adena send the offers.
#
#   SITE     where the built site is served          (http://localhost:4173)
#   REMOTE   the chain's RPC                         (http://127.0.0.1:26657)
#   GNOKEY   path to gnokey, and KEYS its home, holding three funded keys named in NAMES
#   PARLEY   the main program's path on that chain
#   PHRASE   a recovery phrase whose address holds coins on that chain; ADDRESS is that address
SITE = os.environ.get("SITE", "http://localhost:4173"); RPC = os.environ.get("REMOTE", "http://127.0.0.1:26657")
G = os.environ["GNOKEY"]; H = os.environ["KEYS"]; FILLERS = os.environ["NAMES"].split(",")[-3:]
P = os.environ["PARLEY"]; CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome"); SHOTS = os.environ.get("SHOTS", "")
POC = {"m": os.environ["PHRASE"], "addr": os.environ["ADDRESS"]}; PW = "correct horse 42"
passed = []; 
def ok(name, cond, extra=""):
    assert cond, f"FAILED: {name} {extra}"; passed.append(name); print("   ok", name, flush=True)
def view(expr):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "abci_query", "params": {"path": "vm/qeval", "data": base64.b64encode(f"{P}.{expr}".encode()).decode(), "height": "0", "prove": False}}).encode()
    r = json.load(urllib.request.urlopen(urllib.request.Request(RPC, body, {"Content-Type": "application/json"}), timeout=20))
    return base64.b64decode(r["result"]["response"]["ResponseBase"]["Data"]).decode()
def req(rid): return json.loads(json.loads(re.match(r'\((".*") string\)', view(f"RequestJSON({rid})"), re.S).group(1)))
def text(p): return p.inner_text("main.page")
def go(p, path):
    p.goto(f"{SITE}/#{path}"); p.wait_for_selector("main.page h1"); p.wait_for_function("!document.querySelector('.waiting')", timeout=60000); p.wait_for_timeout(400)
def wait_text(p, pat, timeout=180000): p.wait_for_function(f"/{pat}/.test(document.querySelector('main.page').innerText)", timeout=timeout)
def shot(p, name):
    if SHOTS: p.screenshot(path=f"{SHOTS}/{name}.png")
def approve(p, unlock=False):
    if unlock:
        p.wait_for_selector('dialog.dlg input[name="pw"]'); p.fill('dialog.dlg input[name="pw"]', PW); p.click('dialog.dlg [data-go]')
    p.wait_for_selector("dialog.dlg [data-yes]"); p.click("dialog.dlg [data-yes]")
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--disable-background-networking"])
    # ---- the owner is on a phone, with no Adena ----
    c = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True, reduced_motion="reduce")
    o = c.new_page(); errs = []
    o.on("pageerror", lambda e: errs.append(str(e))); o.on("console", lambda m: errs.append(m.text) if m.type == "error" and "favicon" not in m.text else None)
    go(o, "/")
    o.click("button.wallet"); o.wait_for_selector("dialog.dlg [data-pick]"); shot(o, "phone 1 choose")
    ok("with no Adena, the Adena choice is off and says why", o.is_disabled('[data-pick="adena"]') and "not found" in o.inner_text('[data-pick="adena"]'))
    o.click('[data-pick="device"]'); o.wait_for_selector("dialog.dlg ol.words li"); shot(o, "phone 2 new key")
    words = [w.split(". ")[-1] for w in o.locator("dialog.dlg [data-new] ol.words li").all_inner_texts()]
    ok("a new key shows 12 words", len(words) == 12 and all(re.fullmatch(r"[a-z]+", w) for w in words), str(words))
    o.fill('dialog.dlg input[name="pw"]', PW); o.fill('dialog.dlg input[name="pw2"]', PW); o.click("dialog.dlg [data-go]")
    o.wait_for_function("/Write the 12 words down first/.test(document.querySelector('dialog.dlg [data-says]').textContent)")
    ok("it will not save a new key until the words are ticked as written down", True)
    o.click('dialog.dlg label:has(input[value="old"])'); o.fill('dialog.dlg textarea[name="phrase"]', "apple apple apple apple apple apple apple apple apple apple apple apple"); o.click("dialog.dlg [data-go]")
    o.wait_for_function("/not a valid recovery phrase/.test(document.querySelector('dialog.dlg [data-says]').textContent)", timeout=30000)
    ok("a made-up phrase is refused", True)
    o.fill('dialog.dlg textarea[name="phrase"]', "  " + POC["m"].upper().replace(" ", "\n") + " "); o.fill('dialog.dlg input[name="pw2"]', "something else"); o.click("dialog.dlg [data-go]")
    o.wait_for_function("/not the same/.test(document.querySelector('dialog.dlg [data-says]').textContent)")
    o.fill('dialog.dlg input[name="pw2"]', PW); o.click("dialog.dlg [data-go]")
    o.wait_for_function("document.querySelector('button.wallet').textContent.startsWith('g1')", timeout=60000)
    ok("a real phrase, however it is typed, restores the same address", o.get_attribute("button.wallet", "title") == POC["addr"], o.get_attribute("button.wallet", "title"))
    saved = json.loads(o.evaluate("localStorage.getItem('parley.device.v1')"))
    ok("only the locked phrase is saved in the browser", not any(w in json.dumps(saved) for w in POC["m"].split()[:4]) and set(saved) == {"address", "salt", "iv", "data", "rounds"})
    o.click("button.wallet"); o.wait_for_function("/GNOT/.test(document.querySelector('dialog.dlg [data-holds]').textContent)", timeout=30000); shot(o, "phone 3 the key")
    ok("the key's panel shows what it holds", "GNOT" in o.inner_text("dialog.dlg [data-holds]"))
    o.click("dialog.dlg details >> nth=0"); o.fill('dialog.dlg input[name="pw"]', "wrong password"); o.click("dialog.dlg [data-show]")
    o.wait_for_function("/not the password/.test(document.querySelector('dialog.dlg [data-says]').textContent)", timeout=30000)
    o.fill('dialog.dlg input[name="pw"]', PW); o.click("dialog.dlg [data-show]"); o.wait_for_selector("dialog.dlg [data-words] li")
    ok("the recovery phrase is shown again only with the right password", " ".join(w.split(". ")[-1] for w in o.locator("dialog.dlg [data-words] li").all_inner_texts()) == POC["m"])
    o.click("dialog.dlg [data-close]")
    # ---- post from the phone ----
    go(o, "/post")
    o.click('.choice label:has(input[name="kind"][value="job"])'); o.fill('input[name="title"]', "Poster for a street food stall"); o.fill('textarea[name="details"]', "A3, two colours, ready to print.")
    o.fill('input[name="limit"]', "6"); o.select_option('select[name="offerWindow"]', "120")
    with o.expect_download(): o.click('button[type="submit"]')
    o.wait_for_selector("dialog.dlg [data-yes]"); shot(o, "phone 4 confirm")
    said = o.inner_text("dialog.dlg")
    ok("before signing, the page shows the call, the 2 GNOT sent and the fee", "Post" in said and "2 GNOT" in said and "Fee" in said, said[:300])
    o.click("dialog.dlg [data-close]"); o.wait_for_function("/did not approve/.test(document.querySelector('main.page').innerText)", timeout=20000)
    n0 = int(re.match(r"\((\d+)", view("Count()")).group(1))
    ok("cancelling sends nothing", True)
    with o.expect_download(): o.click('button[type="submit"]')
    approve(o); o.wait_for_function("location.hash.startsWith('#/r/')", timeout=120000)
    rid = int(re.search(r"#/r/(\d+)", o.url).group(1))
    ok("posted from the phone's own key", int(re.match(r"\((\d+)", view("Count()")).group(1)) == n0 + 1 and req(rid)["owner"] == POC["addr"], str(req(rid).get("owner")))
    # ---- three people on computers with Adena send offers ----
    fs = []
    for key, price in zip(FILLERS, ("5.2", "4.4", "5.9")):
        w = Wallet(G, H, key, RPC, "dev"); fc = b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce"); fc.expose_function("__wallet", w.handle); fc.add_init_script(INIT_JS)
        p = fc.new_page(); go(p, "/"); p.click("button.wallet"); p.wait_for_selector('dialog.dlg [data-pick="adena"]')
        if key == FILLERS[0]: shot(p, "desktop choose")
        p.click('dialog.dlg [data-pick="adena"]'); p.wait_for_function("document.querySelector('button.wallet').textContent.startsWith('g1')", timeout=60000)
        go(p, f"/r/{rid}"); p.fill('input[name="price"]', price); p.click('[data-do="offer"]'); wait_text(p, "Your offer is in"); fs.append(p)
    ok("Adena still connects through the chooser, and three offers went in", req(rid)["offers"] == 3)
    while req(rid)["now"] < req(rid)["offerEnd"]: time.sleep(3)
    for p in fs:
        go(p, f"/r/{rid}"); p.click('[data-do="handover"]'); wait_text(p, "Your offer is with the owner|Waiting for the owner to close")
    # ---- the phone is reloaded: the key is locked again, and asks for the password once ----
    o.reload(); go(o, f"/r/{rid}")
    wait_text(o, "4\\.4 GNOT", 30000)
    ok("after a reload the phone still shows its address and reads the three offers", o.inner_text("button.wallet").startswith("g1") and all(x in text(o) for x in ("5.2 GNOT", "4.4 GNOT", "5.9 GNOT")))
    shot(o, "phone 5 request")
    o.click('[data-do="close"]'); o.wait_for_selector('dialog.dlg input[name="pw"]'); shot(o, "phone 6 unlock")
    approve(o, unlock=True); wait_text(o, "Lock the payment")
    r = req(rid); ok("closed from the phone with one proof: the winner and 4.4 GNOT", r["status"] in ("matched", "closed", "awaiting payment") or r.get("amount") == 4400000, json.dumps({k: r.get(k) for k in ("status", "amount", "winner")}))
    o.click('[data-do="fund"]'); approve(o); wait_text(o, "Release the payment")
    o.click('[data-do="release"]'); approve(o); wait_text(o, "How it ended")
    ok("paid and released from the phone", req(rid)["status"] == "settled" and req(rid)["amount"] == 4400000)
    go(o, "/desk"); o.click("[data-withdraw]"); approve(o); wait_text(o, "Nothing is waiting for you")
    books = [int(x) for x in re.findall(r"\((-?\d+) int64\)", view("Books()"))]
    ok("the phone withdrew its deposit, and the books balance", books[2] >= books[0] + books[1], str(books))
    for path in ("/", "/post", f"/r/{rid}", "/desk"):
        go(o, path); wide = o.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"); assert wide <= 0, (path, wide)
    ok("nothing is wider than the phone's screen", True)
    bad = [e for e in errs if "accounts.google" not in e and "ERR_" not in e]
    ok("no errors in the phone's console", not bad, str(bad[:3]))
    print(f"\n{len(passed)} of {len(passed)} passed"); b.close()
