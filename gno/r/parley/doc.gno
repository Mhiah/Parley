// Package parley is a place to make a request with a sealed limit and take
// sealed offers on it. The limit, and every offer that does not win, stay
// sealed for good.
//
// How one request goes:
//
//  1. Post. The owner posts a request, says whether they are paying or
//     receiving, and seals their limit. Only the seal goes on chain, with a
//     public key that offers will later be locked to.
//  2. Offer. Each filler sends one sealed offer with a deposit. The request's
//     offer rules decide who may send one. Nobody can read a sealed offer,
//     the owner included.
//  3. Hand over. After offers close, each filler hands the owner a locked
//     copy of their offer, with a proof that the copy holds what is behind
//     their seal. Only the owner can read it.
//  4. Close. The owner proves, with one proof, which handed-over offer is
//     best and whether it meets the sealed limit. If it meets, that filler
//     wins and the winning amount becomes public. If not, there is no deal
//     and nothing is shown.
//  5. Settle. The paying side locks the payment in this program and releases
//     it when the deal is done.
//
// Rules are separate Gno programs. An offer rule answers "may this person
// send an offer?". A privacy rule decides how limits and offers are sealed
// and checks the proofs about them. Any realm can register a rule, and each
// request names the rules it uses.
//
// Money. Everything is in ugnot. Coins only enter through direct user calls,
// and only leave through Withdraw. Deposits are returned for honest
// behaviour and lost for: not handing over an offer, not posting the closing
// proof, or not funding a won deal.
//
// Limits of this design, stated plainly:
//
//   - The owner reads every offer that is handed over. The public sees the
//     winning amount, and who offered, but never a losing amount or the
//     limit.
//   - A closing with no deal still says one thing: the best offer did not
//     meet the limit.
//   - There is no judge. Once a payment is locked, the payer releases it or
//     the payee refunds it. If the payer does nothing by the deadline, the
//     payee can claim it.
//   - A request is only as trustworthy as the rules it names. Read a rule's
//     code before you rely on it.
package parley
