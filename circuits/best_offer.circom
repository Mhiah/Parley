pragma circom 2.1.6;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/comparators.circom";
include "node_modules/circomlib/circuits/bitify.circom";

// BestOffer is the closing proof. The request owner, who alone can read the
// sealed offers, proves which offer is best and whether it meets the sealed
// limit, without opening any offer and without showing the limit.
//
// What becomes public:
//   - meets: whether the best offer meets the limit;
//   - if it does: which offer won, and its amount (the payment needs it);
//   - if it does not: nothing else. winner and amount are both 0.
// Every other offer's amount stays sealed for good.
//
// Offers sit in N slots. A slot whose commitment is 0 is empty and ignored.
//
// direction:
//   0  the owner is paying:    the LOWEST amount is best, and it meets the
//                              limit when amount <= limit
//   1  the owner is receiving: the HIGHEST amount is best, and it meets the
//                              limit when amount >= limit
// On a tie the offer in the earlier slot is best.
//
// context ties the proof to one request on one chain.
template BestOffer(N) {
    // Private: known only to the owner.
    signal input limit;
    signal input limitSalt;
    signal input amounts[N];
    signal input salts[N];

    // Public: what is on chain.
    signal input sealedLimit;
    signal input direction;
    signal input context;
    signal input commitments[N];

    // Public outputs.
    signal output meets;
    signal output winner;
    signal output amount;

    direction * (direction - 1) === 0;

    // The limit opens its seal, and is in [0, 2^64).
    component limitBits = Num2Bits(64);
    limitBits.in <== limit;
    component limitHash = Poseidon(2);
    limitHash.inputs[0] <== limit;
    limitHash.inputs[1] <== limitSalt;
    sealedLimit === limitHash.out;

    var MAXV = 18446744073709551615; // 2^64 - 1

    component isEmpty[N];
    component amountBits[N];
    component hash[N];
    component better[N];
    signal active[N];
    signal key[N];
    signal take[N];

    // The running best. Every offer is turned into a "key" where smaller is
    // always better: the amount itself when paying, and (2^64 - 1 - amount)
    // when receiving. The start value 2^64 is worse than any real key, and
    // the start index N means "no offer yet".
    signal bestKey[N + 1];
    signal bestIdx[N + 1];
    signal bestAmt[N + 1];
    bestKey[0] <== MAXV + 1;
    bestIdx[0] <== N;
    bestAmt[0] <== 0;

    for (var i = 0; i < N; i++) {
        isEmpty[i] = IsZero();
        isEmpty[i].in <== commitments[i];
        active[i] <== 1 - isEmpty[i].out;

        // Every amount is in [0, 2^64), so the comparisons below are sound.
        amountBits[i] = Num2Bits(64);
        amountBits[i].in <== amounts[i];

        // For a filled slot, the amount and salt must open its commitment.
        hash[i] = Poseidon(2);
        hash[i].inputs[0] <== amounts[i];
        hash[i].inputs[1] <== salts[i];
        active[i] * (hash[i].out - commitments[i]) === 0;

        key[i] <== amounts[i] + direction * (MAXV - 2 * amounts[i]);

        // Strictly better than the best so far, so an earlier slot keeps a tie.
        better[i] = LessThan(66);
        better[i].in[0] <== key[i];
        better[i].in[1] <== bestKey[i];
        take[i] <== active[i] * better[i].out;

        bestKey[i + 1] <== bestKey[i] + take[i] * (key[i] - bestKey[i]);
        bestIdx[i + 1] <== bestIdx[i] + take[i] * (i - bestIdx[i]);
        bestAmt[i + 1] <== bestAmt[i] + take[i] * (amounts[i] - bestAmt[i]);
    }

    // any = 1 when at least one slot is filled.
    component none = IsEqual();
    none.in[0] <== bestIdx[N];
    none.in[1] <== N;
    signal any;
    any <== 1 - none.out;

    component le = LessEqThan(64);
    le.in[0] <== bestAmt[N];
    le.in[1] <== limit;
    component ge = GreaterEqThan(64);
    ge.in[0] <== bestAmt[N];
    ge.in[1] <== limit;
    signal meetsBest;
    meetsBest <== le.out + direction * (ge.out - le.out);

    meets <== any * meetsBest;
    // Nothing about the offers is shown unless there is a deal.
    winner <== meets * bestIdx[N];
    amount <== meets * bestAmt[N];

    // Put context into a constraint so it is part of what the proof binds to.
    signal contextSquared;
    contextSquared <== context * context;
}

component main {public [sealedLimit, direction, context, commitments]} = BestOffer(32);
