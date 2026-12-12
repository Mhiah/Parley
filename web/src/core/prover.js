// Makes proofs on this device. The prover (snarkjs) and the two proving keys
// are large, so they are fetched only when a proof is first needed.
let loading;

function loadProver() {
  if (globalThis.snarkjs) return Promise.resolve(globalThis.snarkjs.groth16);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/vendor/snarkjs.min.js";
      s.onload = () => (globalThis.snarkjs ? resolve(globalThis.snarkjs.groth16) : reject(new Error("The prover did not load.")));
      s.onerror = () => {
        loading = null;
        reject(new Error("The prover could not be fetched. Check your connection and try again."));
      };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export const FILES = {
  offer: { wasm: "/zk/sealed_offer.wasm", zkey: "/zk/sealed_offer.zkey" },
  close: { wasm: "/zk/best_offer.wasm", zkey: "/zk/best_offer.zkey" },
};

export async function prover() {
  return loadProver();
}
