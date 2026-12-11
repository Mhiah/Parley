pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/comparators.circom";
include "../node_modules/circomlib/circuits/bitify.circom";

// This small circuit is kept as test data. The proofs and key that the
// proof-checker package (gno/p/groth16) is tested with were made from it,
// and make_vectors.js in this folder prints them again. Parley itself now
// uses sealed_offer.circom and best_offer.circom.
//
// To compile it:  npx circom2 checker-test/hidden_limit.circom --r1cs -o build
//
// HiddenLimit proves how one offer compares with a sealed limit, without
// showing the limit.
//
// The request owner seals a limit when the request is posted:
//
//     commitment = Poseidon(limit, salt)
//
// Only the commitment goes on chain. Later the owner proves, for one offer
// amount, whether that amount meets the limit. The answer is the public
// output `meets` (1 = meets, 0 = does not). The limit and the salt stay
// private in both cases.
//
// direction says which way the limit points:
//   0  the owner is paying:   an offer meets the limit when amount <= limit
//   1  the owner is receiving: an offer meets the limit when amount >= limit
//
// context ties a proof to one request and one offer on chain, so a proof made
// for one place cannot be shown in another.
//
// N is the bit width of amounts. Both amount and limit are forced into
// [0, 2^N), which the comparators below rely on.
template HiddenLimit(N) {
    // Private inputs: known only to the request owner.
    signal input limit;
    signal input salt;

    // Public inputs: supplied by the chain, never by the prover alone.
    signal input commitment;
    signal input amount;
    signal input direction;
    signal input context;

    // Public output.
    signal output meets;

    // Range checks. Without them the comparators could be fooled by values
    // that wrap around the field.
    component limitBits = Num2Bits(N);
    limitBits.in <== limit;
    component amountBits = Num2Bits(N);
    amountBits.in <== amount;

    // direction is a single bit.
    direction * (direction - 1) === 0;

    // The limit and salt must open the commitment that is on chain.
    component hash = Poseidon(2);
    hash.inputs[0] <== limit;
    hash.inputs[1] <== salt;
    commitment === hash.out;

    // amount <= limit, and amount >= limit.
    component le = LessEqThan(N);
    le.in[0] <== amount;
    le.in[1] <== limit;
    component ge = GreaterEqThan(N);
    ge.in[0] <== amount;
    ge.in[1] <== limit;

    // meets = (direction == 0) ? le : ge
    meets <== le.out + direction * (ge.out - le.out);

    // Put context into a constraint so it is part of what the proof binds to.
    signal contextSquared;
    contextSquared <== context * context;
}

component main {public [commitment, amount, direction, context]} = HiddenLimit(64);
