// Your desk: what is waiting on you, your offers and requests, what you can
// withdraw, and the secrets this browser holds for you.
import { html, $, download, pickFile } from "../ui/dom.js";
import { bar, tag, needWallet } from "../ui/parts.js";
import { act } from "../ui/act.js";
import * as chain from "../core/chain.js";
import * as clock from "../core/clock.js";
import * as actions from "../core/actions.js";
import * as secrets from "../core/secrets.js";
import { stage, TASKS } from "../core/stage.js";
import { gnot, units, when, plural } from "../core/format.js";
import { secretFileName } from "./post.js";

export const key = "desk";
export const title = "Your desk";

export async function load(ctx) {
  const d = { me: ctx.me, kept: secrets.counts() };
  if (!ctx.me) return d;
  const all = await chain.allRequests();
  const t = all.length ? all[0].req.now : clock.now();
  if (all.length) clock.sync(t);
  d.mine = all
    .map((r) => ({ ...r, st: stage(r.req, r.offers, ctx.me, t) }))
    .filter((r) => r.st.role !== "visitor");
  const tokenKeys = [...new Set(all.map((r) => r.req.token).filter(Boolean))];
  const [coins, tokens] = await Promise.all([
    chain.creditOf(ctx.me),
    Promise.all(
      tokenKeys.map(async (k) => {
        const [amount, tk] = await Promise.all([chain.tokenCreditOf(ctx.me, k), chain.token(k).catch(() => null)]);
        return { key: k, amount, tk };
      }),
    ),
  ]);
  d.coins = coins;
  d.tokens = tokens.filter((x) => x.amount > 0n);
  return d;
}

export const watch = (d) => (d.me ? `${d.coins}|${d.tokens.map((x) => x.amount).join(",")}|${d.mine.map((r) => `${r.req.id}:${r.req.status}:${r.st.step}:${r.st.task?.id || ""}`).join("|")}` : "");

function secretsCard(d) {
  const { limits, offers } = d.kept;
  return html`<div class="sheet"><div class="head"><h3>Secrets on this device</h3></div><div class="body stack" data-area>
    <p class="small">${limits + offers
      ? `${plural(limits, "request secret")} and ${plural(offers, "offer price")} are saved in this browser. They are what let you close requests and hand over offers.`
      : "Nothing is saved in this browser yet. Posting a request or sending an offer saves its secret here."}</p>
    <div class="note warn"><p class="small">Clearing this browser's data deletes them. Keep a copy somewhere safe.</p></div>
    <p class="btnrow"><button class="btn slim" type="button" data-copy ${limits + offers ? "" : html`disabled`}>Download a copy</button><button class="btn slim" type="button" data-restore>Restore from a copy</button></p>
  </div></div>`;
}

export function view(d) {
  if (!d.me) {
    return html`<main class="page"><h1>Your desk</h1>
      <div class="cols" style="margin-top: 30px;">
        ${needWallet("Your desk shows the requests and offers of the account in your wallet, and what it can withdraw.")}
        ${secretsCard(d)}
      </div></main>`;
  }
  const tasks = d.mine.filter((r) => r.st.task);
  const offered = d.mine.filter((r) => r.st.myOffer);
  const owned = d.mine.filter((r) => r.st.role === "owner");
  const nothing = d.coins === 0n && d.tokens.length === 0;

  const taskRow = ({ req, offers, st }) => {
    const urgent = st.task.id === "handover" || st.task.id === "close";
    const label = st.task.id === "deliver" ? "Deliver the token" : st.task.id === "fund" ? `Pay ${gnot(req.amount)}` : TASKS[st.task.id];
    const short = { handover: "Hand over", close: "Close", fund: "Pay", deliver: "Deliver", release: "Release", claim: "Claim" }[st.task.id];
    return html`<tr>
      <td><b>${label}</b><div class="small quiet">Request ${req.id}, ${req.title}${st.task.id === "close" ? `. ${req.handed} of ${offers.length} offers handed over.` : ""}</div></td>
      <td>${st.task.by ? tag(`By ${when(st.task.by)}`, urgent ? "late" : "") : ""}</td>
      <td class="num"><a class="btn slim go" href="#/r/${req.id}">${short}</a></td>
    </tr>`;
  };

  const offerRow = ({ req, st }) => {
    const kept = secrets.offerFor(st.myOffer.seal);
    const closed = req.status !== "open";
    return html`<tr>
      <td><a href="#/r/${req.id}">${req.id}, ${req.title}</a></td>
      <td>${kept ? (st.iWon ? gnot(kept.amount) : html`<span class="mine">${gnot(kept.amount)}</span>`) : html`<span class="quiet">not on this device</span>`}</td>
      <td>${st.iWon ? html`<span class="mk">${gnot(req.amount)}</span>` : bar(2)}</td>
      <td>${st.iWon ? tag("Won", "won") : closed ? html`<span class="quiet">${req.winner >= 0 ? "Did not win. Still sealed." : st.tag}</span>` : st.task ? `${TASKS[st.task.id]} by ${when(st.task.by)}` : html`<span class="quiet">${st.tag}</span>`}</td>
    </tr>`;
  };

  const ownRow = ({ req, st }) => {
    const kept = secrets.limitFor(req.sealed);
    return html`<tr>
      <td><a href="#/r/${req.id}">${req.id}, ${req.title}</a></td>
      <td>${kept ? html`<span class="mine">${gnot(kept.limit)}</span>` : html`<span class="quiet">not on this device</span>`}</td>
      <td>${bar(2)}</td>
      <td>${req.status === "settled" ? html`<span class="quiet">Settled at <span class="mk">${gnot(req.amount)}</span></span>` : st.task ? st.tag : html`<span class="quiet">${st.tag}</span>`}</td>
    </tr>`;
  };

  return html`<main class="page">
    <h1>Your desk</h1>
    <div class="cols" style="margin-top: 30px;">
      <div class="stack">
        <div class="sheet"><div class="head"><h3>Waiting on you</h3><span class="quiet">${tasks.length ? plural(tasks.length, "thing") : "Nothing"}</span></div>
          ${tasks.length ? html`<div class="body tablebody scroll"><table>${tasks.map(taskRow)}</table></div>` : html`<div class="body"><p class="quiet">Nothing needs you right now.</p></div>`}</div>

        <div class="sheet"><div class="head"><h3>Your offers</h3></div>
          ${offered.length
            ? html`<div class="body tablebody scroll"><table><tr><th>Request</th><th>Your offer</th><th>On chain</th><th>Stage</th></tr>${offered.map(offerRow)}</table></div>`
            : html`<div class="body"><p class="quiet">You have not sent an offer from this account. <a href="#/">See open requests</a>.</p></div>`}</div>

        <div class="sheet"><div class="head"><h3>Your requests</h3></div>
          ${owned.length
            ? html`<div class="body tablebody scroll"><table><tr><th>Request</th><th>Your limit</th><th>On chain</th><th>Stage</th></tr>${owned.map(ownRow)}</table></div>`
            : html`<div class="body"><p class="quiet">You have not posted a request from this account. <a href="#/post">Post one</a>.</p></div>`}</div>
      </div>

      <div class="stack">
        <div class="sheet"><div class="head"><h3>Ready to withdraw</h3></div><div class="body stack" data-area>
          ${nothing
            ? html`<p class="quiet">Nothing is waiting for you.</p>`
            : html`<div class="rows" style="grid-template-columns: 1fr auto;">
                ${d.coins > 0n ? html`<div>GNOT</div><div><b>${units(d.coins, 6)}</b></div>` : ""}
                ${d.tokens.map((x) => html`<div>${x.tk?.symbol || x.key}</div><div><b>${units(x.amount, x.tk?.decimals ?? 0)}</b></div>`)}
              </div>
              <p><button class="btn go" type="button" data-withdraw>${d.coins > 0n && d.tokens.length ? "Withdraw both in one transaction" : "Withdraw"}</button></p>`}
          <p class="small quiet">Payments, tokens and returned deposits wait here until you take them. Only you can.</p>
        </div></div>
        ${secretsCard(d)}
      </div>
    </div>
  </main>`;
}

export function bind(root, d, ctx) {
  const w = $("[data-withdraw]", root);
  if (w) w.addEventListener("click", () => act(w, async () => actions.withdraw({ coins: d.coins > 0n, tokens: d.tokens.map((x) => x.key) }), () => ctx.refresh()));

  const area = $("[data-copy]", root)?.closest("[data-area]");
  const say = (text, tone = "") => {
    let line = area.querySelector(":scope > .status");
    if (!line) {
      line = document.createElement("p");
      line.setAttribute("role", "status");
      area.appendChild(line);
    }
    line.className = `status small ${tone}`;
    line.textContent = text;
  };
  $("[data-copy]", root)?.addEventListener("click", () => {
    download(secretFileName(), secrets.exportCopy());
    say("Downloaded. Keep the file somewhere only you can reach.", "good");
  });
  $("[data-restore]", root)?.addEventListener("click", async () => {
    const text = await pickFile();
    if (text == null) return;
    try {
      const added = secrets.importCopy(text);
      await ctx.refresh();
      // The page was drawn again; say it on the new one.
      const fresh = document.querySelector("[data-copy]")?.closest("[data-area]");
      if (fresh) {
        const line = document.createElement("p");
        line.className = "status small good";
        line.setAttribute("role", "status");
        line.textContent = added ? `Restored. ${plural(added, "new secret")} added to this browser.` : "Restored. This browser already had everything in that file.";
        fresh.appendChild(line);
      }
    } catch (e) {
      say(e.message, "bad");
    }
  });
}
