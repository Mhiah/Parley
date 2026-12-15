// Parley's website. Pages are picked by the part of the address after "#".
import "./style.css";
import { html, $$ } from "./ui/dom.js";
import { top, foot } from "./ui/parts.js";
import { busy, NO_WALLET } from "./ui/act.js";
import * as wallet from "./core/wallet.js";
import * as deviceWallet from "./ui/devicewallet.js";
import * as clock from "./core/clock.js";
import * as home from "./pages/home.js";
import * as post from "./pages/post.js";
import * as request from "./pages/request.js";
import * as desk from "./pages/desk.js";
import * as rules from "./pages/rules.js";

const ROUTES = [
  [/^\/?$/, async () => home],
  [/^\/post$/, async () => post],
  [/^\/r\/(\d{1,12})$/, async () => request],
  [/^\/desk$/, async () => desk],
  [/^\/rules$/, async () => rules],
  [/^\/deploy$/, () => import("./pages/deploy.js")],
];

const app = document.getElementById("app");
let turn = 0;
let shown = null; // {page, data, params, sig}
let timer = null;

const ctx = {
  get me() {
    return wallet.account().address;
  },
  refresh: () => show({ keep: true }),
  go(hash) {
    if (location.hash === hash) return show();
    location.hash = hash;
  },
};

function frame(here, inner) {
  return html`${top(here, wallet.account())}${inner}${foot()}`;
}

// Values typed into a form survive the page being drawn again.
function typed() {
  const out = [];
  for (const el of $$("input[name], select[name], textarea[name]", app)) {
    if (el.type === "radio" || el.type === "checkbox") out.push([el.name, el.value, el.checked]);
    else out.push([el.name, null, el.value]);
  }
  return out;
}
function retype(saved) {
  const touched = new Set();
  for (const [name, value, state] of saved) {
    for (const el of $$(`[name="${CSS.escape(name)}"]`, app)) {
      if (el.type === "radio" || el.type === "checkbox") {
        if (el.value === value && el.checked !== state) {
          el.checked = state;
          touched.add(el.form || el);
        }
      } else if (value === null && el.value !== state) {
        el.value = state;
        touched.add(el.form || el);
      }
    }
  }
  for (const el of touched) el.dispatchEvent(new Event("change", { bubbles: true }));
}

function bindShell() {
  for (const b of $$("[data-wallet]", app)) {
    b.addEventListener("click", async () => {
      const acc = wallet.account();
      // Connected already: the key on this device opens its own panel, Adena looks after itself.
      if (acc.ready && b.classList.contains("wallet")) return acc.device ? deviceWallet.manage() : undefined;
      try {
        await wallet.connect();
      } catch (e) {
        alertLine(e.message === "NO_WALLET" ? NO_WALLET : e.message);
      }
    });
  }
}

function alertLine(text) {
  let line = document.getElementById("shell-says");
  if (!line) {
    line = document.createElement("p");
    line.id = "shell-says";
    line.className = "status small bad";
    line.setAttribute("role", "alert");
    line.style.margin = "14px 32px 0";
    app.querySelector(".top")?.after(line);
  }
  line.textContent = text;
}

async function show({ keep = false } = {}) {
  const mine = ++turn;
  clearTimeout(timer);
  const path = location.hash.replace(/^#/, "") || "/";
  let page = null;
  let params = [];
  for (const [pattern, get] of ROUTES) {
    const m = path.match(pattern);
    if (m) {
      page = await get();
      params = m.slice(1);
      break;
    }
  }
  if (!page) {
    if (document.getElementById(path)) return; // a link to a place on this page
    app.innerHTML = String(frame("", html`<main class="page"><h1>There is no page here.</h1><p class="lead"><a href="#/">Go to the requests</a>.</p></main>`));
    bindShell();
    return;
  }
  const same = keep && shown && shown.page === page;
  if (!same) {
    app.innerHTML = String(frame(page.key, html`<main class="page"><p class="waiting" role="status">Reading the chain…</p></main>`));
    bindShell();
    window.scrollTo(0, 0);
  }
  let data;
  try {
    data = await page.load(ctx, ...params);
  } catch (e) {
    if (mine !== turn) return;
    const gone = /no such request/.test(e.message || "");
    app.innerHTML = String(
      frame(
        page.key,
        html`<main class="page"><h1>${gone ? "There is no request with that number." : "This page could not be read from the chain."}</h1>
          <p class="lead">${gone ? "" : e.message || String(e)}</p>
          <p class="btnrow" style="margin-top: 22px;">${gone ? html`<a class="btn" href="#/">See the requests</a>` : html`<button class="btn" type="button" data-again>Try again</button>`}</p></main>`,
      ),
    );
    bindShell();
    app.querySelector("[data-again]")?.addEventListener("click", () => show());
    shown = null;
    return;
  }
  if (mine !== turn) return;
  const saved = same ? typed() : null;
  const scroll = window.scrollY;
  app.innerHTML = String(frame(page.key, page.view(data, ctx)));
  // A page moves into place once, when it opens, and not when it is only read again.
  if (!same) app.querySelector("main.page")?.classList.add("enter");
  if (saved) retype(saved);
  bindShell();
  page.bind?.(app, data, ctx);
  if (saved) window.scrollTo(0, scroll);
  const t = typeof page.title === "function" ? page.title(data) : page.title;
  document.title = t === "Parley" ? "Parley" : `${t} · Parley`;
  shown = { page, data, params, sig: page.watch ? page.watch(data) : null };
  watchChain();
}

// Look at the chain again from time to time, and just after a deadline, and
// draw the page again only if something on it changed.
function watchChain() {
  clearTimeout(timer);
  if (!shown?.page.watch) return;
  let wait = 20000;
  const next = shown.page.nextLook?.(shown.data);
  if (next) wait = Math.max(4000, Math.min(wait, (next - clock.now()) * 1000 + 6000));
  timer = setTimeout(async () => {
    const was = shown;
    if (!was || document.hidden || busy()) return watchChain();
    try {
      const data = await was.page.load(ctx, ...was.params);
      if (shown !== was || busy()) return watchChain();
      if (was.page.watch(data) !== was.sig) return show({ keep: true });
    } catch (e) {}
    watchChain();
  }, wait);
}

window.addEventListener("hashchange", () => show());
document.addEventListener("visibilitychange", () => !document.hidden && shown && watchChain());
deviceWallet.install();
wallet.onChange(() => show({ keep: true }));
wallet.reconnect().finally(() => {
  if (!shown) show();
});
show();
