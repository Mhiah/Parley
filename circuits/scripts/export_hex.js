// Turns snarkjs JSON (a verification key, a proof, public signals) into the
// byte layout the Gno program reads.
//
// Layout (the same one Ethereum's curve precompiles use, which Gno's
// crypto/bn254 package mirrors):
//   field element  32 bytes, big-endian
//   G1 point       x | y                       (64 bytes)
//   G2 point       x_imag | x_real | y_imag | y_real   (128 bytes)
//
// snarkjs writes a G2 coordinate as [real, imag], so the two halves are
// swapped here.
const fs = require("node:fs");

function fe(x) {
  const h = BigInt(x).toString(16);
  if (h.length > 64) throw new Error("field element wider than 32 bytes");
  return h.padStart(64, "0");
}
const g1 = (p) => fe(p[0]) + fe(p[1]);
const g2 = (p) => fe(p[0][1]) + fe(p[0][0]) + fe(p[1][1]) + fe(p[1][0]);

function vkToHex(vk) {
  if (vk.protocol !== "groth16" || vk.curve !== "bn128") throw new Error("expected a groth16 bn128 key");
  return {
    alpha: g1(vk.vk_alpha_1),
    beta: g2(vk.vk_beta_2),
    gamma: g2(vk.vk_gamma_2),
    delta: g2(vk.vk_delta_2),
    ic: vk.IC.map(g1),
  };
}

function proofToHex(proof) {
  return { a: g1(proof.pi_a), b: g2(proof.pi_b), c: g1(proof.pi_c) };
}

const signalsToHex = (signals) => signals.map(fe);

module.exports = { fe, g1, g2, vkToHex, proofToHex, signalsToHex };

if (require.main === module) {
  const vk = JSON.parse(fs.readFileSync(process.argv[2] || "keys/sealed_offer_vkey.json", "utf8"));
  console.log(JSON.stringify(vkToHex(vk), null, 2));
}
