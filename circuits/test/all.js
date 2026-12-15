// Runs every circuit test. `npm test` calls this.
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const files = ["sealed_offer.test.js", "best_offer.test.js", "flow.test.js", "random.test.js", "../checker-test/hidden_limit.test.js"];
let failed = 0;
for (const f of files) {
  console.log(`\n== ${f}`);
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: ["ignore", "inherit", "ignore"] });
  if (r.status !== 0) failed++;
}
console.log(failed === 0 ? "\nall test files passed" : `\n${failed} test file(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
