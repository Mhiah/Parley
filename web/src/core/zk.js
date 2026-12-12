// Sealing, locking, reading and proving, for the browser.
//
// This does on a person's device exactly what circuits/lib/parley.js does in
// the tests and the end-to-end run. test/core.test.mjs checks that the two
// give the same values. Numbers are BigInt throughout.
import { poseidon2 } from "poseidon-lite/poseidon2";
import { poseidon3 } from "poseidon-lite/poseidon3";

// The BN254 scalar field. Baby Jubjub's coordinates live in it.
export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
// The size of Baby Jubjub's large subgroup.
export const SUBORDER = 2736030358979909402780800718157159386076813972158567259200215660948447373041n;
export const PAYING = 0n;
export const RECEIVING = 1n;
export const SLOTS = 32;
export const MAX_AMOUNT = (1n << 62n) - 1n;

// The Baby Jubjub curve: A*x^2 + y^2 = 1 + D*x^2*y^2.
const A = 168700n;
const D = 168696n;
const BASE = [
  5299619240641551281634865583518297030282874472190772894086521144482721001553n,
  16950150798460657717958625567821834550301663161624707787222815936182638968203n,
];
// The 8 points of small order. An owner key must not be one of them.
const WEAK = [
  [0n, 1n],
  [0n, P - 1n],
];

const mod = (n) => ((n % P) + P) % P;

function inverse(n) {
  // Extended Euclid. n is never 0 here: the curve's addition has no
  // exceptional cases, so its two denominators are never 0.
  let [a, b, x, y] = [mod(n), P, 1n, 0n];
  while (a > 1n) {
    const q = a / b;
    [a, b] = [b, a % b];
    [x, y] = [y, x - q * y];
  }
  return mod(x);
}

export function addPoints(p, q) {
  const [x1, y1] = p;
  const [x2, y2] = q;
  const t = mod(D * x1 * x2 * y1 * y2);
  return [
    mod((x1 * y2 + y1 * x2) * inverse(1n + t)),
    mod((y1 * y2 - A * x1 * x2) * inverse(1n - t)),
  ];
}

export function mulPoint(point, scalar) {
  let result = [0n, 1n];
  let step = point;
  for (let k = scalar; k > 0n; k >>= 1n) {
    if (k & 1n) result = addPoints(result, step);
    step = addPoints(step, step);
  }
  return result;
}

export function onCurve([x, y]) {
  return mod(A * x * x + y * y) === mod(1n + D * x * x * y * y);
}

// goodOwnerKey reports whether offers can safely be locked to this key: it is
// on the curve and multiplying it by 8 does not give the neutral point. The
// chain's privacy rule checks the same thing when a request is posted.
export function goodOwnerKey(key) {
  const [x, y] = key;
  if (x < 0n || x >= P || y < 0n || y >= P) return false;
  if (!onCurve(key)) return false;
  const eight = mulPoint(key, 8n);
  return !(eight[0] === 0n && eight[1] === 1n);
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}
const bytesToBig = (b) => BigInt("0x" + [...b].map((v) => v.toString(16).padStart(2, "0")).join(""));

export function randomField() {
  return bytesToBig(randomBytes(31)); // 31 bytes are always below P
}
export function randomScalar() {
  for (;;) {
    const r = bytesToBig(randomBytes(32)) % SUBORDER;
    if (r !== 0n) return r;
  }
}

export const seal = (value, salt) => poseidon2([value, salt]);

// ownerKeys turns one secret into what an owner needs for a request: the
// salt that seals the limit and the key pair offers are locked to.
export function ownerKeys(secret) {
  const limitSalt = poseidon2([secret, 1n]);
  let secretKey = poseidon2([secret, 2n]) % SUBORDER;
  if (secretKey === 0n) secretKey = 1n;
  return { limitSalt, secretKey, publicKey: mulPoint(BASE, secretKey) };
}

// lockOffer makes a filler's sealed offer and the locked copy for the owner.
export function lockOffer({ amount, ownerKey, salt = randomField(), r = randomScalar() }) {
  const rPoint = mulPoint(BASE, r);
  const shared = mulPoint(mulPoint(ownerKey, 8n), r);
  return {
    amount,
    salt,
    r,
    commitment: seal(amount, salt),
    rPoint,
    ctAmount: (amount + poseidon3([shared[0], shared[1], 1n])) % P,
    ctSalt: (salt + poseidon3([shared[0], shared[1], 2n])) % P,
  };
}

// readOffer is the owner's side. It returns null when the copy does not
// match the seal, which the hand-over proof makes impossible on chain.
export function readOffer({ secretKey, commitment, rPoint, ctAmount, ctSalt }) {
  const shared = mulPoint(mulPoint(rPoint, 8n), secretKey);
  const amount = mod(ctAmount - poseidon3([shared[0], shared[1], 1n]));
  const salt = mod(ctSalt - poseidon3([shared[0], shared[1], 2n]));
  if (seal(amount, salt) !== commitment) return null;
  return { amount, salt };
}

// pickBest says what the closing proof will say. offers has one entry per
// slot: {amount} or null.
export function pickBest({ offers, limit, direction }) {
  let best = -1;
  for (let i = 0; i < offers.length; i++) {
    if (!offers[i]) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    const a = offers[i].amount;
    const b = offers[best].amount;
    if (direction === PAYING ? a < b : a > b) best = i;
  }
  if (best < 0) return { meets: false, winner: 0, amount: 0n };
  const amount = offers[best].amount;
  const meets = direction === PAYING ? amount <= limit : amount >= limit;
  return meets ? { meets, winner: best, amount } : { meets: false, winner: 0, amount: 0n };
}

// ---- the hex forms the chain takes and gives ----

export function hex32(n) {
  const h = BigInt(n).toString(16);
  if (h.length > 64) throw new Error("number wider than 32 bytes");
  return h.padStart(64, "0");
}
export function fromHex(h, parts) {
  if (!/^[0-9a-f]*$/.test(h) || h.length !== 64 * parts) throw new Error(`expected ${32 * parts} bytes of lowercase hex`);
  const out = [];
  for (let i = 0; i < parts; i++) out.push(BigInt("0x" + h.slice(64 * i, 64 * (i + 1))));
  return out;
}
export const encodeKey = (k) => hex32(k[0]) + hex32(k[1]);
export const decodeKey = (h) => fromHex(h, 2);
export const encodeLocked = (o) => hex32(o.rPoint[0]) + hex32(o.rPoint[1]) + hex32(o.ctAmount) + hex32(o.ctSalt);
export function decodeLocked(h) {
  const [rX, rY, ctAmount, ctSalt] = fromHex(h, 4);
  return { rPoint: [rX, rY], ctAmount, ctSalt };
}
// snarkjs writes a G2 coordinate as [real, imag]; the chain reads imag | real.
export function encodeProof(proof) {
  const g1 = (p) => hex32(p[0]) + hex32(p[1]);
  const g2 = (p) => hex32(p[0][1]) + hex32(p[0][0]) + hex32(p[1][1]) + hex32(p[1][0]);
  return g1(proof.pi_a) + g2(proof.pi_b) + g1(proof.pi_c);
}

// ---- proofs ----
//
// `prover` is snarkjs's groth16 object. In the browser it comes from the
// snarkjs script on the page; the files are fetched from /zk.

export async function proveOffer(prover, files, { offer, ownerKey, context }) {
  const input = {
    amount: offer.amount.toString(),
    salt: offer.salt.toString(),
    r: offer.r.toString(),
    commitment: offer.commitment.toString(),
    ownerKeyX: ownerKey[0].toString(),
    ownerKeyY: ownerKey[1].toString(),
    rX: offer.rPoint[0].toString(),
    rY: offer.rPoint[1].toString(),
    ctAmount: offer.ctAmount.toString(),
    ctSalt: offer.ctSalt.toString(),
    context: context.toString(),
  };
  const { proof } = await prover.fullProve(input, files.wasm, files.zkey);
  return encodeProof(proof);
}

// offers has one entry per slot: {amount, salt, commitment} or null.
export async function proveClose(prover, files, { limit, limitSalt, direction, context, offers }) {
  const amounts = [];
  const salts = [];
  const commitments = [];
  for (let i = 0; i < SLOTS; i++) {
    const o = offers[i];
    amounts.push((o ? o.amount : 0n).toString());
    salts.push((o ? o.salt : 0n).toString());
    commitments.push((o ? o.commitment : 0n).toString());
  }
  const input = {
    limit: limit.toString(),
    limitSalt: limitSalt.toString(),
    amounts,
    salts,
    sealedLimit: seal(limit, limitSalt).toString(),
    direction: direction.toString(),
    context: context.toString(),
    commitments,
  };
  const { proof, publicSignals } = await prover.fullProve(input, files.wasm, files.zkey);
  return { proof: encodeProof(proof), answer: publicSignals.slice(0, 3) };
}
