#!/usr/bin/env bash
# Compiles the hidden-limit circuit and makes a DEVELOPMENT proving key.
#
# The key made here comes from a setup run by one machine. Whoever runs it
# could keep the secret numbers and forge proofs. That is acceptable for a
# testnet demo and is NOT acceptable for real funds. A real launch needs a
# setup ceremony with several independent people.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT=build
mkdir -p "$OUT"

echo "1. compile circuit"
npx circom2 hidden_limit.circom --r1cs --wasm --sym -o "$OUT"

echo "2. powers of tau (development)"
if [ ! -f "$OUT/pot_final.ptau" ]; then
  npx snarkjs powersoftau new bn128 12 "$OUT/pot_0.ptau"
  npx snarkjs powersoftau contribute "$OUT/pot_0.ptau" "$OUT/pot_1.ptau" \
    --name="parley dev" -e="$(head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  npx snarkjs powersoftau prepare phase2 "$OUT/pot_1.ptau" "$OUT/pot_final.ptau"
  rm -f "$OUT/pot_0.ptau" "$OUT/pot_1.ptau"
fi

echo "3. circuit key (development)"
npx snarkjs groth16 setup "$OUT/hidden_limit.r1cs" "$OUT/pot_final.ptau" "$OUT/hidden_limit_0.zkey"
npx snarkjs zkey contribute "$OUT/hidden_limit_0.zkey" "$OUT/hidden_limit.zkey" \
  --name="parley dev" -e="$(head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n')"
rm -f "$OUT/hidden_limit_0.zkey"
npx snarkjs zkey export verificationkey "$OUT/hidden_limit.zkey" "$OUT/verification_key.json"

echo "4. circuit facts"
npx snarkjs r1cs info "$OUT/hidden_limit.r1cs"
echo "done"
