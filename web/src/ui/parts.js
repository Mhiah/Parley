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
    <p class="small quiet">Use the Adena wallet on a computer, or a key kept on this device, which also works on a phone. Every transaction is shown to you before it is signed.</p>
  </div></div>`;
}

// Small line drawings, drawn in the colour of the text around them.
const ICONS = {
  lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  seal: '<rect x="4" y="6" width="16" height="12" rx="2.5"/><path d="M4.5 8 12 13l7.5-5"/>',
  key: '<circle cx="8" cy="15" r="3.5"/><path d="m10.5 12.5 8.5-8.5M16 7l2.5 2.5M13.5 9.500l2 2"/>',
  check: '<path d="M12 3 5 6v5.5c0 4.200 2.900 7.400 7 9.500 4.100-2.100 7-5.300 7-9.500V6z"/><path d="m9 12 2.200 2.200L15.500 10"/>',
  coins: '<ellipse cx="9" cy="8" rx="5.5" ry="3"/><path d="M3.5 8v4c0 1.700 2.500 3 5.500 3"/><ellipse cx="15" cy="14.500" rx="5.5" ry="3"/><path d="M9.5 14.500v3c0 1.700 2.500 3 5.500 3s5.500-1.300 5.500-3v-3"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5.5 15H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.500 1.500 0 0 1 5 4h8a1.500 1.500 0 0 1 1.500 1.500V6"/>',
  eye: '<path d="M2.5 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
};
export const icon = (name, size = 20) =>
  html([`<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`]);
