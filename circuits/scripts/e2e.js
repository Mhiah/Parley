// Runs one whole Parley request against a live chain, with real proofs, and
// checks every step. It is the end-to-end check: the same programs, the same
// keys and the same helper code a person's device would use.
//
// What it does: an owner posts a paying request with a hidden limit; three
// fillers send sealed offers; each hands over a locked copy with a proof;
// the owner reads them, closes with one proof, pays the winner; everyone
// withdraws. Along the way it tries things that must be refused. If the two
// offer rules are named, it then checks that each decides who may offer.
//
// It needs gnokey and four funded accounts. Everything comes from the
// environment, so the same script runs on a local chain or a testnet:
//
//   GNOKEY       path to gnokey                     (default: gnokey)
//   REMOTE       RPC address                        (default: 127.0.0.1:26657)
//   CHAINID      chain id                           (default: dev)
//   PARLEY       realm path of the main program
//   RULE         realm path of the privacy rule
//   APPROVED     realm path of the approved-fillers offer rule   (optional)
//   TRACKRECORD  realm path of the track-record offer rule       (optional)
//   OWNER        "<key name>@<gnokey home>" of the owner
//   FILLERS      three of the same, comma separated
//   WINDOW       offer window in seconds            (default: 60)
//   STEP         each later window in seconds       (default: 60)
//   GAS_WANTED   gas for each call                  (default: 200000000)
//   GAS_FEE      fee for each call                  (default: 1000000ugnot)
//
// Keys are expected to have an empty password, which is only sensible for
// throwaway test keys.
const { spawnSync } = require("node:child_process");
const assert = require("node:assert");
const z = require("../lib/parley");

const env = (name, fallback) => process.env[name] || fallback;
const GNOKEY = env("GNOKEY", "gnokey");
const REMOTE = env("REMOTE", "127.0.0.1:26657");
const CHAINID = env("CHAINID", "dev");
const PARLEY = env("PARLEY");
const RULE = env("RULE");
const APPROVED = env("APPROVED");
const TRACKRECORD = env("TRACKRECORD");
const WINDOW = Number(env("WINDOW", "60"));
const STEP = Number(env("STEP", "60"));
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

const OWNER_DEPOSIT = 2_000_000;
const OFFER_DEPOSIT = 500_000;
const LIMIT = 5_000_000n; // the most the owner will pay; never sent anywhere
const AMOUNTS = [4_200_000n, 3_100_000n, 4_900_000n];

function gnokey(args, input = "\n") {
  const r = spawnSync(GNOKEY, args, { input, encoding: "utf8", env: process.env });
  return { ok: r.status === 0, out: (r.stdout || "") + (r.stderr || "") };
}

function addressOf(acct) {
  const { out } = gnokey(["list", "-home", acct.home]);
  const m = out.match(new RegExp(`\\d+\\. ${acct.name} \\(local\\) - addr: (g1[0-9a-z]+)`));
  if (!m) throw new Error(`no key named ${acct.name} in ${acct.home}`);
  return m[1];
}

// call sends one transaction. It returns {ok, out, gas}.
function call(acct, func, args, send, pkg = PARLEY) {
  const a = ["maketx", "call", "-pkgpath", pkg, "-func", func];
  for (const v of args) a.push("-args", String(v));
  if (send) a.push("-send", `${send}ugnot`);
  a.push("-gas-fee", GAS_FEE, "-gas-wanted", GAS_WANTED, "-broadcast", "-chainid", CHAINID,
    "-remote", REMOTE, "-insecure-password-stdin", "-home", acct.home, acct.name);
  const r = gnokey(a);
  const gas = (r.out.match(/GAS USED:\s+(\d+)/) || [])[1];
  return { ...r, gas: gas ? Number(gas) : null };
}

// view runs a read-only expression in the main program and returns its
// first result as text.
function view(expr, pkg = PARLEY) {
  const r = gnokey(["query", "vm/qeval", "-remote", REMOTE, "-data", `${pkg}.${expr}`]);
  if (!r.ok) throw new Error(`query failed: ${expr}\n${r.out}`);
  const str = r.out.match(/data: \((".*") string\)/s);
  if (str) return JSON.parse(str[1]);
  const num = r.out.match(/data: \((-?\d+) [a-z0-9]+\)/);
  if (num) return num[1];
  const bool = r.out.match(/data: \((true|false) bool\)/);
  if (bool) return bool[1];
  throw new Error(`could not read the answer to ${expr}:\n${r.out}`);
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
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitUntil(id, field) {
  for (;;) {
    const r = JSON.parse(view(`RequestJSON(${id})`));
    if (r.now >= r[field]) return;
    await sleep(Math.min(5000, (r[field] - r.now) * 1000 + 500));
  }
}

(async () => {
  const ownerAddr = addressOf(owner);
  const fillerAddrs = fillers.map(addressOf);

  step("The owner posts a request with a hidden limit");
  const secret = z.randomField();
  const keys = await z.ownerKeys(secret);
  const sealed = z.hex32(z.seal(LIMIT, keys.limitSalt));
  const weak = z.encodeKey((await z.weakKeys())[0]);
  const postArgs = (key) => ["job", "End-to-end run", "Three fillers, one hidden limit.", 0, sealed, key, RULE, "",
    WINDOW, STEP, OWNER_DEPOSIT, OFFER_DEPOSIT];
  mustRefuse(call(owner, "Post", postArgs(weak), OWNER_DEPOSIT), "a request with a weak owner key",
    "the privacy rule refused this sealed limit or owner key");
  const posted = must(call(owner, "Post", postArgs(z.encodeKey(keys.publicKey)), OWNER_DEPOSIT), "Post");
  const id = Number(posted.out.match(/\((\d+) uint64\)/)[1]);
  console.log(`   request ${id}`);

  step("Three fillers send sealed offers");
  const offers = [];
  for (let i = 0; i < 3; i++) {
    const request = JSON.parse(view(`RequestJSON(${id})`));
    const ownerKey = z.decodeKey(request.ownerKey);
    // A filler's device checks the owner's key itself before locking to it.
    assert.ok(await z.goodOwnerKey(ownerKey), "the owner's key is not safe to lock to");
    const offer = await z.lockOffer({ amount: AMOUNTS[i], ownerKey });
    offers.push({ offer, ownerKey });
    must(call(fillers[i], "Offer", [id, z.hex32(offer.commitment)], OFFER_DEPOSIT), `Offer from filler ${i}`);
  }
  mustRefuse(call(fillers[0], "Offer", [id, z.hex32(offers[0].offer.commitment)], OFFER_DEPOSIT),
    "a second offer from the same filler", "one offer per person");

  step("Nothing can be handed over while offers are still being taken");
  const contexts = fillerAddrs.map((a) => BigInt("0x" + view(`HandOverContext(${id},"${a}")`)));
  const proofs = [];
  for (let i = 0; i < 3; i++) {
    const { proof } = await z.proveOffer({ offer: offers[i].offer, ownerKey: offers[i].ownerKey, context: contexts[i] });
    proofs.push(z.encodeProof(proof));
  }
  mustRefuse(call(fillers[0], "HandOver", [id, z.encodeLocked(offers[0].offer), proofs[0]]),
    "a hand-over during the offer window", "offers cannot be handed over now");

  step("Waiting for the offer window to end");
  await waitUntil(id, "offerEnd");

  step("Each filler hands over a locked copy, with a proof");
  const lying = { ...offers[0].offer, ctAmount: (offers[0].offer.ctAmount + 1n) % z.P };
  mustRefuse(call(fillers[0], "HandOver", [id, z.encodeLocked(lying), proofs[0]]),
    "a locked copy that does not hold the sealed amount", "the privacy rule did not accept the proof");
  mustRefuse(call(fillers[1], "HandOver", [id, z.encodeLocked(offers[0].offer), proofs[0]]),
    "filler 0's locked copy and proof, sent by filler 1", "the privacy rule did not accept the proof");
  for (let i = 0; i < 3; i++) {
    must(call(fillers[i], "HandOver", [id, z.encodeLocked(offers[i].offer), proofs[i]]), `HandOver from filler ${i}`);
  }

  step("The owner reads the offers, using only the chain and their own secret");
  const onChain = JSON.parse(view(`OffersJSON(${id})`));
  const inputs = JSON.parse(view(`ClosingInputs(${id})`));
  const opened = [];
  for (let slot = 0; slot < z.SLOTS; slot++) {
    const seal = inputs.seals[slot];
    if (seal === "") {
      opened.push(null);
      continue;
    }
    const o = onChain[slot];
    assert.strictEqual(o.seal, seal);
    const read = await z.readOffer({ secretKey: keys.secretKey, commitment: BigInt("0x" + seal), ...z.decodeLocked(o.locked) });
    assert.ok(read, `the owner could not read the offer in slot ${slot}`);
    opened.push({ ...read, commitment: BigInt("0x" + seal) });
  }
  assert.deepStrictEqual(opened.slice(0, 3).map((o) => o.amount), AMOUNTS, "the owner read the wrong amounts");
  console.log(`   ok       the owner read ${opened.filter(Boolean).length} offers`);
  const stranger = await z.ownerKeys(z.randomField());
  const peek = await z.readOffer({ secretKey: stranger.secretKey, commitment: BigInt("0x" + onChain[0].seal), ...z.decodeLocked(onChain[0].locked) });
  assert.strictEqual(peek, null);
  console.log("   ok       someone without the owner's secret reads nothing");

  step("The owner closes with one proof");
  const told = z.pickBest({ offers: opened, limit: LIMIT, direction: z.PAYING });
  assert.deepStrictEqual(told, { meets: true, winner: 1, amount: 3_100_000n });
  const { proof } = await z.proveClose({
    limit: LIMIT, limitSalt: keys.limitSalt, direction: z.PAYING, context: BigInt("0x" + inputs.context), offers: opened,
  });
  const closeProof = z.encodeProof(proof);
  const refused = "the privacy rule did not accept the proof";
  mustRefuse(call(owner, "Close", [id, true, 0, 4_200_000, closeProof]), "naming a worse offer as the winner", refused);
  mustRefuse(call(owner, "Close", [id, true, 1, 3_000_000, closeProof]), "naming a lower winning amount", refused);
  mustRefuse(call(owner, "Close", [id, false, 0, 0, closeProof]), "claiming there is no deal", refused);
  mustRefuse(call(fillers[0], "Close", [id, true, 1, 3_100_000, closeProof]), "a closing sent by someone else", "only the owner can close");
  must(call(owner, "Close", [id, told.meets, told.winner, told.amount, closeProof]), "Close");
  assert.strictEqual(view(`StatusOf(${id})`), "matched");

  step("What the chain now shows");
  const after = JSON.parse(view(`RequestJSON(${id})`));
  const everything = view(`RequestJSON(${id})`) + view(`OffersJSON(${id})`) + view(`Render("${id}")`);
  assert.strictEqual(after.winner, 1);
  assert.strictEqual(after.amount, 3_100_000);
  for (const hidden of ["4200000", "4900000", "5000000", "4.2 GNOT", "4.9 GNOT"]) {
    assert.ok(!everything.includes(hidden), `${hidden} is visible on chain`);
  }
  // The limit as the page would write it: "5 GNOT", but not "0.5 GNOT".
  assert.ok(!/(^|[^0-9.])5 GNOT/.test(everything), "the limit is visible on chain");
  console.log("   ok       winner and winning amount are public: slot 1, 3.1 GNOT");
  console.log("   ok       neither losing amount, nor the limit, appears anywhere");

  step("The owner pays, and everyone withdraws");
  must(call(owner, "Fund", [id], 3_100_000), "Fund");
  must(call(owner, "Release", [id]), "Release");
  assert.strictEqual(view(`StatusOf(${id})`), "settled");
  const credits = [ownerAddr, ...fillerAddrs].map((a) => Number(view(`CreditOf("${a}")`)));
  // Exact when these accounts had nothing waiting from an earlier run.
  console.log(`   credits  owner ${credits[0]}, fillers ${credits.slice(1).join(", ")}`);
  assert.ok(credits[0] >= OWNER_DEPOSIT && credits[1] >= OFFER_DEPOSIT && credits[3] >= OFFER_DEPOSIT);
  assert.ok(credits[2] >= 3_100_000 + OFFER_DEPOSIT, "the winner was not paid");
  must(call(owner, "Withdraw", []), "Withdraw by the owner");
  for (let i = 0; i < 3; i++) must(call(fillers[i], "Withdraw", []), `Withdraw by filler ${i}`);
  for (const a of [ownerAddr, ...fillerAddrs]) assert.strictEqual(view(`CreditOf("${a}")`), "0");
  mustRefuse(call(owner, "Withdraw", []), "a second withdrawal", "nothing to withdraw");

  if (APPROVED && TRACKRECORD) {
    step("Offer rules decide who may offer");
    const refusedByRule = "an offer rule refused this offer";
    const seal = z.hex32(z.seal(1n, 1n));
    const postWith = (rules) => {
      const args = postArgs(z.encodeKey(keys.publicKey));
      args[7] = rules;
      const names = rules.split(",").map((x) => x.split("/").pop()).join(" + ");
      const r = must(call(owner, "Post", args, OWNER_DEPOSIT), `Post naming ${names}`);
      return Number(r.out.match(/\((\d+) uint64\)/)[1]);
    };
    const approved = (i) => view(`IsApproved("${ownerAddr}","${fillerAddrs[i]}")`, APPROVED) === "true";
    const approve = (i) => {
      if (!approved(i)) must(call(owner, "Approve", [fillerAddrs[i]], 0, APPROVED), `the owner approves filler ${i}`);
    };

    // Approved fillers: filler 0 is on the owner's list, filler 2 is not.
    approve(0);
    let rid = postWith(APPROVED);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone not approved", refusedByRule);
    must(call(fillers[0], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from an approved filler");

    // Track record: filler 1 was paid in the deal above; filler 2 has
    // never finished a deal.
    assert.ok(Number(view(`Completed("${fillerAddrs[1]}")`)) >= 1);
    assert.strictEqual(view(`Completed("${fillerAddrs[2]}")`), "0");
    rid = postWith(TRACKRECORD);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with no finished deal", refusedByRule);
    must(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with a finished deal");

    // Both rules on one request: both must agree.
    rid = postWith(`${APPROVED},${TRACKRECORD}`);
    mustRefuse(call(fillers[2], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone who meets neither rule", refusedByRule);
    mustRefuse(call(fillers[0], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone approved but with no finished deal", refusedByRule);
    if (!approved(1)) {
      mustRefuse(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone with a finished deal who is not approved", refusedByRule);
    }
    approve(1);
    must(call(fillers[1], "Offer", [rid, seal], OFFER_DEPOSIT), "an offer from someone approved and with a finished deal");
  }

  console.log("\nEND TO END: PASSED");
  process.exit(0);
})().catch((e) => {
  console.error(`\nEND TO END: FAILED\n${e.message}`);
  process.exit(1);
});
