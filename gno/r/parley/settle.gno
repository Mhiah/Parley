package parley

import (
	"chain"
)

// Fund locks the payment for a matched request. Only the payer can call it,
// and the call must carry exactly the winning amount.
//
// The payer is the owner on a Paying request and the winning filler on a
// Receiving one.
func Fund(cur realm, id uint64) {
	enter()
	caller := cur.Previous()
	r := mustRequest(id)
	t := now()

	if r.status != StatusMatched {
		panic("request is not waiting for payment")
	}
	if caller.Address() != r.payer() {
		panic("only the payer can fund")
	}
	if t >= r.fundEnd {
		panic("the funding window is over")
	}
	takeExact(caller.IsUserCall(), r.amount)
	r.payment = r.amount
	r.confirmEnd = t + r.step
	r.status = StatusFunded
	chain.Emit("RequestFunded", "id", utoa(id), "amount", itoa(r.amount))
}

// Default ends a matched request whose payer did not lock the payment in
// time. Anyone can call it once the funding window is over. The payer's
// deposit goes to the payee, and the payee's own deposit comes back.
func Default(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if r.status != StatusMatched {
		panic("request is not waiting for payment")
	}
	if now() < r.fundEnd {
		panic("the payer still has time to fund")
	}
	w := r.offers[r.winner]
	total := r.ownerDeposit + w.deposit
	r.ownerDeposit = 0
	w.deposit = 0
	credit(r.payee(), total)
	r.status = StatusDefaulted
	chain.Emit("RequestDefaulted", "id", utoa(id))
}

// returnDeposits gives the owner and the winner their deposits back.
func returnDeposits(r *request) {
	w := r.offers[r.winner]
	od, wd := r.ownerDeposit, w.deposit
	r.ownerDeposit = 0
	w.deposit = 0
	credit(r.owner, od)
	credit(w.filler, wd)
}

func payOut(r *request, to address) {
	p := r.payment
	r.payment = 0
	credit(to, p)
	returnDeposits(r)
}

// Release pays the payee. Only the payer can call it.
func Release(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if r.status != StatusFunded {
		panic("no payment is locked")
	}
	if cur.Previous().Address() != r.payer() {
		panic("only the payer can release")
	}
	payee, payer := r.payee(), r.payer()
	payOut(r, payee)
	addCompleted(payer)
	addCompleted(payee)
	r.status = StatusSettled
	chain.Emit("RequestSettled", "id", utoa(id), "how", "released")
}

// Claim pays the payee when the payer has neither released nor been
// refunded by the confirm deadline. Only the payee can call it.
func Claim(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if r.status != StatusFunded {
		panic("no payment is locked")
	}
	if cur.Previous().Address() != r.payee() {
		panic("only the payee can claim")
	}
	if now() < r.confirmEnd {
		panic("the payer still has time to release")
	}
	payee, payer := r.payee(), r.payer()
	payOut(r, payee)
	addCompleted(payer)
	addCompleted(payee)
	r.status = StatusSettled
	chain.Emit("RequestSettled", "id", utoa(id), "how", "claimed")
}

// Refund sends the locked payment back to the payer. Only the payee can
// call it.
func Refund(cur realm, id uint64) {
	enter()
	refuseCoins()
	r := mustRequest(id)
	if r.status != StatusFunded {
		panic("no payment is locked")
	}
	if cur.Previous().Address() != r.payee() {
		panic("only the payee can refund")
	}
	payOut(r, r.payer())
	r.status = StatusRefunded
	chain.Emit("RequestRefunded", "id", utoa(id))
}
