// One request: what is public about it, and the one thing it is waiting for
// from the person looking at it.
import { html, $ } from "../ui/dom.js";
import { steps, bar, tag, who } from "../ui/parts.js";
import { act } from "../ui/act.js";
import { NET, sourceLink } from "../config.js";
import * as chain from "../core/chain.js";
import * as clock from "../core/clock.js";
import * as actions from "../core/actions.js";
import * as secrets from "../core/secrets.js";
import { stage } from "../core/stage.js";
import { gnot, parseGnot, units, when, span, kindName, plural } from "../core/format.js";

export const key = "requests";
export const title = (d) => (d?.req ? d.req.title : "Request");

export async function load(ctx, id) {
  const { req, offers } = await chain.requestWithOffers(Number(id), { fresh: true });
  clock.sync(req.now);
  const d = { req, offers, me: ctx.me, t: req.now, token: null, held: null, balance: null, read: null, mySecret: null };
  d.st = stage(req, offers, ctx.me, req.now);
  if (req.token) d.token = await chain.token(req.token).catch(() => null);
  if (ctx.me) {
    const wants = [chain.balance(ctx.me).catch(() => null)];
    if (d.token && d.st.task?.id === "deliver") wants.push(chain.tokenBalance(req.token, ctx.me).catch(() => null));
    [d.balance, d.held = null] = await Promise.all(wants);
  }
  // Amounts that only this device can show.
  if (d.st.role === "owner") d.read = actions.readOffers(req, offers);
  if (d.st.myOffer) d.mySecret = secrets.offerFor(d.st.myOffer.seal);
  return d;
}

export const watch = (d) => `${d.req.status}:${d.st.step}:${d.offers.length}:${d.req.handed}:${d.st.task?.id || ""}:${d.st.can.join(",")}`;

// When to look at the chain again without being asked: just after the next
// deadline passes.
export function nextLook(d) {
  const ends = [d.req.offerEnd, d.req.handEnd, d.req.proofEnd, d.req.fundEnd, d.req.confirmEnd].filter((e) => e > d.t);
  return ends.length ? Math.min(...ends) : null;
}

const RULE_NAMES = () => ({
  [NET.paths.approved]: "People the owner approved.",
  [NET.paths.trackrecord]: "People who have finished deals here.",
});

const tokenAmount = (d) => (d.token ? `${units(d.req.tokenAmount, d.token.decimals)} ${d.token.symbol}` : "the token");

function stepNotes(d) {
  const { req, offers, st } = d;
  const closed = st.step > 3 || ["no deal", "no offers", "settled", "refunded", "defaulted"].includes(req.status);
  return [
    `Posted ${when(req.postedAt)}`,
    st.step <= 1 ? `Until ${when(req.offerEnd)}` : `Closed ${when(req.offerEnd)}`,
    st.step < 2 ? `Until ${when(req.handEnd)}` : `${req.handed} of ${offers.length} handed over`,
    req.status === "matched" || req.status === "funded" || req.status === "settled" || req.status === "refunded" || req.status === "defaulted"
      ? "Closed with a deal"
      : req.status === "no deal"
        ? "Closed with no deal"
        : req.status === "no offers"
          ? "Ended with no offers"
          : req.status === "expired"
            ? "Never closed"
            : req.status === "cancelled"
              ? ""
              : `By ${when(req.proofEnd)}`,
    req.status === "matched"
      ? `Pay by ${when(req.fundEnd)}`
      : req.status === "funded"
        ? st.byDelivery
          ? `Deliver by ${when(req.confirmEnd)}`
          : `Release by ${when(req.confirmEnd)}`
        : req.status === "settled"
          ? "Done"
          : closed
            ? ""
            : "",
  ];
}

function facts(d) {
  const { req, st } = d;
  const paying = req.direction === 0;
  const names = RULE_NAMES();
  const dealt = req.status === "matched" || req.status === "funded" || req.status === "settled" || req.status === "refunded" || req.status === "defaulted";
  return html`<div class="sheet"><div class="head"><span class="no">Request ${req.id}</span><h3>${kindName(req.kind)}</h3></div><div class="body">
    <div class="rows">
      <div class="k">Posted by</div><div>${who(req.owner, d.me)}</div>
      ${req.token
        ? html`<div class="k">The swap</div><div>${paying ? `The owner pays GNOT for ${tokenAmount(d)}. The winner delivers it.` : `The owner sells ${tokenAmount(d)} for GNOT. ${req.tokensHeld > 0 ? "It is locked in Parley." : ""}`}</div>`
        : html`<div class="k">The owner is</div><div>${paying ? "Paying. The lowest offer is best." : "Being paid. The highest offer is best."}</div>`}
      <div class="k">${paying ? "The most they will pay" : "The least they will take"}</div><div>${d.read ? html`<span class="mine">${gnot(d.read.limit)}</span> &nbsp;<span class="small quiet">only you see this</span>` : html`${bar(3)} &nbsp;<span class="small quiet">sealed, and it stays sealed</span>`}</div>
      ${dealt
        ? html`<div class="k">Winning amount</div><div><span class="mk">${gnot(req.amount)}</span>${req.status === "funded" ? "  locked in Parley" : ""}</div>
            <div class="k">Winner</div><div>${who(st.winner, d.me)}</div>`
        : ""}
      <div class="k">Deposit with each offer</div><div>${gnot(req.offerDeposit)}</div>
      ${req.ownerDeposit > 0 ? html`<div class="k">The owner's deposit</div><div>${gnot(req.ownerDeposit)}</div>` : ""}
      <div class="k">Who may offer</div><div>${req.offerRules.length
        ? req.offerRules.map((p, i) => html`${i ? html`<br>` : ""}${names[p] || p} <a href="${sourceLink(p)}">Read the rule</a>`)
        : "Anyone."}</div>
      <div class="k">How it is sealed</div><div>${req.privacyRule === NET.paths.zkprivacy ? "Zero-knowledge privacy rule." : req.privacyRule} <a href="${sourceLink(req.privacyRule)}">Read the rule</a></div>
    </div></div></div>`;
}

function offersTable(d) {
  const { req, offers, st, t } = d;
  const open = req.status === "open";
  const dealt = req.winner >= 0 && !open;
  const row = (o) => {
    const won = dealt && o.index === req.winner;
    const seen = d.read?.slots[o.index];
    const mineHere = d.me && o.filler === d.me && d.mySecret;
    const amount = won
      ? html`<span class="mk">${gnot(req.amount)}</span>`
      : seen
        ? html`<span class="mine">${gnot(seen.amount)}</span>${open && d.read.best.meets && d.read.best.winner === o.index && st.task?.id === "close" ? html` &nbsp;${tag("Best", "now")}` : ""}`
        : mineHere
          ? html`<span class="mine">${gnot(d.mySecret.amount)}</span>`
          : bar(2);
    const state = won
      ? tag("Won", "won")
      : o.handed
        ? open
          ? html`<span class="quiet">Handed over</span>`
          : html`<span class="quiet">Sealed, handed to the owner</span>`
        : t >= req.handEnd || !open
          ? html`${tag("Not handed over", "late")}${st.role === "owner" && open ? html` <span class="small quiet">&nbsp;Their deposit goes to you.</span>` : ""}`
          : html`<span class="quiet">Sealed</span>`;
    return html`<tr><td>${o.index}</td><td>${who(o.filler, d.me)}</td><td>${amount}</td><td>${state}</td></tr>`;
  };
  return html`<div class="sheet"><div class="head"><h3>${d.read && offers.some((o) => o.handed) ? "Offers, as only you see them" : "Offers"}</h3><span class="quiet">${offers.length ? `${offers.length} ${open && t < req.offerEnd ? "so far, " : ""}of 32 at most` : "None yet"}</span></div>
    ${offers.length
      ? html`<div class="body tablebody scroll"><table>
          <tr><th>Slot</th><th>From</th><th>Offer</th><th>State</th></tr>
          ${offers.map(row)}
        </table></div>`
      : html`<div class="body"><p class="quiet">Each person can send one sealed offer while offers are open.</p></div>`}
  </div>`;
}

// ---- the panel on the right: the one thing to do ----

const panel = (heading, body) => html`<div class="sheet"><div class="head"><h3>${heading}</h3></div><div class="body stack">${body}</div></div>`;
const button = (id, text, go = true) => html`<div data-area><button class="btn ${go ? "go" : ""}" type="button" data-do="${id}">${text}</button></div>`;

function offerPanel(d) {
  const { req } = d;
  const paying = req.direction === 0;
  return panel(
    "Send a sealed offer",
    html`<label class="field"><span>Your price</span><div class="input"><input name="price" inputmode="decimal" autocomplete="off" placeholder="3.1"><b>GNOT</b></div>
        <em>${bar(2)}&nbsp; is what goes on chain.</em><span class="err" data-err="price"></span></label>
      <p class="small quiet">${paying ? "The owner is paying, so the lowest price wins." : "The owner is being paid, so the highest price wins."}${req.token ? (paying ? ` If you win, you deliver ${tokenAmount(d)} and are paid in the same step.` : ` If you win, you pay your price and get ${tokenAmount(d)} in the same step.`) : ""}</p>
      <div class="note"><b>Who can read it</b>
        <p class="small" style="margin-top: 6px;">Nobody while offers are open, the owner included. After offers close, the owner only. If you don't win, your price is never shown to anyone else.</p></div>
      <div class="note warn"><b>You come back once</b>
        <p class="small" style="margin-top: 6px;">After ${when(req.offerEnd)} you hand the owner a locked copy of this offer. You have ${span(req.handEnd - req.offerEnd)}. If you don't, you lose your ${gnot(req.offerDeposit)} deposit.</p></div>
      ${button("offer", d.me ? "Seal and send offer" : "Connect wallet to offer")}
      <p class="small quiet">One transaction in your wallet, carrying your ${gnot(req.offerDeposit)} deposit. Your price is saved in this browser so you can hand it over later.</p>`,
  );
}

function closePanel(d) {
  const { req, offers, read } = d;
  if (req.handed === 0) {
    return panel(
      "Close the request",
      html`<p>${offers.length ? "Nobody handed over an offer." : "Nobody sent an offer."} Closing ends the request and returns your ${gnot(req.ownerDeposit)} deposit${offers.length ? ", with the deposits of the offers that were not handed over" : ""}.</p>
        ${button("close", "Close the request")}
        <p class="small quiet">One transaction in your wallet. No proof is needed. Close by ${when(req.proofEnd)}.</p>`,
    );
  }
  if (!read) {
    return panel(
      "Close with one proof",
      html`<div class="note warn"><b>This browser does not have this request's secret.</b>
          <p class="small" style="margin-top: 6px;">Without it the offers cannot be read and the request cannot be closed. Restore your secret file on <a href="#/desk">Your desk</a>, then come back. Close by ${when(req.proofEnd)}, or you lose your deposit.</p></div>`,
    );
  }
  const best = read.best;
  const sealedRows = offers.filter((o) => o.handed && !(best.meets && o.index === best.winner));
  return panel(
    "Close with one proof",
    html`${best.meets
        ? html`<div class="note pub"><b>Closing makes these public</b>
            <div class="rows" style="grid-template-columns: 150px 1fr; margin-top: 6px;">
              <div class="k">Winner</div><div>${who(offers[best.winner].filler)}</div>
              <div class="k">Winning amount</div><div><span class="mk">${gnot(best.amount)}</span></div>
            </div></div>`
        : html`<div class="note"><b>There is no deal</b>
            <p class="small" style="margin-top: 6px;">The best offer does not meet your limit. Closing says only that. No amount and no winner is shown.</p></div>`}
      <div class="note"><b>These stay sealed for good</b>
        <div class="rows" style="grid-template-columns: 150px 1fr; margin-top: 6px;">
          <div class="k">Your limit</div><div>${bar(2)}</div>
          ${sealedRows.map((o) => html`<div class="k">Slot ${o.index}'s offer</div><div>${bar(2)}</div>`)}
        </div></div>
      ${button("close", "Close with one proof")}
      <p class="small quiet">The proof is made on this device and takes a few seconds. Then you confirm one transaction. It cannot name any winner but the best offer, or any amount but its own. Close by ${when(req.proofEnd)}.</p>`,
  );
}

function deliverPanel(d) {
  const { req } = d;
  const isTest = req.token === NET.testTokenKey;
  const short = d.held !== null && d.held < BigInt(req.tokenAmount);
  const sym = d.token?.symbol || "tokens";
  let n = 0;
  return panel(
    "Deliver in one transaction",
    html`<p class="small">Your wallet will show one transaction with these calls. They all happen, or none of them do.</p>
      <div>
        ${isTest
          ? html`<label class="opt"><input class="sr" type="checkbox" name="faucet" ${short ? html`checked` : ""}><span class="box"></span><div><b>Get 1,000 ${sym} from the faucet</b><div class="small quiet">${d.held !== null ? `You hold ${units(d.held, d.token.decimals)} ${sym}. ` : ""}Untick this if you already have enough.</div></div></label>`
          : ""}
        <div class="opt"><span class="box on"></span><div><b>Let Parley take ${tokenAmount(d)}</b><div class="small quiet">Exactly the amount this request asks for, and no more.</div></div></div>
        <div class="opt"><span class="box on"></span><div><b>Deliver</b><div class="small quiet">Parley takes the ${tokenAmount(d)} for the owner and pays you in the same step.</div></div></div>
      </div>
      ${!isTest && short ? html`<div class="note warn"><p class="small">You hold ${units(d.held, d.token.decimals)} ${sym}, which is less than this request asks for. Get the rest before you deliver.</p></div>` : ""}
      <div class="note pub"><b>You receive</b>
        <p class="small" style="margin-top: 4px;">${gnot(req.amount)}, and your ${gnot(req.offerDeposit)} deposit back. Both are ready to withdraw straight away.</p></div>
      ${button("deliver", `Deliver ${tokenAmount(d)}`)}
      <p class="small quiet">Deliver by ${when(req.confirmEnd)}. After that the owner can take the payment back, with your deposit.</p>`,
  );
}

function rightPanel(d) {
  const { req, offers, st, t } = d;
  const task = st.task?.id;
  const paying = req.direction === 0;

  if (task === "close") return closePanel(d);
  if (task === "deliver") return html`${deliverPanel(d)}`;

  if (task === "handover") {
    return panel(
      "Hand over your offer",
      html`<p>Offers are closed. Hand the owner a locked copy of yours, with a proof that it holds the price behind your seal.</p>
        ${d.mySecret
          ? html`<div class="rows" style="grid-template-columns: 150px 1fr;"><div class="k">Your price</div><div><span class="mine">${gnot(d.mySecret.amount)}</span></div><div class="k">On chain</div><div>${bar(2)}</div></div>`
          : html`<div class="note warn"><b>This browser does not have the price behind your offer.</b><p class="small" style="margin-top: 6px;">Restore your secret file on <a href="#/desk">Your desk</a>, then come back.</p></div>`}
        <div class="note"><b>Who can read it</b><p class="small" style="margin-top: 6px;">The owner only. The copy is locked to the owner's key, and the chain checks your proof without learning the price.</p></div>
        ${d.mySecret ? button("handover", "Hand over") : ""}
        <p class="small quiet">The proof is made on this device and takes a few seconds. Hand over by ${when(req.handEnd)}, or you lose your ${gnot(req.offerDeposit)} deposit.</p>`,
    );
  }

  if (task === "fund") {
    if (st.tokensLocked) {
      return panel(
        "Pay and take the tokens",
        html`<p>You won at <span class="mk">${gnot(req.amount)}</span>. Paying is the whole settlement: the owner gets your payment and you get ${tokenAmount(d)} in the same step.</p>
          ${button("fund", `Pay ${gnot(req.amount)}`)}
          <p class="small quiet">One transaction in your wallet, carrying ${gnot(req.amount)}. Pay by ${when(req.fundEnd)}, or you lose your ${gnot(req.offerDeposit)} deposit. Your deposit comes back when you pay.</p>`,
      );
    }
    return panel(
      "Lock the payment",
      html`<p>There is a deal at <span class="mk">${gnot(req.amount)}</span>. Lock the payment in Parley. ${st.byDelivery ? `It is paid to the winner in the same step they deliver ${tokenAmount(d)}.` : "It stays there until you release it to the other side."}</p>
        ${button("fund", `Lock ${gnot(req.amount)}`)}
        <p class="small quiet">One transaction in your wallet, carrying ${gnot(req.amount)}. Pay by ${when(req.fundEnd)}, or you lose your deposit.</p>`,
    );
  }

  if (task === "release") {
    return panel(
      "Release the payment",
      html`<p><span class="mk">${gnot(req.amount)}</span> is locked in Parley for ${who(st.payee)}. Release it when the work is done.</p>
        ${button("release", `Release ${gnot(req.amount)}`)}
        <p class="small quiet">Releasing also returns both deposits. If you do nothing, the other side can claim the payment after ${when(req.confirmEnd)}.</p>`,
    );
  }

  if (task === "claim") {
    return panel(
      "Claim the payment",
      html`<p>The payer did not release the payment in time. You can take the <span class="mk">${gnot(req.amount)}</span> now.</p>
        ${button("claim", `Claim ${gnot(req.amount)}`)}
        ${st.can.includes("refund") ? html`<p class="small quiet">Or give the payment back to the payer:</p>${button("refund", "Give the payment back", false)}` : ""}`,
    );
  }

  if (st.can.includes("offer") || (!d.me && req.status === "open" && t < req.offerEnd && offers.length < 32)) return offerPanel(d);

  if (st.can.includes("expire")) {
    return panel(
      "Anyone can end this request",
      html`<p>The owner did not close it by ${when(req.proofEnd)}. ${req.handed > 0 ? "Ending it gives the owner's deposit, and the deposit of any offer that was not handed over, to the people who handed theirs over." : "Nobody handed over an offer, so ending it returns the deposits to the owner."}</p>
        ${button("expire", d.me ? "End the request" : "Connect wallet to end it")}`,
    );
  }
  if (st.can.includes("default")) {
    return panel(
      "Anyone can end this request",
      html`<p>${req.status === "matched" ? `The payer did not pay by ${when(req.fundEnd)}.` : `The winner did not deliver by ${when(req.confirmEnd)}.`} ${req.status === "matched" ? "Ending it gives the payer's deposit to the other side, whose own deposit comes back." : "Ending it returns the payment to the owner, with both deposits."}</p>
        ${button("default", d.me ? "End the request" : "Connect wallet to end it")}`,
    );
  }

  if (req.status === "open" && st.role === "owner") {
    const kept = !!secrets.limitFor(req.sealed);
    const warn = kept
      ? ""
      : html`<div class="note warn"><b>This browser does not have this request's secret.</b><p class="small" style="margin-top: 6px;">You will need it to close. Restore your secret file on <a href="#/desk">Your desk</a>.</p></div>`;
    if (t < req.offerEnd) {
      return panel(
        "Your request is taking offers",
        html`<p>${plural(offers.length, "offer")} so far. Offers close ${when(req.offerEnd)}. You cannot read them until they are handed over to you after that.</p>
          ${warn}
          ${st.can.includes("cancel") ? html`<p class="small quiet">With no offers yet, you can still cancel and take your deposit back.</p>${button("cancel", "Cancel the request", false)}` : ""}`,
      );
    }
    return panel(
      "Waiting for offers to be handed over",
      html`<p>${req.handed} of ${offers.length} handed over so far. You can close once all of them are, or after ${when(req.handEnd)} with the ones you have.</p>${warn}`,
    );
  }

  if (req.status === "open" && st.myOffer) {
    return panel(
      st.myOffer.handed ? "Your offer is with the owner" : "Your offer is in",
      html`<div class="rows" style="grid-template-columns: 150px 1fr;">
          <div class="k">Your price</div><div>${d.mySecret ? html`<span class="mine">${gnot(d.mySecret.amount)}</span>` : html`<span class="quiet">not on this device</span>`}</div>
          <div class="k">On chain</div><div>${bar(2)}</div></div>
        ${st.myOffer.handed
          ? html`<p>You handed it over. The owner closes by ${when(req.proofEnd)}. If you don't win, your price is never shown to anyone else and your deposit comes back.</p>`
          : html`<div class="note warn"><b>Come back after ${when(req.offerEnd)}</b><p class="small" style="margin-top: 6px;">You then have ${span(req.handEnd - req.offerEnd)} to hand the owner a locked copy. If you don't, you lose your ${gnot(req.offerDeposit)} deposit.</p></div>`}
        ${!d.mySecret && !st.myOffer.handed ? html`<div class="note warn"><b>This browser does not have the price behind your offer.</b><p class="small" style="margin-top: 6px;">Restore your secret file on <a href="#/desk">Your desk</a> before the hand-over.</p></div>` : ""}`,
    );
  }

  if (st.step === 5) {
    const involved = d.me && (st.role !== "visitor" || st.iWon);
    const said = {
      settled: `The deal was done at ${gnot(req.amount)}. Only the winning amount was ever shown.`,
      refunded: "The payment was given back to the payer.",
      "no deal": "The best offer did not meet the limit. Nothing was shown: no amount and no winner.",
      "no offers": "No offer was handed over.",
      expired: "The owner did not close it in time, and lost their deposit.",
      defaulted: "One side did not finish in time, and its deposit went to the other side.",
      cancelled: "The owner cancelled it before any offer came.",
    }[req.status];
    return panel(
      "How it ended",
      html`<p>${said}</p>${involved ? html`<p class="small">Anything owed to you is on <a href="#/desk">Your desk</a>, ready to withdraw.</p>` : ""}`,
    );
  }

  // Someone else's move.
  const waiting = {
    1: `Offers are open until ${when(req.offerEnd)}.${offers.length >= 32 ? " This request has the most offers it can take." : ""}`,
    2: `Offers are closed. People who offered are handing the owner locked copies until ${when(req.handEnd)}.`,
    3: `The owner has until ${when(req.proofEnd)} to close with one proof.`,
    4: req.status === "matched"
      ? `There is a deal at ${gnot(req.amount)}. The payer has until ${when(req.fundEnd)} to pay.`
      : st.byDelivery
        ? `The payment is locked. The winner has until ${when(req.confirmEnd)} to deliver ${tokenAmount(d)}.`
        : `The payment is locked in Parley until the payer releases it. After ${when(req.confirmEnd)} the other side can claim it.`,
  }[st.step];
  return panel(
    "Nothing for you to do here now",
    html`<p>${waiting}</p>
      ${st.can.includes("refund") ? html`<p class="small quiet">You can give the payment back to the payer:</p>${button("refund", "Give the payment back", false)}` : ""}
      ${d.me ? "" : html`<p class="small quiet">If this is your request or you offered on it, connect your wallet.</p><p><button class="btn" type="button" data-wallet>Connect wallet</button></p>`}`,
  );
}

export function view(d) {
  const { req, st } = d;
  const ownerSees = d.read && d.offers.some((o) => o.handed) && req.status === "open";
  return html`<main class="page">
    <p class="crumb"><a href="#/">Requests</a> / ${req.id}</p>
    <div class="title"><h1>${req.title}</h1>${tag(st.tag, st.tone)}</div>
    ${req.details ? html`<p class="lead">${req.details}</p>` : ""}
    <div style="margin: 26px 0 30px;">${steps(st.step, stepNotes(d))}</div>
    <div class="cols act-first">
      <div class="stack">
        ${ownerSees
          ? html`<div class="note"><b>Only you can see the amounts on this page.</b>
              <p class="small" style="margin-top: 4px;">They were read on this device with your secret. They are not on chain in any form anyone else can read.</p></div>`
          : ""}
        ${ownerSees ? html`${offersTable(d)}${facts(d)}` : html`${facts(d)}${offersTable(d)}`}
      </div>
      ${rightPanel(d)}
    </div>
  </main>`;
}

export function bind(root, d, ctx) {
  const { req, offers } = d;
  const on = (id, build) => {
    const b = $(`[data-do="${id}"]`, root);
    if (b) b.addEventListener("click", () => act(b, build, () => ctx.refresh()));
  };

  on("offer", async () => {
    const price = parseGnot($('input[name="price"]', root).value);
    const err = $('[data-err="price"]', root);
    err.textContent = "";
    if (!price) {
      err.textContent = "Enter your price in GNOT, for example 3.1.";
      throw new Error("Enter your price first.");
    }
    if (d.balance !== null && d.balance < BigInt(req.offerDeposit)) throw new Error(`This account holds ${gnot(d.balance)}, which does not cover the ${gnot(req.offerDeposit)} deposit.`);
    return actions.offer(req, price);
  });
  on("handover", (say) => actions.handOver(req, d.st.myOffer, d.me, say));
  on("close", (say) => actions.close(req, offers, say));
  on("fund", async () => {
    if (d.balance !== null && d.balance < BigInt(req.amount)) throw new Error(`This account holds ${gnot(d.balance)}, which does not cover ${gnot(req.amount)}.`);
    return actions.fund(req, offers);
  });
  on("deliver", () => actions.deliver(req, { faucet: !!$('input[name="faucet"]', root)?.checked }));
  on("release", async () => actions.release(req));
  on("claim", async () => actions.claim(req));
  on("refund", async () => actions.refund(req));
  on("cancel", async () => actions.cancel(req));
  on("expire", async () => actions.expire(req));
  on("default", async () => actions.giveUp(req));
}
