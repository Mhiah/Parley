// A very small test runner shared by the circuit tests.
//
// Each case states what must happen before it runs. A case passes only if the
// circuit does exactly that.
const assert = require("node:assert");

function suite(title) {
  const cases = [];
  const test = (name, fn) => cases.push({ name, fn });

  // mustFail passes only when making a proof is impossible.
  async function mustFail(name, make) {
    let failed = false;
    try {
      await make();
    } catch (e) {
      failed = true;
    }
    assert.ok(failed, `${name}: a proof was made when none should be possible`);
  }

  async function run() {
    let passed = 0;
    const failures = [];
    for (const c of cases) {
      try {
        await c.fn();
        passed++;
        console.log(`  ok    ${c.name}`);
      } catch (e) {
        failures.push(c.name);
        console.log(`  FAIL  ${c.name}\n        ${e.message}`);
      }
    }
    console.log(`\n${title}: ${passed} of ${cases.length} passed`);
    return failures.length === 0;
  }

  return { test, mustFail, run };
}

// A proof with one of its numbers changed.
function tampered(proof) {
  const copy = JSON.parse(JSON.stringify(proof));
  copy.pi_a[0] = (BigInt(copy.pi_a[0]) + 1n).toString();
  return copy;
}

// The public values with one of them replaced.
function changed(publicSignals, index, value) {
  const copy = publicSignals.slice();
  copy[index] = value.toString();
  return copy;
}

module.exports = { suite, tampered, changed, assert };
