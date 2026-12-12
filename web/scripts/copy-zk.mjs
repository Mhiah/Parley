// Puts the prover and the two circuits' files where the site can fetch them:
//   public/zk      the circuits (wasm) and proving keys (zkey), from ../circuits/keys
//   public/vendor  snarkjs, the prover
// These are copies, so they are not kept in git under web/.
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const keys = path.join(web, "..", "circuits", "keys");
const copies = [
  ...["sealed_offer.wasm", "sealed_offer.zkey", "best_offer.wasm", "best_offer.zkey"].map((f) => [path.join(keys, f), path.join(web, "public", "zk", f)]),
  [path.join(web, "node_modules", "snarkjs", "build", "snarkjs.min.js"), path.join(web, "public", "vendor", "snarkjs.min.js")],
];
for (const [from, to] of copies) {
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`${path.relative(web, to)}  ${(statSync(to).size / 1e6).toFixed(1)} MB`);
}
