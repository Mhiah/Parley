// One whole request, off chain: an owner seals a limit, fillers lock their
// offers, the owner reads them using only what would be public on chain plus
// their own secret, and closes with one proof.
//
// Run with:  npm test
const { suite, assert } = require("./harness");
const z = require("../lib/parley");

const { test, run } = suite("whole request");

// What the chain would hold for a request. Nothing secret is in here.
function publicRecord(owner, limit, direction) {
  return {
    sealedLimit: z.seal(limit, owner.limitSalt),
    ownerKey: owner.publicKey,
    direction,
    offers: [],
  };
}

async function makeOffer(record, amount, context) {
  const offer = await z.lockOffer({ amount, ownerKey: record.ownerKey });
  const { proof, publicSignals } = await z.proveOffer({ offer, ownerKey: record.ownerKey, context });
  assert.ok(await z.verify("sealed_offer", publicSignals, proof), "the chain would refuse this offer");
  // Only these five values are stored. The amount, salt and r stay with the filler.
  record.offers.push({
    commitment: offer.commitment,
    rPoint: offer.rPoint,
    ctAmount: offer.ctAmount,
    ctSalt: offer.ctSalt,
  });
}

async function closeRequest(record, secret, limit, context) {
  const owner = await z.ownerKeys(secret);
  const opened = [];
  for (const o of record.offers) {
    const read = await z.readOffer({ secretKey: owner.secretKey, ...o });
    assert.ok(read, "the owner could not read an offer the chain accepted");
    opened.push({ ...read, commitment: o.commitment });
  }
  const told = z.pickBest({ offers: opened, limit, direction: record.direction });
  const { proof, publicSignals } = await z.proveClose({
    limit,
    limitSalt: owner.limitSalt,
    direction: record.direction,
    context,
    offers: opened,
  });
  assert.ok(await z.verify("best_offer", publicSignals, proof), "the chain would refuse this closing");
  // The chain compares these with what it already holds.
  assert.strictEqual(publicSignals[3], record.sealedLimit.toString(), "sealed limit");
  for (let i = 0; i < z.SLOTS; i++) {
    const want = i < record.offers.length ? record.offers[i].commitment : 0n;
    assert.strictEqual(publicSignals[6 + i], want.toString(), `seal in slot ${i}`);
  }
  return { told, publicSignals };
}

test("a job: three fillers, the lowest wins, the others stay sealed", async () => {
  const secret = z.randomField();
  const limit = 5_000_000n; // the most the owner will pay
  const record = publicRecord(await z.ownerKeys(secret), limit, z.PAYING);
  const amounts = [4_200_000n, 3_100_000n, 4_900_000n];
  for (let i = 0; i < amounts.length; i++) await makeOffer(record, amounts[i], 100n + BigInt(i));

  const { told, publicSignals } = await closeRequest(record, secret, limit, 500n);
  assert.deepStrictEqual(told, { meets: true, winner: 1, amount: 3_100_000n });
  assert.deepStrictEqual(publicSignals.slice(0, 3), ["1", "1", "3100000"]);

  // Everything anyone else can see: the record and the closing's public
  // values. Neither losing amount, nor the limit, appears anywhere in it.
  const visible = JSON.stringify([record, publicSignals], (k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const hidden of ["4200000", "4900000", "5000000"]) {
    assert.ok(!visible.includes(hidden), `${hidden} is visible`);
  }
});

test("a sale: the highest offer is below the limit, so nothing is shown", async () => {
  const secret = z.randomField();
  const limit = 9_000_000n; // the least the owner will take
  const record = publicRecord(await z.ownerKeys(secret), limit, z.RECEIVING);
  const amounts = [7_000_000n, 8_500_000n];
  for (let i = 0; i < amounts.length; i++) await makeOffer(record, amounts[i], 200n + BigInt(i));

  const { told, publicSignals } = await closeRequest(record, secret, limit, 501n);
  assert.deepStrictEqual(told, { meets: false, winner: 0, amount: 0n });
  assert.deepStrictEqual(publicSignals.slice(0, 3), ["0", "0", "0"]);
  const visible = JSON.stringify([record, publicSignals], (k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const hidden of ["7000000", "8500000", "9000000"]) {
    assert.ok(!visible.includes(hidden), `${hidden} is visible`);
  }
});

test("a full request, every slot taken, closes", async () => {
  const secret = z.randomField();
  const limit = 1_000n;
  const record = publicRecord(await z.ownerKeys(secret), limit, z.RECEIVING);
  for (let i = 0; i < z.SLOTS; i++) await makeOffer(record, 2_000n + BigInt((i * 7) % z.SLOTS), 300n + BigInt(i));
  const { told } = await closeRequest(record, secret, limit, 502n);
  // Work out the expected winner the plain way: the largest amount, and the
  // earliest slot that holds it.
  let winner = 0;
  for (let i = 1; i < z.SLOTS; i++) if ((i * 7) % z.SLOTS > (winner * 7) % z.SLOTS) winner = i;
  assert.deepStrictEqual(told, { meets: true, winner, amount: 2_000n + BigInt((winner * 7) % z.SLOTS) });
});

test("someone without the owner's secret cannot read any offer", async () => {
  const secret = z.randomField();
  const record = publicRecord(await z.ownerKeys(secret), 5_000_000n, z.PAYING);
  await makeOffer(record, 4_200_000n, 100n);
  const stranger = await z.ownerKeys(z.randomField());
  const read = await z.readOffer({ secretKey: stranger.secretKey, ...record.offers[0] });
  assert.strictEqual(read, null);
});

module.exports = run;
if (require.main === module) {
  run().then((ok) => process.exit(ok ? 0 : 1));
}
