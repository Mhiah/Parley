// Runs whole Parley requests against a live chain, with real proofs, and
// checks every step. It is the end-to-end check: the same programs, the same
// keys and the same helper code a person's device would use.
//
// What it does:
//
//   1. A job. An owner posts a paying request with a hidden limit; three
//      fillers send sealed offers; each hands over a locked copy with a
//      proof; the owner reads them, closes with one proof and pays the
//      winner; everyone withdraws.
//   2. Swaps that move a token (if TESTTOKEN is set). One where the winner
//      delivers the token, one where the owner locked it when posting, and
//      one settled by the script version. Each settlement goes in one
//      transaction, and a transaction with one bad step is refused whole.
//   3. Offer rules (if APPROVED and TRACKRECORD are set). Each decides who
//      may offer, alone and together.
//
// Along the way it tries things that must be refused.
//
// It needs gnokey and four funded accounts. Everything comes from the
// environment, so the same script runs on a local chain or a testnet:
//
//   GNOKEY       path to gnokey                     (default: gnokey)
//   REMOTE       RPC address                        (default: 127.0.0.1:26657)
//   CHAINID      chain id                           (default: dev)
//   PARLEY       realm path of the main program
//   RULE         realm path of the privacy rule
//   TESTTOKEN    realm path of the test token                    (optional)
//   SCRIPTS      "1" if the chain accepts scripts from anyone    (optional)
//   APPROVED     realm path of the approved-fillers offer rule   (optional)
//   TRACKRECORD  realm path of the track-record offer rule       (optional)
//   OWNER        "<key name>@<gnokey home>" of the owner
//   FILLERS      three of the same, comma separated
//   WINDOW       offer window in seconds            (default: 90)
//   STEP         each later window in seconds       (default: 600)
//   GAS_WANTED   gas for each transaction           (default: 200000000)
//   GAS_FEE      fee for each transaction           (default: 1000000ugnot)
//
// Keys are expected to have an empty password, which is only sensible for
// throwaway test keys.
const { spawnSync } = require("node:child_process");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const z = require("../lib/parley");

const env = (name, fallback) => process.env[name] || fallback;
const GNOKEY = env("GNOKEY", "gnokey");
const REMOTE = env("REMOTE", "127.0.0.1:26657");
const CHAINID = env("CHAINID", "dev");
const PARLEY = env("PARLEY");
const RULE = env("RULE");
const TESTTOKEN = env("TESTTOKEN");
const SCRIPTS = env("SCRIPTS") === "1";
const APPROVED = env("APPROVED");
const TRACKRECORD = env("TRACKRECORD");
const WINDOW = Number(env("WINDOW", "90"));
const STEP = Number(env("STEP", "600"));
const GAS_WANTED = env("GAS_WANTED", "200000000");
const GAS_FEE = env("GAS_FEE", "1000000ugnot");
if (!PARLEY || !RULE || !process.env.OWNER || !process.env.FILLERS) {
  console.error("set PARLEY, RULE, OWNER and FILLERS; see the top of this file");
  process.exit(2);
}
const account = (s) => {
  const [name, home] = s.split("@");
  return { name, home };
};
const owner = account(process.env.OWNER);
const fillers = process.env.FILLERS.split(",").map(account);
assert.strictEqual(fillers.length, 3, "FILLERS must name three accounts");

const PAYING = 0;
const RECEIVING = 1;
const OWNER_DEPOSIT = 2_000_000;
const OFFER_DEPOSIT = 500_000;
const SWAP_AMOUNT = 250_000_000; // 250 test tokens
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "parley-e2e-"));

// ---- talking to the chain ----

function gnokey(args, input = "\n") {
  const r = spawnSync(GNOKEY, args, { input, encoding: "utf8", env: process.env, timeout: 180000 });
  return { ok: r.status === 0, out: (r.stdout || "") + (r.stderr || "") };
}

// pause blocks for a moment. Only used between retries of a read.
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function addressOf(acct) {
  const { out } = gnokey(["list", "-home", acct.home]);
  const m = out.match(new RegExp(`\\d+\\. ${acct.name} \\(local\\) - addr: (g1[0-9a-z]+)`));
  if (!m) throw new Error(`no key named ${acct.name} in ${acct.home}`);
  return m[1];
}

const gasOf = (out) => {
  const m = out.match(/GAS USED:\s+(\d+)/);
  return m ? Number(m[1]) : null;
};

function callArgs(c) {
  const a = ["maketx", "call", "-pkgpath", c.pkg || PARLEY, "-func", c.func];
  for (const v of c.args || []) a.push("-args", String(v));
  if (c.send) a.push("-send", `${c.send}ugnot`);
  a.push("-gas-fee", GAS_FEE, "-gas-wanted", GAS_WANTED, "-chainid", CHAINID, "-remote", REMOTE);
  return a;
}

// call sends one transaction with one call. It returns {ok, out, gas}.
function call(acct, func, args, send, pkg = PARLEY) {
  const a = callArgs({ pkg, func, args, send });
  a.push("-broadcast", "-insecure-password-stdin", "-home", acct.home, acct.name);
  const r = gnokey(a);
  return { ...r, gas: gasOf(r.out) };
}

// multi sends ONE transaction that carries several calls. The chain runs
// them in order, and if any of them fails none of them happened.
function multi(acct, calls) {
  const msgs = [];
  let fee;
  for (const c of calls) {
    const a = callArgs(c);
    a.push("-broadcast=false", "-home", acct.home, acct.name);
    const r = gnokey(a);
    if (!r.ok) throw new Error(`could not build a call to ${c.func}:\n${r.out}`);
    const tx = JSON.parse(r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1));
    msgs.push(...tx.msg);
    fee = tx.fee;
  }
  const file = path.join(TMP, `tx-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`);
  fs.writeFileSync(file, JSON.stringify({ msg: msgs, fee, signatures: null, memo: "" }));
  // A signature covers the signer's account number and how many
  // transactions they have sent, so read both from the chain first.
  let info = "";
  for (let attempt = 0; attempt < 6 && !/"sequence"/.test(info); attempt++) {
    if (attempt > 0) pause(5000);
    info = gnokey(["query", `auth/accounts/${addressOf(acct)}`, "-remote", REMOTE]).out;
  }
  const number = info.match(/"account_number":\s*"(\d+)"/);
  const sequence = info.match(/"sequence":\s*"(\d+)"/);
  if (!number || !sequence) throw new Error(`could not read the account of ${acct.name}:\n${info}`);
  const s = gnokey(["sign", "-tx-path", file, "-chainid", CHAINID, "-account-number", number[1], "-account-sequence", sequence[1],
    "-insecure-password-stdin", "-home", acct.home, acct.name]);
  if (!s.ok) throw new Error(`could not sign:\n${s.out}`);
  const r = gnokey(["broadcast", "-remote", REMOTE, file]);
  return { ...r, gas: gasOf(r.out) };
}

// script sends a Gno script (one program, run as one transaction).
function script(acct, file) {
  const r = gnokey(["maketx", "run", "-gas-fee", GAS_FEE, "-gas-wanted", GAS_WANTED, "-broadcast", "-chainid", CHAINID,
    "-remote", REMOTE, "-insecure-password-stdin", "-home", acct.home, acct.name, file]);
  return { ...r, gas: gasOf(r.out) };
}

// view runs a read-only expression and returns its first result as text.
function view(expr, pkg = PARLEY) {
  return views(expr, pkg)[0];
}

// views returns every result of a read-only expression, as text.
function views(expr, pkg = PARLEY) {
  // Reads change nothing, so a read that fails is simply tried again. A
  // public RPC drops a request now and then.
  let r;
  for (let attempt = 0; attempt < 6; attempt++) {
    r = gnokey(["query", "vm/qeval", "-remote", REMOTE, "-data", `${pkg}.${expr}`]);
    if (r.ok) break;
    pause(5000);
  }
  if (!r.ok) throw new Error(`query failed: ${expr}\n${r.out}`);
  const data = r.out.slice(r.out.indexOf("data: ") + 6);
  const out = [];
  const re = /\((".*?(?<!\\)") [a-z.]+\)|\((-?\d+|true|false) [a-z0-9]+\)/gs;
  let m;
  while ((m = re.exec(data))) out.push(m[1] !== undefined ? JSON.parse(m[1]) : m[2]);
  if (out.length === 0) throw new Error(`could not read the answer to ${expr}:\n${r.out}`);
  return out;
}

const step = (text) => console.log(`\n== ${text}`);
function must(r, what) {
  if (!r.ok) throw new Error(`${what} failed:\n${r.out}`);
  console.log(`   ok       ${what}  (gas ${r.gas})`);
  return r;
}
function mustRefuse(r, what, reason) {
  if (r.ok) throw new Error(`${what} went through, and it must not`);
  if (!r.out.includes(reason)) throw new Error(`${what} was refused, but not for the expected reason "${reason}":\n${r.out}`);
  console.log(`   refused  ${what}  ("${reason}")`);
}
const idFrom = (r) => Number(r.out.match(/\((\d+) uint64\)/)[1]);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitUntil(id, field) {
  for (;;) {
    const r = JSON.parse(view(`RequestJSON(${id})`));
    if (r.now >= r[field]) return;
    await sleep(Math.min(5000, (r[field] - r.now) * 1000 + 500));
  }
}

// ---- the parts of a request ----

let ownerAddr;
let fillerAddrs;

// postArgs are Post's arguments. sealed and key come from the owner's
// secret; the limit itself never leaves this process.
function postArgs(req, key) {
  return [req.kind, req.title, "Made by the end-to-end run.", req.direction, req.sealed, key || z.encodeKey(req.keys.publicKey),
    RULE, req.offerRules || "", WINDOW, STEP, OWNER_DEPOSIT, OFFER_DEPOSIT, req.token || "", req.tokenAmount || 0];
}

// newRequest makes the owner's secret and everything Post needs.
async function newRequest(spec) {
  const keys = await z.ownerKeys(z.randomField());
  return { ...spec, keys, sealed: z.hex32(z.seal(spec.limit, keys.limitSalt)), offers: [] };
}

// sendOffers has each named filler seal an amount and send the seal.
async function sendOffers(req, amounts) {
  const onChain = JSON.parse(view(`RequestJSON(${req.id})`));
  const ownerKey = z.decodeKey(onChain.ownerKey);
  // A filler's device checks the owner's key itself before locking to it.
  assert.ok(await z.goodOwnerKey(ownerKey), "the owner's key is not safe to lock to");
  for (const [i, amount] of amounts) {
    const offer = await z.lockOffer({ amount, ownerKey });
    req.offers.push({ filler: i, offer, ownerKey });
    must(call(fillers[i], "Offer", [req.id, z.hex32(offer.commitment)], OFFER_DEPOSIT), `Offer from filler ${i} on request ${req.id}`);
  }
}

// proveHandOvers makes every filler's hand-over proof for a request.
async function proveHandOvers(req) {
  for (const o of req.offers) {
    const context = BigInt("0x" + view(`HandOverContext(${req.id},"${fillerAddrs[o.filler]}")`));
    const { proof } = await z.proveOffer({ offer: o.offer, ownerKey: o.ownerKey, context });
    o.proof = z.encodeProof(proof);
  }
}

function handOverAll(req) {
  for (const o of req.offers) {
    must(call(fillers[o.filler], "HandOver", [req.id, z.encodeLocked(o.offer), o.proof]), `HandOver from filler ${o.filler} on request ${req.id}`);
  }
}

// readOffers is the owner's side: read every handed-over offer using only
// what is on chain and the owner's own secret.
async function readOffers(req) {
  const onChain = JSON.parse(view(`OffersJSON(${req.id})`));
  const inputs = JSON.parse(view(`ClosingInputs(${req.id})`));
  const opened = [];
  for (let slot = 0; slot < z.SLOTS; slot++) {
    const seal = inputs.seals[slot];
    if (seal === "") {
      opened.push(null);
      continue;
    }
    const o = onChain[slot];
    assert.strictEqual(o.seal, seal);
    const read = await z.readOffer({ secretKey: req.keys.secretKey, commitment: BigInt("0x" + seal), ...z.decodeLocked(o.locked) });
    assert.ok(read, `the owner could not read the offer in slot ${slot}`);
    opened.push({ ...read, commitment: BigInt("0x" + seal) });
  }
  return { opened, inputs, onChain };
}

// proveClosing reads the offers and makes the owner's one proof.
async function proveClosing(req) {
  const { opened, inputs, onChain } = await readOffers(req);
  const direction = BigInt(req.direction);
  const told = z.pickBest({ offers: opened, limit: req.limit, direction });
  const { proof } = await z.proveClose({
    limit: req.limit, limitSalt: req.keys.limitSalt, direction, context: BigInt("0x" + inputs.context), offers: opened,
  });
  return { told, proof: z.encodeProof(proof), opened, onChain };
}

async function closeRequest(req) {
  const c = await proveClosing(req);
  must(call(owner, "Close", [req.id, c.told.meets, c.told.winner, c.told.amount, c.proof]), `Close of request ${req.id}`);
  assert.strictEqual(view(`StatusOf(${req.id})`), "matched");
  req.told = c.told;
  return c;
}

const credit = (addr) => Number(view(`CreditOf("${addr}")`));
const tokenBalance = (addr) => Number(view(`BalanceOf("${addr}")`, TESTTOKEN));

(async () => {
  ownerAddr = addressOf(owner);
  fillerAddrs = fillers.map(addressOf);
  const parleyAddr = view("Address()");
  const tokenKey = TESTTOKEN ? view("Key()", TESTTOKEN) : "";

  // ------------------------------------------------------------------
  step("The owner posts a job with a hidden limit");
  const job = await newRequest({ kind: "job", title: "End-to-end job", direction: PAYING, limit: 5_000_000n });
  const weak = z.encodeKey((await z.weakKeys())[0]);
  mustRefuse(call(owner, "Post", postArgs(job, weak), OWNER_DEPOSIT), "a request with a weak owner key",
    "the privacy rule refused this sealed limit or owner key");
  job.id = idFrom(must(call(owner, "Post", postArgs(job), OWNER_DEPOSIT), "Post"));
  console.log(`   request ${job.id}`);

  let buy, buy2, sale;
  if (TESTTOKEN) {
    step("The owner posts swaps that move a token");
    // The owner pays GNOT for 250 test tokens; the winner will deliver them.
    buy = await newRequest({ kind: "swap", title: "Buy 250 PTT", direction: PAYING, limit: 5_000_000n, token: tokenKey, tokenAmount: SWAP_AMOUNT });
    buy.id = idFrom(must(call(owner, "Post", postArgs(buy), OWNER_DEPOSIT), "Post of a swap where the winner delivers"));
    if (SCRIPTS) {
      buy2 = await newRequest({ kind: "swap", title: "Buy 250 PTT (script)", direction: PAYING, limit: 5_000_000n, token: tokenKey, tokenAmount: SWAP_AMOUNT });
      buy2.id = idFrom(must(call(owner, "Post", postArgs(buy2), OWNER_DEPOSIT), "Post of a second one, to settle by script"));
    }

    // The owner sells 250 test tokens for GNOT. The tokens are locked when
    // posting, so getting them, approving and posting go in one transaction.
    sale = await newRequest({ kind: "swap", title: "Sell 250 PTT", direction: RECEIVING, limit: 3_000_000n, token: tokenKey, tokenAmount: SWAP_AMOUNT });
    const before = tokenBalance(ownerAddr);
    const count = Number(view("Count()"));
    mustRefuse(multi(owner, [
      { pkg: TESTTOKEN, func: "Faucet" },
      { pkg: TESTTOKEN, func: "Approve", args: [parleyAddr, SWAP_AMOUNT - 1] },
      { func: "Post", args: postArgs(sale), send: OWNER_DEPOSIT },
    ]), "one transaction: get tokens, approve too little, post", "insufficient allowance");
    // The first two calls were fine on their own. They did not happen either.
    assert.strictEqual(tokenBalance(ownerAddr), before, "the faucet call of a refused transaction was kept");
    assert.strictEqual(view(`Allowance("${ownerAddr}","${parleyAddr}")`, TESTTOKEN), "0", "the approval of a refused transaction was kept");
    assert.strictEqual(Number(view("Count()")), count);
    console.log("   ok       nothing from the refused transaction was kept");
    must(multi(owner, [
      { pkg: TESTTOKEN, func: "Faucet" },
      { pkg: TESTTOKEN, func: "Approve", args: [parleyAddr, SWAP_AMOUNT] },
      { func: "Post", args: postArgs(sale), send: OWNER_DEPOSIT },
    ]), "one transaction: get tokens, approve, post the sale");
    sale.id = Number(view("Count()"));
    assert.strictEqual(tokenBalance(ownerAddr), before + 1_000_000_000 - SWAP_AMOUNT);
    assert.deepStrictEqual(views(`TokenBooks("${tokenKey}")`).map(Number).slice(0, 2), [SWAP_AMOUNT, 0]);
    console.log(`   ok       the owner's 250 PTT are locked in request ${sale.id}`);
  }

  // ------------------------------------------------------------------
  step("Fillers send sealed offers");
  await sendOffers(job, [[0, 4_200_000n], [1, 3_100_000n], [2, 4_900_000n]]);
  mustRefuse(call(fillers[0], "Offer", [job.id, z.hex32(job.offers[0].offer.commitment)], OFFER_DEPOSIT),
    "a second offer from the same filler", "one offer per person");
  for (const r of [buy, buy2]) if (r) await sendOffers(r, [[0, 4_200_000n], [1, 3_100_000n]]);
  if (sale) await sendOffers(sale, [[0, 3_500_000n], [1, 4_400_000n]]);
  const all = [job, buy, buy2, sale].filter(Boolean);

  step("Nothing can be handed over while offers are still being taken");
  for (const r of all) await proveHandOvers(r);
  mustRefuse(call(fillers[0], "HandOver", [job.id, z.encodeLocked(job.offers[0].offer), job.offers[0].proof]),
    "a hand-over during the offer window", "offers cannot be handed over now");

  step("Waiting for the offer windows to end");
  await waitUntil(all[all.length - 1].id, "offerEnd");

  step("Each filler hands over a locked copy, with a proof");
  const first = job.offers[0];
  const lying = { ...first.offer, ctAmount: (first.offer.ctAmount + 1n) % z.P };
  mustRefuse(call(fillers[0], "HandOver", [job.id, z.encodeLocked(lying), first.proof]),
    "a locked copy that does not hold the sealed amount", "the privacy rule did not accept the proof");
  mustRefuse(call(fillers[1], "HandOver", [job.id, z.encodeLocked(first.offer), first.proof]),
    "filler 0's locked copy and proof, sent by filler 1", "the privacy rule did not accept the proof");
  for (const r of all) handOverAll(r);

  // ------------------------------------------------------------------
  step("The owner reads the job's offers, using only the chain and their own secret");
  const c = await proveClosing(job);
  assert.deepStrictEqual(c.opened.slice(0, 3).map((o) => o.amount), [4_200_000n, 3_100_000n, 4_900_000n], "the owner read the wrong amounts");
  console.log(`   ok       the owner read ${c.opened.filter(Boolean).length} offers`);
  const stranger = await z.ownerKeys(z.randomField());
  const peek = await z.readOffer({ secretKey: stranger.secretKey, commitment: BigInt("0x" + c.onChain[0].seal), ...z.decodeLocked(c.onChain[0].locked) });
  assert.strictEqual(peek, null);
  console.log("   ok       someone without the owner's secret reads nothing");

  step("The owner closes the job with one proof");
  assert.deepStrictEqual(c.told, { meets: true, winner: 1, amount: 3_100_000n });
  const refused = "the privacy rule did not accept the proof";
  mustRefuse(call(owner, "Close", [job.id, true, 0, 4_200_000, c.proof]), "naming a worse offer as the winner", refused);
  mustRefuse(call(owner, "Close", [job.id, true, 1, 3_000_000, c.proof]), "naming a lower winning amount", refused);
  mustRefuse(call(owner, "Close", [job.id, false, 0, 0, c.proof]), "claiming there is no deal", refused);
  mustRefuse(call(fillers[0], "Close", [job.id, true, 1, 3_100_000, c.proof]), "a closing sent by someone else", "only the owner can close");
  must(call(owner, "Close", [job.id, c.told.meets, c.told.winner, c.told.amount, c.proof]), "Close");
  assert.strictEqual(view(`StatusOf(${job.id})`), "matched");

  step("What the chain now shows for the job");
  const after = JSON.parse(view(`RequestJSON(${job.id})`));
  const everything = view(`RequestJSON(${job.id})`) + view(`OffersJSON(${job.id})`) + view(`Render("${job.id}")`);
  assert.strictEqual(after.winner, 1);
  assert.strictEqual(after.amount, 3_100_000);
  for (const hidden of ["4200000", "4900000", "5000000", "4.2 GNOT", "4.9 GNOT"]) {
    assert.ok(!everything.includes(hidden), `${hidden} is visible on chain`);
  }
  // The limit as the page would write it: "5 GNOT", but not "0.5 GNOT".
  assert.ok(!/(^|[^0-9.])5 GNOT/.test(everything), "the limit is visible on chain");
  console.log("   ok       winner and winning amount are public: slot 1, 3.1 GNOT");
  console.log("   ok       neither losing amount, nor the limit, appears anywhere");

  step("The owner pays for the job, and everyone withdraws");
  const start = [ownerAddr, ...fillerAddrs].map(credit);
  must(call(owner, "Fund", [job.id], 3_100_000), "Fund");
  must(call(owner, "Release", [job.id]), "Release");
  assert.strictEqual(view(`StatusOf(${job.id})`), "settled");
  const gained = [ownerAddr, ...fillerAddrs].map((a, i) => credit(a) - start[i]);
  // Losing fillers were credited at closing, before `start` was read.
  assert.deepStrictEqual(gained, [OWNER_DEPOSIT, 0, 3_100_000 + OFFER_DEPOSIT, 0], "the job paid out wrongly");
  console.log("   ok       the winner was paid 3.1 GNOT and both deposits came back");
  must(call(owner, "Withdraw", []), "Withdraw by the owner");
  for (let i = 0; i < 3; i++) must(call(fillers[i], "Withdraw", []), `Withdraw by filler ${i}`);
  for (const a of [ownerAddr, ...fillerAddrs]) assert.strictEqual(credit(a), 0);
  mustRefuse(call(owner, "Withdraw", []), "a second withdrawal", "nothing to withdraw");

  // ------------------------------------------------------------------
  if (TESTTOKEN) {
    const winner = fillers[1];
    const winnerAddr = fillerAddrs[1];

    step("Swap 1: the winner delivers the token, in one transaction");
    await closeRequest(buy);
    assert.deepStrictEqual(buy.told, { meets: true, winner: 1, amount: 3_100_000n });
    mustRefuse(multi(winner, [
      { pkg: TESTTOKEN, func: "Faucet" },
      { pkg: TESTTOKEN, func: "Approve", args: [parleyAddr, SWAP_AMOUNT] },
      { func: "Deliver", args: [buy.id] },
    ]), "a delivery before the owner has locked the payment", "no payment is locked");
    must(call(owner, "Fund", [buy.id], 3_100_000), "the owner locks the payment");
    assert.strictEqual(view(`Phase(${buy.id})`), "waiting for the winner to deliver");

    let tokens = tokenBalance(winnerAddr);
    mustRefuse(multi(winner, [
      { pkg: TESTTOKEN, func: "Faucet" },
      { pkg: TESTTOKEN, func: "Approve", args: [parleyAddr, SWAP_AMOUNT - 1] },
      { func: "Deliver", args: [buy.id] },
    ]), "one transaction: get tokens, approve too little, deliver", "insufficient allowance");
    assert.strictEqual(tokenBalance(winnerAddr), tokens, "the faucet call of a refused transaction was kept");
    assert.strictEqual(view(`StatusOf(${buy.id})`), "funded");
    console.log("   ok       nothing from the refused transaction was kept");

    let before = { winner: credit(winnerAddr), owner: credit(ownerAddr) };
    must(multi(winner, [
      { pkg: TESTTOKEN, func: "Faucet" },
      { pkg: TESTTOKEN, func: "Approve", args: [parleyAddr, SWAP_AMOUNT] },
      { func: "Deliver", args: [buy.id] },
    ]), "one transaction: get tokens, approve, deliver");
    assert.strictEqual(view(`StatusOf(${buy.id})`), "settled");
    assert.strictEqual(tokenBalance(winnerAddr), tokens + 1_000_000_000 - SWAP_AMOUNT);
    assert.strictEqual(credit(winnerAddr) - before.winner, 3_100_000 + OFFER_DEPOSIT);
    assert.strictEqual(credit(ownerAddr) - before.owner, OWNER_DEPOSIT);
    assert.strictEqual(Number(view(`TokenCreditOf("${ownerAddr}","${tokenKey}")`)), SWAP_AMOUNT);
    console.log("   ok       in that one step: 250 PTT are owed to the owner, 3.1 GNOT to the winner, deposits returned");
    tokens = tokenBalance(ownerAddr);
    must(multi(owner, [{ func: "WithdrawTokens", args: [tokenKey] }, { func: "Withdraw" }]), "one transaction: the owner takes the tokens and the deposit");
    assert.strictEqual(tokenBalance(ownerAddr), tokens + SWAP_AMOUNT);

    if (buy2) {
      step("Swap 2: the same settlement, sent as one script");
      await closeRequest(buy2);
      must(call(owner, "Fund", [buy2.id], 3_100_000), "the owner locks the payment");
      const source = fs.readFileSync(path.join(__dirname, "..", "..", "gno", "scripts", "settle_swap", "settle_swap.gno"), "utf8")
        .replace(/requestID uint64 = \d+/, `requestID uint64 = ${buy2.id}`)
        .replace(/tokenAmount int64 = \d+/, `tokenAmount int64 = ${SWAP_AMOUNT}`);
      const file = path.join(TMP, "settle_swap.gno");
      fs.writeFileSync(file, source);
      tokens = tokenBalance(winnerAddr);
      before = { winner: credit(winnerAddr) };
      must(script(winner, file), "the script: get tokens, approve, deliver");
      assert.strictEqual(view(`StatusOf(${buy2.id})`), "settled");
      assert.strictEqual(tokenBalance(winnerAddr), tokens + 1_000_000_000 - SWAP_AMOUNT);
      assert.strictEqual(credit(winnerAddr) - before.winner, 3_100_000 + OFFER_DEPOSIT);
      mustRefuse(script(winner, file), "the same script a second time", "the owner has not locked the payment for this request");
      must(call(owner, "WithdrawTokens", [tokenKey]), "the owner takes the tokens");
    }

    step("Swap 3: the owner locked the token, and the winner's payment settles it");
    await closeRequest(sale);
    // The owner is receiving, so the highest offer wins.
    assert.deepStrictEqual(sale.told, { meets: true, winner: 1, amount: 4_400_000n });
    mustRefuse(call(winner, "Fund", [sale.id], 4_300_000), "paying less than the winning amount", "send exactly 4400000ugnot");
    tokens = tokenBalance(winnerAddr);
    before = { winner: credit(winnerAddr), owner: credit(ownerAddr) };
    must(multi(winner, [
      { func: "Fund", args: [sale.id], send: 4_400_000 },
      { func: "WithdrawTokens", args: [tokenKey] },
    ]), "one transaction: pay, and take the tokens");
    assert.strictEqual(view(`StatusOf(${sale.id})`), "settled");
    assert.strictEqual(tokenBalance(winnerAddr), tokens + SWAP_AMOUNT);
    assert.strictEqual(credit(ownerAddr) - before.owner, 4_400_000 + OWNER_DEPOSIT);
    assert.strictEqual(credit(winnerAddr) - before.winner, OFFER_DEPOSIT);
    console.log("   ok       in that one step: the winner holds 250 PTT, 4.4 GNOT are owed to the owner, deposits returned");

    step("The books after the swaps");
    assert.deepStrictEqual(views(`TokenBooks("${tokenKey}")`).map(Number), [0, 0, 0]);
    console.log("   ok       Parley holds no tokens: every one was paid out");
    const [held, owed, balance] = views("Books()").map(Number);
    assert.strictEqual(held + owed, balance, "the GNOT books do not balance");
    console.log(`   ok       GNOT books balance: ${held} locked + ${owed} owed = ${balance} held`);
  }

  // ------------------------------------------------------------------
  if (APPROVED && TRACKRECORD) {
    step("Offer rules decide who may offer");
    const refusedByRule = "an offer rule refused this offer";
    const seal = z.hex32(z.seal(1n, 1n));
    const postWith = async (rules) => {
      const req = await newRequest({ kind: "job", title: "Rules", direction: PAYING, limit: 5_000_000n, offerRules: rules });
      const names = rules.split(",").map((x) => x.split("/").pop()).join(" + ");
      return idFrom(must(call(owner, "Post", postArgs(req), OWNER_DEPOSIT), `Post naming ${names}`));
    };
    const approved = (i) => view(`IsApproved("${ownerAddr}","${fillerAddrs[i]}")`, APPROVED) === "true";
    const approve = (i) => {
      if (!approved(i)) must(call(owner, "Approve", [fillerAddrs[i]], 0, APPROVED), `the owner approves filler ${i}`);
    };

    // Approved fillers: filler 0 is on the owner's list, filler 2 is not.
    approve(0);
    let rid = await postWith(APPROVED);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone not approved", refusedByRule);
    must(call(fillers[0], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from an approved filler");

    // Track record: filler 1 was paid in a deal above; filler 2 has never
    // finished a deal.
    assert.ok(Number(view(`Completed("${fillerAddrs[1]}")`)) >= 1);
    assert.strictEqual(view(`Completed("${fillerAddrs[2]}")`), "0");
    rid = await postWith(TRACKRECORD);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with no finished deal", refusedByRule);
    must(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with a finished deal");

    // Both rules on one request: both must agree.
    rid = await postWith(`${APPROVED},${TRACKRECORD}`);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone who meets neither rule", refusedByRule);
    if (Number(view(`Completed("${fillerAddrs[0]}")`)) === 0) {
      mustRefuse(call(fillers[0], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone approved but with no finished deal", refusedByRule);
    }
    if (!approved(1)) {
      mustRefuse(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with a finished deal who is not approved", refusedByRule);
    }
    approve(1);
    must(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone approved and with a finished deal");
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log("\nEND TO END: PASSED");
  process.exit(0);
})().catch((e) => {
  console.error(`\nEND TO END: FAILED\n${e.message}`);
  process.exit(1);
});
