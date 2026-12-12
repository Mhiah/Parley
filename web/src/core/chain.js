// Reading the chain. Every read is a plain JSON-RPC request from the browser
// to the network's public node; nothing goes through a server of ours.
import { NET, TOKEN_REGISTRY } from "../config.js";

export class ChainError extends Error {}

const toBase64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromBase64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let nextId = 1;
async function rpc(method, params) {
  let last;
  // Public nodes drop a request now and then. Reads are safe to repeat.
  for (let attempt = 0; attempt < 7; attempt++) {
    if (attempt) await sleep(250 * attempt + Math.random() * 250);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 12000);
    try {
      const res = await fetch(NET.rpc, {
        method: "POST",
        // Sent as plain text so the browser does not have to ask the node's
        // permission first: one request for each read, not two.
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
        signal: stop.signal,
      });
      if (!res.ok) throw new Error(`the node answered ${res.status}`);
      const body = await res.json();
      if (body.error) throw new ChainError(body.error.data || body.error.message || "the node refused the request");
      return body.result;
    } catch (e) {
      if (e instanceof ChainError) throw e;
      last = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new ChainError(`The chain's node did not answer (${last?.name === "AbortError" ? "it took too long" : last?.message || "no answer"}). Check your connection and try again.`);
}

async function query(path, data) {
  let said = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(600 * attempt);
    const result = await rpc("abci_query", { path, data: toBase64(data), height: "0", prove: false });
    const base = result.response.ResponseBase;
    if (!base.Error) return base.Data ? fromBase64(base.Data) : "";
    const log = String(base.Log || "");
    const panic = log.match(/VM panic: ([^\n]*)/) || log.match(/panic: ([^\n]*)/);
    // The program's own refusal is an answer. Anything else is the node
    // having trouble, and is worth asking again.
    if (panic) throw new ChainError(panic[1].trim());
    said = base.Error.value || String(base.Error["@type"] || "").replace(/^\/\w+\./, "") || "no reason given";
    if (/InvalidPackage|InvalidFile|NoRenderDecl|UnknownAddress/i.test(said + log)) break;
  }
  throw new ChainError(`The chain could not answer this read (${said}).`);
}

// Go prints a string value quoted; JSON reads all of it but three escapes.
function unquote(q) {
  return JSON.parse(
    q
      .replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1")
      .replace(/\\a/g, "\\u0007")
      .replace(/\\v/g, "\\u000b"),
  );
}

// parseValues reads the chain's printed results: one "(value type)" a line.
export function parseValues(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\((.*) (\S+)\)$/);
    if (!m) continue;
    const [, value, type] = m;
    if (value.startsWith('"')) out.push(unquote(value));
    else if (type === "bool") out.push(value === "true");
    else out.push(BigInt(value));
  }
  return out;
}

// evaluate runs one expression in a realm and returns its results.
export async function evaluate(pkg, expr) {
  return parseValues(await query("vm/qeval", `${pkg}.${expr}`));
}
const one = async (pkg, expr) => (await evaluate(pkg, expr))[0];
const str = (s) => JSON.stringify(String(s));

const P = () => NET.paths.parley;

export const count = async () => Number(await one(P(), "Count()"));
export const request = async (id) => JSON.parse(await one(P(), `RequestJSON(${Number(id)})`));
export const offers = async (id) => JSON.parse(await one(P(), `OffersJSON(${Number(id)})`));
export const creditOf = (addr) => one(P(), `CreditOf(${str(addr)})`);
export const tokenCreditOf = (addr, token) => one(P(), `TokenCreditOf(${str(addr)},${str(token)})`);
export const completed = async (addr) => Number(await one(P(), `Completed(${str(addr)})`));
export const handOverContext = (id, addr) => one(P(), `HandOverContext(${Number(id)},${str(addr)})`);
export const closingInputs = async (id) => JSON.parse(await one(P(), `ClosingInputs(${Number(id)})`));
export const parleyAddress = () => one(P(), "Address()");

export const approvedList = async (owner) => {
  const list = await one(NET.paths.approved, `ListOf(${str(owner)})`);
  return list ? list.split(",") : [];
};
export const minimumDeals = async (owner) => Number(await one(NET.paths.trackrecord, `MinimumOf(${str(owner)})`));

// A token, by its name in the chain's token registry.
const tokens = new Map();
export async function token(key) {
  if (!tokens.has(key)) {
    tokens.set(
      key,
      (async () => {
        const [symbol] = await evaluate(TOKEN_REGISTRY, `MustGet(${str(key)}).GetSymbol()`);
        const [decimals] = await evaluate(TOKEN_REGISTRY, `MustGet(${str(key)}).GetDecimals()`);
        return { key, symbol, decimals: Number(decimals), realm: key.slice(0, key.lastIndexOf(".")) };
      })().catch((e) => {
        tokens.delete(key);
        throw e;
      }),
    );
  }
  return tokens.get(key);
}
export const tokenBalance = (key, addr) => one(TOKEN_REGISTRY, `MustGet(${str(key)}).BalanceOf(${str(addr)})`);

// What an address holds in the chain's own coin, in ugnot.
export async function balance(addr) {
  const text = await query(`auth/accounts/${addr}`, "");
  if (!text || text === "null") return 0n;
  const coins = JSON.parse(text)?.BaseAccount?.coins || "";
  const m = String(coins).match(/(\d+)ugnot/);
  return m ? BigInt(m[1]) : 0n;
}

// Whether a package is on the chain yet: "absent", "pending" or "live".
export async function packageStatus(path) {
  let text;
  try {
    text = await query("vm/qpkgmeta_json", path);
  } catch (e) {
    // A node with no record of the path answers with an error. Only that
    // answer means absent; a node that did not answer at all must not.
    if (/InvalidPackage|not found|does not exist|unknown/i.test(e.message)) return "absent";
    throw e;
  }
  const meta = JSON.parse(text);
  return meta.status || "live";
}

// Requests that have ended never change again, so they are read once.
const ended = new Map();
const ENDED = new Set(["settled", "refunded", "no deal", "no offers", "expired", "defaulted", "cancelled"]);

export async function requestWithOffers(id, { fresh = false } = {}) {
  if (!fresh && ended.has(id)) return ended.get(id);
  const [req, list] = await Promise.all([request(id), offers(id)]);
  const both = { req, offers: list };
  if (ENDED.has(req.status)) ended.set(id, both);
  return both;
}

// allRequests reads every request, newest first, a few at a time.
export async function allRequests() {
  const n = await count();
  const ids = Array.from({ length: n }, (_, i) => n - i);
  const out = new Array(ids.length);
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const i = next++;
      out[i] = await requestWithOffers(ids[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
  return out;
}

// findBySeal looks for the request posted with this sealed limit. A new
// request's number is not known until the chain has taken it.
export async function findBySeal(sealed, { tries = 20 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const n = await count();
    for (let id = n; id > Math.max(0, n - 5); id--) {
      const req = await request(id);
      if (req.sealed === sealed) return req;
    }
    await sleep(1500);
  }
  return null;
}
