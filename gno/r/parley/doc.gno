// Package parley is a place to make a request with a sealed limit and take
// sealed offers on it.
//
// How one request goes:
//
//  1. Post. The owner posts a request, says whether they are paying or
//     receiving, and seals their limit. Only the seal goes on chain.
//  2. Offer. Each filler sends one sealed offer with a deposit. The request's
//     offer rules decide who may send one.
//  3. Open. After offers close, each filler opens their offer. The program
//     checks it against the seal they sent.
//  4. Close. The owner proves, through the request's limit rule, whether the
//     best opened offer meets the sealed limit. The limit is never shown.
//     If it meets, that filler wins. If not, there is no deal.
//  5. Settle. The paying side locks the payment in this program and releases
//     it when the deal is done.
//
// Rules are separate Gno programs. An offer rule answers "may this person
// send an offer?". A limit rule answers "is this claim about the sealed
// limit proven?". Any realm can register a rule, and each request names the
// rules it uses.
//
// Money. Everything is in ugnot. Coins only enter through direct user calls,
// and only leave through Withdraw. Deposits are returned for honest
// behaviour and lost for: not opening an offer, not posting the closing
// proof, or not funding a won deal.
//
// Limits of this design, stated plainly:
//
//   - Only the owner's limit is hidden. Offers are sealed until they are
//     opened, and public after that.
//   - There is no judge. Once a payment is locked, the payer releases it or
//     the payee refunds it. If the payer does nothing by the deadline, the
//     payee can claim it.
//   - A request is only as trustworthy as the rules it names. Read a rule's
//     code before you rely on it.
package parley
