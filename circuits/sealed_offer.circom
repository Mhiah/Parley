pragma circom 2.1.6;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/comparators.circom";
include "node_modules/circomlib/circuits/bitify.circom";
include "node_modules/circomlib/circuits/babyjub.circom";
include "node_modules/circomlib/circuits/escalarmulany.circom";
include "node_modules/circomlib/circuits/escalarmulfix.circom";

// SealedOffer proves that an offer is well made, without showing it.
//
// A filler seals an amount as
//
//     commitment = Poseidon(amount, salt)
//
// and locks the amount and salt so that only the request owner can read
// them. The proof shows that the locked copy really holds the amount and
// salt behind the commitment. Without it, a filler could post a locked copy
// that holds rubbish, and the owner would have no way to close the request.
//
// Locking (ElGamal-style, on the Baby Jubjub curve):
//
//     R        = r * G                  r is a fresh secret picked by the filler
//     S        = r * (8 * ownerKey)     the shared secret; the owner gets the
//                                       same point as ownerSecret * (8 * R)
//     ctAmount = amount + Poseidon(S.x, S.y, 1)
//     ctSalt   = salt   + Poseidon(S.x, S.y, 2)
//
// The owner's key is multiplied by 8 and must not land on the identity.
// That puts it in the curve's large subgroup, so an owner cannot post a weak
// key that would let anyone read the offers.
//
// context ties the proof to one request and one filler, so a copied offer
// cannot be posted by someone else or on another request.
template SealedOffer() {
    // Private: known only to the filler.
    signal input amount;
    signal input salt;
    signal input r;

    // Public: checked against what is on chain.
    signal input commitment;
    signal input ownerKeyX;
    signal input ownerKeyY;
    signal input rX;
    signal input rY;
    signal input ctAmount;
    signal input ctSalt;
    signal input context;

    // amount is in [1, 2^62). The top of that range is the largest amount the
    // chain program accepts, so a sealed offer can never win with an amount
    // the program would then have to refuse.
    component amountBits = Num2Bits(62);
    amountBits.in <== amount;
    component amountIsZero = IsZero();
    amountIsZero.in <== amount;
    amountIsZero.out === 0;

    // The amount and salt open the commitment.
    component hash = Poseidon(2);
    hash.inputs[0] <== amount;
    hash.inputs[1] <== salt;
    commitment === hash.out;

    // R = r * G, with G the curve's standard base point.
    var BASE8[2] = [
        5299619240641551281634865583518297030282874472190772894086521144482721001553,
        16950150798460657717958625567821834550301663161624707787222815936182638968203
    ];
    component rBits = Num2Bits(253);
    rBits.in <== r;
    component mulBase = EscalarMulFix(253, BASE8);
    for (var i = 0; i < 253; i++) {
        mulBase.e[i] <== rBits.out[i];
    }
    rX === mulBase.out[0];
    rY === mulBase.out[1];

    // The owner's key is a point on the curve.
    component onCurve = BabyCheck();
    onCurve.x <== ownerKeyX;
    onCurve.y <== ownerKeyY;

    // key8 = 8 * ownerKey, and it is not the identity (whose x is 0).
    component dbl1 = BabyDbl();
    dbl1.x <== ownerKeyX;
    dbl1.y <== ownerKeyY;
    component dbl2 = BabyDbl();
    dbl2.x <== dbl1.xout;
    dbl2.y <== dbl1.yout;
    component dbl3 = BabyDbl();
    dbl3.x <== dbl2.xout;
    dbl3.y <== dbl2.yout;
    component key8IsIdentity = IsZero();
    key8IsIdentity.in <== dbl3.xout;
    key8IsIdentity.out === 0;

    // S = r * key8.
    component mulKey = EscalarMulAny(253);
    for (var i = 0; i < 253; i++) {
        mulKey.e[i] <== rBits.out[i];
    }
    mulKey.p[0] <== dbl3.xout;
    mulKey.p[1] <== dbl3.yout;

    // The locked copy holds exactly the committed amount and salt.
    component pad1 = Poseidon(3);
    pad1.inputs[0] <== mulKey.out[0];
    pad1.inputs[1] <== mulKey.out[1];
    pad1.inputs[2] <== 1;
    component pad2 = Poseidon(3);
    pad2.inputs[0] <== mulKey.out[0];
    pad2.inputs[1] <== mulKey.out[1];
    pad2.inputs[2] <== 2;
    ctAmount === amount + pad1.out;
    ctSalt === salt + pad2.out;

    // Put context into a constraint so it is part of what the proof binds to.
    signal contextSquared;
    contextSquared <== context * context;
}

component main {public [commitment, ownerKeyX, ownerKeyY, rX, rY, ctAmount, ctSalt, context]} = SealedOffer();
