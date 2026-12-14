// Post a request. The limit is sealed on this device; only its seal is sent.
import { html, $, $$, download } from "../ui/dom.js";
import { bar, needWallet } from "../ui/parts.js";
import { act } from "../ui/act.js";
import { NET, LIMITS } from "../config.js";
import * as chain from "../core/chain.js";
import * as actions from "../core/actions.js";
import * as secrets from "../core/secrets.js";
import { KINDS, parseGnot, parseUnits, gnot, units, plural } from "../core/format.js";

export const key = "post";
export const title = "Post a request";

const OFFER_WINDOWS = [[120, "2 minutes"], [600, "10 minutes"], [3600, "1 hour"], [21600, "6 hours"], [86400, "1 day"], [172800, "2 days"], [259200, "3 days"], [604800, "7 days"]];
const STEP_WINDOWS = [[120, "2 minutes"], [600, "10 minutes"], [3600, "1 hour"], [21600, "6 hours"], [86400, "1 day"], [172800, "2 days"]];

export async function load(ctx) {
  const d = { me: ctx.me, list: [], minimum: 1, ptt: null, balance: null };
  d.ptt = await chain.token(NET.testTokenKey).catch(() => null);
  if (ctx.me) {
    [d.list, d.minimum, d.balance] = await Promise.all([
      chain.approvedList(ctx.me).catch(() => []),
      chain.minimumDeals(ctx.me).catch(() => 1),
      chain.balance(ctx.me).catch(() => null),
    ]);
  }
  return d;
}

const options = (list, chosen) => list.map(([v, name]) => html`<option value="${v}" ${v === chosen ? html`selected` : ""}>${name}</option>`);

export function view(d) {
  return html`<main class="page">
    <h1>Post a request</h1>
    <div class="cols" style="margin-top: 30px;">
      <form class="sheet" data-form novalidate><div class="body stack" style="padding: 28px;">
        <div class="field"><span>What kind is it?</span>
          <div class="choice" role="group" aria-label="Kind">${KINDS.map(
            ([id, name], i) => html`<label><input class="sr" type="radio" name="kind" value="${id}" ${i === 0 ? html`checked` : ""}><span>${name}</span></label>`,
          )}</div></div>

        <div class="field"><span>Which way does the money go?</span>
          <div class="pick">
            <label><input class="sr" type="radio" name="direction" value="0" checked><div><b>I'm paying</b><span class="small quiet">The lowest offer is best. Your limit is the most you will pay.</span></div></label>
            <label><input class="sr" type="radio" name="direction" value="1"><div><b>I'm being paid</b><span class="small quiet">The highest offer is best. Your limit is the least you will take.</span></div></label>
          </div></div>

        <label class="field"><span>Title</span><div class="input"><input name="title" maxlength="80" autocomplete="off" placeholder="Logo for a bakery"></div><span class="err" data-err="title"></span></label>
        <label class="field"><span>Details</span><div class="input" style="align-items: flex-start;"><textarea name="details" maxlength="500" rows="3" placeholder="Two concepts, vector files, one round of changes."></textarea></div><span class="err" data-err="details"></span></label>

        <div class="field" data-token hidden><span>Does a token change hands?</span>
          <div class="choice" role="group" aria-label="Token">
            <label><input class="sr" type="radio" name="tokenMode" value="" checked><span>No token</span></label>
            ${d.ptt ? html`<label><input class="sr" type="radio" name="tokenMode" value="ptt"><span>${d.ptt.symbol}, the test token</span></label>` : ""}
            <label><input class="sr" type="radio" name="tokenMode" value="other"><span>Another token</span></label>
          </div>
          <div data-token-fields hidden style="margin-top: 14px;" class="stack">
            <label class="field" data-token-key hidden><span>The token's name in the chain's token registry</span><div class="input"><input name="tokenKey" autocomplete="off" placeholder="gno.land/r/…/token.SYMBOL"></div></label>
            <label class="field"><span data-token-amount-label>How much of the token</span><div class="input"><input name="tokenAmount" inputmode="decimal" autocomplete="off" placeholder="250"><b data-token-symbol>${d.ptt?.symbol || ""}</b></div></label>
            <label class="opt" data-faucet hidden><input class="sr" type="checkbox" name="faucet"><span class="box"></span><div><b>Get 1,000 ${d.ptt?.symbol || ""} from the faucet first</b><div class="small quiet">In the same transaction. Tick this if you do not hold enough yet.</div></div></label>
            <p class="small" data-token-says></p>
            <span class="err" data-err="token"></span>
          </div></div>

        <div class="field"><span data-limit-label>The most you will pay</span>
          <div class="limitrow">
            <div class="input"><input name="limit" inputmode="decimal" autocomplete="off" placeholder="5"><b>GNOT</b></div>
            <div class="small">${bar(3)}&nbsp; is what everyone else will see.</div>
          </div>
          <em>Sealed on this device before anything is sent. It is never shown, even after the request closes.</em>
          <span class="err" data-err="limit"></span></div>

        <div class="two">
          <label class="field"><span>Take offers for</span><div class="input pickable"><select name="offerWindow">${options(OFFER_WINDOWS, 172800)}</select></div></label>
          <label class="field"><span>Time allowed for each later step</span><div class="input pickable"><select name="step">${options(STEP_WINDOWS, 86400)}</select></div></label>
        </div>
        <div class="two">
          <label class="field"><span>Your deposit</span><div class="input"><input name="ownerDeposit" inputmode="decimal" value="2" autocomplete="off"><b>GNOT</b></div><em>Back when the request ends. Lost if you never close it.</em><span class="err" data-err="ownerDeposit"></span></label>
          <label class="field"><span>Deposit with each offer</span><div class="input"><input name="offerDeposit" inputmode="decimal" value="0.5" autocomplete="off"><b>GNOT</b></div><em>Back to everyone who hands their offer over.</em><span class="err" data-err="offerDeposit"></span></label>
        </div>

        <div class="field"><span>Who may send an offer?</span>
          <div>
            <label class="opt"><input class="sr" type="checkbox" name="ruleApproved"><span class="box"></span><div><b>Only people I approve</b><div class="small quiet">${d.me ? html`Your list has ${plural(d.list.length, "person", "people")}. ` : ""}<a href="#/rules">Edit list</a></div></div></label>
            <label class="opt"><input class="sr" type="checkbox" name="ruleTrack"><span class="box"></span><div><b>Only people who have finished deals here</b><div class="small quiet">At least ${plural(d.minimum, "finished deal")}. <a href="#/rules">Change</a></div></div></label>
          </div>
          <em>Leave both off to let anyone offer. Each of these is a small program on chain that you can read.</em></div>

        <div data-area>
          <div style="display: flex; align-items: center; gap: 18px; padding-top: 6px; flex-wrap: wrap;">
            <button class="btn go" type="submit">Seal and post</button><span class="small quiet" data-carry>One transaction in your wallet, carrying your 2 GNOT deposit.</span></div>
        </div>
      </div></form>

      <div class="stack">
        ${d.me ? "" : needWallet("Posting needs a wallet, to carry your deposit and to show the request is yours.")}
        <div class="sheet"><div class="head"><h3>Where each thing goes</h3></div><div class="body stack">
          <div class="note pub"><b>Goes on chain, for everyone</b>
            <p class="small" style="margin-top: 6px;">The kind, title and details. The seal of your limit. A public key for locking offers to you. The deposits, the times, and who may offer.</p></div>
          <div class="note"><b>Stays on this device</b>
            <p class="small" style="margin-top: 6px;">Your limit<span data-limit-echo></span>, and the secret that lets you read offers and close the request.</p></div>
        </div></div>
        <div class="sheet"><div class="head"><h3>Keep your secret safe</h3></div><div class="body stack">
          <p class="small">Without it you cannot read the offers or close the request, and you lose your deposit. It is saved in this browser, and a copy downloads to this device when you post.</p>
          <p><button class="btn" type="button" data-download>Download secret file</button></p>
          <p class="small quiet" data-download-says></p>
        </div></div>
      </div>
    </div>
  </main>`;
}

export function secretFileName() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `parley-secrets-${NET.chainId}-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`;
}

export function bind(root, d, ctx) {
  const form = $("[data-form]", root);
  const f = (name) => form.elements[name];
  const val = (name) => (form.elements[name]?.value ?? "").trim();
  const err = (name, text) => {
    const el = $(`[data-err="${name}"]`, root);
    if (el) el.textContent = text || "";
    return !text;
  };

  // The words on the form follow the choices made on it.
  const sync = () => {
    const paying = val("direction") === "0";
    const swap = val("kind") === "swap";
    const mode = swap ? val("tokenMode") : "";
    $("[data-limit-label]", root).textContent = paying ? "The most you will pay" : "The least you will take";
    $("[data-token]", root).hidden = !swap;
    $("[data-token-fields]", root).hidden = !mode;
    $("[data-token-key]", root).hidden = mode !== "other";
    $("[data-token-symbol]", root).textContent = mode === "ptt" ? d.ptt?.symbol || "" : "";
    $("[data-token-amount-label]", root).textContent = paying ? "How much of the token you are buying" : "How much of the token you are selling";
    // Only the side that brings the token needs it when posting.
    $("[data-faucet]", root).hidden = !(mode === "ptt" && !paying);
    $("[data-token-says]", root).textContent = !mode
      ? ""
      : paying
        ? "You pay GNOT for the token. After closing you lock the payment, and the winner delivers the token. The winner is paid in the same step."
        : "You sell the token for GNOT. Posting locks your tokens in Parley, so the winner's payment and your tokens change hands in one step.";
    const limit = parseGnot(val("limit"));
    $("[data-limit-echo]", root).textContent = limit ? ` of ${gnot(limit)}` : "";
    const dep = parseGnot(val("ownerDeposit"));
    const calls = mode && !paying ? (f("faucet").checked && mode === "ptt" ? 3 : 2) : 1;
    $("[data-carry]", root).textContent = `One transaction in your wallet${calls > 1 ? ` with ${calls} calls` : ""}, carrying your ${dep ? gnot(dep) : ""} deposit.`;
  };
  form.addEventListener("input", sync);
  // A note in red goes as soon as its box is changed.
  form.addEventListener("input", (ev) => { if (ev.target.name) err(ev.target.name, ""); });
  form.addEventListener("change", sync);
  sync();

  const saved = () => {
    const c = secrets.counts();
    return c.limits + c.offers;
  };
  const says = $("[data-download-says]", root);
  $("[data-download]", root).addEventListener("click", () => {
    if (!saved()) {
      says.textContent = "There is nothing to download yet. The file downloads when you post.";
      return;
    }
    download(secretFileName(), secrets.exportCopy());
    says.textContent = "Downloaded. Keep the file somewhere only you can reach.";
  });

  async function read() {
    let good = true;
    const paying = val("direction") === "0";
    const kind = val("kind");
    const out = { kind, direction: paying ? 0 : 1, title: val("title"), details: form.elements.details.value.trim(), rules: [], token: "", tokenAmount: 0n, faucet: false };
    const bytes = (s) => new TextEncoder().encode(s).length;
    good = err("title", !out.title ? "Give the request a title." : bytes(out.title) > LIMITS.maxTitle ? "The title is too long. Keep it under 80 characters." : /[\n\r\t]/.test(out.title) ? "The title must be one line." : "") && good;
    good = err("details", bytes(out.details) > LIMITS.maxDetails ? "The details are too long. Keep them under 500 characters." : "") && good;

    const limit = parseGnot(val("limit"));
    good = err("limit", !limit ? "Enter your limit in GNOT, for example 5 or 2.5." : limit > (1n << 62n) - 1n ? "That limit is too large." : "") && good;
    out.limit = limit;

    out.offerWindow = Number(val("offerWindow"));
    out.step = Number(val("step"));
    const od = parseGnot(val("ownerDeposit"));
    good = err("ownerDeposit", !od || od < BigInt(LIMITS.minOwnerDeposit) ? "Your deposit must be at least 1 GNOT." : od > BigInt(LIMITS.maxDeposit) ? "That deposit is too large." : "") && good;
    out.ownerDeposit = od;
    const fd = parseGnot(val("offerDeposit"));
    good = err("offerDeposit", !fd || fd < BigInt(LIMITS.minOfferDeposit) ? "The deposit with each offer must be at least 0.1 GNOT." : fd > BigInt(LIMITS.maxDeposit) ? "That deposit is too large." : "") && good;
    out.offerDeposit = fd;

    if (f("ruleApproved").checked) out.rules.push(NET.paths.approved);
    if (f("ruleTrack").checked) out.rules.push(NET.paths.trackrecord);

    const mode = kind === "swap" ? val("tokenMode") : "";
    if (mode) {
      const tokenKey = mode === "ptt" ? NET.testTokenKey : val("tokenKey");
      let tk = null;
      try {
        tk = tokenKey ? await chain.token(tokenKey) : null;
      } catch (e) {}
      const amount = tk ? parseUnits(val("tokenAmount"), tk.decimals) : null;
      good = err("token", !tk ? "That token is not in the chain's token registry." : !amount ? `Enter how much ${tk.symbol} changes hands.` : "") && good;
      if (tk && amount) {
        out.token = tokenKey;
        out.tokenAmount = amount;
        out.faucet = mode === "ptt" && !paying && f("faucet").checked;
        if (!paying && d.me && !out.faucet) {
          const held = await chain.tokenBalance(tokenKey, d.me).catch(() => null);
          if (held !== null && held < amount) good = err("token", `You hold ${units(held, tk.decimals)} ${tk.symbol}, which is less than you are selling.`) && good;
        }
      }
    } else err("token", "");

    if (good && d.me && d.balance !== null && d.balance < od) good = err("ownerDeposit", `This account holds ${gnot(d.balance)}, which does not cover the deposit.`) && good;
    return good ? out : null;
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const button = $('button[type="submit"]', form);
    let sealedLimit;
    act(
      button,
      async (say) => {
        const values = await read();
        if (!values) throw new Error("Some of the form needs fixing. See the notes in red above.");
        sealedLimit = actions.sealLimit(values.limit);
        const tx = await actions.post(values, sealedLimit);
        // The secret is saved in this browser now. Hand over a copy too,
        // before the request exists.
        download(secretFileName(), secrets.exportCopy());
        return tx;
      },
      async () => {
        const req = await chain.findBySeal(sealedLimit.sealed);
        ctx.go(req ? `#/r/${req.id}` : "#/desk");
      },
    );
  });
}
