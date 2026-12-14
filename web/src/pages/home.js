// The front page: what Parley is, how a request goes, and the requests that
// are taking offers now.
import { html, $$ } from "../ui/dom.js";
import { bar, tag, icon } from "../ui/parts.js";
import * as chain from "../core/chain.js";
import * as clock from "../core/clock.js";
import { stage } from "../core/stage.js";
import { KINDS, kindName, span, plural } from "../core/format.js";

export const key = "requests";
export const title = "Parley";

export async function load(ctx) {
  const all = await chain.allRequests();
  if (all.length) clock.sync(all[0].req.now);
  const t = all.length ? all[0].req.now : clock.now();
  return { all: all.map((r) => ({ ...r, st: stage(r.req, r.offers, ctx.me, t) })), t };
}

export const watch = (d) => d.all.map((r) => `${r.req.id}:${r.req.status}:${r.st.step}:${r.offers.length}`).join("|");

function openRow({ req, offers }, t) {
  return html`<tr data-kind="${req.kind}">
    <td><b>${req.title}</b></td>
    <td><span class="kind k-${req.kind}">${kindName(req.kind)}</span></td>
    <td>${req.direction === 0 ? "Paying" : "Being paid"}</td>
    <td>${bar(2)}</td>
    <td><span class="fig">${offers.length}</span></td>
    <td>${span(req.offerEnd - t)}</td>
    <td class="num"><a class="btn slim" href="#/r/${req.id}">Open</a></td>
  </tr>`;
}

function otherRow({ req, st }) {
  return html`<tr data-kind="${req.kind}">
    <td><b>${req.title}</b></td>
    <td><span class="kind k-${req.kind}">${kindName(req.kind)}</span></td>
    <td>${tag(st.tag, st.tone)}</td>
    <td class="num"><a class="btn slim" href="#/r/${req.id}">Open</a></td>
  </tr>`;
}

// One of the five picture panels under "How a request goes".
const panel = (n, name, says, wide, picture) => html`<div class="tile ${wide ? "wide" : ""}">
  <div class="pic">${picture}</div>
  <div class="cap"><span class="n">${n}</span><h3>${name}</h3><p class="small quiet">${says}</p></div>
</div>`;

export function view(d) {
  const open = d.all.filter((r) => r.st.step === 1);
  const rest = d.all.filter((r) => r.st.step !== 1);
  const sealed = d.all.reduce((n, r) => n + r.offers.length, 0);
  const done = d.all.filter((r) => r.req.status === "settled").length;
  return html`<main class="page home">
    <div class="scene">
      <p class="live"><i></i>Live on testnet <span class="fig">${d.all.length}</span> ${d.all.length === 1 ? "request" : "requests"} so far</p>
      <h1>Programmable intents and privacy, <span>using ZK.</span></h1>

      <div class="art" aria-hidden="true">
        <div class="ring"></div>
        <div class="card c1"><span class="fig">g1x7…h2d</span>${icon("lock", 16)}${bar(2)}</div>
        <div class="card c2"><span class="fig">g1m9…2cv</span>${icon("lock", 16)}${bar(3)}</div>
        <div class="card win"><span class="fig">g1p4…9ae</span><b class="fig">3.1 GNOT</b>${tag("Best", "won")}</div>
        <div class="float f1">${icon("lock", 16)}<span>Limit</span>${bar(2)}</div>
        <div class="float f2">${icon("check", 16)}<span>One proof, checked on chain</span></div>
      </div>

      <div class="base">
        <div class="pitch">
          <p class="say">Agree a price without showing your limit. Post what you want and seal your limit. Other people send sealed offers. One proof picks the best one, and the offers that lose are never shown to anyone.</p>
          <p class="btnrow"><a class="btn go" href="#/post">Post a request</a><a class="btn" href="#open">See open requests</a></p>
        </div>
        <div class="tally">
          <div><span class="fig big">${open.length}</span><span class="quiet">taking offers now</span></div>
          <div><span class="fig big">${sealed}</span><span class="quiet">${sealed === 1 ? "sealed offer sent" : "sealed offers sent"}</span></div>
          <div><span class="fig big">${done}</span><span class="quiet">${done === 1 ? "deal done" : "deals done"}</span></div>
        </div>
      </div>
    </div>

    <div class="sechead"><h2>One request, seen two ways</h2><p class="quiet">The chain keeps the sealed side. Only the owner's device holds the open side.</p></div>
    <div class="stage" aria-label="An example request, as the chain shows it and as its owner sees it">
      <div class="win">
        <div class="winbar"><i></i><i></i><i></i><span class="fig">Request 1</span><b>Logo for a bakery</b><span class="end">${tag("Closed with a deal", "won")}</span></div>
        <div class="winbody">
          <div class="side">
            <p class="label">${icon("eye", 16)} What everyone sees on chain</p>
            <div class="rows">
              <div class="k">Ada pays at most</div><div>${bar(3)}</div>
              <div class="k">Offer from g1x7…h2d</div><div>${bar(2)}</div>
              <div class="k">Offer from g1p4…9ae</div><div><span class="mk">3.1 GNOT</span> &nbsp;won</div>
              <div class="k">Offer from g1m9…2cv</div><div>${bar(2)}</div>
            </div>
            <p class="small quiet">Ada's limit and the two offers that lost stay sealed for good.</p>
          </div>
          <div class="side own">
            <p class="label">${icon("key", 16)} What only Ada saw, on her device</p>
            <div class="offer"><span class="fig">g1x7…h2d</span><span class="mine">4.2 GNOT</span></div>
            <div class="offer best"><span class="fig">g1p4…9ae</span><span class="mine">3.1 GNOT</span>${tag("Best", "now")}</div>
            <div class="offer"><span class="fig">g1m9…2cv</span><span class="mine">4.9 GNOT</span></div>
            <div class="proof">${icon("check", 18)}<span><b>One proof</b> says the best offer is 3.1 GNOT and that it meets the limit.</span></div>
          </div>
        </div>
      </div>
    </div>

    <div class="sechead"><h2>How a request goes</h2><p class="quiet">Five steps. Each one is a transaction that a program on chain checks.</p></div>
    <div class="tiles">
      ${panel(1, "Post", "Say what you want. Your limit is sealed before it leaves your device.", true, html`<div class="flow">
        <span class="chip fig">5 GNOT</span>${icon("arrow", 18)}<span class="chip sealed">${icon("lock", 16)}${bar(2)}</span>
      </div>`)}
      ${panel(2, "Offer", "Each person sends one sealed offer. Nobody can read it, the owner included.", true, html`<div class="pile">
        <span class="chip sealed">${icon("seal", 16)}${bar(2)}</span><span class="chip sealed">${icon("seal", 16)}${bar(3)}</span><span class="chip sealed">${icon("seal", 16)}${bar(1)}</span>
      </div>`)}
      ${panel(3, "Hand over", "After offers close, each person hands the owner a locked copy.", false, html`<div class="flow">
        <span class="chip sealed">${icon("seal", 16)}</span>${icon("arrow", 18)}<span class="chip key">${icon("key", 16)}</span>
      </div>`)}
      ${panel(4, "Close", "The owner proves which offer is best and whether it meets the limit.", false, html`<div class="flow">
        <span class="chip proofchip">${icon("check", 16)}1 proof</span><span class="mk">3.1 GNOT</span>
      </div>`)}
      ${panel(5, "Settle", "The payment is held by the program until the deal is done.", false, html`<div class="flow">
        <span class="chip">Owner</span>${icon("arrow", 18)}<span class="chip held">${icon("coins", 16)}Held</span>${icon("arrow", 18)}<span class="chip">Winner</span>
      </div>`)}
    </div>

    <div class="listhead" id="open"><h2>Open requests</h2><span class="quiet">${open.length} taking offers now</span>
      <span class="choice" role="group" aria-label="Kind">
        <label><input class="sr" type="radio" name="kind" value="" checked><span>All</span></label>
        ${KINDS.map(([id, name]) => html`<label><input class="sr" type="radio" name="kind" value="${id}"><span>${name === "Job" ? "Jobs" : name === "Swap" ? "Swaps" : name}</span></label>`)}
      </span>
    </div>
    <div class="sheet" style="margin-top: 20px;"><div class="body tablebody scroll">
      ${open.length
        ? html`<table data-list>
            <tr><th>Request</th><th>Kind</th><th>The owner is</th><th>Limit</th><th>Offers</th><th>Offers close in</th><th></th></tr>
            ${open.map((r) => openRow(r, d.t))}
          </table>`
        : ""}
      <p class="empty" data-none ${open.length ? html`hidden` : ""}>No request of this kind is taking offers right now. <a href="#/post">Post one</a>.</p>
    </div></div>

    ${rest.length
      ? html`<div class="listhead" style="margin-top: 56px;"><h2>Past the offer stage</h2><span class="quiet">${plural(rest.length, "request")}</span></div>
          <div class="sheet" style="margin-top: 20px;"><div class="body tablebody scroll">
            <table data-list>
              <tr><th>Request</th><th>Kind</th><th>Where it stands</th><th></th></tr>
              ${rest.map(otherRow)}
            </table>
          </div></div>`
      : ""}

    <div class="band">
      <div><h2>Post a request in one transaction.</h2><p class="quiet">Your limit never leaves this device. Only its seal goes on chain.</p></div>
      <a class="btn go" href="#/post">Post a request</a>
    </div>
  </main>`;
}

export function bind(root) {
  const apply = (kind) => {
    for (const table of $$("table[data-list]", root)) {
      let shown = 0;
      for (const tr of $$("tr[data-kind]", table)) {
        tr.hidden = !!kind && tr.dataset.kind !== kind;
        if (!tr.hidden) shown++;
      }
      const none = table.parentElement.querySelector("[data-none]");
      if (none) none.hidden = shown > 0;
      table.hidden = shown === 0;
    }
  };
  for (const input of $$('input[name="kind"]', root)) input.addEventListener("change", () => apply(input.value));
}
