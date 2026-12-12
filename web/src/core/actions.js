// Every action a person can take, as the transaction it becomes.
//
// Each function does the work that must happen on this device first (sealing,
// saving the secret, making a proof), then returns the calls to send. The
// secret is always saved before anything is sent, so a transaction can never
// reach the chain while its secret exists nowhere.
import { NET, GAS } from "../config.js";
import * as chain from "./chain.js";
import * as zk from "./zk.js";
import * as secrets from "./secrets.js";
import { call } from "./wallet.js";
import { prover, FILES } from "./prover.js";
import { people } from "./stage.js";

const P = () => NET.paths.parley;
const big = (hex) => BigInt("0x" + hex);

// ---- posting ----

// prepare seals a limit under a fresh secret. Nothing is saved or sent.
export function sealLimit(limit) {
  const secret = zk.randomField();
  const keys = zk.ownerKeys(secret);
  return {
    secret,
    limit,
    sealed: zk.hex32(zk.seal(limit, keys.limitSalt)),
    ownerKey: zk.encodeKey(keys.publicKey),
  };
}

// form: {kind, title, details, direction, limit, offerWindow, step,
//        ownerDeposit, offerDeposit, rules: [paths], token, tokenAmount,
//        faucet: bool}
export async function post(form, sealedLimit) {
  secrets.saveLimit(sealedLimit.sealed, {
    secret: sealedLimit.secret.toString(),
    limit: sealedLimit.limit.toString(),
    title: form.title,
  });
  const calls = [];
  const selling = !!form.token && Number(form.direction) === 1; // being paid: the owner brings the token
  if (selling) {
    // The owner's tokens are locked by the post itself, so the approval has
    // to come first, in the same transaction.
    const tk = await chain.token(form.token);
    if (form.faucet && form.token === NET.testTokenKey) calls.push(call(tk.realm, "Faucet"));
    calls.push(call(tk.realm, "Approve", [await chain.parleyAddress(), form.tokenAmount]));
  }
  calls.push(
    call(
      P(),
      "Post",
      [
        form.kind, form.title, form.details, form.direction, sealedLimit.sealed, sealedLimit.ownerKey,
        NET.paths.zkprivacy, form.rules.join(","), form.offerWindow, form.step, form.ownerDeposit, form.offerDeposit,
        form.token || "", form.token ? form.tokenAmount : 0,
      ],
      form.ownerDeposit,
    ),
  );
  return { calls, gas: selling ? GAS.postWithToken : GAS.post };
}

// ---- offering ----

export function offer(req, amount) {
  const ownerKey = zk.decodeKey(req.ownerKey);
  // The chain's privacy rule already refused weak keys when the request was
  // posted. Checked again here because a price is about to be locked to it.
  if (!zk.goodOwnerKey(ownerKey)) throw new Error("This request's key is not safe to lock an offer to. No offer was made.");
  const made = zk.lockOffer({ amount, ownerKey });
  const seal = zk.hex32(made.commitment);
  secrets.saveOffer(seal, { amount: made.amount.toString(), salt: made.salt.toString(), r: made.r.toString() });
  return { calls: [call(P(), "Offer", [req.id, seal], req.offerDeposit)], gas: GAS.offer };
}

// ---- handing over ----

export async function handOver(req, mine, address, say = () => {}) {
  const kept = secrets.offerFor(mine.seal);
  if (!kept) throw new Error("This browser does not have the price behind your offer. Restore your secret file on Your desk, then try again.");
  const ownerKey = zk.decodeKey(req.ownerKey);
  const made = zk.lockOffer({ amount: BigInt(kept.amount), ownerKey, salt: BigInt(kept.salt), r: BigInt(kept.r) });
  if (zk.hex32(made.commitment) !== mine.seal) throw new Error("The saved price does not match your offer on chain. Restore the right secret file, then try again.");
  say("Making the proof on this device. This takes a few seconds.");
  const context = big(await chain.handOverContext(req.id, address));
  const proof = await zk.proveOffer(await prover(), FILES.offer, { offer: made, ownerKey, context });
  return { calls: [call(P(), "HandOver", [req.id, zk.encodeLocked(made), proof])], gas: GAS.handOver };
}

// ---- closing ----

// readOffers opens, on this device, every offer handed to the owner. It
// returns null if this browser does not hold the request's secret.
export function readOffers(req, offers) {
  const kept = secrets.limitFor(req.sealed);
  if (!kept) return null;
  const keys = zk.ownerKeys(BigInt(kept.secret));
  const limit = BigInt(kept.limit);
  if (zk.hex32(zk.seal(limit, keys.limitSalt)) !== req.sealed) return null;
  const slots = offers.map((o) => {
    if (!o.handed) return null;
    const read = zk.readOffer({ secretKey: keys.secretKey, commitment: big(o.seal), ...zk.decodeLocked(o.locked) });
    return read ? { ...read, commitment: big(o.seal) } : null;
  });
  const best = zk.pickBest({ offers: slots, limit, direction: BigInt(req.direction) });
  return { limit, keys, slots, best };
}

export async function close(req, offers, say = () => {}) {
  if (req.handed === 0) return { calls: [call(P(), "Close", [req.id, false, 0, 0, ""])], gas: GAS.closeNoOffers };
  const read = readOffers(req, offers);
  if (!read) throw new Error("This browser does not have this request's secret. Restore your secret file on Your desk, then try again.");
  const inputs = await chain.closingInputs(req.id);
  // The proof is about exactly the seals the chain will check it against.
  const slots = [];
  for (let i = 0; i < zk.SLOTS; i++) {
    const seal = inputs.seals[i] || "";
    if (!seal) {
      slots.push(null);
      continue;
    }
    const mine = read.slots[i];
    if (!mine || zk.hex32(mine.commitment) !== seal) throw new Error(`The offer in slot ${i} could not be read with your secret. Nothing was sent.`);
    slots.push(mine);
  }
  say("Making the proof on this device. This takes a few seconds, longer the first time.");
  const { proof, answer } = await zk.proveClose(await prover(), FILES.close, {
    limit: read.limit,
    limitSalt: read.keys.limitSalt,
    direction: BigInt(req.direction),
    context: big(inputs.context),
    offers: slots,
  });
  const [meets, winner, amount] = answer;
  return { calls: [call(P(), "Close", [req.id, meets === "1", winner, amount, proof])], gas: GAS.close, told: { meets: meets === "1", winner: Number(winner), amount: BigInt(amount) } };
}

// ---- settling ----

export const fund = (req, offers) => ({
  calls: [call(P(), "Fund", [req.id], req.amount)],
  gas: people(req, offers).tokensLocked ? GAS.fund : GAS.simple,
});

// deliver: the winner brings the token. The approval and the delivery go in
// one transaction, with the faucet call before them when asked for.
export async function deliver(req, { faucet = false } = {}) {
  const tk = await chain.token(req.token);
  const calls = [];
  if (faucet && req.token === NET.testTokenKey) calls.push(call(tk.realm, "Faucet"));
  calls.push(call(tk.realm, "Approve", [await chain.parleyAddress(), req.tokenAmount]));
  calls.push(call(P(), "Deliver", [req.id]));
  return { calls, gas: GAS.deliver };
}

const simple = (func) => (req) => ({ calls: [call(P(), func, [req.id])], gas: GAS.simple });
export const release = simple("Release");
export const claim = simple("Claim");
export const refund = simple("Refund");
export const cancel = simple("Cancel");
export const expire = simple("Expire");
export const giveUp = simple("Default");

// withdraw takes everything waiting for this address, in one transaction.
export function withdraw({ coins, tokens }) {
  const calls = tokens.map((key) => call(P(), "WithdrawTokens", [key]));
  if (coins) calls.push(call(P(), "Withdraw"));
  return { calls, gas: GAS.withdraw };
}

// ---- rules ----

export const approve = (address) => ({ calls: [call(NET.paths.approved, "Approve", [address])], gas: GAS.rule });
export const unapprove = (address) => ({ calls: [call(NET.paths.approved, "Remove", [address])], gas: GAS.rule });
export const setMinimumDeals = (n) => ({ calls: [call(NET.paths.trackrecord, "SetMinimum", [n])], gas: GAS.rule });
