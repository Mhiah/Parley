// Rules: the small programs that decide who may offer and how things are
// sealed, and your own settings for the two offer rules Parley starts with.
import { html, $, $$ } from "../ui/dom.js";
import { act } from "../ui/act.js";
import { NET, REPO, sourceLink } from "../config.js";
import * as chain from "../core/chain.js";
import * as actions from "../core/actions.js";
import { plural } from "../core/format.js";

export const key = "rules";
export const title = "Rules";

export async function load(ctx) {
  const d = { me: ctx.me, list: [], minimum: 1, done: 0 };
  if (ctx.me) [d.list, d.minimum, d.done] = await Promise.all([chain.approvedList(ctx.me), chain.minimumDeals(ctx.me), chain.completed(ctx.me)]);
  return d;
}

export const watch = (d) => `${d.list.join(",")}|${d.minimum}|${d.done}`;

const EXAMPLE = `package threedeals

import "${NET.paths.parley}"

func init(cur realm) {
    parley.RegisterOfferRule(cross(cur), Check)
}

// Only people with three finished deals may offer.
func Check(q parley.OfferQuery) bool {
    return parley.Completed(q.Filler) >= 3
}`;

export function view(d) {
  const connect = html`<p class="small quiet">Connect your wallet to see and change your own settings. <button class="btn slim" type="button" data-wallet>Connect wallet</button></p>`;
  return html`<main class="page">
    <h1>Rules</h1>
    <p style="margin-top: 12px; max-width: 760px; font-size: 19px;">A rule is a small program on chain. A request names the rules it uses, and anyone can write a new one. These are the ones Parley starts with.</p>
    <div class="cols even" style="margin-top: 30px; grid-template-columns: 1fr 1fr;">
      <div class="stack">
        <div class="sheet"><div class="head"><h3>Approved fillers</h3><a class="small end" href="${sourceLink(NET.paths.approved)}">Read the program</a></div><div class="body stack">
          <p>Only people on your list may offer on your requests that use this rule.</p>
          ${d.me
            ? html`${d.list.length
                ? html`<div class="scroll"><table>
                    <tr><th>On your list</th><th></th></tr>
                    ${d.list.map((a) => html`<tr><td style="overflow-wrap: anywhere;">${a}</td><td class="num" data-area><button class="btn slim" type="button" data-remove="${a}">Remove</button></td></tr>`)}
                  </table></div>`
                : html`<p class="quiet">Your list is empty.</p>`}
                <div data-area><div style="display: grid; grid-template-columns: 1fr auto; gap: 10px;"><div class="input soft"><input name="address" autocomplete="off" placeholder="Paste an address" aria-label="Address to approve"></div><button class="btn go" type="button" data-approve>Approve</button></div></div>`
            : connect}
        </div></div>

        <div class="sheet"><div class="head"><h3>Track record</h3><a class="small end" href="${sourceLink(NET.paths.trackrecord)}">Read the program</a></div><div class="body stack">
          <p>Only people who have finished paid deals on Parley may offer. Parley keeps the count, so nobody can type it in.</p>
          ${d.me
            ? html`<div data-area><div style="display: grid; grid-template-columns: 1fr 120px auto; gap: 10px; align-items: center;"><span>Finished deals you require</span><div class="input"><input name="minimum" inputmode="numeric" value="${d.minimum}" aria-label="Finished deals you require"></div><button class="btn" type="button" data-minimum>Save</button></div></div>
                <p class="small quiet">You have finished ${plural(d.done, "deal")} yourself. The count shows that deals were paid. It does not show who is honest.</p>`
            : html`${connect}<p class="small quiet">The count shows that deals were paid. It does not show who is honest.</p>`}
        </div></div>
      </div>

      <div class="stack">
        <div class="sheet"><div class="head"><h3>Zero-knowledge privacy rule</h3><a class="small end" href="${sourceLink(NET.paths.zkprivacy)}">Read the program</a></div><div class="body stack">
          <p>Decides how limits and offers are sealed, and checks the proofs about them. Every request uses a privacy rule.</p>
          <div class="rows" style="grid-template-columns: 170px 1fr;">
            <div class="k">When you post</div><div>Checks that offers can really be locked to your key.</div>
            <div class="k">At hand-over</div><div>Checks a proof that the locked copy holds what is behind the seal.</div>
            <div class="k">At closing</div><div>Checks one proof of which offer is best and whether it meets the limit.</div>
          </div>
          <div class="note warn"><p class="small">Its proving keys were made on one machine, for testing. Do not rely on them for anything of real value.</p></div>
        </div></div>

        <div class="sheet"><div class="head"><h3>Write your own</h3></div><div class="body stack">
          <p>An offer rule answers one question: may this person offer on this request? It registers itself once and can never be swapped for another.</p>
          <pre class="code">${EXAMPLE}</pre>
          <p><a class="btn" href="${REPO}#rules">Read the guide</a></p>
        </div></div>
      </div>
    </div>
  </main>`;
}

export function bind(root, d, ctx) {
  const again = () => ctx.refresh();
  const approve = $("[data-approve]", root);
  approve?.addEventListener("click", () =>
    act(
      approve,
      async () => {
        const a = $('input[name="address"]', root).value.trim();
        if (!/^g1[0-9a-z]{38}$/.test(a)) throw new Error("That is not a Gno address. It starts with g1 and is 40 characters long.");
        if (a === d.me) throw new Error("That is your own address. You cannot offer on your own requests.");
        if (d.list.includes(a)) throw new Error("That address is already on your list.");
        return actions.approve(a);
      },
      again,
    ),
  );
  for (const b of $$("[data-remove]", root)) b.addEventListener("click", () => act(b, async () => actions.unapprove(b.dataset.remove), again));
  const save = $("[data-minimum]", root);
  save?.addEventListener("click", () =>
    act(
      save,
      async () => {
        const n = Number($('input[name="minimum"]', root).value.trim());
        if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error("Enter a whole number from 1 to 1000.");
        return actions.setMinimumDeals(n);
      },
      again,
    ),
  );
}
