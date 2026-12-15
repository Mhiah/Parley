// Randomised tests for both circuits. Each case runs many made-up offers or
// requests and checks a rule that must hold for all of them.
//
// The numbers come from a generator with a fixed seed, so a failure can be
// run again. Where a case says "no proof can be made", it runs the circuit
// on the values and the circuit itself must refuse them. Where it says a
// proof "checks" or "does not check", a real proof is made and verified with
// the committed keys.
//
// Run with:  npm test
const snarkjs = require("snarkjs");
const { suite, changed, assert } = require("./harness");
const z = require("../lib/parley");

const { test, run } = suite("random");

let state = 20261215n;
const next = (n) => {
  state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
  return Number((state >> 33n) % BigInt(n));
};
// A number below `top`, from the same generator, for amounts wider than 31 bits.
const big = (top) => {
  let x = 0n;
  for (let i = 0; i < 9; i++) x = (x << 31n) | BigInt(next(1 << 30) * 2 + next(2));
  return x % top;
};
// Amounts are drawn at very different sizes, so small, ordinary and huge ones all come up.
const anyAmount = () => {
  const kind = next(4);
  if (kind === 0) return BigInt(1 + next(20));
  if (kind === 1) return BigInt(1 + next(2_000_000_000));
  if (kind === 2) return z.MAX_AMOUNT - BigInt(next(20));
  return 1n + big(z.MAX_AMOUNT);
};

// ---------------------------------------------------------- sealed offer

function offerInput(offer, ownerKey, context) {
  return {
    amount: offer.amount.toString(),
    salt: offer.salt.toString(),
    r: offer.r.toString(),
    commitment: offer.commitment.toString(),
    ownerKeyX: ownerKey[0].toString(),
    ownerKeyY: ownerKey[1].toString(),
    rX: offer.rPoint[0].toString(),
    rY: offer.rPoint[1].toString(),
    ctAmount: offer.ctAmount.toString(),
    ctSalt: offer.ctSalt.toString(),
    context: context.toString(),
  };
}
// accepts runs a circuit on the values without making a proof, and says
// whether the circuit took them.
async function accepts(name, input) {
  try {
    await snarkjs.wtns.calculate(input, z.files(name).wasm, { type: "mem" });
    return true;
  } catch (e) {
    return false;
  }
}

async function randomOffer() {
  const owner = await z.ownerKeys(1n + big(z.P - 1n));
  const offer = await z.lockOffer({ amount: anyAmount(), ownerKey: owner.publicKey, salt: big(z.P), r: 1n + big(z.SUBORDER - 1n) });
  return { owner, offer, context: big(z.P) };
}

test("150 random offers, from 1 to the largest amount, are all accepted and read back exactly by their owner", async () => {
  for (let i = 0; i < 150; i++) {
    const { owner, offer, context } = await randomOffer();
    assert.ok(await accepts("sealed_offer", offerInput(offer, owner.publicKey, context)), `offer ${i} of ${offer.amount} was refused`);
    assert.deepStrictEqual(await z.readOffer({ secretKey: owner.secretKey, ...offer }), { amount: offer.amount, salt: offer.salt });
    const stranger = await z.ownerKeys(1n + big(z.P - 1n));
    assert.strictEqual(await z.readOffer({ secretKey: stranger.secretKey, ...offer }), null, "a stranger read an offer");
  }
});

test("150 random offers, each spoiled in one of 8 ways: no proof can be made for any of them", async () => {
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    const { owner, offer, context } = await randomOffer();
    const other = await z.ownerKeys(1n + big(z.P - 1n));
    const way = i % 8;
    seen.add(way);
    let bad = offer;
    let key = owner.publicKey;
    if (way === 0) bad = { ...offer, ctAmount: (offer.ctAmount + 1n + big(1000n)) % z.P };
    if (way === 1) bad = { ...offer, ctSalt: (offer.ctSalt + 1n + big(1000n)) % z.P };
    if (way === 2) bad = { ...offer, commitment: z.seal(offer.amount + 1n, offer.salt) };
    if (way === 3) bad = { ...offer, rPoint: await z.mul(await z.basePoint(), offer.r + 1n) };
    if (way === 4) key = other.publicKey;
    if (way === 5) bad = { ...offer, amount: offer.amount === z.MAX_AMOUNT ? offer.amount - 1n : offer.amount + 1n };
    if (way === 6) bad = { ...offer, salt: (offer.salt + 1n) % z.P };
    if (way === 7) bad = { ...offer, r: offer.r === 1n ? 2n : offer.r - 1n };
    assert.strictEqual(await accepts("sealed_offer", offerInput(bad, key, context)), false, `offer ${i}, spoiled way ${way}, was accepted`);
  }
  assert.strictEqual(seen.size, 8);
});

test("60 amounts outside 1 to 2^62 - 1 cannot be sealed, however the rest is made up", async () => {
  for (let i = 0; i < 60; i++) {
    const owner = await z.ownerKeys(1n + big(z.P - 1n));
    const amount = [0n, z.MAX_AMOUNT + 1n + big(1n << 40n), z.P - 1n - big(1n << 40n), (1n << 62n) + big(z.P - (1n << 62n))][i % 4];
    const offer = await z.lockOffer({ amount, ownerKey: owner.publicKey });
    assert.strictEqual(await accepts("sealed_offer", offerInput(offer, owner.publicKey, 1n)), false, `an amount of ${amount} was sealed`);
  }
});

let offerProofs = null;
async function tenOfferProofs() {
  if (offerProofs) return offerProofs;
  offerProofs = [];
  for (let i = 0; i < 10; i++) {
    const { owner, offer, context } = await randomOffer();
    offerProofs.push({ offer, ...(await z.proveOffer({ offer, ownerKey: owner.publicKey, context })) });
  }
  return offerProofs;
}

test("10 real proofs for random offers all check, and none checks for any other offer (90 tries)", async () => {
  const made = await tenOfferProofs();
  let tries = 0;
  for (let i = 0; i < made.length; i++) {
    assert.ok(await z.verify("sealed_offer", made[i].publicSignals, made[i].proof), `proof ${i} should check`);
    for (let j = 0; j < made.length; j++) {
      if (i === j) continue;
      tries++;
      assert.strictEqual(await z.verify("sealed_offer", made[j].publicSignals, made[i].proof), false, `proof ${i} checked for offer ${j}`);
    }
  }
  assert.strictEqual(tries, 90);
});

test("in each of those 10 proofs, changing any one of the 8 public values by a random amount stops it checking (80 tries)", async () => {
  const made = await tenOfferProofs();
  let tries = 0;
  for (const { proof, publicSignals } of made) {
    for (let index = 0; index < publicSignals.length; index++) {
      tries++;
      const value = (BigInt(publicSignals[index]) + 1n + big(z.P - 2n)) % z.P;
      assert.strictEqual(await z.verify("sealed_offer", changed(publicSignals, index, value), proof), false, `value ${index} was changed and the proof still checked`);
    }
  }
  assert.strictEqual(tries, 80);
});

test("the same amount sealed 200 times gives 200 different seals and 200 different locked copies", async () => {
  const owner = await z.ownerKeys(77n);
  const seals = new Set();
  const copies = new Set();
  for (let i = 0; i < 200; i++) {
    const o = await z.lockOffer({ amount: 3_100_000n, ownerKey: owner.publicKey });
    seals.add(o.commitment);
    copies.add(o.ctAmount);
  }
  assert.strictEqual(seals.size, 200);
  assert.strictEqual(copies.size, 200);
});

// ------------------------------------------------------------ best offer

const MEETS = 0, WINNER = 1, AMOUNT = 2;

// A random request: a direction, a limit, and 0 to 32 offers in random slots.
function randomRequest({ wide = true, full = false } = {}) {
  const direction = next(2) === 0 ? z.PAYING : z.RECEIVING;
  const amounts = [];
  const fill = full ? 1 : 1 + next(4);
  for (let i = 0; i < z.SLOTS; i++) amounts.push(full || next(4) < fill ? (wide ? anyAmount() : BigInt(1 + next(15))) : null);
  const some = amounts.filter((a) => a !== null);
  // The limit sits on or beside the best offer more often than not, so deals and no deals both come up.
  const near = some.length ? some.reduce((b, a) => ((direction === z.PAYING ? a < b : a > b) ? a : b)) : 5n;
  const limit = [near, near + 1n, near > 0n ? near - 1n : 0n, wide ? big(z.MAX_LIMIT) : BigInt(next(15))][next(4)];
  const limitSalt = big(z.P);
  const offers = amounts.map((amount) => {
    if (amount === null) return null;
    const salt = big(z.P);
    return { amount, salt, commitment: z.seal(amount, salt) };
  });
  return { direction, limit, limitSalt, offers, context: big(z.P) };
}
function closeInput({ direction, limit, limitSalt, offers, context }) {
  const pad = (f) => Array.from({ length: z.SLOTS }, (_, i) => (offers[i] ? f(offers[i]) : 0n).toString());
  return {
    limit: limit.toString(),
    limitSalt: limitSalt.toString(),
    amounts: pad((o) => o.amount),
    salts: pad((o) => o.salt),
    sealedLimit: z.seal(limit, limitSalt).toString(),
    direction: direction.toString(),
    context: context.toString(),
    commitments: pad((o) => o.commitment),
  };
}
// answer runs the closing circuit without making a proof and returns what it says.
async function answer(req) {
  const wtns = { type: "mem" };
  await snarkjs.wtns.calculate(closeInput(req), z.files("best_offer").wasm, wtns);
  const witness = await snarkjs.wtns.exportJson(wtns);
  return { meets: witness[1] === 1n, winner: Number(witness[2]), amount: witness[3] };
}
// The slow, obvious way to get the answer: look at every pair.
function plain({ direction, limit, offers }) {
  const none = { meets: false, winner: 0, amount: 0n };
  const filled = offers.map((o, i) => ({ o, i })).filter((x) => x.o);
  const beats = (a, b) => (direction === z.PAYING ? a < b : a > b);
  const top = filled.find((x) => filled.every((y) => !beats(y.o.amount, x.o.amount) && (y.o.amount !== x.o.amount || y.i >= x.i)));
  if (!top) return none;
  const meets = direction === z.PAYING ? top.o.amount <= limit : top.o.amount >= limit;
  return meets ? { meets, winner: top.i, amount: top.o.amount } : none;
}

test("300 random requests with amounts and limits across the whole range give the plain answer", async () => {
  let deals = 0;
  for (let i = 0; i < 300; i++) {
    const req = randomRequest();
    const want = plain(req);
    assert.deepStrictEqual(await answer(req), want, `request ${i}`);
    assert.deepStrictEqual(z.pickBest(req), want, `request ${i}: the helper that tells the owner`);
    if (want.meets) deals++;
  }
  assert.ok(deals > 60 && deals < 240, `the made-up requests were lopsided: ${deals} deals of 300`);
});

test("200 random requests: an owner who changes one offer's amount or salt cannot make a proof", async () => {
  let tries = 0;
  for (let i = 0; i < 200; i++) {
    const req = randomRequest();
    const filled = req.offers.map((o, k) => (o ? k : -1)).filter((k) => k >= 0);
    if (filled.length === 0) continue;
    const k = filled[next(filled.length)];
    const offers = req.offers.slice();
    const o = offers[k];
    offers[k] = next(2) === 0
      ? { ...o, amount: o.amount === z.MAX_AMOUNT ? o.amount - 1n - big(1000n) : o.amount + 1n }
      : { ...o, salt: (o.salt + 1n + big(1000n)) % z.P };
    tries++;
    assert.strictEqual(await accepts("best_offer", closeInput({ ...req, offers })), false, `request ${i}: a changed offer in slot ${k} was accepted`);
  }
  assert.ok(tries > 150);
});

test("200 random requests: an owner who treats a sent offer as if it were never sent cannot make a proof", async () => {
  let tries = 0;
  for (let i = 0; i < 200; i++) {
    const req = randomRequest();
    const input = closeInput(req);
    const filled = req.offers.map((o, k) => (o ? k : -1)).filter((k) => k >= 0);
    if (filled.length === 0) continue;
    // The seal stays on chain, but the owner leaves the offer out.
    const k = filled[next(filled.length)];
    input.amounts[k] = "0";
    input.salts[k] = "0";
    tries++;
    assert.strictEqual(await accepts("best_offer", input), false, `request ${i}: the offer in slot ${k} was left out and the circuit accepted it`);
  }
  assert.ok(tries > 150);
});

test("200 random requests: numbers written into an empty slot never change the answer", async () => {
  // A slot with no seal on chain is skipped. Whatever an owner writes there,
  // even an amount better than every real offer, the answer stays the same.
  let tries = 0;
  for (let i = 0; i < 200; i++) {
    const req = randomRequest();
    const empty = req.offers.map((o, k) => (o ? -1 : k)).filter((k) => k >= 0);
    if (empty.length === 0) continue;
    const want = plain(req);
    const input = closeInput(req);
    const k = empty[next(empty.length)];
    input.amounts[k] = (req.direction === z.PAYING ? 1n : z.MAX_AMOUNT).toString();
    input.salts[k] = big(z.P).toString();
    const wtns = { type: "mem" };
    await snarkjs.wtns.calculate(input, z.files("best_offer").wasm, wtns);
    const w = await snarkjs.wtns.exportJson(wtns);
    assert.deepStrictEqual({ meets: w[1] === 1n, winner: Number(w[2]), amount: w[3] }, want, `request ${i}: slot ${k}`);
    tries++;
  }
  // Full requests have no empty slot to write in, so fewer than 200 are tried.
  assert.ok(tries > 100, `too few requests had an empty slot: ${tries}`);
});

test("100 random requests: the offers in a different order give the same deal at the same amount", async () => {
  for (let i = 0; i < 100; i++) {
    const req = randomRequest();
    const before = await answer(req);
    const offers = req.offers.slice();
    for (let k = offers.length - 1; k > 0; k--) {
      const j = next(k + 1);
      [offers[k], offers[j]] = [offers[j], offers[k]];
    }
    const after = await answer({ ...req, offers });
    assert.strictEqual(after.meets, before.meets, `request ${i}: meets`);
    assert.strictEqual(after.amount, before.amount, `request ${i}: amount`);
    if (after.meets) assert.strictEqual(offers[after.winner].amount, after.amount);
  }
});

test("100 random requests: a worse offer added changes nothing, and a better one added always wins", async () => {
  let checked = 0;
  for (let i = 0; i < 100; i++) {
    const req = randomRequest({ wide: false });
    const before = await answer(req);
    const empty = req.offers.map((o, k) => (o ? -1 : k)).filter((k) => k >= 0);
    if (!before.meets || empty.length === 0) continue;
    const k = empty[next(empty.length)];
    const put = (amount) => {
      const offers = req.offers.slice();
      offers[k] = { amount, salt: 5n, commitment: z.seal(amount, 5n) };
      return answer({ ...req, offers });
    };
    const paying = req.direction === z.PAYING;
    assert.deepStrictEqual(await put(paying ? before.amount + 1n : before.amount - 1n), before, `request ${i}: a worse offer changed the result`);
    if (paying && before.amount === 1n) continue; // nothing can be lower than 1
    const better = paying ? before.amount - 1n : before.amount + 1n;
    assert.deepStrictEqual(await put(better), { meets: true, winner: k, amount: better }, `request ${i}: a better offer did not win`);
    checked++;
  }
  assert.ok(checked > 30, `too few requests had a deal to test: ${checked}`);
});

test("100 random requests: with the limit moved to the other side of the best offer, the deal turns into no deal", async () => {
  let checked = 0;
  for (let i = 0; i < 100; i++) {
    const req = randomRequest();
    const before = await answer(req);
    if (!before.meets) continue;
    const paying = req.direction === z.PAYING;
    if (!paying && before.amount >= z.MAX_LIMIT) continue;
    const exact = await answer({ ...req, limit: before.amount });
    assert.deepStrictEqual(exact, before, `request ${i}: a limit equal to the best offer should still meet`);
    const past = await answer({ ...req, limit: paying ? before.amount - 1n : before.amount + 1n });
    assert.deepStrictEqual(past, { meets: false, winner: 0, amount: 0n }, `request ${i}: one past the best offer should be no deal`);
    checked++;
  }
  assert.ok(checked > 30);
});

let closeProofs = null;
async function sixCloseProofs() {
  if (closeProofs) return closeProofs;
  closeProofs = [];
  for (let i = 0; i < 6; i++) {
    const req = randomRequest({ full: i < 3 });
    closeProofs.push({ req, ...(await z.proveClose(req)) });
  }
  return closeProofs;
}

test("6 real closing proofs for random requests, 3 of them full, check and say the plain answer; none checks for another request (30 tries)", async () => {
  const made = await sixCloseProofs();
  let tries = 0;
  for (let i = 0; i < made.length; i++) {
    const { req, proof, publicSignals } = made[i];
    assert.ok(await z.verify("best_offer", publicSignals, proof), `proof ${i} should check`);
    const want = plain(req);
    assert.deepStrictEqual([publicSignals[MEETS], publicSignals[WINNER], publicSignals[AMOUNT]], [want.meets ? "1" : "0", String(want.winner), want.amount.toString()]);
    for (let j = 0; j < made.length; j++) {
      if (i === j) continue;
      tries++;
      assert.strictEqual(await z.verify("best_offer", made[j].publicSignals, proof), false, `proof ${i} checked for request ${j}`);
    }
  }
  assert.strictEqual(tries, 30);
});

test("in each of those 6 proofs, changing any one of the 38 public values stops it checking (228 tries)", async () => {
  const made = await sixCloseProofs();
  let tries = 0;
  for (const { proof, publicSignals } of made) {
    assert.strictEqual(publicSignals.length, 6 + z.SLOTS);
    for (let index = 0; index < publicSignals.length; index++) {
      tries++;
      const value = (BigInt(publicSignals[index]) + 1n + big(z.P - 2n)) % z.P;
      assert.strictEqual(await z.verify("best_offer", changed(publicSignals, index, value), proof), false, `value ${index} was changed and the proof still checked`);
    }
  }
  assert.strictEqual(tries, 228);
});

test("a closing proof shows nothing of the losing offers: none of their amounts or salts is among its public values", async () => {
  const made = await sixCloseProofs();
  for (const { req, publicSignals } of made) {
    const shown = new Set(publicSignals);
    const want = plain(req);
    req.offers.forEach((o, i) => {
      if (!o) return;
      assert.ok(!shown.has(o.salt.toString()), "a salt is public");
      const isWinningAmount = want.meets && o.amount === want.amount;
      // Tiny amounts can equal a slot number or a yes/no by chance, so only amounts above the slot count are looked for.
      if (!isWinningAmount && o.amount > BigInt(z.SLOTS)) assert.ok(!shown.has(o.amount.toString()), `the amount in slot ${i} is public`);
    });
    assert.ok(!shown.has(req.limit.toString()) || req.limit <= BigInt(z.SLOTS) || (want.meets && req.limit === want.amount), "the limit is public");
    assert.ok(!shown.has(req.limitSalt.toString()), "the limit's salt is public");
  }
});

module.exports = run;
if (require.main === module) {
  run().then((ok) => process.exit(ok ? 0 : 1));
}
