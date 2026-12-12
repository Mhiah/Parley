// Pieces of page that more than one screen uses.
import { html } from "./dom.js";
import { NET, REPO, TAGLINE, pageLink } from "../config.js";
import { shortAddr } from "../core/format.js";

const LINKS = [
  ["Requests", "#/", "requests"],
  ["Post a request", "#/post", "post"],
  ["Your desk", "#/desk", "desk"],
  ["Rules", "#/rules", "rules"],
];

export function top(here, wallet) {
  return html`<header class="top">
    <a class="mark" href="#/"><i></i>Parley</a>
    <nav>${LINKS.map(([text, href, key]) => html`<a class="${key === here ? "here" : ""}" href="${href}">${text}</a>`)}</nav>
    <div class="right">
      <span class="net">${NET.label}</span>
      <button class="wallet" type="button" data-wallet title="${wallet.address}">${wallet.ready ? shortAddr(wallet.address) : "Connect wallet"}</button>
    </div>
  </header>`;
}

export function foot() {
  return html`<footer class="foot">
    <span>Parley. ${TAGLINE} ${NET.realValue ? "" : "This copy runs on a testnet. Nothing here has real value."}</span>
    <a href="${REPO}">Code on GitHub</a>
    <a href="${pageLink(NET.paths.parley)}">Programs on chain</a>
    <a href="${REPO}#the-two-proofs">How the proofs work</a>
  </footer>`;
}

export const STEP_NAMES = ["Post", "Offer", "Hand over", "Close", "Settle"];

// steps draws the five stages. `now` is the one in progress (5 = all done,
// -1 = none marked).
export function steps(now, notes = []) {
  return html`<div class="steps">${STEP_NAMES.map(
    (name, i) => html`<div class="${i < now ? "done" : i === now ? "now" : ""}">
      <span class="n">${i + 1}</span><b>${name}</b><span class="small quiet">${notes[i] || ""}</span>
    </div>`,
  )}</div>`;
}

export const bar = (w = 2) => html`<span class="bar w${w}" role="img" aria-label="sealed"></span>`;
export const tag = (text, tone = "") => html`<span class="tag ${tone}">${text}</span>`;

// who shows an address, short, with the whole of it on hover.
export const who = (address, me) => html`<span title="${address}">${shortAddr(address)}</span>${me && address === me ? html` ${tag("You", "won")}` : ""}`;

export function needWallet(what) {
  return html`<div class="sheet"><div class="head"><h3>Connect your wallet</h3></div><div class="body stack">
    <p>${what}</p>
    <p><button class="btn go" type="button" data-wallet>Connect wallet</button></p>
    <p class="small quiet">Parley uses the Adena wallet. It never sees your keys: every transaction is shown to you in the wallet first.</p>
  </div></div>`;
}
