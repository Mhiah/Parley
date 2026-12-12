// Checks that the website's sealing and locking code gives exactly the same
// values as circuits/lib/parley.js, which the circuits and the chain were
// tested with, and that a proof made through it checks.
//
//   npm test
import assert from "node:assert";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as web from "../src/core/zk.js";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ref = require(path.join(here, "..", "..", "circuits", "lib", "parley.js"));
const snarkjs = require(path.join(here, "..", "..", "circuits", "node_modules", "snarkjs"));
const keys = (name) => ({
  wasm: path.join(here, "..", "..", "circuits", "keys", `${name}.wasm`),
  zkey: path.join(here, "..", "..", "circuits", "keys", `${name}.zkey`),
});

let passed = 0;
const ok = (name) => { passed++; console.log(`  ok    ${name}`); };

// constants
assert.strictEqual(web.P, ref.P);
assert.strictEqual(web.SUBORDER, ref.SUBORDER);
assert.strictEqual(web.SLOTS, ref.SLOTS);
assert.strictEqual(web.MAX_AMOUNT, ref.MAX_AMOUNT);
ok("the constants match");

// curve arithmetic, against circomlibjs
for (const k of [1n, 2n, 8n, 12345678901234567890n, web.SUBORDER - 1n, web.SUBORDER, web.SUBORDER + 5n, (1n << 253n) - 1n]) {
  const base = await ref.basePoint();
  assert.deepStrictEqual(web.mulPoint(base, k), await ref.mul(base, k), `multiplying the base point by ${k}`);
}
ok("point multiplication matches for edge and ordinary scalars");

// owner keys
for (let i = 0; i < 25; i++) {
  const secret = ref.randomField();
  const a = web.ownerKeys(secret);
  const b = await ref.ownerKeys(secret);
  assert.deepStrictEqual(a, b);
  assert.strictEqual(web.goodOwnerKey(a.publicKey), true);
}
ok("25 random owner secrets give the same keys");

// locking and reading
for (let i = 0; i < 25; i++) {
  const owner = web.ownerKeys(web.randomField());
  const amount = (ref.randomField() % web.MAX_AMOUNT) + 1n;
  const salt = web.randomField();
  const r = web.randomScalar();
  const a = web.lockOffer({ amount, ownerKey: owner.publicKey, salt, r });
  const b = await ref.lockOffer({ amount, ownerKey: owner.publicKey, salt, r });
  assert.deepStrictEqual(a, b);
  assert.strictEqual(web.encodeLocked(a), ref.encodeLocked(b));
  // each side can read what the other locked
  assert.deepStrictEqual(web.readOffer({ secretKey: owner.secretKey, ...b }), { amount, salt });
  assert.deepStrictEqual(await ref.readOffer({ secretKey: owner.secretKey, ...a }), { amount, salt });
  const stranger = web.ownerKeys(web.randomField());
  assert.strictEqual(web.readOffer({ secretKey: stranger.secretKey, ...a }), null);
}
ok("25 random offers lock and read the same way in both");

// weak keys
const weak = await ref.weakKeys();
for (const w of weak) assert.strictEqual(web.goodOwnerKey(w), false);
const owner = web.ownerKeys(7n);
assert.strictEqual(web.goodOwnerKey([owner.publicKey[0], (owner.publicKey[1] + 1n) % web.P]), false);
assert.strictEqual(web.goodOwnerKey([owner.publicKey[0] + web.P, owner.publicKey[1]]), false);
ok("all 8 weak keys, an off-curve key and an oversized key are refused");

// picking the best, against the reference, on random requests
let state = 99n;
const next = (n) => { state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n); return Number((state >> 33n) % BigInt(n)); };
for (let round = 0; round < 500; round++) {
  const direction = next(2) === 0 ? web.PAYING : web.RECEIVING;
  const limit = BigInt(next(10));
  const offers = [];
  for (let i = 0; i < web.SLOTS; i++) offers.push(next(3) === 0 ? null : { amount: BigInt(next(10)) });
  assert.deepStrictEqual(web.pickBest({ offers, limit, direction }), ref.pickBest({ offers, limit, direction }));
}
ok("500 random requests pick the same best offer");

// hex forms
assert.strictEqual(web.encodeKey(owner.publicKey), ref.encodeKey(owner.publicKey));
assert.deepStrictEqual(web.decodeKey(web.encodeKey(owner.publicKey)), owner.publicKey);
assert.throws(() => web.decodeKey("AB"));
ok("the hex forms match");

// a real hand-over proof and a real closing proof, made through this code
const amounts = [4_200_000n, 3_100_000n, 4_900_000n];
const made = amounts.map((amount) => web.lockOffer({ amount, ownerKey: owner.publicKey }));
const proofHex = await web.proveOffer(snarkjs.groth16, keys("sealed_offer"), { offer: made[1], ownerKey: owner.publicKey, context: 55n });
assert.strictEqual(proofHex.length, 512);
const viaRef = await ref.proveOffer({ offer: made[1], ownerKey: owner.publicKey, context: 55n });
assert.ok(await ref.verify("sealed_offer", viaRef.publicSignals, viaRef.proof));
const opened = made.map((o) => ({ ...web.readOffer({ secretKey: owner.secretKey, ...o }), commitment: o.commitment }));
const closing = await web.proveClose(snarkjs.groth16, keys("best_offer"), {
  limit: 5_000_000n, limitSalt: owner.limitSalt, direction: web.PAYING, context: 77n, offers: opened,
});
assert.deepStrictEqual(closing.answer, ["1", "1", "3100000"]);
assert.strictEqual(closing.proof.length, 512);
ok("a hand-over proof and a closing proof are made, and the closing answers slot 1 at 3,100,000");

// ---- words and numbers ----
const f = await import("../src/core/format.js");
assert.strictEqual(f.units(3100000n), "3.1");
assert.strictEqual(f.units(250000000n, 6), "250");
assert.strictEqual(f.units(1234567890123n, 6), "1,234,567.890123");
assert.strictEqual(f.gnot(500000), "0.5 GNOT");
assert.strictEqual(f.parseGnot("3.1"), 3100000n);
assert.strictEqual(f.parseGnot(" 1,000 "), 1000000000n);
assert.strictEqual(f.parseGnot("0.000001"), 1n);
for (const bad of ["", "0", "0.0", "-1", "1e3", "abc", "1.2.3", "0.0000001", ".5", "5."]) assert.strictEqual(f.parseGnot(bad), null, `"${bad}" must not be read as an amount`);
assert.strictEqual(f.span(100800), "1 day 4 hours");
assert.strictEqual(f.span(59), "59 seconds");
assert.strictEqual(f.span(3600), "1 hour");
ok("amounts are written and read exactly, and bad input is refused");

const { parseValues } = await import("../src/core/chain.js");
assert.deepStrictEqual(parseValues('(6 uint64)\n'), [6n]);
assert.deepStrictEqual(parseValues('(7500000 int64)\n(11500000 int64)\n(19000000 int64)'), [7500000n, 11500000n, 19000000n]);
assert.deepStrictEqual(parseValues('("{\\"id\\":2,\\"title\\":\\"a (b) c\\"}" string)'), ['{"id":2,"title":"a (b) c"}']);
assert.deepStrictEqual(parseValues('("g1abc" .uverse.address)'), ["g1abc"]);
assert.deepStrictEqual(parseValues('(true bool)'), [true]);
ok("the chain's printed results are read correctly");

// ---- where a request stands ----
const { stage } = await import("../src/core/stage.js");
const A = "g1owner", B = "g1filler", C = "g1other";
const base = { owner: A, direction: 0, status: "open", offerEnd: 100, handEnd: 200, proofEnd: 300, fundEnd: 0, confirmEnd: 0, handed: 0, winner: -1, amount: 0, token: "" };
const off = (filler, handed) => ({ filler, handed });
let st = stage(base, [], C, 50);
assert.deepStrictEqual([st.step, st.can, st.task], [1, ["offer"], null]);
assert.deepStrictEqual(stage(base, [], A, 50).can, ["cancel"]);
assert.deepStrictEqual(stage(base, [off(B, false)], A, 50).can, []);
assert.deepStrictEqual(stage(base, [off(B, false)], B, 50).can, [], "one offer per person");
assert.deepStrictEqual(stage(base, [], "", 50).can, [], "no wallet, no actions");
st = stage(base, [off(B, false)], B, 150);
assert.deepStrictEqual([st.step, st.task], [2, { id: "handover", by: 200 }]);
assert.strictEqual(stage(base, [off(B, false)], A, 150).task, null, "the owner cannot close while an offer is still to be handed over");
assert.deepStrictEqual(stage({ ...base, handed: 1 }, [off(B, true)], A, 150).task, { id: "close", by: 300 }, "the owner can close early once every offer is handed over");
assert.deepStrictEqual(stage(base, [off(B, false)], A, 250).task, { id: "close", by: 300 });
assert.strictEqual(stage(base, [off(B, false)], B, 250).task, null, "too late to hand over");
assert.deepStrictEqual(stage(base, [], A, 150).task, { id: "close", by: 300 }, "a request with no offers is closed by its owner");
assert.deepStrictEqual(stage(base, [off(B, true)], C, 300).can, ["expire"]);
const matched = { ...base, status: "matched", winner: 0, amount: 5, fundEnd: 400, handed: 1 };
assert.deepStrictEqual(stage(matched, [off(B, true)], A, 350).task, { id: "fund", by: 400 }, "on a paying request the owner pays");
assert.strictEqual(stage(matched, [off(B, true)], B, 350).task, null);
assert.deepStrictEqual(stage({ ...matched, direction: 1 }, [off(B, true)], B, 350).task, { id: "fund", by: 400 }, "on a receiving request the winner pays");
assert.deepStrictEqual(stage(matched, [off(B, true)], C, 400).can, ["default"]);
const funded = { ...matched, status: "funded", confirmEnd: 500 };
assert.deepStrictEqual(stage(funded, [off(B, true)], A, 450).task, { id: "release", by: 500 });
assert.deepStrictEqual(stage(funded, [off(B, true)], B, 450).can, ["refund"]);
assert.deepStrictEqual(stage(funded, [off(B, true)], B, 500).task, { id: "claim", by: null });
const swap = { ...funded, token: "x.T" };
assert.deepStrictEqual(stage(swap, [off(B, true)], B, 450).task, { id: "deliver", by: 500 }, "the winner delivers the token");
assert.strictEqual(stage(swap, [off(B, true)], A, 450).task, null, "a delivery swap has no release");
assert.deepStrictEqual(stage(swap, [off(B, true)], C, 500).can, ["default"]);
assert.strictEqual(stage({ ...funded, status: "settled" }, [off(B, true)], B, 600).step, 5);
ok("each stage offers each person only what the program will accept (24 cases)");

console.log(`\nwebsite core: ${passed} of ${passed} passed`);
process.exit(0);
