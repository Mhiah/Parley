// The off-chain half of Parley's hidden limit: sealing a limit and making
// the closing proof. The website uses the same steps in the browser.
//
//   node scripts/parley_zk.js seal <limit> [saltHex]
//       prints {"limit","salt","sealed"}; sealed is what goes on chain
//
//   node scripts/parley_zk.js prove <limit> <saltHex> <amount> <direction> <contextHex>
//       prints {"meets","proof"}; pass both to Close
//
// limit and amount are whole numbers of ugnot. direction is 0 (paying) or
// 1 (receiving). The salt must stay secret until the request is closed, and
// must be kept: without it the owner cannot make the closing proof.
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const snarkjs = require("snarkjs");
const { poseidon2 } = require("poseidon-lite");
const { proofToHex, fe } = require("./export_hex.js");

const KEYS = path.join(__dirname, "..", "keys");

// A 31-byte salt is always below the field size.
const newSalt = () => crypto.randomBytes(31).toString("hex");

function seal(limit, saltHex) {
  const salt = BigInt("0x" + saltHex);
  return fe(poseidon2([BigInt(limit), salt]));
}

async function prove(limit, saltHex, amount, direction, contextHex) {
  const salt = BigInt("0x" + saltHex);
  const input = {
    limit: BigInt(limit).toString(),
    salt: salt.toString(),
    commitment: poseidon2([BigInt(limit), salt]).toString(),
    amount: BigInt(amount).toString(),
    direction: BigInt(direction).toString(),
    context: BigInt("0x" + contextHex).toString(),
  };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input, path.join(KEYS, "hidden_limit.wasm"), path.join(KEYS, "hidden_limit.zkey"));
  const vk = JSON.parse(fs.readFileSync(path.join(KEYS, "verification_key.json"), "utf8"));
  if (!(await snarkjs.groth16.verify(vk, publicSignals, proof))) throw new Error("the proof did not verify locally");
  const h = proofToHex(proof);
  return { meets: publicSignals[0] === "1", proof: h.a + h.b + h.c };
}

module.exports = { seal, prove, newSalt };

if (require.main === module) {
  (async () => {
    const [mode, ...a] = process.argv.slice(2);
    if (mode === "seal") {
      const salt = a[1] || newSalt();
      console.log(JSON.stringify({ limit: a[0], salt, sealed: seal(a[0], salt) }));
    } else if (mode === "prove") {
      console.log(JSON.stringify(await prove(a[0], a[1], a[2], a[3], a[4])));
    } else {
      console.error("usage: parley_zk.js seal|prove ...");
      process.exit(2);
    }
    process.exit(0);
  })().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
}
