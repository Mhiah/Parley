// Makes real proofs with the committed key of the small hidden-limit circuit
// and prints them, with the key, as hex. The tests of the proof-checker
// package (gno/p/groth16) use this output as fixed test data.
const path = require("node:path");
const fs = require("node:fs");
const snarkjs = require("snarkjs");
const { poseidon2 } = require("poseidon-lite");
const { vkToHex, proofToHex, signalsToHex } = require("../scripts/export_hex.js");

const KEYS = path.join(__dirname, "keys");

(async () => {
  const vk = JSON.parse(fs.readFileSync(path.join(KEYS, "verification_key.json"), "utf8"));
  const out = { vk: vkToHex(vk), cases: [] };
  const salt = 123456789012345678901234567890n;
  const list = [
    { name: "paying_meets", limit: 100n, amount: 60n, direction: 0n, context: 42n },
    { name: "paying_fails", limit: 100n, amount: 101n, direction: 0n, context: 42n },
    { name: "receiving_meets", limit: 100n, amount: 150n, direction: 1n, context: 7n },
  ];
  for (const c of list) {
    const input = {
      limit: c.limit.toString(), salt: salt.toString(),
      commitment: poseidon2([c.limit, salt]).toString(),
      amount: c.amount.toString(), direction: c.direction.toString(), context: c.context.toString(),
    };
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      input, path.join(KEYS, "hidden_limit.wasm"), path.join(KEYS, "hidden_limit.zkey"));
    if (!(await snarkjs.groth16.verify(vk, publicSignals, proof))) throw new Error("proof did not verify");
    out.cases.push({ name: c.name, proof: proofToHex(proof), signals: signalsToHex(publicSignals), decimal: publicSignals });
  }
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})();
