// Tests for the small hidden-limit circuit, which is kept as test data for
// the proof-checker package.
//
// Run with:  npm test
// It uses the committed files in keys/, so the tests check the exact key the
// proof checker is tested with.
//
// Each case states what must happen before it runs. A case passes only if the
// circuit does exactly that.
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const snarkjs = require("snarkjs");
const { poseidon2 } = require("poseidon-lite");

const KEYS = path.join(__dirname, "keys");
const WASM = path.join(KEYS, "hidden_limit.wasm");
const ZKEY = path.join(KEYS, "hidden_limit.zkey");
const VKEY = JSON.parse(fs.readFileSync(path.join(KEYS, "verification_key.json"), "utf8"));

const PAYING = 0n; // offer meets the limit when amount <= limit
const RECEIVING = 1n; // offer meets the limit when amount >= limit
const MAX = (1n << 64n) - 1n;

// Order of public signals: the output first, then the public inputs in the
// order the circuit declares them.
const MEETS = 0, COMMITMENT = 1, AMOUNT = 2, DIRECTION = 3, CONTEXT = 4;

function inputs({ limit, salt, amount, direction, context, commitment }) {
  return {
    limit: limit.toString(),
    salt: salt.toString(),
    commitment: (commitment ?? poseidon2([limit, salt])).toString(),
    amount: amount.toString(),
    direction: direction.toString(),
    context: context.toString(),
  };
}

async function prove(args) {
  return snarkjs.groth16.fullProve(inputs(args), WASM, ZKEY);
}

async function mustFailToProve(name, args) {
  let failed = false;
  try {
    await prove(args);
  } catch (e) {
    failed = true;
  }
  assert.ok(failed, `${name}: a proof was made when none should be possible`);
}

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

const salt = 123456789012345678901234567890n;
const context = 42n;

// --- the answer is right ---------------------------------------------------

const truthTable = [
  // [name, direction, limit, amount, expected meets]
  ["paying: offer below the limit meets it", PAYING, 100n, 60n, 1n],
  ["paying: offer equal to the limit meets it", PAYING, 100n, 100n, 1n],
  ["paying: offer above the limit does not meet it", PAYING, 100n, 101n, 0n],
  ["receiving: offer above the limit meets it", RECEIVING, 100n, 150n, 1n],
  ["receiving: offer equal to the limit meets it", RECEIVING, 100n, 100n, 1n],
  ["receiving: offer below the limit does not meet it", RECEIVING, 100n, 99n, 0n],
  ["paying: zero offer against zero limit meets it", PAYING, 0n, 0n, 1n],
  ["paying: one against zero limit does not meet it", PAYING, 0n, 1n, 0n],
  ["receiving: zero against limit of one does not meet it", RECEIVING, 1n, 0n, 0n],
  ["paying: largest amount against largest limit meets it", PAYING, MAX, MAX, 1n],
  ["paying: largest amount against a smaller limit does not meet it", PAYING, MAX - 1n, MAX, 0n],
  ["receiving: largest amount against largest limit meets it", RECEIVING, MAX, MAX, 1n],
  ["receiving: zero against largest limit does not meet it", RECEIVING, MAX, 0n, 0n],
];

for (const [name, direction, limit, amount, expected] of truthTable) {
  test(name, async () => {
    const { proof, publicSignals } = await prove({ limit, salt, amount, direction, context });
    assert.strictEqual(BigInt(publicSignals[MEETS]), expected, "wrong answer");
    assert.strictEqual(BigInt(publicSignals[COMMITMENT]), poseidon2([limit, salt]));
    assert.strictEqual(BigInt(publicSignals[AMOUNT]), amount);
    assert.strictEqual(BigInt(publicSignals[DIRECTION]), direction);
    assert.strictEqual(BigInt(publicSignals[CONTEXT]), context);
    assert.strictEqual(await snarkjs.groth16.verify(VKEY, publicSignals, proof), true, "proof must verify");
  });
}

// --- the owner cannot lie ----------------------------------------------------

test("a wrong salt cannot open the commitment", async () => {
  await mustFailToProve("wrong salt", {
    limit: 100n, salt: salt + 1n, amount: 60n, direction: PAYING, context,
    commitment: poseidon2([100n, salt]),
  });
});

test("a different limit cannot open the commitment", async () => {
  await mustFailToProve("wrong limit", {
    limit: 500n, salt, amount: 200n, direction: PAYING, context,
    commitment: poseidon2([100n, salt]),
  });
});

test("a limit of 2^64 or more is refused", async () => {
  await mustFailToProve("limit too large", { limit: MAX + 1n, salt, amount: 1n, direction: PAYING, context });
});

test("an amount of 2^64 or more is refused", async () => {
  await mustFailToProve("amount too large", { limit: 100n, salt, amount: MAX + 1n, direction: PAYING, context });
});

test("a direction other than 0 or 1 is refused", async () => {
  await mustFailToProve("direction 2", { limit: 100n, salt, amount: 60n, direction: 2n, context });
});

// --- a finished proof cannot be reused for a different claim ----------------

test("changing any public value makes the proof fail", async () => {
  const { proof, publicSignals } = await prove({ limit: 100n, salt, amount: 101n, direction: PAYING, context });
  assert.strictEqual(BigInt(publicSignals[MEETS]), 0n);
  assert.strictEqual(await snarkjs.groth16.verify(VKEY, publicSignals, proof), true);

  const changes = [
    ["meets flipped to 1", MEETS, "1"],
    ["commitment changed", COMMITMENT, (BigInt(publicSignals[COMMITMENT]) + 1n).toString()],
    ["amount changed", AMOUNT, "100"],
    ["direction changed", DIRECTION, "1"],
    ["context changed", CONTEXT, "43"],
  ];
  for (const [label, index, value] of changes) {
    const forged = publicSignals.slice();
    forged[index] = value;
    assert.strictEqual(await snarkjs.groth16.verify(VKEY, forged, proof), false, `${label}: proof must fail`);
  }
});

test("a tampered proof fails", async () => {
  const { proof, publicSignals } = await prove({ limit: 100n, salt, amount: 60n, direction: PAYING, context });
  const bad = JSON.parse(JSON.stringify(proof));
  bad.pi_a[0] = (BigInt(bad.pi_a[0]) + 1n).toString();
  let ok;
  try {
    ok = await snarkjs.groth16.verify(VKEY, publicSignals, bad);
  } catch (e) {
    ok = false;
  }
  assert.strictEqual(ok, false);
});

(async () => {
  let passed = 0;
  const failures = [];
  for (const { name, fn } of cases) {
    try {
      await fn();
      passed++;
      console.log(`ok    ${name}`);
    } catch (e) {
      failures.push(name);
      console.log(`FAIL  ${name}\n      ${e.message}`);
    }
  }
  console.log(`\n${passed} of ${cases.length} passed`);
  process.exit(failures.length === 0 ? 0 : 1);
})();
