package parley

import (
	"chain"
	"time"
	"unicode/utf8"
)

func now() int64 { return time.Now().Unix() }

// cleanText reports whether s is valid UTF-8 with no control characters.
// Newlines are allowed only when allowNewline is set.
func cleanText(s string, allowNewline bool) bool {
	if !utf8.ValidString(s) {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\n' && allowNewline {
			continue
		}
		if c < 0x20 || c == 0x7f {
			return false
		}
	}
	return true
}

func validKind(k string) bool {
	for _, v := range kinds {
		if v == k {
			return true
		}
	}
	return false
}

// Post opens a request and returns its id.
//
// The call must carry exactly ownerDeposit ugnot. The deposit comes back
// when the request ends, unless the owner fails to close it in time or
// fails to fund a deal they won.
//
//	kind          one of: job, swap, supplies, computing, other
//	direction     Paying (0) or Receiving (1)
//	sealed        the sealed limit, in the form the limit rule expects (hex)
//	limitRule     realm path of a registered limit rule
//	offerRules    realm paths of registered offer rules, comma separated, or ""
//	offerWindow   how long offers are taken, in seconds
//	step          length of each later window (opening, proof, funding,
//	              confirming), in seconds
//	ownerDeposit  the owner's deposit, in ugnot
//	offerDeposit  the deposit each offer must carry, in ugnot
func Post(cur realm, kind, title, details string, direction int, sealed, limitRule, offerRuleList string, offerWindow, step, ownerDeposit, offerDeposit int64) uint64 {
	enter()
	caller := cur.Previous()

	if !validKind(kind) {
		panic("unknown kind")
	}
	if len(title) == 0 || len(title) > MaxTitle || !cleanText(title, false) {
		panic("title must be 1 to 80 bytes of plain text")
	}
	if len(details) > MaxDetails || !cleanText(details, true) {
		panic("details must be at most 500 bytes of plain text")
	}
	if direction != Paying && direction != Receiving {
		panic("direction must be 0 (paying) or 1 (receiving)")
	}
	if len(sealed) == 0 || len(sealed) > MaxSealed || !isHex(sealed) {
		panic("sealed limit must be lowercase hex, at most 64 bytes")
	}
	if !limitRules.Has(limitRule) {
		panic("unknown limit rule")
	}
	rules := splitRules(offerRuleList)
	for _, p := range rules {
		if !offerRules.Has(p) {
			panic("unknown offer rule: " + p)
		}
	}
	if offerWindow < MinWindow || offerWindow > MaxOfferWindow {
		panic("offer window out of range")
	}
	if step < MinWindow || step > MaxStepWindow {
		panic("step window out of range")
	}
	if ownerDeposit < MinOwnerDeposit || ownerDeposit > MaxDeposit {
		panic("owner deposit out of range")
	}
	if offerDeposit < MinOfferDeposit || offerDeposit > MaxDeposit {
		panic("offer deposit out of range")
	}

	takeExact(caller.IsUserCall(), ownerDeposit)

	lastID++
	t := now()
	r := &request{
		id:           lastID,
		owner:        caller.Address(),
		kind:         kind,
		title:        title,
		details:      details,
		direction:    direction,
		sealed:       sealed,
		limitRule:    limitRule,
		offerRules:   rules,
		ownerDeposit: ownerDeposit,
		offerDeposit: offerDeposit,
		step:         step,
		postedAt:     t,
		offerEnd:     t + offerWindow,
		revealEnd:    t + offerWindow + step,
		proofEnd:     t + offerWindow + 2*step,
		status:       StatusOpen,
		winner:       -1,
	}
	requests.Set(key(r.id), r)
	chain.Emit("RequestPosted", "id", utoa(r.id), "owner", r.owner.String(), "kind", kind)
	return r.id
}

// Cancel closes a request that has no offers yet and returns the owner's
// deposit. Only the owner can cancel, and only while offers are being taken.
func Cancel(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if cur.Previous().Address() != r.owner {
		panic("only the owner can cancel")
	}
	if r.status != StatusOpen {
		panic("request is not open")
	}
	if len(r.offers) != 0 {
		panic("a request with offers cannot be cancelled")
	}
	if now() >= r.offerEnd {
		panic("the offer window is over; close the request instead")
	}
	dep := r.ownerDeposit
	r.ownerDeposit = 0
	credit(r.owner, dep)
	r.status = StatusCancelled
	chain.Emit("RequestCancelled", "id", utoa(id))
}

// Offer sends one sealed offer on a request. seal is OfferSeal(...) for the
// caller's address. The call must carry exactly the request's offer deposit.
func Offer(cur realm, id uint64, seal string) {
	enter()
	caller := cur.Previous()
	filler := caller.Address()
	r := mustRequest(id)

	if r.status != StatusOpen || now() >= r.offerEnd {
		panic("offers are closed")
	}
	if filler == r.owner {
		panic("the owner cannot offer on their own request")
	}
	if _, o := r.offerOf(filler); o != nil {
		panic("one offer per person")
	}
	if len(r.offers) >= MaxOffers {
		panic("this request has the most offers it can take")
	}
	if len(seal) != 64 || !isHex(seal) {
		panic("seal must be 32 bytes of lowercase hex")
	}
	// Other realms' code runs here, before anything is changed.
	if !askOfferRules(r, filler) {
		panic("an offer rule refused this offer")
	}

	takeExact(caller.IsUserCall(), r.offerDeposit)
	r.offers = append(r.offers, &offer{filler: filler, seal: seal, deposit: r.offerDeposit})
	chain.Emit("OfferSent", "id", utoa(id), "filler", filler.String())
}

// Open reveals the caller's offer. amount and salt must be the ones the
// seal was made from.
func Open(cur realm, id uint64, amount int64, salt string) {
	enter()
	refuseCoins()
	filler := cur.Previous().Address()
	r := mustRequest(id)
	t := now()

	if r.status != StatusOpen || t < r.offerEnd || t >= r.revealEnd {
		panic("offers cannot be opened now")
	}
	_, o := r.offerOf(filler)
	if o == nil {
		panic("you have no offer on this request")
	}
	if o.opened {
		panic("offer already opened")
	}
	if amount <= 0 || amount > MaxAmount {
		panic("amount out of range")
	}
	if len(salt) != 64 || !isHex(salt) {
		panic("salt must be 32 bytes of lowercase hex")
	}
	if OfferSeal(id, filler, amount, salt) != o.seal {
		panic("this does not match your sealed offer")
	}
	o.opened = true
	o.amount = amount
	r.nOpened++
	chain.Emit("OfferOpened", "id", utoa(id), "filler", filler.String(), "amount", itoa(amount))
}

// canClose reports whether the owner may close now: after the opening
// window, or earlier once every offer has been opened.
func canClose(r *request, t int64) bool {
	if t >= r.proofEnd {
		return false
	}
	if t >= r.revealEnd {
		return true
	}
	return t >= r.offerEnd && r.nOpened == len(r.offers)
}

// Close ends the offer stage. Only the owner can call it.
//
// If no offer was opened, no proof is needed and the request ends with no
// offers. Otherwise the owner claims that the best opened offer meets
// (meets = true) or does not meet (meets = false) the sealed limit, and the
// request's limit rule must accept proof for that claim.
//
// If the best offer does not meet the limit, no other offer can, so one
// proof settles the whole request.
func Close(cur realm, id uint64, meets bool, proof string) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	t := now()

	if cur.Previous().Address() != r.owner {
		panic("only the owner can close")
	}
	if r.status != StatusOpen {
		panic("request is not open")
	}
	if !canClose(r, t) {
		panic("the request cannot be closed now")
	}
	if r.nOpened == 0 {
		endWithNoOffers(r)
		return
	}
	if len(proof) > MaxProof || !isHex(proof) {
		panic("proof must be lowercase hex")
	}

	b := r.best()
	q := LimitQuery{
		RequestID: r.id,
		Sealed:    r.sealed,
		Direction: r.direction,
		Amount:    r.offers[b].amount,
		Context:   closeContext(r.id, b),
		Meets:     meets,
		Proof:     proof,
	}
	// Another realm's code runs here, before anything is changed.
	if !askLimitRule(r, q) {
		panic("the limit rule did not accept the proof")
	}

	// Offers that were never opened lose their deposit to the owner. Opened
	// offers that did not win get theirs back now.
	for i, o := range r.offers {
		dep := o.deposit
		if dep == 0 {
			continue
		}
		if !o.opened {
			o.deposit = 0
			credit(r.owner, dep)
		} else if !meets || i != b {
			o.deposit = 0
			credit(o.filler, dep)
		}
	}

	if !meets {
		dep := r.ownerDeposit
		r.ownerDeposit = 0
		credit(r.owner, dep)
		r.status = StatusNoDeal
		chain.Emit("RequestClosed", "id", utoa(id), "result", "no deal")
		return
	}

	r.winner = b
	r.amount = r.offers[b].amount
	r.fundEnd = t + r.step
	r.status = StatusMatched
	chain.Emit("RequestClosed", "id", utoa(id), "result", "matched",
		"winner", r.offers[b].filler.String(), "amount", itoa(r.amount))
}

// endWithNoOffers ends a request on which no offer was opened. The owner's
// deposit comes back, and the deposit of every unopened offer goes to the
// owner.
func endWithNoOffers(r *request) {
	total := r.ownerDeposit
	r.ownerDeposit = 0
	for _, o := range r.offers {
		total += o.deposit
		o.deposit = 0
	}
	credit(r.owner, total)
	r.status = StatusNoOffers
	chain.Emit("RequestClosed", "id", utoa(r.id), "result", "no offers")
}

// Expire ends a request whose owner did not close it in time. Anyone can
// call it once the proof window is over.
//
// The owner's deposit, and the deposit of every unopened offer, is shared
// equally among the fillers who opened their offers. Any remainder goes to
// the earliest of them.
func Expire(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if r.status != StatusOpen {
		panic("request is not open")
	}
	if now() < r.proofEnd {
		panic("the owner still has time to close")
	}
	if r.nOpened == 0 {
		endWithNoOffers(r)
		return
	}

	pool := r.ownerDeposit
	r.ownerDeposit = 0
	for _, o := range r.offers {
		if !o.opened {
			pool += o.deposit
			o.deposit = 0
		}
	}
	share := pool / int64(r.nOpened)
	extra := pool % int64(r.nOpened)
	for _, o := range r.offers {
		if !o.opened {
			continue
		}
		pay := o.deposit + share + extra
		extra = 0
		o.deposit = 0
		credit(o.filler, pay)
	}
	r.status = StatusExpired
	chain.Emit("RequestExpired", "id", utoa(id))
}
