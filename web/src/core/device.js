// A wallet kept on this device, for browsers that cannot run the Adena
// extension (every phone). The key is made here, from a 12-word recovery
// phrase, and never leaves the browser. At rest it is locked with a password
// the person chooses: only the locked form is saved. It is weaker than a
// wallet app, because whatever runs in this page can use an unlocked key, so
// it is meant for test coins and small amounts, and the site says so.
//
// Signing uses the Gno team's own libraries, loaded only when this wallet is
// used, so people on Adena never download them.
import { NET, FEE_PER_1000_GAS } from "../config.js";

const STORE = "parley.device.v1";
const ROUNDS = 310000;

let libs = null;
async function load() {
  if (!libs) {
    // The signing libraries expect Node's Buffer, which a browser does not have.
    if (!globalThis.Buffer) globalThis.Buffer = (await import("buffer/")).Buffer;
    const [gno, crypto] = await Promise.all([import("@gnolang/gno-js-client"), import("@cosmjs/crypto")]);
    libs = { ...gno, Bip39: crypto.Bip39, EnglishMnemonic: crypto.EnglishMnemonic, Random: crypto.Random };
  }
  return libs;
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function keyFrom(password, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// stored is what is saved on this device: the address and the locked phrase.
export function stored() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || "null");
    return s && s.address && s.data ? s : null;
  } catch (e) {
    return null;
  }
}

let open = null; // { address, wallet } while unlocked. Never saved.
export const unlocked = () => !!open;
export const address = () => open?.address || stored()?.address || "";

// A new 12-word recovery phrase.
export async function newPhrase() {
  const { Bip39, Random } = await load();
  return Bip39.encode(Random.getBytes(16)).toString();
}

export const tidy = (phrase) => String(phrase).toLowerCase().replace(/[^a-z]+/g, " ").trim();

// addressOf checks a phrase and says which address it gives. It throws a
// plain reason if the phrase is not a real one.
export async function addressOf(phrase) {
  const { GnoWallet, EnglishMnemonic } = await load();
  const words = tidy(phrase);
  const n = words ? words.split(" ").length : 0;
  if (n !== 12 && n !== 24) throw new Error("A recovery phrase is 12 or 24 words.");
  try {
    new EnglishMnemonic(words);
  } catch (e) {
    throw new Error("These words are not a valid recovery phrase. Check each one and their order.");
  }
  const wallet = await GnoWallet.fromMnemonic(words);
  return { wallet, address: await wallet.getAddress(), words };
}

// create locks the phrase with the password, saves it and leaves it unlocked.
export async function create(phrase, password) {
  if (String(password).length < 8) throw new Error("Use a password of at least 8 characters.");
  const made = await addressOf(phrase);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(password, salt), new TextEncoder().encode(made.words)));
  localStorage.setItem(STORE, JSON.stringify({ address: made.address, salt: b64(salt), iv: b64(iv), data: b64(data), rounds: ROUNDS }));
  open = { address: made.address, wallet: made.wallet };
  return made.address;
}

async function phraseWith(password) {
  const s = stored();
  if (!s) throw new Error("There is no key on this device.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, await keyFrom(password, unb64(s.salt)), unb64(s.data));
    return new TextDecoder().decode(plain);
  } catch (e) {
    throw new Error("That is not the password for this key.");
  }
}

export async function unlock(password) {
  const made = await addressOf(await phraseWith(password));
  open = { address: made.address, wallet: made.wallet };
  return made.address;
}

// reveal gives the recovery phrase back, for writing down again.
export const reveal = (password) => phraseWith(password);

export function lock() {
  open = null;
}

// forget removes the key from this device. Without the recovery phrase it is gone.
export function forget() {
  open = null;
  try {
    localStorage.removeItem(STORE);
  } catch (e) {}
}

const coins = (n) => (n > 0n ? `${n}ugnot` : "");

// send signs one transaction with the unlocked key and waits for the chain
// to take it. `messages` are the same {kind:"call"|"addpkg"} values the
// Adena path uses, so both wallets send exactly the same calls.
export async function send(messages, { gas, memo = "" }) {
  if (!open) throw new Error("The key on this device is locked.");
  const { GnoJSONRPCProvider, MsgCall, MsgAddPackage, decodeTxMessages } = await load();
  const me = open.address;
  const tx = {
    messages: messages.map((m) => {
      if (m.kind === "call") {
        return { type_url: "/vm.m_call", value: MsgCall.encode({ caller: me, send: coins(m.send), max_deposit: "", pkg_path: m.pkg, func: m.func, args: m.args }).finish() };
      }
      if (m.kind === "addpkg") {
        const pkg = { name: m.name, path: m.path, files: m.files.map((f) => ({ name: f.name, body: f.body })) };
        return { type_url: "/vm.m_addpkg", value: MsgAddPackage.encode({ creator: me, package: pkg, send: coins(m.deposit), max_deposit: "" }).finish() };
      }
      throw new Error("unknown message kind");
    }),
    fee: { gas_wanted: BigInt(gas), gas_fee: `${Math.ceil((gas / 1000) * FEE_PER_1000_GAS)}ugnot` },
    memo,
    signatures: [],
  };
  if (!open.provider) {
    open.provider = await GnoJSONRPCProvider.create(NET.rpc);
    open.wallet.connect(open.provider);
  }
  const signed = await open.wallet.signTransaction(tx, decodeTxMessages);
  const res = await open.wallet.sendTransaction(signed, "broadcast_tx_commit");
  const failed = res?.deliver_tx?.ResponseBase?.Error || res?.check_tx?.ResponseBase?.Error;
  if (failed) throw Object.assign(new Error("refused"), { log: JSON.stringify(res, (k, v) => (typeof v === "bigint" ? v.toString() : v)) });
  return { hash: res?.hash || "", height: String(res?.height ?? "") };
}
