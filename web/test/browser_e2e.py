"""Runs whole requests through the website in a real browser, on a real chain.

Four people, each in their own browser profile with their own (stand-in)
wallet: an owner and three fillers. They post, offer, hand over, close and
settle through the same pages a person uses, with proofs made in the browser.
Along the way it checks what each person can and cannot see.

Needs: a chain with Parley's programs, the site built for that chain and
served, gnokey, and four funded throwaway keys. See the settings below.

    python3 test/browser_e2e.py
"""
import json, os, re, sys, time, urllib.request, base64
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from fake_wallet import Wallet, INIT_JS

SITE = os.environ.get("SITE", "http://localhost:4173")
REMOTE = os.environ.get("REMOTE", "http://127.0.0.1:26657")
CHAINID = os.environ.get("CHAINID", "dev")
GNOKEY = os.environ.get("GNOKEY", "gnokey")
HOME = os.environ["KEYS"]
NAMES = os.environ.get("NAMES", "owner,f1,f2,f3").split(",")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
SHOTS = os.environ.get("SHOTS", "")
PARLEY = os.environ["PARLEY"]

passed = 0
def ok(what):
    global passed
    passed += 1
    print(f"   ok   {what}", flush=True)

def step(what):
    print(f"\n== {what}", flush=True)

def view(expr, pkg=PARLEY):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "abci_query", "params": {
        "path": "vm/qeval", "data": base64.b64encode(f"{pkg}.{expr}".encode()).decode(), "height": "0", "prove": False}}).encode()
    r = json.load(urllib.request.urlopen(urllib.request.Request(REMOTE, body, {"Content-Type": "application/json"}), timeout=20))
    base = r["result"]["response"]["ResponseBase"]
    if base["Error"]:
        raise RuntimeError(base["Log"][:300])
    return base64.b64decode(base["Data"]).decode()

def request(rid):
    return json.loads(json.loads(re.match(r'\((".*") string\)', view(f"RequestJSON({rid})"), re.S).group(1)))

class Person:
    def __init__(self, browser, name, key):
        self.name = name
        self.wallet = Wallet(GNOKEY, HOME, key, REMOTE, CHAINID)
        self.ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
        self.ctx.expose_function("__wallet", self.wallet.handle)
        self.ctx.add_init_script(INIT_JS)
        self.page = self.ctx.new_page()
        self.errors = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("console", lambda m: self.errors.append(m.text) if m.type == "error" and "favicon" not in m.text else None)

    def go(self, path):
        self.page.goto(f"{SITE}/#{path}")
        self.page.wait_for_selector("main.page h1")
        self.page.wait_for_function("!document.querySelector('.waiting')", timeout=60000)

    def connect(self):
        self.go("/")
        if not self.page.inner_text("button.wallet").startswith("g1"):
            self.page.click("button.wallet")
            self.page.click('dialog.dlg [data-pick="adena"]')  # the chooser: Adena, or a key on this device
        self.page.wait_for_function("document.querySelector('button.wallet').textContent.startsWith('g1')", timeout=30000)

    def text(self):
        return self.page.inner_text("main.page")

    def wait_text(self, pattern, timeout=120000):
        self.page.wait_for_function("p => new RegExp(p).test(document.querySelector('main.page')?.innerText || '')", arg=pattern, timeout=timeout)

    def do(self, selector, then, timeout=180000):
        """Press a button, then wait for the page to say `then` (a pattern)."""
        self.page.click(selector)
        try:
            self.wait_text(then, timeout)
        except Exception:
            said = self.page.evaluate("[...document.querySelectorAll('.status')].map(e => e.textContent).join(' | ')")
            raise RuntimeError(f"{self.name}: pressed {selector}, never saw /{then}/. The page said: {said!r}\n{self.text()[:1500]}")

    def status(self):
        return self.page.evaluate("[...document.querySelectorAll('.status')].map(e => e.textContent).join(' | ')")

    def shot(self, name):
        if SHOTS:
            self.page.screenshot(path=os.path.join(SHOTS, name + ".png"), full_page=True)

def post(owner, *, kind, title, limit, receiving=False, token=False, faucet=False, amount="250", rules=()):
    p = owner.page
    owner.go("/post")
    p.click(f'.choice label:has(input[name="kind"][value="{kind}"])')
    if receiving:
        p.click('.pick label:has(input[name="direction"][value="1"])')
    p.fill('input[name="title"]', title)
    p.fill('textarea[name="details"]', "Made by the browser end-to-end run.")
    if token:
        p.click('.choice label:has(input[name="tokenMode"][value="ptt"])')
        p.fill('input[name="tokenAmount"]', amount)
        if faucet:
            p.click('label[data-faucet]')
    p.fill('input[name="limit"]', limit)
    p.select_option('select[name="offerWindow"]', "120")
    p.select_option('select[name="step"]', "600")
    for r in rules:
        p.click(f'label.opt:has(input[name="{r}"])')
    owner.shot("post-" + title.lower().replace(" ", "-"))
    with p.expect_download() as dl:
        p.click('button[type="submit"]')
    secret_file = dl.value.path()
    try:
        p.wait_for_function("location.hash.startsWith('#/r/')", timeout=120000)
    except Exception:
        raise RuntimeError(f"posting {title!r} did not finish. The page said: {owner.status()!r}; errors: {owner.errors[-3:]}")
    owner.wait_text("Posted by")
    rid = int(re.search(r"#/r/(\d+)", p.url).group(1))
    return rid, secret_file

def offer(person, rid, price):
    person.go(f"/r/{rid}")
    person.page.fill('input[name="price"]', price)
    person.do('[data-do="offer"]', "Your offer is in")

def main():
    os.makedirs(SHOTS, exist_ok=True) if SHOTS else None
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run"])
        owner, f1, f2, f3 = [Person(browser, n, k) for n, k in zip(["owner", "filler 1", "filler 2", "filler 3"], NAMES)]
        visitor = browser.new_context(viewport={"width": 1440, "height": 1000}).new_page()
        everyone = [owner, f1, f2, f3]

        step("Everyone connects their wallet")
        for person in everyone:
            person.connect()
        ok("four wallets connected, each in its own browser profile")
        owner.shot("01-home")

        step("The owner posts three requests through the form")
        job, job_secret = post(owner, kind="job", title="Logo for a bakery", limit="5")
        assert owner.page.inner_text(".rows .mine") == "5 GNOT" and "only you see this" in owner.text(), "the owner should see their own limit"
        ok(f"a job, request {job}; the owner sees their limit, marked as only theirs")
        sealed_json = json.loads(open(job_secret).read())
        assert sealed_json["parley"] == "secrets" and len(sealed_json["limits"]) >= 1
        ok("a secret file was downloaded when posting")
        buy, _ = post(owner, kind="swap", title="Buy 250 PTT", limit="4", token=True)
        ok(f"a swap where the winner delivers the token, request {buy}")
        locked = lambda: int(re.findall(r"\((\d+) int64\)", view(f'TokenBooks("{PARLEY}/testtoken.PTT")'))[0])
        before = locked()
        sale, _ = post(owner, kind="swap", title="Sell 250 PTT", limit="3", receiving=True, token=True, faucet=True)
        ok(f"a swap where the owner's tokens are locked at posting, request {sale} (faucet, approval and post in one transaction)")
        assert owner.wallet.sent[-1] == (3, True), owner.wallet.sent[-1]
        assert locked() - before == 250_000_000, (before, locked())
        ok("Parley now holds the 250 PTT for that request")
        owner.shot("02-request-owner-open")

        step("A visitor with no wallet looks at the job")
        visitor.goto(f"{SITE}/#/r/{job}")
        visitor.wait_for_function("/Posted by/.test(document.querySelector('main.page')?.innerText || '')")
        t = visitor.inner_text("main.page")
        assert "5 GNOT" not in t.replace("0.5 GNOT", "") and "sealed, and it stays sealed" in t
        ok("the limit is a black bar to everyone else")

        step("An offer rule: only people the owner approves")
        owner.go("/rules")
        owner.page.fill('input[name="address"]', f1.wallet.address)
        owner.do("[data-approve]", f1.wallet.address)
        ok("the owner approves filler 1 on the Rules page")
        gated, _ = post(owner, kind="other", title="Approved people only", limit="9", rules=("ruleApproved",))
        f3.go(f"/r/{gated}")
        f3.page.fill('input[name="price"]', "7")
        f3.page.click('[data-do="offer"]')
        f3.page.wait_for_function("/refused/.test(document.querySelector('.status')?.textContent || '')", timeout=120000)
        assert "an offer rule refused this offer" in f3.status(), f3.status()
        ok("filler 3 is refused, and the page says why: " + f3.status())
        offer(f1, gated, "7")
        ok("filler 1, who is approved, gets an offer in")

        step("Sealed offers")
        for person, price in ((f1, "4.2"), (f2, "3.1"), (f3, "4.9")):
            offer(person, job, price)
        for person, price in ((f1, "3.5"), (f2, "3.1")):
            offer(person, buy, price)
        for person, price in ((f1, "3.2"), (f2, "4.4")):
            offer(person, sale, price)
        ok("seven sealed offers sent through the page")
        f2.shot("03-request-offer-sent")
        owner.go(f"/r/{job}")
        t = owner.text()
        for amount in ("4.2 GNOT", "3.1 GNOT", "4.9 GNOT"):
            assert amount not in t, f"the owner can see {amount} before hand-over"
        ok("the owner cannot read any offer while offers are open")
        f1.go(f"/r/{job}")
        t = f1.text()
        assert "4.2 GNOT" in t and "3.1 GNOT" not in t and "4.9 GNOT" not in t
        ok("a filler sees their own price and nobody else's")
        assert f1.page.query_selector('[data-do="offer"]') is None
        ok("there is no second offer form for someone who has offered")

        step("Waiting for offers to close")
        ends = max(request(r)["offerEnd"] for r in (job, buy, sale))
        while True:
            now = request(job)["now"]
            if now >= ends:
                break
            time.sleep(3)
        ok("the offer windows are over")

        step("Hand-overs, with a proof made in each filler's browser")
        t0 = time.time()
        for person, rids in ((f1, (job, buy, sale)), (f2, (job, buy, sale)), (f3, (job,))):
            for rid in rids:
                person.go(f"/r/{rid}")
                person.wait_text("Hand over your offer")
                person.do('[data-do="handover"]', "Your offer is with the owner|Waiting for the owner to close")
        ok(f"seven hand-overs accepted by the chain ({time.time() - t0:.0f} s for all, proofs included)")
        f2.shot("04-request-handed-over")
        f1.go("/desk")
        f1.shot("05-desk-filler")

        step("The owner's secret lives only in the owner's browser")
        owner.go("/desk")
        with owner.page.expect_download() as dl:
            owner.page.click("[data-copy]")
        copy = dl.value.path()
        owner.page.evaluate("localStorage.clear()")
        owner.connect()
        owner.go(f"/r/{job}")
        t = owner.text()
        assert "does not have this request's secret" in t and "4.2 GNOT" not in t
        ok("with the browser's storage cleared, the owner cannot read offers or close, and is told why")
        owner.go("/desk")
        with owner.page.expect_file_chooser() as fc:
            owner.page.click("[data-restore]")
        fc.value.set_files(copy)
        owner.wait_text("Restored")
        ok("restoring the downloaded copy brings the secrets back")

        step("The owner reads the offers and closes the job with one proof")
        owner.go(f"/r/{job}")
        owner.wait_text("Close with one proof")
        t = owner.text()
        for amount in ("4.2 GNOT", "3.1 GNOT", "4.9 GNOT"):
            assert amount in t, f"the owner cannot see {amount}"
        assert "Best" in t and "Only you can see the amounts on this page" in t
        ok("the owner sees all three amounts, read on their own device, with the best one marked")
        owner.shot("06-request-close")
        t0 = time.time()
        owner.do('[data-do="close"]', "Lock the payment")
        ok(f"closed with one proof made in the browser ({time.time() - t0:.0f} s, proof and transaction)")
        visitor.goto(f"{SITE}/#/r/{job}")
        visitor.reload()
        visitor.wait_for_function("/Winning amount/.test(document.querySelector('main.page')?.innerText || '')")
        t = visitor.inner_text("main.page")
        assert "3.1 GNOT" in t and "4.2 GNOT" not in t and "4.9 GNOT" not in t and "5 GNOT" not in t.replace("0.5 GNOT", "")
        ok("the public page shows the winner and 3.1 GNOT, and neither losing offer nor the limit")
        raw = view(f"OffersJSON({job})") + view(f"RequestJSON({job})")
        assert "4200000" not in raw and "4900000" not in raw and "5000000" not in raw
        ok("the chain's own data for the request holds no losing amount and no limit")

        step("The job is paid")
        owner.do('[data-do="fund"]', "Release the payment")
        owner.shot("07-request-funded")
        owner.do('[data-do="release"]', "How it ended")
        assert "Settled at 3.1 GNOT" in owner.text()
        ok("payment locked, then released; the request is settled")

        step("Swap 1: the winner delivers the token and is paid in the same transaction")
        owner.go(f"/r/{buy}")
        owner.do('[data-do="close"]', "Lock the payment")
        owner.do('[data-do="fund"]', "Waiting for the winner to deliver")
        f2.go(f"/r/{buy}")
        f2.wait_text("Deliver in one transaction")
        f2.shot("08-swap-deliver")
        holds = int(re.findall(r"\((\d+) int64\)", view(f'BalanceOf("{f2.wallet.address}")', PARLEY + "/testtoken"))[0])
        short = holds < 250_000_000
        assert f2.page.is_checked('input[name="faucet"]') == short, "the faucet box should be ticked only for someone who holds too little PTT"
        f2.do('[data-do="deliver"]', "How it ended")
        assert f2.wallet.sent[-1] == (3 if short else 2, True), f2.wallet.sent[-1]
        ok("faucet, approval and delivery went as one transaction with three calls" if short else "approval and delivery went as one transaction with two calls (the winner already held enough PTT, so the faucet box was left unticked)")

        step("Swap 2: the owner's tokens were locked; the winner pays and takes them in one step")
        owner.go(f"/r/{sale}")
        owner.wait_text("Close with one proof")
        assert "4.4 GNOT" in owner.text()
        owner.do('[data-do="close"]', "Waiting for the payment")
        f2.go(f"/r/{sale}")
        f2.do('[data-do="fund"]', "How it ended")
        ok("the highest offer, 4.4 GNOT, won; paying settled the swap")

        step("Withdrawing")
        f2.go("/desk")
        f2.shot("09-desk-winner")
        t = f2.text()
        assert "Withdraw both in one transaction" in t and "250" in t
        before = view(f'CreditOf("{f2.wallet.address}")')
        f2.do("[data-withdraw]", "Nothing is waiting for you")
        assert f2.wallet.sent[-1] == (2, True)
        ok(f"filler 2 withdrew GNOT and PTT in one transaction (credit was {before.strip()})")
        owner.go("/desk")
        owner.shot("10-desk-owner")
        owner.do("[data-withdraw]", "Nothing is waiting for you")
        ok("the owner withdrew")
        books = view("Books()")
        nums = [int(x) for x in re.findall(r"\((\d+) int64\)", books)]
        assert nums[2] >= nums[0] + nums[1], books
        ok(f"Parley's books balance: held {nums[0]}, owed {nums[1]}, real balance {nums[2]}")

        step("The other pages")
        owner.go("/")
        owner.shot("11-home-with-requests")
        owner.go("/rules")
        owner.shot("12-rules")
        ok("home and rules render")

        step("On a phone-sized screen")
        phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True).new_page()
        for name, path in (("home", "/"), ("request", f"/r/{job}"), ("post", "/post"), ("rules", "/rules")):
            phone.goto(f"{SITE}/#{path}")
            phone.wait_for_selector("main.page h1")
            phone.wait_for_function("!document.querySelector('.waiting')", timeout=60000)
            wide = phone.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
            assert wide <= 1, f"the {name} page is {wide}px wider than a phone screen"
            if SHOTS:
                phone.screenshot(path=os.path.join(SHOTS, f"phone-{name}.png"), full_page=True)
        ok("home, request, post and rules fit a 390px screen with no sideways scrolling")

        if os.environ.get("DEPLOY") == "1":
            step("The deploy page puts all six programs on chain from a wallet, under that wallet's address")
            f3.go("/deploy")
            f3.page.fill('input[name="folder"]', "trial1")
            f3.page.press('input[name="folder"]', "Tab")
            f3.wait_text("trial1/parley")
            f3.shot("13-deploy-start")
            for name in ("groth16", "testtoken", "parley", "zkprivacy", "approved", "trackrecord"):
                f3.page.click(f'[data-put="{name}"]')
                f3.page.wait_for_function("n => !document.querySelector(`[data-put=\"${n}\"]`)", arg=name, timeout=240000)
            f3.wait_text("Everything is on chain")
            f3.shot("14-deploy-done")
            mine = f"gno.land/r/{f3.wallet.address}/trial1/parley"
            assert "(0 uint64)" in view("Count()", mine)
            assert "true" in view(f'HasPrivacyRule("{mine}/zkprivacy")', mine) and "true" in view(f'HasOfferRule("{mine}/approved")', mine)
            ok("six programs deployed through the page; the new copy answers and its rules registered themselves")

        errs = [e for p in everyone for e in p.errors]
        assert not errs, "errors in the browser console:\n" + "\n".join(errs[:10])
        ok("no errors in any browser console")
        browser.close()
    print(f"\nbrowser end to end: {passed} of {passed} passed")

main()
