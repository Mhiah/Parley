// Checks the parts of the website that decide what is saved on a device, what
// is sent to the chain, and what a person is told. No chain and no browser
// are needed: storage is a stand-in kept in memory.
//
//   npm test
import assert from "node:assert";

// A stand-in for the browser's storage, with a switch to make it fail.
const kept = new Map();
let storageBroken = false;
globalThis.localStorage = {
  getItem: (k) => (kept.has(k) ? kept.get(k) : null),
  setItem: (k, v) => { if (!storageBroken) kept.set(k, String(v)); },
  removeItem: (k) => kept.delete(k),
};

const { NET, GAS, LIMITS, FEE_PER_1000_GAS } = await import("../src/config.js");
const zk = await import("../src/core/zk.js");
const format = await import("../src/core/format.js");
const secrets = await import("../src/core/secrets.js");
const wallet = await import("../src/core/wallet.js");
const actions = await import("../src/core/actions.js");
const device = await import("../src/core/device.js");
const { stage, people, ENDED, TASKS } = await import("../src/core/stage.js");
const { parseValues } = await import("../src/core/chain.js");

let passed = 0;
const ok = (name) => { passed++; console.log(`  ok    ${name}`); };
const rejects = async (fn, pattern) => assert.rejects(fn, (e) => pattern.test(e.message) || assert.fail(`wrong reason: ${e.message}`));

let state = 4242n;
const next = (n) => { state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n); return Number((state >> 33n) % BigInt(n)); };
const P = NET.paths.parley;

// ---------------------------------------------------------------- amounts

for (let i = 0; i < 2000; i++) {
  const n = BigInt(next(2_000_000_000)) * BigInt(next(5000) + 1) + 1n;
  assert.strictEqual(format.parseUnits(format.units(n)), n, `${n} written and read back`);
  const d = next(19);
  assert.strictEqual(format.parseUnits(format.units(n, d), d), n, `${n} with ${d} places`);
}
ok("2,000 random amounts survive being written and read back, at 0 to 18 decimal places");

for (const bad of ["", " ", "0", "0.0", "-1", "+1", "1e6", "0x10", "1.", ".5", "1.2.3", "1 2", "abc", "1.0000001", "１", "1,5.", "NaN", "Infinity"]) {
  assert.strictEqual(format.parseGnot(bad), null, `"${bad}" is refused`);
}
assert.strictEqual(format.parseGnot("​5﻿"), 5_000_000n);
assert.strictEqual(format.parseGnot("  3.1 "), 3_100_000n);
assert.strictEqual(format.parseGnot("1,250.5"), 1_250_500_000n);
assert.strictEqual(format.parseGnot("0.000001"), 1n);
assert.strictEqual(format.units(-3_100_000n), "-3.1");
assert.strictEqual(format.units(1_234_567_000_000n), "1,234,567");
assert.strictEqual(format.gnot(100_000), "0.1 GNOT");
ok("18 kinds of bad amount are refused, and hidden characters, spaces and commas are not a reason to refuse");

assert.strictEqual(format.span(0), "0 seconds");
assert.strictEqual(format.span(1), "1 second");
assert.strictEqual(format.span(59), "59 seconds");
assert.strictEqual(format.span(60), "1 minute");
assert.strictEqual(format.span(3600), "1 hour");
assert.strictEqual(format.span(3661), "1 hour 1 minute");
assert.strictEqual(format.span(100800), "1 day 4 hours");
assert.strictEqual(format.span(86400 * 2 + 59), "2 days");
assert.strictEqual(format.span(-5), "0 seconds");
assert.strictEqual(format.shortAddr("g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp"), "g127ql…cprp");
assert.strictEqual(format.shortAddr(""), "");
assert.strictEqual(format.shortAddr("short"), "short");
assert.strictEqual(format.plural(1, "offer"), "1 offer");
assert.strictEqual(format.plural(0, "offer"), "0 offers");
assert.strictEqual(format.plural(2, "reply", "replies"), "2 replies");
assert.strictEqual(format.kindName("supplies"), "Supplies");
assert.strictEqual(format.kindName("unheard-of"), "unheard-of");
assert.match(format.when(1797001092), /^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/);
ok("times, lengths of time, short addresses and counts are worded correctly");

// ------------------------------------------------------- sealing and locking

for (let i = 0; i < 200; i++) {
  const n = i < 3 ? [0n, 1n, zk.P - 1n][i] : zk.randomField();
  assert.deepStrictEqual(zk.fromHex(zk.hex32(n), 1), [n]);
}
assert.throws(() => zk.hex32(1n << 256n), /wider than 32 bytes/);
for (const bad of ["", "ab", "g".repeat(64), "A".repeat(64), "0".repeat(63), "0".repeat(65)]) assert.throws(() => zk.fromHex(bad, 1));
assert.throws(() => zk.decodeLocked("0".repeat(64 * 3)));
ok("200 numbers survive the chain's hex form, and 8 malformed hex values are refused");

{
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const f = zk.randomField();
    const s = zk.randomScalar();
    assert.ok(f >= 0n && f < zk.P);
    assert.ok(s > 0n && s < zk.SUBORDER);
    seen.add(f).add(s);
  }
  assert.strictEqual(seen.size, 600);
}
ok("300 random secrets and 300 random locking numbers are in range and never repeat");

{
  const owner = zk.ownerKeys(zk.randomField());
  const seals = new Set();
  for (let i = 0; i < 50; i++) seals.add(zk.lockOffer({ amount: 3_100_000n, ownerKey: owner.publicKey }).commitment);
  assert.strictEqual(seals.size, 50);
  assert.strictEqual(zk.seal(5n, 9n), zk.seal(5n, 9n));
  assert.notStrictEqual(zk.seal(5n, 9n), zk.seal(5n, 10n));
  assert.notStrictEqual(zk.seal(5n, 9n), zk.seal(6n, 9n));
}
ok("the same price sealed 50 times gives 50 different seals, so a seal says nothing about the price");

{
  let caught = 0;
  for (let i = 0; i < 40; i++) {
    const owner = zk.ownerKeys(zk.randomField());
    const o = zk.lockOffer({ amount: BigInt(next(9_000_000) + 1), ownerKey: owner.publicKey });
    const again = zk.decodeLocked(zk.encodeLocked(o));
    assert.deepStrictEqual(zk.readOffer({ secretKey: owner.secretKey, commitment: o.commitment, ...again }), { amount: o.amount, salt: o.salt });
    const spoiled = [
      { ...again, ctAmount: (again.ctAmount + 1n) % zk.P },
      { ...again, ctSalt: (again.ctSalt + 1n) % zk.P },
      { ...again, rPoint: zk.mulPoint(again.rPoint, 2n) },
    ];
    for (const s of spoiled) {
      assert.strictEqual(zk.readOffer({ secretKey: owner.secretKey, commitment: o.commitment, ...s }), null);
      caught++;
    }
    assert.strictEqual(zk.readOffer({ secretKey: owner.secretKey, commitment: o.commitment + 1n, ...again }), null);
    caught++;
  }
  assert.strictEqual(caught, 160);
}
ok("40 locked offers read back exactly, and all 160 tampered copies are caught");

{
  for (let round = 0; round < 1000; round++) {
    const direction = next(2) === 0 ? zk.PAYING : zk.RECEIVING;
    const limit = BigInt(next(50));
    const offers = [];
    for (let i = 0; i < zk.SLOTS; i++) offers.push(next(3) === 0 ? null : { amount: BigInt(next(50)) });
    const got = zk.pickBest({ offers, limit, direction });
    const live = offers.map((o, i) => (o ? { i, a: o.amount } : null)).filter(Boolean);
    if (!got.meets) {
      // no offer at all, or the best one does not meet the limit
      const best = live.reduce((b, o) => (b === null || (direction === zk.PAYING ? o.a < b : o.a > b) ? o.a : b), null);
      assert.ok(best === null || (direction === zk.PAYING ? best > limit : best < limit));
      assert.deepStrictEqual(got, { meets: false, winner: 0, amount: 0n });
      continue;
    }
    assert.strictEqual(offers[got.winner].amount, got.amount);
    assert.ok(direction === zk.PAYING ? got.amount <= limit : got.amount >= limit);
    for (const o of live) {
      assert.ok(direction === zk.PAYING ? o.a >= got.amount : o.a <= got.amount, "no offer beats the winner");
      if (o.a === got.amount) assert.ok(o.i >= got.winner, "a tie goes to the earlier slot");
    }
  }
}
ok("1,000 random requests: the winner meets the limit, nothing beats it, and ties go to the earlier slot");

// ---------------------------------------------------- secrets on this device

const SEAL_A = "0a".repeat(32);
const SEAL_B = "0b".repeat(32);
{
  kept.clear();
  assert.strictEqual(secrets.limitFor(SEAL_A), null);
  assert.deepStrictEqual(secrets.counts(), { limits: 0, offers: 0 });
  secrets.saveLimit(SEAL_A, { secret: "11", limit: "5000000", title: "Logo" });
  secrets.saveOffer(SEAL_B, { amount: "3100000", salt: "7", r: "9" });
  assert.strictEqual(secrets.limitFor(SEAL_A).limit, "5000000");
  assert.strictEqual(secrets.offerFor(SEAL_B).amount, "3100000");
  assert.strictEqual(secrets.offerFor(SEAL_A), null);
  assert.deepStrictEqual(secrets.counts(), { limits: 1, offers: 1 });
  assert.ok([...kept.keys()].every((k) => k.includes(NET.chainId) && k.includes(P)), "filed under this network and this copy of the program");
}
ok("a saved limit and a saved offer are found again by their seals, filed under this network");

{
  const copy = secrets.exportCopy();
  kept.clear();
  assert.strictEqual(secrets.importCopy(copy), 2);
  assert.strictEqual(secrets.limitFor(SEAL_A).secret, "11");
  assert.strictEqual(secrets.offerFor(SEAL_B).r, "9");
  assert.strictEqual(secrets.importCopy(copy), 0, "restoring the same copy twice adds nothing");
  // restoring never removes what is already here
  secrets.saveOffer("0c".repeat(32), { amount: "1", salt: "2", r: "3" });
  secrets.importCopy(copy);
  assert.deepStrictEqual(secrets.counts(), { limits: 1, offers: 2 });
}
ok("a downloaded secret file restores everything, twice adds nothing, and restoring never removes");

{
  const good = JSON.parse(secrets.exportCopy());
  const wrong = (change, pattern) => assert.throws(() => secrets.importCopy(typeof change === "string" ? change : JSON.stringify({ ...good, ...change })), pattern);
  wrong("not json", /not a Parley secret file/);
  wrong("[]", /not a Parley secret file/);
  wrong("null", /not a Parley secret file/);
  wrong({ parley: "other" }, /not a Parley secret file/);
  wrong({ limits: "x" }, /not a Parley secret file/);
  wrong({ chain: "gnoland-1" }, /different network/);
  wrong({ program: "gno.land/r/someone/else" }, /different network/);
  // entries that are not what they should be are skipped, the rest still come in
  kept.clear();
  const mixed = {
    ...good,
    limits: { ...good.limits, short: { secret: "1", limit: "2" }, ["0d".repeat(32)]: { secret: "1x", limit: "2" }, ["0e".repeat(32)]: { secret: "1" } },
    offers: { ...good.offers, ["0f".repeat(32)]: { amount: "-1", salt: "2", r: "3" }, ["1a".repeat(32)]: { amount: 5, salt: "2", r: "3" } },
  };
  assert.strictEqual(secrets.importCopy(JSON.stringify(mixed)), Object.keys(good.limits).length + Object.keys(good.offers).length);
  assert.strictEqual(secrets.limitFor("0d".repeat(32)), null);
  assert.strictEqual(secrets.offerFor("0f".repeat(32)), null);
  const long = { ...good, limits: { [SEAL_A]: { secret: "1", limit: "2", title: "x".repeat(500) } }, offers: {} };
  secrets.importCopy(JSON.stringify(long));
  assert.strictEqual(secrets.limitFor(SEAL_A).title.length, 80);
}
ok("7 wrong secret files are refused with the reason, and 5 malformed entries inside a good file are skipped");

{
  kept.clear();
  storageBroken = true;
  assert.throws(() => secrets.saveLimit(SEAL_A, { secret: "1", limit: "2", title: "" }), /did not save your secret/);
  assert.throws(() => secrets.saveOffer(SEAL_B, { amount: "1", salt: "2", r: "3" }), /did not save your secret/);
  // an offer whose secret could not be saved is never turned into a transaction
  const owner = zk.ownerKeys(5n);
  assert.throws(() => actions.offer({ id: 1, ownerKey: zk.encodeKey(owner.publicKey), offerDeposit: 100000 }, 3n), /did not save your secret/);
  await rejects(() => actions.post({ title: "t", rules: [], direction: 0 }, actions.sealLimit(5n)), /did not save your secret/);
  storageBroken = false;
  kept.set(`parley.secrets.v1:${NET.chainId}:${P}`, "{broken");
  assert.deepStrictEqual(secrets.counts(), { limits: 0, offers: 0 });
}
ok("when the browser will not save a secret, posting and offering stop before anything is sent");

// ------------------------------------------------ what is sent to the chain

{
  const c = wallet.call(P, "Offer", [12, "00ab", true], 500000);
  assert.deepStrictEqual(c, { kind: "call", pkg: P, func: "Offer", args: ["12", "00ab", "true"], send: 500000n });
  assert.deepStrictEqual(wallet.toWalletMessage(c, "g1me"), {
    type: "/vm.m_call",
    value: { caller: "g1me", send: "500000ugnot", pkg_path: P, func: "Offer", args: ["12", "00ab", "true"] },
  });
  assert.strictEqual(wallet.toWalletMessage(wallet.call(P, "Withdraw"), "g1me").value.send, "");
  const pkg = wallet.addPackage("gno.land/r/x/y", "y", [{ name: "y.gno", body: "package y" }]);
  assert.deepStrictEqual(wallet.toWalletMessage(pkg, "g1me"), {
    type: "/vm.m_addpkg",
    value: { creator: "g1me", deposit: "", package: { name: "y", path: "gno.land/r/x/y", files: [{ name: "y.gno", body: "package y" }] } },
  });
  assert.strictEqual(wallet.toWalletMessage(wallet.addPackage("p", "n", [], 7), "g1me").value.deposit, "7ugnot");
  assert.throws(() => wallet.toWalletMessage({ kind: "other" }, "g1me"), /unknown message kind/);
}
ok("a call and a package become exactly the messages a wallet signs, with coins only when some are sent");

{
  const req = { id: 7, amount: 3_400_000, direction: 0, token: "", winner: 0 };
  for (const [fn, name] of [["release", "Release"], ["claim", "Claim"], ["refund", "Refund"], ["cancel", "Cancel"], ["expire", "Expire"], ["giveUp", "Default"]]) {
    assert.deepStrictEqual(actions[fn](req), { calls: [wallet.call(P, name, [7])], gas: GAS.simple });
  }
  assert.deepStrictEqual(actions.fund(req, [{ filler: "g1w" }]), { calls: [wallet.call(P, "Fund", [7], 3_400_000)], gas: GAS.simple });
  // being paid in coins for tokens the owner locked: paying also hands the tokens over
  assert.strictEqual(actions.fund({ ...req, direction: 1, token: NET.testTokenKey }, [{ filler: "g1w" }]).gas, GAS.fund);
  assert.deepStrictEqual(actions.withdraw({ coins: true, tokens: [] }).calls, [wallet.call(P, "Withdraw")]);
  assert.deepStrictEqual(actions.withdraw({ coins: false, tokens: ["a.T"] }).calls, [wallet.call(P, "WithdrawTokens", ["a.T"])]);
  assert.deepStrictEqual(actions.withdraw({ coins: true, tokens: ["a.T", "b.U"] }).calls.map((c) => c.func), ["WithdrawTokens", "WithdrawTokens", "Withdraw"]);
  assert.deepStrictEqual(actions.approve("g1x").calls, [wallet.call(NET.paths.approved, "Approve", ["g1x"])]);
  assert.deepStrictEqual(actions.unapprove("g1x").calls, [wallet.call(NET.paths.approved, "Remove", ["g1x"])]);
  assert.deepStrictEqual(actions.setMinimumDeals(3).calls, [wallet.call(NET.paths.trackrecord, "SetMinimum", [3])]);
  assert.deepStrictEqual(actions.close({ id: 7, handed: 0 }, []).constructor.name, "Promise");
  assert.deepStrictEqual(await actions.close({ id: 7, handed: 0 }, []), { calls: [wallet.call(P, "Close", [7, false, 0, 0, ""])], gas: GAS.closeNoOffers });
}
ok("each of the 13 simple actions becomes the right call, to the right program, with the right coins");

{
  kept.clear();
  const sealed = actions.sealLimit(5_000_000n);
  const keys = zk.ownerKeys(sealed.secret);
  assert.strictEqual(sealed.sealed, zk.hex32(zk.seal(5_000_000n, keys.limitSalt)));
  assert.strictEqual(sealed.ownerKey, zk.encodeKey(keys.publicKey));
  assert.notStrictEqual(actions.sealLimit(5_000_000n).sealed, sealed.sealed, "the same limit seals differently each time");
  assert.deepStrictEqual(secrets.counts(), { limits: 0, offers: 0 }, "sealing alone saves nothing");

  const form = { kind: "job", title: "Logo for a bakery", details: "d", direction: 0, offerWindow: 600, step: 300, ownerDeposit: 1_000_000, offerDeposit: 100_000, rules: ["a/b", "c/d"], token: "" };
  const tx = await actions.post(form, sealed);
  assert.strictEqual(tx.gas, GAS.post);
  assert.strictEqual(tx.calls.length, 1);
  assert.deepStrictEqual(tx.calls[0], wallet.call(P, "Post", ["job", "Logo for a bakery", "d", 0, sealed.sealed, sealed.ownerKey, NET.paths.zkprivacy, "a/b,c/d", 600, 300, 1_000_000, 100_000, "", 0], 1_000_000));
  assert.deepStrictEqual({ ...secrets.limitFor(sealed.sealed), savedAt: 0 }, { secret: sealed.secret.toString(), limit: "5000000", title: "Logo for a bakery", savedAt: 0 });
  assert.ok(!JSON.stringify(tx, (k, v) => (typeof v === "bigint" ? v.toString() : v)).includes(sealed.secret.toString()), "the secret is not in the transaction");
  assert.ok(!tx.calls[0].args.includes("5000000"), "the limit is not in the transaction");
}
ok("posting saves the secret first, then sends the seal and the key, and never the limit or the secret");

{
  kept.clear();
  const owner = zk.ownerKeys(zk.randomField());
  const req = { id: 3, ownerKey: zk.encodeKey(owner.publicKey), offerDeposit: 400_000 };
  const tx = actions.offer(req, 3_700_000n);
  assert.strictEqual(tx.gas, GAS.offer);
  assert.strictEqual(tx.calls.length, 1);
  const [id, seal] = tx.calls[0].args;
  assert.deepStrictEqual(tx.calls[0], wallet.call(P, "Offer", [3, seal], 400_000));
  assert.strictEqual(id, "3");
  const mine = secrets.offerFor(seal);
  assert.strictEqual(mine.amount, "3700000");
  assert.strictEqual(zk.hex32(zk.seal(3_700_000n, BigInt(mine.salt))), seal, "the saved price and salt open the seal that was sent");
  assert.ok(!tx.calls[0].args.join(" ").includes("3700000"), "the price is not in the transaction");
  // a request whose key would let anyone read the offer
  const weak = zk.encodeKey([0n, 1n]);
  assert.throws(() => actions.offer({ ...req, ownerKey: weak }, 3_700_000n), /not safe to lock an offer to/);
  assert.strictEqual(secrets.counts().offers, 1, "nothing is saved for a refused offer");
  assert.throws(() => actions.offer({ ...req, ownerKey: "zz" }, 1n));
}
ok("offering saves the price first, sends only the seal and the deposit, and refuses a request with a weak key");

{
  kept.clear();
  const sealed = actions.sealLimit(5_000_000n);
  const keys = zk.ownerKeys(sealed.secret);
  const amounts = [4_200_000n, 3_100_000n, 4_900_000n, 3_100_000n];
  const offers = amounts.map((amount, i) => {
    const o = zk.lockOffer({ amount, ownerKey: keys.publicKey });
    return { filler: `g1f${i}`, seal: zk.hex32(o.commitment), handed: i !== 2, locked: i !== 2 ? zk.encodeLocked(o) : "" };
  });
  const req = { id: 9, sealed: sealed.sealed, direction: 0 };
  assert.strictEqual(actions.readOffers(req, offers), null, "without the secret nothing can be read");
  await rejects(() => actions.close({ ...req, handed: 3 }, offers), /does not have this request's secret/);
  secrets.saveLimit(sealed.sealed, { secret: sealed.secret.toString(), limit: "5000000", title: "" });
  const read = actions.readOffers(req, offers);
  assert.deepStrictEqual(read.slots.map((s) => (s ? s.amount : null)), [4_200_000n, 3_100_000n, null, 3_100_000n]);
  assert.deepStrictEqual(read.best, { meets: true, winner: 1, amount: 3_100_000n });
  assert.deepStrictEqual(actions.readOffers({ ...req, direction: 1 }, offers).best, { meets: false, winner: 0, amount: 0n });
  // the wrong limit saved under this seal is noticed
  secrets.saveLimit(sealed.sealed, { secret: sealed.secret.toString(), limit: "5000001", title: "" });
  assert.strictEqual(actions.readOffers(req, offers), null);
  // a filler without the saved price cannot hand over
  await rejects(() => actions.handOver({ id: 9, ownerKey: sealed.ownerKey }, offers[0], "g1f0"), /does not have the price behind your offer/);
  // a saved price that is not the one on chain is noticed before any proof is made
  secrets.saveOffer(offers[0].seal, { amount: "4200001", salt: "1", r: "1" });
  await rejects(() => actions.handOver({ id: 9, ownerKey: sealed.ownerKey }, offers[0], "g1f0"), /does not match your offer on chain/);
}
ok("the owner reads only handed-over offers and finds the best; missing or wrong secrets are named before any proof");

// --------------------------------------------------- reading the chain

{
  assert.deepStrictEqual(parseValues('(12 int)\n("a \\"b\\" c" string)\n(true bool)\n(false bool)\n(-5 int64)'), [12n, 'a "b" c', true, false, -5n]);
  assert.deepStrictEqual(parseValues(""), []);
  assert.deepStrictEqual(parseValues("noise\n\n(7 uint64)\nmore noise"), [7n]);
  assert.deepStrictEqual(parseValues('("\\x41\\n\\t\\u00e9" string)'), ["A\n\té"]);
  assert.deepStrictEqual(parseValues('("{\\"id\\":1,\\"title\\":\\"50 packs\\"}" string)').map(JSON.parse), [{ id: 1, title: "50 packs" }]);
  assert.strictEqual(parseValues("(18446744073709551615 uint64)")[0], 18446744073709551615n);
}
ok("the chain's printed answers are read exactly, including quotes, escapes, JSON and the largest number");

{
  const refused = [
    ['{"error":"VM panic: only the payer can release\\nStacktrace: ..."}', "only the payer can release"],
    ["panic: nothing to withdraw\nStacktrace", "nothing to withdraw"],
    [{ data: { error: "VM panic: the privacy rule did not accept the proof" } }, "the privacy rule did not accept the proof"],
    // a message with quotes inside it is kept whole
    [{ data: { error: 'VM panic: unknown rule "gno.land/r/x/y"\nStacktrace' } }, 'unknown rule "gno.land/r/x/y"'],
    ["insufficient funds for fee", "this account does not hold enough coins for it"],
    ["Insufficient coins error", "this account does not hold enough coins for it"],
    ["out of gas in location: X", "it ran out of gas"],
    ["something else entirely", ""],
    [null, ""],
    [undefined, ""],
  ];
  for (const [input, want] of refused) assert.strictEqual(wallet.reason(input), want);
}
ok("10 kinds of refusal from the chain are turned into the program's own words, or left blank when there are none");

// --------------------------------------------------- where a request stands

{
  const NAMES = ["g1owner", "g1a", "g1b", "g1c", "g1stranger", ""];
  const STATUS = ["open", "matched", "funded", ...ENDED];
  const allowedCan = new Set(["cancel", "offer", "expire", "default", "refund"]);
  let seenTasks = new Set();
  let seenSteps = new Set();
  for (let round = 0; round < 5000; round++) {
    const n = next(4);
    const offers = ["g1a", "g1b", "g1c"].slice(0, n).map((filler) => ({ filler, handed: next(2) === 1 }));
    const status = STATUS[next(STATUS.length)];
    const settledish = status !== "open";
    const base = 1000;
    const req = {
      id: 1, owner: "g1owner", status, direction: next(2), token: next(3) === 0 ? "t.T" : "", amount: 3_100_000,
      winner: settledish && n > 0 && !["no deal", "no offers", "expired", "cancelled"].includes(status) ? next(n) : -1,
      handed: offers.filter((o) => o.handed).length,
      offerEnd: base, handEnd: base + 100, proofEnd: base + 200, fundEnd: base + 300, confirmEnd: base + 400,
    };
    const me = NAMES[next(NAMES.length)];
    const t = base - 50 + next(550);
    const s = stage(req, offers, me, t);
    const who = people(req, offers);

    assert.ok(s.step >= 1 && s.step <= 5);
    assert.ok(typeof s.tag === "string" && s.tag.length > 0, "there is always something to say");
    assert.ok(["", "now", "won", "late"].includes(s.tone));
    for (const c of s.can) assert.ok(allowedCan.has(c), `unknown action ${c}`);
    if (s.task) assert.ok(TASKS[s.task.id], `unknown task ${s.task.id}`);
    seenSteps.add(s.step);
    if (s.task) seenTasks.add(s.task.id);

    // someone not connected is never asked to do anything, and can only do what anyone may
    if (me === "") {
      assert.strictEqual(s.task, null);
      assert.strictEqual(s.role, "visitor");
      assert.ok(s.can.every((c) => c === "expire" || c === "default"));
    }
    // a stranger is never asked to do anything
    if (me === "g1stranger") assert.strictEqual(s.task, null);
    // an ended request asks nothing of anyone
    if (ENDED.has(status)) {
      assert.strictEqual(s.step, 5);
      assert.strictEqual(s.task, null);
      assert.deepStrictEqual(s.can, []);
    }
    // each task goes only to the person the program will accept it from
    if (s.task?.id === "close") assert.ok(me === req.owner && t >= req.offerEnd && t < req.proofEnd);
    if (s.task?.id === "handover") assert.ok(offers.some((o) => o.filler === me && !o.handed) && t >= req.offerEnd && t < req.handEnd);
    if (s.task?.id === "fund") assert.ok(me === who.payer && t < req.fundEnd);
    if (s.task?.id === "release") assert.ok(me === who.payer && !who.byDelivery);
    if (s.task?.id === "claim") assert.ok(me === who.payee && t >= req.confirmEnd);
    if (s.task?.id === "deliver") assert.ok(me === who.winner && who.byDelivery && t < req.confirmEnd);
    // an offer is only possible while offers are taken, from someone who is not the owner and has none
    if (s.can.includes("offer")) assert.ok(status === "open" && t < req.offerEnd && me && me !== req.owner && !offers.some((o) => o.filler === me));
    if (s.can.includes("cancel")) assert.ok(me === req.owner && offers.length === 0 && t < req.offerEnd);
    if (s.can.includes("expire")) assert.ok(status === "open" && t >= req.proofEnd);
    if (s.can.includes("default")) assert.ok((status === "matched" && t >= req.fundEnd) || (status === "funded" && who.byDelivery && t >= req.confirmEnd));
    // the payer and the payee are never the same person
    if (who.winner) assert.notStrictEqual(who.payer, who.payee);
    assert.strictEqual(who.byDelivery && who.tokensLocked, false);
  }
  assert.deepStrictEqual([...seenSteps].sort(), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual([...seenTasks].sort(), Object.keys(TASKS).sort(), "every task was reached");
}
ok("5,000 random requests, people and moments: each task goes only to the person and time the program accepts");

// ------------------------------------------------ the key kept on a device

{
  kept.clear();
  assert.strictEqual(device.stored(), null);
  assert.strictEqual(device.address(), "");
  assert.strictEqual(device.unlocked(), false);
  const phrase = await device.newPhrase();
  const words = phrase.split(" ");
  assert.strictEqual(words.length, 12);
  assert.notStrictEqual(await device.newPhrase(), phrase);
  const { address } = await device.addressOf(phrase);
  assert.match(address, /^g1[0-9a-z]{38}$/);
  assert.strictEqual((await device.addressOf(`  ${phrase.toUpperCase().replace(/ /g, ",\n ")} `)).address, address, "capitals, commas and line breaks do not matter");
  assert.notStrictEqual((await device.addressOf(await device.newPhrase())).address, address);
  // a phrase everyone can check: the standard test phrase gives Gno's well-known test address
  const test1 = "source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast";
  assert.strictEqual((await device.addressOf(test1)).address, "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5");

  await rejects(() => device.addressOf(words.slice(0, 11).join(" ")), /12 or 24 words/);
  await rejects(() => device.addressOf(""), /12 or 24 words/);
  await rejects(() => device.addressOf([...words.slice(0, 11), "notaword"].join(" ")), /not a valid recovery phrase/);
  // twelve real words whose built-in check does not add up
  await rejects(() => device.addressOf(Array(12).fill("abandon").join(" ")), /not a valid recovery phrase/);
  await rejects(() => device.create(phrase, "short"), /at least 8 characters/);
  assert.strictEqual(device.stored(), null, "a refused key saves nothing");

  assert.strictEqual(await device.create(phrase, "correct horse"), address);
  assert.strictEqual(device.unlocked(), true);
  const saved = kept.get("parley.device.v1");
  for (const w of words) assert.ok(!saved.includes(`${w} `) && !saved.includes(` ${w}`), "the phrase is not saved in the clear");
  assert.ok(!saved.includes("correct horse"), "the password is not saved");
  const s = device.stored();
  assert.deepStrictEqual(Object.keys(s).sort(), ["address", "data", "iv", "rounds", "salt"]);
  assert.ok(s.rounds >= 310000);

  device.lock();
  assert.strictEqual(device.unlocked(), false);
  assert.strictEqual(device.address(), address, "a locked key still shows its address");
  await rejects(() => device.send([], { gas: 1 }), /./);
  await rejects(() => device.unlock("wrong password"), /not the password/);
  await rejects(() => device.reveal("Correct horse"), /not the password/);
  assert.strictEqual(device.unlocked(), false);
  assert.strictEqual(await device.reveal("correct horse"), phrase);
  assert.strictEqual(device.unlocked(), false, "showing the phrase does not unlock the key");
  assert.strictEqual(await device.unlock("correct horse"), address);
  assert.strictEqual(device.unlocked(), true);

  // the same phrase locked again is saved differently each time
  await device.create(phrase, "correct horse");
  assert.notStrictEqual(kept.get("parley.device.v1"), saved);
  // a damaged saved key is refused, not half-read
  const hurt = JSON.parse(kept.get("parley.device.v1"));
  hurt.data = hurt.data.slice(0, -4) + (hurt.data.slice(-4) === "AAA=" ? "BBB=" : "AAA=");
  kept.set("parley.device.v1", JSON.stringify(hurt));
  await rejects(() => device.reveal("correct horse"), /not the password/);

  device.forget();
  assert.strictEqual(device.stored(), null);
  assert.strictEqual(device.unlocked(), false);
  assert.strictEqual(device.address(), "");
  await rejects(() => device.unlock("correct horse"), /no key on this device/);
  kept.set("parley.device.v1", "{broken");
  assert.strictEqual(device.stored(), null);
  kept.clear();
}
ok("a device key is made, locked, unlocked, shown and removed; the phrase and password are never saved in the clear");

{
  // the fee the device wallet offers is worked out from the gas, and every action has gas set
  for (const [name, gas] of Object.entries(GAS)) {
    assert.ok(Number.isInteger(gas) && gas > 0, name);
    assert.ok(Math.ceil((gas / 1000) * FEE_PER_1000_GAS) <= 200_000, `${name} costs at most 0.2 GNOT in fees`);
  }
  assert.strictEqual(LIMITS.maxOffers, zk.SLOTS);
  for (const [k, p] of Object.entries(NET.paths)) assert.match(p, /^gno\.land\/[pr]\/g1[0-9a-z]{38}\//, k);
  assert.strictEqual(NET.realValue, false);
}
ok("every action has gas set, no fee can pass 0.2 GNOT, and the site's limits match the circuit's 32 slots");

console.log(`\n${passed} of ${passed} passed`);
