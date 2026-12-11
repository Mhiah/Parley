// Tests for the best-offer circuit: the owner's closing proof. It says which
// sealed offer is best and whether it meets the sealed limit, and shows
// nothing about the other offers.
//
// Run with:  npm test
// It uses the committed files in keys/, so the tests check the exact key the
// chain program is given.
const { suite, tampered, changed, assert } = require("./harness");
const z = require("../lib/parley");

// Order of the public values: the three answers first, then what is on chain.
const MEETS = 0, WINNER = 1, AMOUNT = 2, SEALED_LIMIT = 3, DIRECTION = 4, CONTEXT = 5, FIRST_SEAL = 6;

const { test, mustFail, run } = suite("best offer");
const context = 777n;
const limitSalt = 1122334455667788990011n;

// offersFrom turns a list of amounts into sealed offers. `null` leaves that
// slot empty.
function offersFrom(amounts) {
  return amounts.map((amount, i) => {
    if (amount === null) return null;
    const salt = 9000n + BigInt(i);
    return { amount, salt, commitment: z.seal(amount, salt) };
  });
}

// expectClose proves a closing and checks the three public answers.
async function expectClose(name, { amounts, limit, direction }, want) {
  const offers = offersFrom(amounts);
  const { proof, publicSignals } = await z.proveClose({ limit, limitSalt, direction, context, offers });
  assert.ok(await z.verify("best_offer", publicSignals, proof), `${name}: proof should check`);
  assert.strictEqual(publicSignals[MEETS], want.meets ? "1" : "0", `${name}: meets`);
  assert.strictEqual(publicSignals[WINNER], String(want.winner), `${name}: winner`);
  assert.strictEqual(publicSignals[AMOUNT], want.amount.toString(), `${name}: amount`);
  // The helper that tells the owner the answer ahead of time must agree.
  const told = z.pickBest({ offers, limit, direction });
  assert.deepStrictEqual(told, { meets: want.meets, winner: want.winner, amount: want.amount }, `${name}: pickBest`);
  return { proof, publicSignals, offers };
}

const MAXA = z.MAX_AMOUNT;
const table = [
  // name, amounts, limit, direction, meets, winner, amount
  ["paying: the lowest of three wins and meets the limit", [60n, 40n, 90n], 50n, z.PAYING, true, 1, 40n],
  ["paying: the lowest is still above the limit, so no deal", [60n, 70n, 90n], 50n, z.PAYING, false, 0, 0n],
  ["paying: lowest equal to the limit meets it", [60n, 50n], 50n, z.PAYING, true, 1, 50n],
  ["paying: lowest one above the limit does not", [60n, 51n], 50n, z.PAYING, false, 0, 0n],
  ["paying: a tie goes to the earlier offer", [70n, 40n, 40n], 50n, z.PAYING, true, 1, 40n],
  ["paying: one offer in the first slot wins as slot 0", [40n], 50n, z.PAYING, true, 0, 40n],
  ["paying: a limit of 0 can never be met", [1n], 0n, z.PAYING, false, 0, 0n],
  ["paying: the largest amount against the largest limit", [MAXA], z.MAX_LIMIT, z.PAYING, true, 0, MAXA],
  ["receiving: the highest of three wins and meets the limit", [60n, 40n, 90n], 80n, z.RECEIVING, true, 2, 90n],
  ["receiving: the highest is still below the limit, so no deal", [60n, 40n, 70n], 80n, z.RECEIVING, false, 0, 0n],
  ["receiving: highest equal to the limit meets it", [60n, 80n], 80n, z.RECEIVING, true, 1, 80n],
  ["receiving: highest one below the limit does not", [60n, 79n], 80n, z.RECEIVING, false, 0, 0n],
  ["receiving: a tie goes to the earlier offer", [50n, 90n, 90n], 80n, z.RECEIVING, true, 1, 90n],
  ["receiving: a limit of 0 is met by any offer", [1n], 0n, z.RECEIVING, true, 0, 1n],
  ["receiving: the largest amount wins over the rest", [5n, MAXA, 6n], 7n, z.RECEIVING, true, 1, MAXA],
  ["receiving: the largest limit cannot be met", [MAXA], z.MAX_LIMIT, z.RECEIVING, false, 0, 0n],
  ["empty slots between offers are skipped", [null, null, 60n, null, 40n, null], 50n, z.PAYING, true, 4, 40n],
  ["receiving with empty slots", [null, 60n, null, 95n], 80n, z.RECEIVING, true, 3, 95n],
  ["no offers at all gives no deal", [], 50n, z.PAYING, false, 0, 0n],
  ["no offers at all gives no deal when receiving", [], 0n, z.RECEIVING, false, 0, 0n],
];
for (const [name, amounts, limit, direction, meets, winner, amount] of table) {
  test(name, () => expectClose(name, { amounts, limit, direction }, { meets, winner, amount }));
}

test("a full request: the best offer in the last slot wins", async () => {
  const amounts = [];
  for (let i = 0; i < z.SLOTS; i++) amounts.push(1000n - BigInt(i));
  const lowest = 1000n - BigInt(z.SLOTS - 1);
  await expectClose("full, paying", { amounts, limit: 990n, direction: z.PAYING }, { meets: true, winner: z.SLOTS - 1, amount: lowest });
});

test("a full request: the best offer in the first slot wins", async () => {
  const amounts = [];
  for (let i = 0; i < z.SLOTS; i++) amounts.push(1000n - BigInt(i));
  await expectClose("full, receiving", { amounts, limit: 990n, direction: z.RECEIVING }, { meets: true, winner: 0, amount: 1000n });
});

test("when there is no deal, the proof shows no winner and no amount", async () => {
  const { publicSignals } = await expectClose(
    "no deal",
    { amounts: [60n, 70n, 90n], limit: 50n, direction: z.PAYING },
    { meets: false, winner: 0, amount: 0n },
  );
  // Nothing in the public values is an offer's amount.
  for (const amount of ["60", "70", "90"]) {
    assert.ok(!publicSignals.includes(amount), `amount ${amount} is visible`);
  }
});

test("the owner cannot change an offer's amount", async () => {
  const offers = offersFrom([60n, 40n, 90n]);
  offers[1] = { ...offers[1], amount: 45n };
  await mustFail("changed amount", () => z.proveClose({ limit: 50n, limitSalt, direction: z.PAYING, context, offers }));
});

test("the owner cannot make a losing offer look better", async () => {
  const offers = offersFrom([60n, 40n, 90n]);
  offers[0] = { ...offers[0], amount: 10n };
  await mustFail("promoted offer", () => z.proveClose({ limit: 50n, limitSalt, direction: z.PAYING, context, offers }));
});

test("the owner cannot use a wrong salt for an offer", async () => {
  const offers = offersFrom([60n, 40n, 90n]);
  offers[2] = { ...offers[2], salt: offers[2].salt + 1n };
  await mustFail("wrong salt", () => z.proveClose({ limit: 50n, limitSalt, direction: z.PAYING, context, offers }));
});

test("the owner cannot move the limit after seeing the offers", async () => {
  // The limit was sealed as 50. Proving with 100 gives a different seal, and
  // the chain compares the seal with the one posted at the start.
  const offers = offersFrom([60n, 70n]);
  const honest = await z.proveClose({ limit: 50n, limitSalt, direction: z.PAYING, context, offers });
  const moved = await z.proveClose({ limit: 100n, limitSalt, direction: z.PAYING, context, offers });
  assert.notStrictEqual(honest.publicSignals[SEALED_LIMIT], moved.publicSignals[SEALED_LIMIT]);
  const ok = await z.verify("best_offer", changed(moved.publicSignals, SEALED_LIMIT, honest.publicSignals[SEALED_LIMIT]), moved.proof);
  assert.strictEqual(ok, false);
});

test("a limit of 2^64 or more is refused", async () => {
  const offers = offersFrom([60n]);
  await mustFail("limit 2^64", () => z.proveClose({ limit: z.MAX_LIMIT + 1n, limitSalt, direction: z.PAYING, context, offers }));
});

test("a direction other than 0 or 1 is refused", async () => {
  const offers = offersFrom([60n]);
  await mustFail("direction 2", () => z.proveClose({ limit: 50n, limitSalt, direction: 2n, context, offers }));
});

test("an amount of 2^64 or more is refused, even in an empty slot", async () => {
  const snarkjs = require("snarkjs");
  const f = z.files("best_offer");
  const zeros = Array(z.SLOTS).fill("0");
  const amounts = zeros.slice();
  amounts[3] = (1n << 64n).toString();
  const input = {
    limit: "50",
    limitSalt: limitSalt.toString(),
    amounts,
    salts: zeros,
    sealedLimit: z.seal(50n, limitSalt).toString(),
    direction: "0",
    context: context.toString(),
    commitments: zeros,
  };
  await mustFail("amount 2^64", () => snarkjs.groth16.fullProve(input, f.wasm, f.zkey));
});

test("a proof does not check once any public value is changed", async () => {
  const { proof, publicSignals } = await expectClose(
    "base",
    { amounts: [60n, 40n, 90n], limit: 50n, direction: z.PAYING },
    { meets: true, winner: 1, amount: 40n },
  );
  const swaps = [
    [MEETS, 0n],
    [WINNER, 0n],
    [WINNER, 2n],
    [AMOUNT, 39n],
    [AMOUNT, 60n],
    [SEALED_LIMIT, z.seal(100n, limitSalt)],
    [DIRECTION, 1n],
    [CONTEXT, context + 1n],
    [FIRST_SEAL + 0, z.seal(10n, 9000n)], // swap an offer for a better one
    [FIRST_SEAL + 2, 0n], // drop an offer
    [FIRST_SEAL + 5, z.seal(10n, 1n)], // add an offer that was never made
  ];
  for (const [index, value] of swaps) {
    const ok = await z.verify("best_offer", changed(publicSignals, index, value), proof);
    assert.strictEqual(ok, false, `public value ${index} was changed to ${value} but the proof still checked`);
  }
});

test("a 'no deal' proof cannot be passed off as a deal", async () => {
  const { proof, publicSignals } = await expectClose(
    "no deal",
    { amounts: [60n, 70n], limit: 50n, direction: z.PAYING },
    { meets: false, winner: 0, amount: 0n },
  );
  let forged = changed(publicSignals, MEETS, 1n);
  forged = changed(forged, AMOUNT, 60n);
  assert.strictEqual(await z.verify("best_offer", forged, proof), false);
});

test("a tampered proof does not check", async () => {
  const { proof, publicSignals } = await expectClose(
    "base",
    { amounts: [60n, 40n], limit: 50n, direction: z.PAYING },
    { meets: true, winner: 1, amount: 40n },
  );
  let ok = false;
  try {
    ok = await z.verify("best_offer", publicSignals, tampered(proof));
  } catch (e) {
    ok = false;
  }
  assert.strictEqual(ok, false);
});

test("300 random requests agree with a plain sort-and-pick check", async () => {
  // This compares the circuit with a second way of getting the answer,
  // written differently on purpose: sort the offers, take the first.
  // Amounts come from a small range so ties and exact-limit cases are common.
  const snarkjs = require("snarkjs");
  const f = z.files("best_offer");
  let state = 20261210n; // fixed seed, so a failure can be repeated
  const next = (n) => {
    state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
    return Number((state >> 33n) % BigInt(n));
  };
  for (let round = 0; round < 300; round++) {
    const direction = next(2) === 0 ? z.PAYING : z.RECEIVING;
    const limit = BigInt(next(12));
    const amounts = [];
    for (let i = 0; i < z.SLOTS; i++) amounts.push(next(3) === 0 ? null : BigInt(next(12)));
    const offers = offersFrom(amounts);

    // The plain check.
    const filled = offers.map((o, i) => ({ o, i })).filter((x) => x.o);
    filled.sort((a, b) => {
      if (a.o.amount !== b.o.amount) {
        const lower = a.o.amount < b.o.amount ? -1 : 1;
        return direction === z.PAYING ? lower : -lower;
      }
      return a.i - b.i;
    });
    let want = ["0", "0", "0"];
    if (filled.length > 0) {
      const top = filled[0];
      const meets = direction === z.PAYING ? top.o.amount <= limit : top.o.amount >= limit;
      if (meets) want = ["1", String(top.i), top.o.amount.toString()];
    }

    // The circuit, run without making a proof.
    const input = {
      limit: limit.toString(),
      limitSalt: limitSalt.toString(),
      amounts: offers.map((o) => (o ? o.amount : 0n).toString()),
      salts: offers.map((o) => (o ? o.salt : 0n).toString()),
      sealedLimit: z.seal(limit, limitSalt).toString(),
      direction: direction.toString(),
      context: context.toString(),
      commitments: offers.map((o) => (o ? o.commitment : 0n).toString()),
    };
    const wtns = { type: "mem" };
    await snarkjs.wtns.calculate(input, f.wasm, wtns);
    const witness = await snarkjs.wtns.exportJson(wtns);
    const got = witness.slice(1, 4).map((x) => x.toString());
    assert.deepStrictEqual(got, want, `round ${round}: amounts ${amounts}, limit ${limit}, direction ${direction}`);
  }
});

module.exports = run;
if (require.main === module) {
  run().then((ok) => process.exit(ok ? 0 : 1));
}
