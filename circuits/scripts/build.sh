#!/usr/bin/env bash
# Compiles Parley's circuits and makes DEVELOPMENT proving keys.
#
#   bash scripts/build.sh                 build every circuit
#   bash scripts/build.sh sealed_offer    build one
#
# The keys made here come from a setup run by one machine. Whoever runs it
# could keep the secret numbers and forge proofs. That is acceptable for a
# testnet demo and is NOT acceptable for real funds. A real launch needs a
# setup ceremony with several independent people.
#
# Running this again makes NEW keys. The keys in keys/ are the ones the
# on-chain rule was built from; do not replace them unless you also rebuild
# and redeploy the rule.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT=build
KEYS=keys
POWER=14 # the setup supports circuits of up to 2^14 constraints
mkdir -p "$OUT" "$KEYS"

CIRCUITS=("$@")
if [ ${#CIRCUITS[@]} -eq 0 ]; then
  CIRCUITS=(sealed_offer best_offer)
fi

entropy() { head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [ ! -f "$OUT/pot_final.ptau" ]; then
  echo "powers of tau (development), 2^$POWER"
  npx snarkjs powersoftau new bn128 "$POWER" "$OUT/pot_0.ptau"
  npx snarkjs powersoftau contribute "$OUT/pot_0.ptau" "$OUT/pot_1.ptau" --name="parley dev" -e="$(entropy)"
  npx snarkjs powersoftau prepare phase2 "$OUT/pot_1.ptau" "$OUT/pot_final.ptau"
  rm -f "$OUT/pot_0.ptau" "$OUT/pot_1.ptau"
fi

for c in "${CIRCUITS[@]}"; do
  echo "== $c"
  npx circom2 "$c.circom" --r1cs --wasm --sym -o "$OUT"
  npx snarkjs groth16 setup "$OUT/$c.r1cs" "$OUT/pot_final.ptau" "$OUT/${c}_0.zkey"
  npx snarkjs zkey contribute "$OUT/${c}_0.zkey" "$OUT/$c.zkey" --name="parley dev" -e="$(entropy)"
  rm -f "$OUT/${c}_0.zkey"
  npx snarkjs zkey export verificationkey "$OUT/$c.zkey" "$OUT/${c}_vkey.json"
  cp "$OUT/$c.zkey" "$KEYS/$c.zkey"
  cp "$OUT/${c}_vkey.json" "$KEYS/${c}_vkey.json"
  cp "$OUT/${c}_js/$c.wasm" "$KEYS/$c.wasm"
  npx snarkjs r1cs info "$OUT/$c.r1cs"
done
echo "done"
