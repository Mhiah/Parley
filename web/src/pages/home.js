// The front page: what Parley is, how a request goes, and the requests that
// are taking offers now.
import { html, $$ } from "../ui/dom.js";
import { steps, bar, tag } from "../ui/parts.js";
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
    <td>${kindName(req.kind)}</td>
    <td>${req.direction === 0 ? "Paying" : "Being paid"}</td>
    <td>${bar(2)}</td>
    <td>${offers.length}</td>
    <td>${span(req.offerEnd - t)}</td>
    <td class="num"><a class="btn slim" href="#/r/${req.id}">Open</a></td>
  </tr>`;
}

function otherRow({ req, st }) {
  return html`<tr data-kind="${req.kind}">
    <td><b>${req.title}</b></td>
    <td>${kindName(req.kind)}</td>
    <td>${tag(st.tag, st.tone)}</td>
    <td class="num"><a class="btn slim" href="#/r/${req.id}">Open</a></td>
  </tr>`;
}

export function view(d) {
  const open = d.all.filter((r) => r.st.step === 1);
  const rest = d.all.filter((r) => r.st.step !== 1);
  return html`<main class="page">
    <div class="hero">
      <div>
        <h1>Agree a price without showing your limit.</h1>
        <p class="say">Post what you want and seal your limit. Other people send sealed offers. One proof picks the best one, and the offers that lose are never shown to anyone.</p>
        <p class="btnrow" style="margin-top: 34px;"><a class="btn go" href="#/post">Post a request</a><a class="btn" href="#open">See open requests</a></p>
      </div>
      <div>
        <div class="sheet">
          <div class="head"><span class="no">Example</span><h3>Logo for a bakery</h3><span class="end">${tag("Closed with a deal", "won")}</span></div>
          <div class="body"><div class="rows">
            <div class="k">Ada pays at most</div><div>${bar(3)}</div>
            <div class="k">Offer from g1x7…h2d</div><div>${bar(2)}</div>
            <div class="k">Offer from g1p4…9ae</div><div><span class="mk">3.1 GNOT</span> &nbsp;won</div>
            <div class="k">Offer from g1m9…2cv</div><div>${bar(2)}</div>
          </div></div>
        </div>
        <p class="small quiet" style="margin-top: 14px; max-width: 520px;">This is everything the chain shows after closing. Ada's limit and the two offers that lost stay sealed for good.</p>
      </div>
    </div>

    <h2>How a request goes</h2>
    <div style="margin-top: 18px;">${steps(-1, [
      "Say what you want. Your limit is sealed before it leaves your device.",
      "Each person sends one sealed offer. Nobody can read it, the owner included.",
      "After offers close, each person hands the owner a locked copy.",
      "The owner proves which offer is best and whether it meets the limit.",
      "The payment is held by the program until the deal is done.",
    ])}</div>

    <div class="listhead" id="open"><h2>Open requests</h2><span class="quiet">${open.length} taking offers now</span>
      <span class="choice" role="group" aria-label="Kind">
        <label><input class="sr" type="radio" name="kind" value="" checked><span>All</span></label>
        ${KINDS.map(([id, name]) => html`<label><input class="sr" type="radio" name="kind" value="${id}"><span>${name === "Job" ? "Jobs" : name === "Swap" ? "Swaps" : name}</span></label>`)}
      </span>
    </div>
    <div class="sheet" style="margin-top: 18px;"><div class="body tablebody scroll">
      ${open.length
        ? html`<table data-list>
            <tr><th>Request</th><th>Kind</th><th>The owner is</th><th>Limit</th><th>Offers</th><th>Offers close in</th><th></th></tr>
            ${open.map((r) => openRow(r, d.t))}
          </table>`
        : ""}
      <p class="empty" data-none ${open.length ? html`hidden` : ""}>No request of this kind is taking offers right now. <a href="#/post">Post one</a>.</p>
    </div></div>

    ${rest.length
      ? html`<div class="listhead" style="margin-top: 44px;"><h2>Past the offer stage</h2><span class="quiet">${plural(rest.length, "request")}</span></div>
          <div class="sheet" style="margin-top: 18px;"><div class="body tablebody scroll">
            <table data-list>
              <tr><th>Request</th><th>Kind</th><th>Where it stands</th><th></th></tr>
              ${rest.map(otherRow)}
            </table>
          </div></div>`
      : ""}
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
