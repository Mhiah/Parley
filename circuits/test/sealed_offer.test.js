// Tests for the sealed-offer circuit: a filler's proof that a locked offer
// really holds the amount behind its seal, and that only the owner can read it.
//
// Run with:  npm test
// It uses the committed files in keys/, so the tests check the exact key the
// chain program is given.
const { suite, tampered, changed, assert } = require("./harness");
const z = require("../lib/parley");

// Order of the public values.
const COMMITMENT = 0, KEY_X = 1, KEY_Y = 2, R_X = 3, R_Y = 4, CT_AMOUNT = 5, CT_SALT = 6, CONTEXT = 7;

const { test, mustFail, run } = suite("sealed offer");
const context = 4242n;
const secret = 987654321987654321n;

async function setup() {
  const owner = await z.ownerKeys(secret);
  return { owner };
}

// Points of small order on the curve. A key made from one of these would give
// a lock that anyone can open.
async function smallOrderPoints() {
  const bj = await z.babyjub();
  const F = bj.F;
  const out = [];
  let p = bj.mulPointEscalar(bj.Generator, z.SUBORDER); // order 8
  let q = p;
  for (let i = 0; i < 8; i++) {
    out.push([F.toObject(q[0]), F.toObject(q[1])]);
    q = bj.addPoint(q, p);
  }
  return out;
}

async function add(a, b) {
  const bj = await z.babyjub();
  const F = bj.F;
  const s = bj.addPoint([F.e(a[0]), F.e(a[1])], [F.e(b[0]), F.e(b[1])]);
  return [F.toObject(s[0]), F.toObject(s[1])];
}

test("an honest offer proves, and the owner reads back the amount and salt", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  assert.ok(await z.verify("sealed_offer", publicSignals, proof), "proof should check");
  assert.strictEqual(publicSignals[COMMITMENT], offer.commitment.toString());
  assert.strictEqual(publicSignals[CONTEXT], context.toString());
  const read = await z.readOffer({ secretKey: owner.secretKey, ...offer });
  assert.ok(read, "owner should be able to read the offer");
  assert.strictEqual(read.amount, 3_000_000n);
  assert.strictEqual(read.salt, offer.salt);
});

test("nothing public gives the amount away: a wrong key reads rubbish", async () => {
  const { owner } = await setup();
  const other = await z.ownerKeys(secret + 1n);
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const read = await z.readOffer({ secretKey: other.secretKey, ...offer });
  assert.strictEqual(read, null);
});

test("the smallest amount, 1, is accepted", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 1n, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  assert.ok(await z.verify("sealed_offer", publicSignals, proof));
});

test("the largest amount, 2^62 - 1, is accepted", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: z.MAX_AMOUNT, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  assert.ok(await z.verify("sealed_offer", publicSignals, proof));
  const read = await z.readOffer({ secretKey: owner.secretKey, ...offer });
  assert.strictEqual(read.amount, z.MAX_AMOUNT);
});

test("an amount of 0 cannot be sealed", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 0n, ownerKey: owner.publicKey });
  await mustFail("amount 0", () => z.proveOffer({ offer, ownerKey: owner.publicKey, context }));
});

test("an amount of 2^62 cannot be sealed", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: z.MAX_AMOUNT + 1n, ownerKey: owner.publicKey });
  await mustFail("amount 2^62", () => z.proveOffer({ offer, ownerKey: owner.publicKey, context }));
});

test("a negative amount (a huge field number) cannot be sealed", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: z.P - 5n, ownerKey: owner.publicKey });
  await mustFail("amount P-5", () => z.proveOffer({ offer, ownerKey: owner.publicKey, context }));
});

test("a locked copy holding a different amount than the seal is refused", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const bad = { ...offer, ctAmount: (offer.ctAmount + 1n) % z.P };
  await mustFail("wrong locked amount", () => z.proveOffer({ offer: bad, ownerKey: owner.publicKey, context }));
});

test("a locked copy holding a different salt than the seal is refused", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const bad = { ...offer, ctSalt: (offer.ctSalt + 1n) % z.P };
  await mustFail("wrong locked salt", () => z.proveOffer({ offer: bad, ownerKey: owner.publicKey, context }));
});

test("a seal that does not match the amount is refused", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const bad = { ...offer, commitment: z.seal(2_000_000n, offer.salt) };
  await mustFail("wrong seal", () => z.proveOffer({ offer: bad, ownerKey: owner.publicKey, context }));
});

test("a made-up unlock point is refused", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const bad = { ...offer, rPoint: await z.mul(await z.basePoint(), 777n) };
  await mustFail("wrong R", () => z.proveOffer({ offer: bad, ownerKey: owner.publicKey, context }));
});

test("an offer locked to someone else's key is refused for this owner", async () => {
  const { owner } = await setup();
  const other = await z.ownerKeys(secret + 1n);
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: other.publicKey });
  await mustFail("wrong owner key", () => z.proveOffer({ offer, ownerKey: owner.publicKey, context }));
});

test("an owner key that is not on the curve is refused", async () => {
  const { owner } = await setup();
  const offCurve = [owner.publicKey[0], (owner.publicKey[1] + 1n) % z.P];
  assert.strictEqual(await z.onCurve(offCurve), false);
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  await mustFail("key off curve", () => z.proveOffer({ offer, ownerKey: offCurve, context }));
});

test("all 8 weak owner keys are refused", async () => {
  const weak = await smallOrderPoints();
  assert.strictEqual(weak.length, 8);
  for (const key of weak) {
    assert.ok(await z.onCurve(key), "weak key should be on the curve");
    const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: key });
    await mustFail(`weak key ${key[0]}`, () => z.proveOffer({ offer, ownerKey: key, context }));
  }
});

test("an owner key with a weak part mixed in still works, and stays private", async () => {
  const { owner } = await setup();
  const weak = (await smallOrderPoints())[0];
  const mixed = await add(owner.publicKey, weak);
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: mixed });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: mixed, context });
  assert.ok(await z.verify("sealed_offer", publicSignals, proof));
  const read = await z.readOffer({ secretKey: owner.secretKey, ...offer });
  assert.strictEqual(read.amount, 3_000_000n);
});

test("edge values of the filler's secret number give the right lock", async () => {
  const { owner } = await setup();
  for (const r of [1n, 2n, z.SUBORDER - 1n, z.SUBORDER + 5n, (1n << 253n) - 1n]) {
    const offer = await z.lockOffer({ amount: 55n, ownerKey: owner.publicKey, r });
    const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
    assert.ok(await z.verify("sealed_offer", publicSignals, proof), `r = ${r}`);
    const read = await z.readOffer({ secretKey: owner.secretKey, ...offer });
    assert.strictEqual(read.amount, 55n, `r = ${r}`);
  }
});

test("a secret number of 2^253 or more is refused", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 55n, ownerKey: owner.publicKey, r: 1n << 253n });
  await mustFail("r too large", () => z.proveOffer({ offer, ownerKey: owner.publicKey, context }));
});

test("a proof does not check once any public value is changed", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  const other = await z.ownerKeys(secret + 1n);
  const swaps = [
    [COMMITMENT, z.seal(1n, 1n)],
    [KEY_X, other.publicKey[0]],
    [KEY_Y, other.publicKey[1]],
    [R_X, offer.rPoint[0] + 1n],
    [R_Y, offer.rPoint[1] + 1n],
    [CT_AMOUNT, (offer.ctAmount + 1n) % z.P],
    [CT_SALT, (offer.ctSalt + 1n) % z.P],
    [CONTEXT, context + 1n],
  ];
  for (const [index, value] of swaps) {
    const ok = await z.verify("sealed_offer", changed(publicSignals, index, value), proof);
    assert.strictEqual(ok, false, `public value ${index} was changed but the proof still checked`);
  }
});

test("a copied offer cannot be posted by another person or on another request", async () => {
  // The context is made from the request and the filler's address, so a
  // copy posted anywhere else is checked against a different context.
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  assert.strictEqual(await z.verify("sealed_offer", changed(publicSignals, CONTEXT, 9999n), proof), false);
});

test("a tampered proof does not check", async () => {
  const { owner } = await setup();
  const offer = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: owner.publicKey, context });
  let ok = false;
  try {
    ok = await z.verify("sealed_offer", publicSignals, tampered(proof));
  } catch (e) {
    ok = false;
  }
  assert.strictEqual(ok, false);
});

test("two offers of the same amount look unrelated", async () => {
  const { owner } = await setup();
  const a = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  const b = await z.lockOffer({ amount: 3_000_000n, ownerKey: owner.publicKey });
  assert.notStrictEqual(a.commitment, b.commitment);
  assert.notStrictEqual(a.ctAmount, b.ctAmount);
  assert.notStrictEqual(a.rPoint[0], b.rPoint[0]);
});

module.exports = run;
if (require.main === module) {
  run().then((ok) => process.exit(ok ? 0 : 1));
}
