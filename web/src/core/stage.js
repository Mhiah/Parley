// Where a request stands, and what it is waiting for from the person looking
// at it. This mirrors the checks the program makes on chain, so the site
// only offers an action the chain will take.
//
//   req     a request as RequestJSON gives it
//   offers  its offers as OffersJSON gives them
//   me      the connected address, or ""
//   t       the time now, in seconds, by the chain's clock
import { gnot, span } from "./format.js";

export const PAYING = 0;
export const RECEIVING = 1;
export const ENDED = new Set(["settled", "refunded", "no deal", "no offers", "expired", "defaulted", "cancelled"]);

export function people(req, offers) {
  const winner = req.winner >= 0 && offers[req.winner] ? offers[req.winner].filler : "";
  const paying = req.direction === PAYING;
  return {
    winner,
    payer: paying ? req.owner : winner,
    payee: paying ? winner : req.owner,
    // A swap that names a token settles in one step. Who brings the token
    // depends on which way the request goes.
    byDelivery: req.token !== "" && paying,
    tokensLocked: req.token !== "" && !paying,
  };
}

export function stage(req, offers, me, t) {
  const who = people(req, offers);
  const mine = me ? offers.find((o) => o.filler === me) || null : null;
  const out = {
    ...who,
    role: me && me === req.owner ? "owner" : mine ? "filler" : "visitor",
    myOffer: mine,
    iWon: !!me && who.winner === me,
    step: 5, // 0 post, 1 offer, 2 hand over, 3 close, 4 settle, 5 ended
    tag: "",
    tone: "", // "now", "won", "late" or ""
    task: null, // what is waiting on `me`: {id, by}
    can: [], // other things `me` may do now
  };
  const owner = out.role === "owner";

  if (req.status === "open") {
    if (t < req.offerEnd) {
      out.step = 1;
      out.tag = `Taking offers, ${span(req.offerEnd - t)} left`;
      out.tone = "now";
      if (owner && offers.length === 0) out.can.push("cancel");
      if (me && !owner && !mine && offers.length < 32) out.can.push("offer");
      return out;
    }
    if (t >= req.proofEnd) {
      out.step = 3;
      out.tag = "The owner did not close in time";
      out.tone = "late";
      out.can.push("expire");
      return out;
    }
    const closable = t >= req.handEnd || req.handed === offers.length;
    if (closable) {
      out.step = 3;
      out.tag = owner ? "Ready for you to close" : "Waiting for the owner to close";
      out.tone = "now";
      if (owner) out.task = { id: "close", by: req.proofEnd };
      return out;
    }
    out.step = 2;
    out.tag = `Handing over offers, ${span(req.handEnd - t)} left`;
    out.tone = "now";
    if (mine && !mine.handed) out.task = { id: "handover", by: req.handEnd };
    return out;
  }

  if (req.status === "matched") {
    out.step = 4;
    if (t >= req.fundEnd) {
      out.tag = "The payer did not pay in time";
      out.tone = "late";
      out.can.push("default");
      return out;
    }
    const iPay = !!me && me === who.payer;
    out.tag = iPay ? "There is a deal. Waiting for you to pay." : "There is a deal. Waiting for the payment.";
    out.tone = "now";
    if (iPay) out.task = { id: "fund", by: req.fundEnd };
    return out;
  }

  if (req.status === "funded") {
    out.step = 4;
    const iPay = !!me && me === who.payer;
    const iAmPaid = !!me && me === who.payee;
    if (who.byDelivery) {
      if (t >= req.confirmEnd) {
        out.tag = "The winner did not deliver in time";
        out.tone = "late";
        out.can.push("default");
        return out;
      }
      out.tag = out.iWon ? "Payment locked. Waiting for you to deliver." : "Payment locked. Waiting for the winner to deliver.";
      out.tone = "now";
      if (out.iWon) {
        out.task = { id: "deliver", by: req.confirmEnd };
        out.can.push("refund");
      }
      return out;
    }
    out.tone = "now";
    if (t >= req.confirmEnd) {
      out.tag = iAmPaid ? "Payment locked. You can claim it now." : "Payment locked. The payee can claim it now.";
      if (iAmPaid) out.task = { id: "claim", by: null };
    } else {
      out.tag = iPay ? "Payment locked. Release it when the work is done." : "Payment locked. Waiting for the payer to release it.";
    }
    if (iPay) out.task = out.task || { id: "release", by: req.confirmEnd };
    if (iAmPaid) out.can.push("refund");
    return out;
  }

  const endings = {
    settled: [`Settled at ${gnot(req.amount)}`, "won"],
    refunded: ["Ended. The payment was returned.", ""],
    "no deal": ["Closed with no deal", ""],
    "no offers": ["Ended with no offers", ""],
    expired: ["Expired. The owner did not close it.", "late"],
    defaulted: ["Ended. One side did not finish.", "late"],
    cancelled: ["Cancelled by the owner", ""],
  };
  [out.tag, out.tone] = endings[req.status] || [req.status, ""];
  return out;
}

// What each task is called on a button or in a list.
export const TASKS = {
  handover: "Hand over your offer",
  close: "Close your request",
  fund: "Pay",
  deliver: "Deliver",
  release: "Release the payment",
  claim: "Claim the payment",
};
