// Parley's off-chain helpers: sealing, locking, reading and proving.
//
// Everything a person's device does before it talks to the chain is here, so
// the command-line tool, the tests and the website all run the same code.
//
// Numbers are BigInt throughout. Field elements are numbers below P.
const path = require("node:path");
const crypto = require("node:crypto");
const snarkjs = require("snarkjs");
const { buildBabyjub } = require("circomlibjs");
const { poseidon2, poseidon3 } = require("poseidon-lite");

// The BN254 scalar field. Every value given to a circuit is below this.
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
// The size of Baby Jubjub's large subgroup. Secret keys are below this.
const SUBORDER = 2736030358979909402780800718157159386076813972158567259200215660948447373041n;

const PAYING = 0n; // the owner pays: the lowest offer is best
const RECEIVING = 1n; // the owner receives: the highest offer is best
const SLOTS = 32; // offers one request can hold; must match best_offer.circom
const MAX_AMOUNT = (1n << 62n) - 1n; // must match sealed_offer.circom and the chain program
const MAX_LIMIT = (1n << 64n) - 1n;

const KEYS = path.join(__dirname, "..", "keys");
const files = (name) => ({
  wasm: path.join(KEYS, `${name}.wasm`),
  zkey: path.join(KEYS, `${name}.zkey`),
  vkey: path.join(KEYS, `${name}_vkey.json`),
});

let curve;
async function babyjub() {
  if (!curve) curve = await buildBabyjub();
  return curve;
}

// A point is [x, y] as BigInt. These wrap circomlibjs, which keeps numbers in
// its own form.
async function toPoint(p) {
  const bj = await babyjub();
  return [bj.F.e(p[0]), bj.F.e(p[1])];
}
async function fromPoint(p) {
  const bj = await babyjub();
  return [bj.F.toObject(p[0]), bj.F.toObject(p[1])];
}
async function mul(point, scalar) {
  const bj = await babyjub();
  return fromPoint(bj.mulPointEscalar(await toPoint(point), scalar));
}
async function basePoint() {
  const bj = await babyjub();
  return fromPoint(bj.Base8);
}
async function onCurve(point) {
  const bj = await babyjub();
  return bj.inCurve(await toPoint(point));
}

function randomField() {
  // 31 random bytes are always below P.
  return BigInt("0x" + crypto.randomBytes(31).toString("hex"));
}
function randomScalar() {
  for (;;) {
    const r = BigInt("0x" + crypto.randomBytes(32).toString("hex")) % SUBORDER;
    if (r !== 0n) return r;
  }
}

// seal hides a number behind a salt. The same function seals an owner's limit
// and a filler's amount.
function seal(value, salt) {
  return poseidon2([value, salt]);
}

// ownerKeys turns one secret into everything an owner needs for a request:
// the salt that seals the limit, and the key pair that offers are locked to.
// The owner keeps `secret`; only `publicKey` goes on chain.
async function ownerKeys(secret) {
  const limitSalt = poseidon2([secret, 1n]);
  let secretKey = poseidon2([secret, 2n]) % SUBORDER;
  if (secretKey === 0n) secretKey = 1n;
  const publicKey = await mul(await basePoint(), secretKey);
  return { limitSalt, secretKey, publicKey };
}

// lockOffer makes a filler's sealed offer: the seal, and a locked copy of the
// amount and salt that only the owner can read.
async function lockOffer({ amount, ownerKey, salt = randomField(), r = randomScalar() }) {
  const rPoint = await mul(await basePoint(), r);
  const shared = await mul(await mul(ownerKey, 8n), r);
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

// readOffer is the owner's side: it opens a locked copy with the secret key.
// It returns null when the copy does not match the seal, which the offer
// proof makes impossible for any offer the chain accepted.
async function readOffer({ secretKey, commitment, rPoint, ctAmount, ctSalt }) {
  const shared = await mul(await mul(rPoint, 8n), secretKey);
  const amount = (ctAmount - poseidon3([shared[0], shared[1], 1n]) + P) % P;
  const salt = (ctSalt - poseidon3([shared[0], shared[1], 2n]) + P) % P;
  if (seal(amount, salt) !== commitment) return null;
  return { amount, salt };
}

// proveOffer makes the proof that goes on chain with a sealed offer.
// Public signals, in order:
//   [commitment, ownerKeyX, ownerKeyY, rX, rY, ctAmount, ctSalt, context]
async function proveOffer({ offer, ownerKey, context }) {
  const f = files("sealed_offer");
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
  return snarkjs.groth16.fullProve(input, f.wasm, f.zkey);
}

// pickBest says what the closing proof will say, so the owner knows the
// answer before proving. `offers` has one entry per slot: {amount} for a
// filled slot, null for an empty one.
function pickBest({ offers, limit, direction }) {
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

// proveClose makes the closing proof. `offers` has one entry per slot:
// {amount, salt, commitment} for a filled slot, null for an empty one.
// Public signals, in order:
//   [meets, winner, amount, sealedLimit, direction, context, commitments[0..SLOTS)]
async function proveClose({ limit, limitSalt, direction, context, offers }) {
  if (offers.length > SLOTS) throw new Error(`a request holds at most ${SLOTS} offers`);
  const f = files("best_offer");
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
  return snarkjs.groth16.fullProve(input, f.wasm, f.zkey);
}

// The hex forms below are exactly what the chain programs take and give.
//
//   field element  32 bytes, big-endian
//   owner key      x | y                          (64 bytes)
//   locked copy    rX | rY | ctAmount | ctSalt    (128 bytes)
//   proof          A | B | C                      (256 bytes)

function hex32(n) {
  const h = BigInt(n).toString(16);
  if (h.length > 64) throw new Error("number wider than 32 bytes");
  return h.padStart(64, "0");
}

function fromHex(h, parts) {
  if (!/^[0-9a-f]*$/.test(h) || h.length !== 64 * parts) throw new Error(`expected ${32 * parts} bytes of lowercase hex`);
  const out = [];
  for (let i = 0; i < parts; i++) out.push(BigInt("0x" + h.slice(64 * i, 64 * (i + 1))));
  return out;
}

const encodeKey = (publicKey) => hex32(publicKey[0]) + hex32(publicKey[1]);
const decodeKey = (h) => fromHex(h, 2);

const encodeLocked = (offer) =>
  hex32(offer.rPoint[0]) + hex32(offer.rPoint[1]) + hex32(offer.ctAmount) + hex32(offer.ctSalt);

function decodeLocked(h) {
  const [rX, rY, ctAmount, ctSalt] = fromHex(h, 4);
  return { rPoint: [rX, rY], ctAmount, ctSalt };
}

// encodeProof turns a snarkjs proof into the 256 bytes the chain takes.
// snarkjs writes a G2 coordinate as [real, imag]; the chain reads
// imag | real, so the two halves are swapped.
function encodeProof(proof) {
  const g1 = (p) => hex32(p[0]) + hex32(p[1]);
  const g2 = (p) => hex32(p[0][1]) + hex32(p[0][0]) + hex32(p[1][1]) + hex32(p[1][0]);
  return g1(proof.pi_a) + g2(proof.pi_b) + g1(proof.pi_c);
}

// weakKeys lists the 8 points an owner key must never be: with one of them,
// anyone could read the offers locked to it.
async function weakKeys() {
  const bj = await babyjub();
  const step = bj.mulPointEscalar(bj.Generator, SUBORDER); // a point of order 8
  const out = [];
  let q = step;
  for (let i = 0; i < 8; i++) {
    out.push(await fromPoint(q));
    q = bj.addPoint(q, step);
  }
  return out;
}

// goodOwnerKey reports whether publicKey can safely have offers locked to
// it: it is on the curve and is not one of the weak keys. A filler's device
// checks this before sending an offer; the chain's privacy rule checks the
// same thing when the request is posted.
async function goodOwnerKey(publicKey) {
  if (publicKey[0] < 0n || publicKey[0] >= P || publicKey[1] < 0n || publicKey[1] >= P) return false;
  if (!(await onCurve(publicKey))) return false;
  for (const w of await weakKeys()) {
    if (w[0] === publicKey[0] && w[1] === publicKey[1]) return false;
  }
  return true;
}

async function verify(name, publicSignals, proof) {
  const vkey = require(files(name).vkey);
  return snarkjs.groth16.verify(vkey, publicSignals, proof);
}

module.exports = {
  P,
  SUBORDER,
  PAYING,
  RECEIVING,
  SLOTS,
  MAX_AMOUNT,
  MAX_LIMIT,
  files,
  babyjub,
  mul,
  basePoint,
  onCurve,
  randomField,
  randomScalar,
  seal,
  ownerKeys,
  lockOffer,
  readOffer,
  proveOffer,
  pickBest,
  proveClose,
  hex32,
  fromHex,
  encodeKey,
  decodeKey,
  encodeLocked,
  decodeLocked,
  encodeProof,
  weakKeys,
  goodOwnerKey,
  verify,
};
