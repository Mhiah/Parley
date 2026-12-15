// The wallet. There are two kinds.
//
// Adena: a browser extension. Parley never sees a key: every transaction is
// built here, shown to the person by Adena, and signed there or not at all.
//
// This device: a key made and kept in this browser, locked with a password,
// for phones, where Adena does not run. The page shows each transaction and
// asks before signing it. See device.js.
//
// A transaction is a list of calls. Several calls in one transaction all
// happen or none do.
import { NET, FEE_PER_1000_GAS } from "../config.js";
import * as device from "./device.js";

export class WalletError extends Error {}

const listeners = new Set();
let current = { address: "", ready: false };

export const account = () => current;
export const onChange = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const announce = () => listeners.forEach((fn) => fn(current));

export const hasAdena = () => typeof globalThis.adena !== "undefined";
const REMEMBER = "parley.wallet.connected";
const KIND = "parley.wallet.kind";

const recall = (k) => {
  try {
    return localStorage.getItem(k) || "";
  } catch (e) {
    return "";
  }
};
const note = (k, v) => {
  try {
    v ? localStorage.setItem(k, v) : localStorage.removeItem(k);
  } catch (e) {}
};
// kind is which wallet this browser uses: "adena", "device", or "" for none yet.
export const kind = () => (recall(KIND) === "device" && device.stored() ? "device" : recall(KIND) === "device" ? "" : hasAdena() ? "adena" : "");
export const hasWallet = () => hasAdena() || !!device.stored();

// The page supplies the questions this file has to ask a person:
//   choose()            pick a wallet and connect it
//   unlock()            the password for the key on this device
//   confirm(messages, fee)  show a transaction and ask before signing
let ask = {};
export const setPrompts = (p) => (ask = p);

const ok = (r) => r && (r.code === 0 || r.status === "success");

function explain(r, doing) {
  const type = r?.type || "";
  const said = {
    WALLET_LOCKED: "Your wallet is locked. Open Adena, unlock it, then try again.",
    NOT_CONNECTED: "Your wallet is not connected to this site yet. Connect it, then try again.",
    NO_ACCOUNT: "Adena has no account yet. Create one in the wallet, then try again.",
    CONNECTION_REJECTED: "You did not let this site connect. Nothing was shared.",
    TRANSACTION_REJECTED: "You did not approve it in your wallet. Nothing was sent.",
    SWITCH_NETWORK_REJECTED: `Your wallet is on another network. Switch it to ${NET.chainName}, then try again.`,
    ADD_NETWORK_REJECTED: `Your wallet does not have ${NET.chainName} yet. Add it, then try again.`,
    UNRESOLVED_TRANSACTION_EXISTS: "Adena still has an earlier request open. Finish or close it in the wallet, then try again.",
    ACCOUNT_MISMATCH: "The account in your wallet changed. Reload this page and try again.",
    NETWORK_TIMEOUT: "The network did not answer your wallet. Try again in a moment.",
  }[type];
  if (said) return said;
  const refused = reason(r);
  if (refused) return `The chain refused it: ${refused}`;
  return `Your wallet could not ${doing}${r?.message ? ` (${r.message})` : ""}.`;
}

// reason digs the program's own words out of a failed transaction.
export function reason(r) {
  const text = typeof r === "string" ? r : JSON.stringify(r || {});
  // A quote ends the message only when it closes the JSON string the message
  // sits in; a quote inside the message itself is written \" there.
  const m = text.match(/VM panic: ((?:\\"|[^"])*?)(?:\\n|\n|Stacktrace|"|$)/) || text.match(/panic: ((?:\\"|[^"])*?)(?:\\n|\n|Stacktrace|"|$)/);
  if (m) return m[1].replace(/\\"/g, '"').trim();
  if (/insufficient (funds|coins)/i.test(text)) return "this account does not hold enough coins for it";
  if (/out of gas/i.test(text)) return "it ran out of gas";
  return "";
}

async function onRightNetwork(adena) {
  const acc = await adena.GetAccount();
  if (!ok(acc)) throw new WalletError(explain(acc, "read your account"));
  if (acc.data.chainId === NET.chainId) return acc.data;
  let sw = await adena.SwitchNetwork(NET.chainId);
  if (!ok(sw) && sw?.type === "UNADDED_NETWORK") {
    const add = await adena.AddNetwork({ chainId: NET.chainId, rpcUrl: NET.rpc, chainName: NET.chainName });
    if (!ok(add) && add?.type !== "NETWORK_ALREADY_EXISTS") throw new WalletError(explain(add, "add the network"));
    sw = await adena.SwitchNetwork(NET.chainId);
  }
  if (!ok(sw) && sw?.type !== "REDUNDANT_CHANGE_REQUEST") throw new WalletError(explain(sw, "switch network"));
  const again = await adena.GetAccount();
  if (!ok(again)) throw new WalletError(explain(again, "read your account"));
  if (again.data.chainId !== NET.chainId) throw new WalletError(`Your wallet is on ${again.data.chainId}. Switch it to ${NET.chainName} (${NET.chainId}), then try again.`);
  return again.data;
}

let hooked = false;
function hook(adena) {
  if (hooked || typeof adena.On !== "function") return;
  hooked = true;
  adena.On("changedAccount", (address) => {
    current = { address: address || "", ready: !!address };
    announce();
  });
  adena.On("changedNetwork", () => {
    // The page's data belongs to one network; start again on a change.
    globalThis.location?.reload();
  });
}

// connect opens the wallet chooser. The chooser calls connectAdena or
// useDevice once the person has picked.
export async function connect() {
  if (ask.choose) return ask.choose();
  return connectAdena();
}

// useDevice makes the key on this device the wallet in use.
export function useDevice() {
  note(KIND, "device");
  current = { address: device.address(), ready: !!device.address(), device: true };
  announce();
  return current;
}

// leaveDevice stops using the key on this device (it stays saved unless forgotten).
export function leaveDevice() {
  note(KIND, "");
  device.lock();
  current = { address: "", ready: false };
  announce();
}

export async function connectAdena() {
  if (!hasAdena()) throw new WalletError("NO_WALLET");
  const adena = globalThis.adena;
  const est = await adena.AddEstablish("Parley");
  if (!ok(est) && est?.type !== "ALREADY_CONNECTED") throw new WalletError(explain(est, "connect"));
  const data = await onRightNetwork(adena);
  current = { address: data.address, ready: true };
  note(REMEMBER, "1");
  note(KIND, "adena");
  hook(adena);
  announce();
  return current;
}

// reconnect picks the wallet up again on a later visit, without a prompt.
export async function reconnect() {
  if (recall(KIND) === "device") {
    // The address is known without the password; the password is asked for at the first signature.
    if (device.stored()) useDevice();
    return current;
  }
  const remembered = recall(REMEMBER) === "1";
  if (!remembered || !hasAdena()) return current;
  try {
    const acc = await globalThis.adena.GetAccount();
    if (ok(acc) && acc.data.address && acc.data.chainId === NET.chainId) {
      current = { address: acc.data.address, ready: true };
      hook(globalThis.adena);
      announce();
    }
  } catch (e) {}
  return current;
}

// One call in a transaction.
//   call("gno.land/r/…/parley", "Offer", [12, "00ab…"], 500000)
export const call = (pkg, func, args = [], send = 0) => ({ kind: "call", pkg, func, args: args.map(String), send: BigInt(send) });
// One package to put on chain.
export const addPackage = (path, name, files, deposit = 0) => ({ kind: "addpkg", path, name, files, deposit: BigInt(deposit) });

export function toWalletMessage(m, address) {
  const coins = (n) => (n > 0n ? `${n}ugnot` : "");
  if (m.kind === "call") {
    return { type: "/vm.m_call", value: { caller: address, send: coins(m.send), pkg_path: m.pkg, func: m.func, args: m.args } };
  }
  if (m.kind === "addpkg") {
    return {
      type: "/vm.m_addpkg",
      value: { creator: address, deposit: coins(m.deposit), package: { name: m.name, path: m.path, files: m.files } },
    };
  }
  throw new Error("unknown message kind");
}

// send asks the wallet to sign and broadcast one transaction, and returns
// once the chain has taken it. It throws with a plain reason if not.
export async function send(messages, { gas, memo = "" }) {
  if (current.device) return sendFromDevice(messages, { gas, memo });
  if (!hasAdena()) throw new WalletError("NO_WALLET");
  if (!current.ready) await connectAdena();
  const adena = globalThis.adena;
  const data = await onRightNetwork(adena);
  if (data.address !== current.address) {
    current = { address: data.address, ready: true };
    announce();
    throw new WalletError("The account in your wallet changed. Check the page, then try again.");
  }
  const res = await adena.DoContract({
    messages: messages.map((m) => toWalletMessage(m, current.address)),
    gasFee: Math.ceil((gas / 1000) * FEE_PER_1000_GAS),
    gasWanted: gas,
    memo,
  });
  if (!ok(res)) throw new WalletError(explain(res, "send the transaction"));
  // A transaction can be taken into a block and still fail there.
  const failed = res.data?.deliverTx?.ResponseBase?.Error || res.data?.checkTx?.ResponseBase?.Error;
  if (failed) throw new WalletError(`The chain refused it: ${reason(res) || "no reason given"}`);
  return { hash: res.data?.hash || "", height: res.data?.height || "" };
}

async function sendFromDevice(messages, { gas, memo }) {
  if (!device.unlocked()) {
    const opened = await ask.unlock?.();
    if (!opened) throw new WalletError("The key on this device stayed locked. Nothing was sent.");
  }
  const fee = Math.ceil((gas / 1000) * FEE_PER_1000_GAS);
  const yes = await ask.confirm?.(messages, fee);
  if (!yes) throw new WalletError("You did not approve it. Nothing was sent.");
  try {
    return await device.send(messages, { gas, memo });
  } catch (e) {
    const text = `${e?.log || ""} ${e?.message || ""} ${e?.name || ""}`;
    const why = reason(text) || (/Insufficient(Funds|Coins)/i.test(text) ? "this account does not hold enough coins for it" : "");
    if (why) throw new WalletError(`The chain refused it: ${why}`);
    if (/AccountNotInitialized|account .*not (found|exist)|unknown address/i.test(text)) throw new WalletError("This key has no coins yet, so the chain does not know it. Send it some first.");
    if (/fetch|network|timeout|ECONN|Failed to/i.test(text)) throw new WalletError("The network did not answer. Check your connection and try again.");
    throw new WalletError(`It could not be sent${e?.message && e.message !== "refused" ? ` (${e.message})` : ""}.`);
  }
}
