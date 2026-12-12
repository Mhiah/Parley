// What only this device knows: the limit and secret behind each request you
// posted, and the price behind each offer you sent. It is kept in this
// browser and nowhere else. Losing it means you cannot close a request or
// hand over an offer, so the site lets you download and restore a copy.
//
// Each entry is filed under its seal, the value that is public on chain, so
// it can be matched to a request without knowing the request's number.
import { NET } from "../config.js";

const KEY = `parley.secrets.v1:${NET.chainId}:${NET.paths.parley}`;

function store() {
  try {
    return globalThis.localStorage;
  } catch (e) {
    return null; // storage is blocked in this browser
  }
}

function read() {
  try {
    const all = JSON.parse(store()?.getItem(KEY) || "{}");
    return { limits: all.limits || {}, offers: all.offers || {} };
  } catch (e) {
    return { limits: {}, offers: {} };
  }
}

function write(all) {
  const s = store();
  if (!s) throw new Error("This browser is blocking storage, so your secret cannot be saved. Allow storage for this site, then try again.");
  s.setItem(KEY, JSON.stringify(all));
  // Read it back: a secret that did not really save must stop the action.
  if (s.getItem(KEY) !== JSON.stringify(all)) throw new Error("This browser did not save your secret. Nothing was sent.");
}

// limit: {secret, limit} as decimal strings, plus a title to show.
export function saveLimit(sealed, entry) {
  const all = read();
  all.limits[sealed] = { ...entry, savedAt: Date.now() };
  write(all);
}
export const limitFor = (sealed) => read().limits[sealed] || null;

// offer: {amount, salt, r} as decimal strings.
export function saveOffer(seal, entry) {
  const all = read();
  all.offers[seal] = { ...entry, savedAt: Date.now() };
  write(all);
}
export const offerFor = (seal) => read().offers[seal] || null;

export function counts() {
  const all = read();
  return { limits: Object.keys(all.limits).length, offers: Object.keys(all.offers).length };
}

export function exportCopy() {
  return JSON.stringify({ parley: "secrets", version: 1, chain: NET.chainId, program: NET.paths.parley, ...read() }, null, 2);
}

// importCopy adds a copy's entries to what is here. Nothing is removed.
export function importCopy(text) {
  let copy;
  try {
    copy = JSON.parse(text);
  } catch (e) {
    throw new Error("That file is not a Parley secret file.");
  }
  if (copy?.parley !== "secrets" || typeof copy.limits !== "object" || typeof copy.offers !== "object") {
    throw new Error("That file is not a Parley secret file.");
  }
  if (copy.chain !== NET.chainId || copy.program !== NET.paths.parley) {
    throw new Error(`That file is for a different network (${copy.chain}). This site is on ${NET.chainId}.`);
  }
  const numeric = (v) => typeof v === "string" && /^\d+$/.test(v);
  const all = read();
  let added = 0;
  for (const [k, v] of Object.entries(copy.limits)) {
    if (!/^[0-9a-f]{64}$/.test(k) || !numeric(v?.secret) || !numeric(v?.limit)) continue;
    if (!all.limits[k]) added++;
    all.limits[k] = { secret: v.secret, limit: v.limit, title: String(v.title || "").slice(0, 80), savedAt: Number(v.savedAt) || Date.now() };
  }
  for (const [k, v] of Object.entries(copy.offers)) {
    if (!/^[0-9a-f]{64}$/.test(k) || !numeric(v?.amount) || !numeric(v?.salt) || !numeric(v?.r)) continue;
    if (!all.offers[k]) added++;
    all.offers[k] = { amount: v.amount, salt: v.salt, r: v.r, savedAt: Number(v.savedAt) || Date.now() };
  }
  write(all);
  return added;
}
