// The questions the wallet has to ask a person, as small dialogs: which
// wallet to use, the key kept on this device (make, restore, unlock, look
// after), and "send this transaction?" before the device key signs anything.
import { html } from "./dom.js";
import { icon } from "./parts.js";
import * as wallet from "../core/wallet.js";
import * as device from "../core/device.js";
import * as chain from "../core/chain.js";
import { NET } from "../config.js";
import { gnot, shortAddr } from "../core/format.js";

// open shows one dialog and resolves with what it was closed with.
function open(body, wire) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "dlg";
    d.innerHTML = String(body);
    document.body.append(d);
    let answer;
    const close = (value) => {
      answer = value;
      d.close();
    };
    d.addEventListener("close", () => {
      d.remove();
      resolve(answer);
    });
    d.addEventListener("click", (ev) => {
      if (ev.target === d || ev.target.closest("[data-close]")) close(undefined);
    });
    wire(d, close);
    d.showModal();
  });
}

const says = (d) => (text, tone = "bad") => {
  const line = d.querySelector("[data-says]");
  line.textContent = text;
  line.className = `status small ${tone}`;
};

// While something slow runs (making a key takes a moment on a phone).
async function during(button, fn) {
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}

// copyText puts text on the clipboard, with an older way as a fallback for browsers that refuse the first.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const t = document.createElement("textarea");
    t.value = text;
    t.setAttribute("readonly", "");
    t.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    (document.querySelector("dialog[open]") || document.body).append(t);
    t.select();
    let done = false;
    try {
      done = document.execCommand("copy");
    } catch (e2) {}
    t.remove();
    return done;
  }
}

const head = (title) => html`<div class="dlghead"><h3>${title}</h3><button class="x" type="button" data-close aria-label="Close">Close</button></div>`;

// ---- which wallet ----
export async function choose() {
  const has = device.stored();
  const picked = await open(
    html`${head("Connect a wallet")}
      <div class="dlgbody stack">
        <button class="pickrow" type="button" data-pick="adena" ${wallet.hasAdena() ? "" : html`disabled`}>
          <b>Adena</b>
          <span>${wallet.hasAdena() ? "The browser extension. Every transaction is shown to you in Adena before it is signed." : "A browser extension for Chrome on a computer. It was not found in this browser."}</span>
        </button>
        <button class="pickrow" type="button" data-pick="device">
          <b>${has ? `This device, ${shortAddr(has.address)}` : "Use this device"}</b>
          <span>A key made here and kept in this browser, locked with your password. It works on a phone. Use it for test coins and small amounts.</span>
        </button>
        <p class="status small" data-says role="alert"></p>
      </div>`,
    (d, close) => {
      for (const b of d.querySelectorAll("[data-pick]")) b.addEventListener("click", () => close(b.dataset.pick));
    },
  );
  if (picked === "adena") return wallet.connectAdena();
  if (picked === "device") {
    if (!device.stored() && !(await setUp())) return wallet.account();
    return wallet.useDevice();
  }
  return wallet.account();
}

// ---- make or restore the key on this device ----
async function setUp() {
  const phrase = await device.newPhrase();
  return open(
    html`${head("A key on this device")}
      <div class="dlgbody stack">
        <div class="choice oneline" role="group" aria-label="New or existing">
          <label><input class="sr" type="radio" name="how" value="new" checked><span>Make a new key</span></label>
          <label><input class="sr" type="radio" name="how" value="old"><span>I have a recovery phrase</span></label>
        </div>
        <div data-new class="stack">
          <p>Write these 12 words down, in order, on paper. They are the only way to get this key back. Parley cannot recover them for you.</p>
          <ol class="words">${phrase.split(" ").map((w) => html`<li>${w}</li>`)}</ol>
          <p class="copyrow"><button class="iconbtn" type="button" data-copywords aria-label="Copy the 12 words" title="Copy the 12 words">${icon("copy", 20)}</button><span class="tiny quiet" data-copied role="status"></span></p>
          <label class="opt"><input class="sr" type="checkbox" name="wrote"><span class="box"></span><span>I wrote the 12 words down.</span></label>
        </div>
        <div data-old class="stack" hidden>
          <label class="field"><span>Your recovery phrase</span><div class="input"><textarea name="phrase" rows="3" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="12 words, with a space between each"></textarea></div></label>
        </div>
        <label class="field"><span>A password for this device</span><div class="input"><input name="pw" type="password" autocomplete="new-password"></div><em>At least 8 characters. It locks the key in this browser. You type it before you sign.</em></label>
        <label class="field"><span>The password again</span><div class="input"><input name="pw2" type="password" autocomplete="new-password"></div></label>
        <p class="note warn small">This key lives in your browser, which is less safe than a wallet app. Keep only test coins or small amounts on it.</p>
        <p class="btnrow"><button class="btn go" type="button" data-go>Save the key</button><button class="btn" type="button" data-close>Cancel</button></p>
        <p class="status small" data-says role="alert"></p>
      </div>`,
    (d, close) => {
      const say = says(d);
      const how = () => d.querySelector('input[name="how"]:checked').value;
      d.addEventListener("change", () => {
        d.querySelector("[data-new]").hidden = how() !== "new";
        d.querySelector("[data-old]").hidden = how() !== "old";
      });
      d.querySelector("[data-copywords]").addEventListener("click", async () => {
        d.querySelector("[data-copied]").textContent = (await copyText(phrase)) ? "Copied. Keep them safe." : "Could not copy. Write them down by hand.";
      });
      d.querySelector("[data-go]").addEventListener("click", (ev) =>
        during(ev.currentTarget, async () => {
          const pw = d.querySelector('input[name="pw"]').value;
          if (how() === "new" && !d.querySelector('input[name="wrote"]').checked) return say("Write the 12 words down first, then tick the box.");
          if (pw.length < 8) return say("Use a password of at least 8 characters.");
          if (pw !== d.querySelector('input[name="pw2"]').value) return say("The two passwords are not the same.");
          try {
            say("Making the key.", "");
            await device.create(how() === "new" ? phrase : d.querySelector('textarea[name="phrase"]').value, pw);
            close(true);
          } catch (e) {
            say(e.message || String(e));
          }
        }),
      );
    },
  );
}

// ---- the password ----
export function unlock() {
  const s = device.stored();
  if (!s) return Promise.resolve(false);
  return open(
    html`${head("Unlock the key on this device")}
      <form class="dlgbody stack" method="dialog">
        <p class="quiet"><span class="fig">${shortAddr(s.address)}</span></p>
        <label class="field"><span>Your password</span><div class="input"><input name="pw" type="password" autocomplete="current-password"></div></label>
        <p class="btnrow"><button class="btn go" type="submit" data-go>Unlock</button><button class="btn" type="button" data-close>Cancel</button></p>
        <p class="status small" data-says role="alert"></p>
      </form>`,
    (d, close) => {
      const say = says(d);
      d.querySelector("form").addEventListener("submit", (ev) => {
        ev.preventDefault();
        during(d.querySelector("[data-go]"), async () => {
          try {
            say("Unlocking.", "");
            await device.unlock(d.querySelector('input[name="pw"]').value);
            close(true);
          } catch (e) {
            say(e.message || String(e));
          }
        });
      });
      setTimeout(() => d.querySelector('input[name="pw"]').focus(), 30);
    },
  ).then((v) => !!v);
}

// ---- "send this transaction?" ----
const short = (path) => path.replace(/^gno\.land\/[rp]\/[a-z0-9]+\//, "");
export function confirm(messages, fee) {
  const total = messages.reduce((n, m) => n + (m.kind === "call" ? m.send : m.deposit), 0n);
  return open(
    html`${head(messages.length > 1 ? `Send this transaction of ${messages.length} calls?` : "Send this transaction?")}
      <div class="dlgbody stack">
        <div class="rows">
          ${messages.map((m) =>
            m.kind === "call"
              ? html`<div class="k">Call</div><div><b>${m.func}</b> in <span class="fig">${short(m.pkg)}</span>${m.send > 0n ? html`, sending <span class="mk">${gnot(m.send)}</span>` : ""}</div>`
              : html`<div class="k">Put on chain</div><div><span class="fig">${short(m.path)}</span>, ${m.files.length} files</div>`,
          )}
          <div class="k">You send</div><div>${total > 0n ? html`<span class="mk">${gnot(total)}</span>` : "Nothing"}</div>
          <div class="k">Fee, at most</div><div>${gnot(BigInt(fee))}</div>
          <div class="k">From</div><div><span class="fig">${shortAddr(device.address())}</span> on ${NET.chainName}</div>
        </div>
        <p class="small quiet">On top of this, the chain locks a storage deposit for the data this writes.</p>
        <p class="btnrow"><button class="btn go" type="button" data-yes>Sign and send</button><button class="btn" type="button" data-close>Cancel</button></p>
      </div>`,
    (d, close) => d.querySelector("[data-yes]").addEventListener("click", () => close(true)),
  ).then((v) => !!v);
}

// ---- looking after the key ----
export function manage() {
  const s = device.stored();
  if (!s) return Promise.resolve();
  return open(
    html`${head("The key on this device")}
      <div class="dlgbody stack">
        <div class="rows">
          <div class="k">Address</div><div class="fig" style="overflow-wrap:anywhere">${s.address}</div>
          <div class="k">Holds</div><div data-holds>Reading…</div>
          <div class="k">State</div><div>${device.unlocked() ? "Unlocked until you reload or lock it" : "Locked"}</div>
        </div>
        <p class="btnrow">
          <button class="btn" type="button" data-copy>Copy address</button>
          ${NET.faucet ? html`<a class="btn" href="${NET.faucet}" target="_blank" rel="noopener">Get test coins</a>` : ""}
          ${device.unlocked() ? html`<button class="btn" type="button" data-lock>Lock</button>` : ""}
        </p>
        <details><summary>Show the recovery phrase</summary>
          <div class="stack" style="margin-top:12px">
            <label class="field"><span>Your password</span><div class="input"><input name="pw" type="password" autocomplete="current-password"></div></label>
            <p><button class="btn slim" type="button" data-show>Show it</button></p>
            <ol class="words" data-words hidden></ol>
            <p class="copyrow" data-copyrow hidden><button class="iconbtn" type="button" data-copywords aria-label="Copy the 12 words" title="Copy the 12 words">${icon("copy", 20)}</button><span class="tiny quiet" data-copied2 role="status"></span></p>
          </div>
        </details>
        <details><summary>Stop using this key</summary>
          <div class="stack" style="margin-top:12px">
            <p class="btnrow"><button class="btn slim" type="button" data-leave>Switch wallet</button><button class="btn slim" type="button" data-forget>Remove it from this device</button></p>
            <p class="small quiet">Removing it deletes the key from this browser. Without your 12 words, whatever it holds is lost.</p>
          </div>
        </details>
        <p class="status small" data-says role="alert"></p>
      </div>`,
    (d, close) => {
      const say = says(d);
      chain.balance(s.address).then((b) => (d.querySelector("[data-holds]").textContent = gnot(b)), () => (d.querySelector("[data-holds]").textContent = "Could not be read just now"));
      d.querySelector("[data-copy]").addEventListener("click", async () => ((await copyText(s.address)) ? say("Copied.", "good") : say("Could not copy. Select the address and copy it by hand.")));
      d.querySelector("[data-lock]")?.addEventListener("click", () => {
        device.lock();
        close();
      });
      d.querySelector("[data-show]").addEventListener("click", (ev) =>
        during(ev.currentTarget, async () => {
          try {
            const words = await device.reveal(d.querySelector('input[name="pw"]').value);
            const list = d.querySelector("[data-words]");
            list.innerHTML = words.split(" ").map((w) => `<li>${w.replace(/[^a-z]/g, "")}</li>`).join("");
            list.hidden = false;
            const row = d.querySelector("[data-copyrow]");
            row.hidden = false;
            row.querySelector("[data-copywords]").onclick = async () => (row.querySelector("[data-copied2]").textContent = (await copyText(words)) ? "Copied. Keep them safe." : "Could not copy. Write them down by hand.");
            say("", "");
          } catch (e) {
            say(e.message || String(e));
          }
        }),
      );
      d.querySelector("[data-leave]").addEventListener("click", () => {
        wallet.leaveDevice();
        close();
      });
      let sure = false;
      d.querySelector("[data-forget]").addEventListener("click", (ev) => {
        if (!sure) {
          sure = true;
          ev.currentTarget.textContent = "Yes, remove it for good";
          return say("This cannot be undone. Press again to remove the key.");
        }
        device.forget();
        wallet.leaveDevice();
        close();
      });
    },
  );
}

export const install = () => wallet.setPrompts({ choose, unlock, confirm });
