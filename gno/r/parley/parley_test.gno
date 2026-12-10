package parley

import (
	"chain"
	"chain/banker"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
)

// These tests use a plain stand-in for the limit rule so every path of the
// request flow can be exercised without making zero-knowledge proofs. The
// real rule is tested in its own realm, with real proofs.
//
// The stand-in reads the "sealed" limit as the hex of a decimal number, and
// accepts a claim only when it is true and the proof is the word below.

const (
	plainRule = "gno.land/r/test/plainlimit"
	aliceOnly = "gno.land/r/test/aliceonly"
	noBob     = "gno.land/r/test/nobob"
	goodProof = "aa"

	ownerDep int64 = 2000000
	offerDep int64 = 500000
	window   int64 = 600 // offers are taken for 10 minutes
	step     int64 = 300 // each later window is 5 minutes
)

var (
	owner = testutils.TestAddress("owner")
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")
	dave  = testutils.TestAddress("dave")

	rulesReady bool
)

func setup() {
	if rulesReady {
		return
	}
	rulesReady = true
	limitRules.Set(plainRule, LimitRule(func(q LimitQuery) bool {
		raw, err := hex.DecodeString(q.Sealed)
		if err != nil {
			return false
		}
		limit, err := strconv.ParseInt(string(raw), 10, 64)
		if err != nil || q.Proof != goodProof {
			return false
		}
		meets := q.Amount <= limit
		if q.Direction == Receiving {
			meets = q.Amount >= limit
		}
		return meets == q.Meets
	}))
	offerRules.Set(aliceOnly, OfferRule(func(q OfferQuery) bool { return q.Filler == alice }))
	offerRules.Set(noBob, OfferRule(func(q OfferQuery) bool { return q.Filler != bob }))
}

// fresh empties the realm's books and requests. Each test starts from here,
// because the test runner gives every test a fresh set of coin balances and
// the realm's own records must start from the same place.
func fresh() {
	requests = avl.Tree{}
	credits = avl.Tree{}
	completed = avl.Tree{}
	lastID = 0
	held = 0
	owed = 0
	busy = false
	setup()
}

func sealedLimit(limit int64) string { return hex.EncodeToString([]byte(itoa(limit))) }

func salt(n int) string {
	const digits = "0123456789abcdef"
	return strings.Repeat(string(digits[n%16])+string(digits[(n/16)%16]), 32)
}

// as makes the next calls come straight from a user, with no coins attached.
//
// It takes cur because the test helper that sets the caller works on the
// realm value of the function that calls it. Passing the test's own cur
// through keeps the change in place after as returns.
func as(cur realm, who address) {
	testing.SetRealm(testing.NewUserRealm(who))
	testing.SetOriginSend(chain.Coins{})
}

// pay attaches coins to the next call and puts them in the realm's account,
// which is what a real transaction does.
func pay(amount int64) {
	coins := chain.Coins{{Denom: denom, Amount: amount}}
	testing.SetOriginSend(coins)
	testing.IssueCoins(selfAddr, coins)
}

// claimCoins sets the coins a call claims to carry without moving any. It is
// for calls that are expected to be refused.
func claimCoins(amount int64) {
	testing.SetOriginSend(chain.Coins{{Denom: denom, Amount: amount}})
}

// skip moves time forward. Test time moves 5 seconds per block.
func skip(seconds int64) {
	testing.SkipHeights(seconds / 5)
}

func walletOf(who address) int64 {
	return banker.NewReadonlyBanker().GetCoin(who, denom)
}

// booksBalance checks the one rule the money must always obey: what the
// realm holds equals what is locked in requests plus what it owes.
func booksBalance(t *testing.T) {
	t.Helper()
	h, o, b := Books()
	if h+o != b {
		t.Fatalf("books do not balance: held %d + owed %d != balance %d", h, o, b)
	}
	if h < 0 || o < 0 {
		t.Fatalf("negative books: held %d owed %d", h, o)
	}
}

func post(cur realm, direction int, limit int64, rules string) uint64 {
	setup()
	as(cur, owner)
	pay(ownerDep)
	id := Post(cross(cur), "job", "Logo for a bakery", "Two concepts, vector files.", direction,
		sealedLimit(limit), plainRule, rules, window, step, ownerDep, offerDep)
	as(cur, owner)
	return id
}

func offerAs(cur realm, id uint64, who address, amount int64, n int) {
	as(cur, who)
	pay(offerDep)
	Offer(cross(cur), id, OfferSeal(id, who, amount, salt(n)))
	as(cur, who)
}

func openAs(cur realm, id uint64, who address, amount int64, n int) {
	as(cur, who)
	Open(cross(cur), id, amount, salt(n))
}

func closeAs(cur realm, id uint64, meets bool) {
	as(cur, owner)
	Close(cross(cur), id, meets, goodProof)
}

// threeOffers posts a request, takes offers from alice, bob and carol, and
// moves to the opening window.
func threeOffers(cur realm, direction int, limit, a, b, c int64) uint64 {
	id := post(cur, direction, limit, "")
	offerAs(cur, id, alice, a, 1)
	offerAs(cur, id, bob, b, 2)
	offerAs(cur, id, carol, c, 3)
	skip(window)
	return id
}

func TestPayingRequestFromStartToFinish(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	booksBalance(t)
	uassert.Equal(t, "opening offers", Phase(id))

	openAs(cur, id, alice, 80, 1)
	openAs(cur, id, bob, 60, 2)
	openAs(cur, id, carol, 120, 3)
	uassert.Equal(t, "waiting for the owner to close", Phase(id))

	// The lowest offer, bob's 60, is best and meets the limit of 100.
	closeAs(cur, id, true)
	booksBalance(t)
	uassert.Equal(t, "matched", StatusOf(id))
	r := mustRequest(id)
	uassert.Equal(t, bob, r.offers[r.winner].filler)
	uassert.Equal(t, int64(60), r.amount)
	uassert.Equal(t, owner, r.payer())
	uassert.Equal(t, bob, r.payee())

	// The two losing fillers have their deposits back already.
	uassert.Equal(t, offerDep, CreditOf(alice))
	uassert.Equal(t, offerDep, CreditOf(carol))
	uassert.Equal(t, int64(0), CreditOf(bob))

	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "funded", StatusOf(id))

	ownerCreditBefore := CreditOf(owner)
	as(cur, owner)
	Release(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "settled", StatusOf(id))
	uassert.Equal(t, int64(60)+offerDep, CreditOf(bob))
	uassert.Equal(t, ownerCreditBefore+ownerDep, CreditOf(owner))
	uassert.Equal(t, int64(0), r.payment)
	uassert.Equal(t, int64(0), r.ownerDeposit)

	// Real coins leave only through Withdraw.
	before := walletOf(bob)
	as(cur, bob)
	got := Withdraw(cross(cur))
	uassert.Equal(t, int64(60)+offerDep, got)
	uassert.Equal(t, before+got, walletOf(bob))
	uassert.Equal(t, int64(0), CreditOf(bob))
	booksBalance(t)
}

func TestReceivingRequestFromStartToFinish(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Receiving, 100, 90, 150, 120)
	openAs(cur, id, alice, 90, 1)
	openAs(cur, id, bob, 150, 2)
	openAs(cur, id, carol, 120, 3)

	// The highest offer, bob's 150, is best and meets the limit of 100.
	closeAs(cur, id, true)
	r := mustRequest(id)
	uassert.Equal(t, bob, r.offers[r.winner].filler)
	uassert.Equal(t, bob, r.payer())
	uassert.Equal(t, owner, r.payee())

	// On a receiving request the winning filler pays.
	as(cur, owner)
	claimCoins(150)
	uassert.AbortsWithMessage(t, cur, "only the payer can fund", func() { Fund(cross(cur), id) })

	ownerBefore := CreditOf(owner)
	bobBefore := CreditOf(bob)
	as(cur, bob)
	pay(150)
	Fund(cross(cur), id)
	as(cur, bob)
	Release(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, ownerBefore+150+ownerDep, CreditOf(owner))
	uassert.Equal(t, bobBefore+offerDep, CreditOf(bob))
}

func TestBestOfferDoesNotMeetTheLimit(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 50, "")
	offerAs(cur, id, alice, 60, 1)
	offerAs(cur, id, bob, 70, 2)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	openAs(cur, id, bob, 70, 2)

	// The owner cannot claim the best offer meets the limit when it does not.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the limit rule did not accept the proof", func() {
		Close(cross(cur), id, true, goodProof)
	})

	a, b, o := CreditOf(alice), CreditOf(bob), CreditOf(owner)
	closeAs(cur, id, false)
	booksBalance(t)
	uassert.Equal(t, "no deal", StatusOf(id))
	uassert.Equal(t, a+offerDep, CreditOf(alice))
	uassert.Equal(t, b+offerDep, CreditOf(bob))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))

	// A finished request cannot be closed, expired or funded again.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "request is not open", func() { Close(cross(cur), id, false, goodProof) })
	uassert.AbortsWithMessage(t, cur, "request is not open", func() { Expire(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
}

func TestOwnerCannotDenyAnOfferThatMeetsTheLimit(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)

	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the limit rule did not accept the proof", func() {
		Close(cross(cur), id, false, goodProof)
	})
	uassert.AbortsWithMessage(t, cur, "the limit rule did not accept the proof", func() {
		Close(cross(cur), id, true, "bb")
	})
	uassert.AbortsWithMessage(t, cur, "proof must be lowercase hex", func() {
		Close(cross(cur), id, true, "zz")
	})
	closeAs(cur, id, true)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestOfferExactlyAtTheLimitMeetsIt(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 100, 1)
	skip(window)
	openAs(cur, id, alice, 100, 1)
	closeAs(cur, id, true)
	uassert.Equal(t, "matched", StatusOf(id))

	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, alice, 100, 1)
	skip(window)
	openAs(cur, id, alice, 100, 1)
	closeAs(cur, id, true)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestTieGoesToTheEarlierOffer(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 70, 60, 60)
	openAs(cur, id, carol, 60, 3)
	openAs(cur, id, bob, 60, 2)
	openAs(cur, id, alice, 70, 1)
	closeAs(cur, id, true)
	r := mustRequest(id)
	// bob and carol both offered 60. bob's offer was sent first.
	uassert.Equal(t, bob, r.offers[r.winner].filler)

	id = threeOffers(cur, Receiving, 100, 150, 150, 120)
	openAs(cur, id, alice, 150, 1)
	openAs(cur, id, bob, 150, 2)
	openAs(cur, id, carol, 120, 3)
	closeAs(cur, id, true)
	r = mustRequest(id)
	uassert.Equal(t, alice, r.offers[r.winner].filler)
	booksBalance(t)
}

func TestOfferThatIsNeverOpenedLosesItsDeposit(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	openAs(cur, id, alice, 80, 1)
	// bob, who had the lowest offer, and carol do not open.
	skip(step)

	a, b, c, o := CreditOf(alice), CreditOf(bob), CreditOf(carol), CreditOf(owner)
	closeAs(cur, id, true)
	booksBalance(t)
	r := mustRequest(id)
	// Only opened offers count, so alice wins.
	uassert.Equal(t, alice, r.offers[r.winner].filler)
	uassert.Equal(t, a, CreditOf(alice)) // her deposit stays locked until the deal ends
	uassert.Equal(t, b, CreditOf(bob))
	uassert.Equal(t, c, CreditOf(carol))
	uassert.Equal(t, o+2*offerDep, CreditOf(owner))
}

func TestNoOfferOpened(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 80, 1)
	skip(window)

	// The owner must wait for the opening window while an offer is unopened.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() { Close(cross(cur), id, true, goodProof) })
	skip(step)

	o := CreditOf(owner)
	// No proof is needed when nothing was opened.
	as(cur, owner)
	Close(cross(cur), id, false, "")
	booksBalance(t)
	uassert.Equal(t, "no offers", StatusOf(id))
	uassert.Equal(t, o+ownerDep+offerDep, CreditOf(owner))

	// A request nobody offered on can be closed as soon as offers end.
	id = post(cur, Paying, 100, "")
	skip(window)
	o = CreditOf(owner)
	as(cur, owner)
	Close(cross(cur), id, false, "")
	uassert.Equal(t, "no offers", StatusOf(id))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))
	booksBalance(t)
}

func TestOwnerWhoDoesNotCloseLosesTheDeposit(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	openAs(cur, id, alice, 80, 1)
	openAs(cur, id, bob, 60, 2)
	// carol does not open.

	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "the owner still has time to close", func() { Expire(cross(cur), id) })
	skip(2 * step)
	uassert.Equal(t, "owner is late; anyone can expire it", Phase(id))

	// Too late for the owner.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() { Close(cross(cur), id, true, goodProof) })

	a, b, c, o := CreditOf(alice), CreditOf(bob), CreditOf(carol), CreditOf(owner)
	as(cur, dave) // anyone can do this
	Expire(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "expired", StatusOf(id))

	// The pool is the owner's deposit plus carol's unopened deposit:
	// 2,000,000 + 500,000 = 2,500,000, shared by the two who opened.
	uassert.Equal(t, a+offerDep+1250000, CreditOf(alice))
	uassert.Equal(t, b+offerDep+1250000, CreditOf(bob))
	uassert.Equal(t, c, CreditOf(carol))
	uassert.Equal(t, o, CreditOf(owner))
}

func TestExpireGivesTheRemainderToTheEarliestOpener(cur realm, t *testing.T) {
	fresh()
	setup()
	as(cur, owner)
	pay(ownerDep + 1) // 2,000,001 does not split evenly in three
	id := Post(cross(cur), "other", "Odd deposit", "", Paying, sealedLimit(100), plainRule, "", window, step, ownerDep+1, offerDep)
	offerAs(cur, id, alice, 80, 1)
	offerAs(cur, id, bob, 60, 2)
	offerAs(cur, id, carol, 70, 3)
	skip(window)
	openAs(cur, id, alice, 80, 1)
	openAs(cur, id, bob, 60, 2)
	openAs(cur, id, carol, 70, 3)
	skip(2 * step)

	a, b, c := CreditOf(alice), CreditOf(bob), CreditOf(carol)
	as(cur, dave)
	Expire(cross(cur), id)
	booksBalance(t)
	// 2,000,001 / 3 = 666,667 each, with 0 left... check the arithmetic:
	// 3 * 666,667 = 2,000,001, so nothing is left over here.
	uassert.Equal(t, a+offerDep+666667, CreditOf(alice))
	uassert.Equal(t, b+offerDep+666667, CreditOf(bob))
	uassert.Equal(t, c+offerDep+666667, CreditOf(carol))

	as(cur, owner)
	pay(ownerDep + 2) // 2,000,002 = 3 * 666,667 + 1
	id = Post(cross(cur), "other", "Odd deposit two", "", Paying, sealedLimit(100), plainRule, "", window, step, ownerDep+2, offerDep)
	offerAs(cur, id, alice, 80, 1)
	offerAs(cur, id, bob, 60, 2)
	offerAs(cur, id, carol, 70, 3)
	skip(window)
	openAs(cur, id, alice, 80, 1)
	openAs(cur, id, bob, 60, 2)
	openAs(cur, id, carol, 70, 3)
	skip(2 * step)
	a, b, c = CreditOf(alice), CreditOf(bob), CreditOf(carol)
	as(cur, dave)
	Expire(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, a+offerDep+666667+1, CreditOf(alice))
	uassert.Equal(t, b+offerDep+666667, CreditOf(bob))
	uassert.Equal(t, c+offerDep+666667, CreditOf(carol))
}

func TestPayerWhoDoesNotFundLosesTheDeposit(cur realm, t *testing.T) {
	fresh()
	// Paying request: the owner is the payer.
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	closeAs(cur, id, true)

	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "the payer still has time to fund", func() { Default(cross(cur), id) })
	skip(step)
	as(cur, owner)
	claimCoins(60)
	uassert.AbortsWithMessage(t, cur, "the funding window is over", func() { Fund(cross(cur), id) })

	a, o := CreditOf(alice), CreditOf(owner)
	as(cur, dave)
	Default(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "defaulted", StatusOf(id))
	uassert.Equal(t, a+offerDep+ownerDep, CreditOf(alice))
	uassert.Equal(t, o, CreditOf(owner))
	uassert.Equal(t, 0, Completed(dave))

	// Receiving request: the winning filler is the payer.
	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, alice, 150, 1)
	skip(window)
	openAs(cur, id, alice, 150, 1)
	closeAs(cur, id, true)
	skip(step)
	a, o = CreditOf(alice), CreditOf(owner)
	as(cur, dave)
	Default(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, a, CreditOf(alice))
	uassert.Equal(t, o+ownerDep+offerDep, CreditOf(owner))
}

func TestPayeeCanClaimWhenThePayerGoesSilent(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	closeAs(cur, id, true)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)

	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "the payer still has time to release", func() { Claim(cross(cur), id) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "only the payee can claim", func() { Claim(cross(cur), id) })
	skip(step)
	uassert.Equal(t, "payee can claim", Phase(id))

	a, o := CreditOf(alice), CreditOf(owner)
	done := Completed(alice)
	as(cur, alice)
	Claim(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "settled", StatusOf(id))
	uassert.Equal(t, a+60+offerDep, CreditOf(alice))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))
	uassert.Equal(t, done+1, Completed(alice))

	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Claim(cross(cur), id) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Release(cross(cur), id) })
}

func TestPayeeCanRefund(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	closeAs(cur, id, true)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)

	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "only the payee can refund", func() { Refund(cross(cur), id) })
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "only the payer can release", func() { Release(cross(cur), id) })

	a, o := CreditOf(alice), CreditOf(owner)
	doneA, doneO := Completed(alice), Completed(owner)
	as(cur, alice)
	Refund(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "refunded", StatusOf(id))
	uassert.Equal(t, a+offerDep, CreditOf(alice))
	uassert.Equal(t, o+60+ownerDep, CreditOf(owner))
	// A refunded deal does not count as completed.
	uassert.Equal(t, doneA, Completed(alice))
	uassert.Equal(t, doneO, Completed(owner))
}

func TestOwnerMayCloseEarlyOnceEveryOfferIsOpened(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	offerAs(cur, id, bob, 70, 2)

	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() { Close(cross(cur), id, true, goodProof) })
	skip(window)
	openAs(cur, id, alice, 60, 1)
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() { Close(cross(cur), id, true, goodProof) })
	openAs(cur, id, bob, 70, 2)
	// Still inside the opening window, but nothing is left to open.
	closeAs(cur, id, true)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestOnlyTheOwnerCanClose(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only the owner can close", func() { Close(cross(cur), id, true, goodProof) })
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/else"))
	uassert.AbortsWithMessage(t, cur, "only the owner can close", func() { Close(cross(cur), id, true, goodProof) })
	closeAs(cur, id, true)
	booksBalance(t)
}

func TestOfferGuards(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	good := OfferSeal(id, alice, 60, salt(1))

	as(cur, owner)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "the owner cannot offer on their own request", func() {
		Offer(cross(cur), id, OfferSeal(id, owner, 60, salt(1)))
	})

	as(cur, alice)
	claimCoins(offerDep - 1)
	uassert.AbortsWithMessage(t, cur, "send exactly 500000ugnot", func() { Offer(cross(cur), id, good) })
	claimCoins(offerDep + 1)
	uassert.AbortsWithMessage(t, cur, "send exactly 500000ugnot", func() { Offer(cross(cur), id, good) })
	testing.SetOriginSend(chain.Coins{})
	uassert.AbortsWithMessage(t, cur, "send exactly 500000ugnot", func() { Offer(cross(cur), id, good) })
	testing.SetOriginSend(chain.Coins{{Denom: "other", Amount: offerDep}})
	uassert.AbortsWithMessage(t, cur, "send exactly 500000ugnot", func() { Offer(cross(cur), id, good) })
	testing.SetOriginSend(chain.Coins{{Denom: "other", Amount: 1}, {Denom: denom, Amount: offerDep}})
	uassert.AbortsWithMessage(t, cur, "send exactly 500000ugnot", func() { Offer(cross(cur), id, good) })

	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "seal must be 32 bytes of lowercase hex", func() { Offer(cross(cur), id, "abcd") })
	uassert.AbortsWithMessage(t, cur, "seal must be 32 bytes of lowercase hex", func() {
		Offer(cross(cur), id, strings.ToUpper(good))
	})
	uassert.AbortsWithMessage(t, cur, "no such request", func() { Offer(cross(cur), 999999, good) })

	// A call that passes through another realm cannot carry a deposit: the
	// coins might never have arrived.
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/wrapper"))
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "coins must be sent in a direct call from a user", func() { Offer(cross(cur), id, good) })

	offerAs(cur, id, alice, 60, 1)
	as(cur, alice)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "one offer per person", func() { Offer(cross(cur), id, good) })

	skip(window)
	as(cur, bob)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "offers are closed", func() {
		Offer(cross(cur), id, OfferSeal(id, bob, 60, salt(2)))
	})
	booksBalance(t)
}

func TestRequestTakesAtMostMaxOffers(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	for i := 0; i < MaxOffers; i++ {
		who := testutils.TestAddress("filler" + itoa(int64(i)))
		offerAs(cur, id, who, int64(50+i), i)
	}
	as(cur, dave)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "this request has the most offers it can take", func() {
		Offer(cross(cur), id, OfferSeal(id, dave, 10, salt(1)))
	})
	// Closing a full request still works.
	skip(window)
	for i := 0; i < MaxOffers; i++ {
		who := testutils.TestAddress("filler" + itoa(int64(i)))
		openAs(cur, id, who, int64(50+i), i)
	}
	closeAs(cur, id, true)
	r := mustRequest(id)
	uassert.Equal(t, int64(50), r.amount)
	booksBalance(t)
}

func TestOpenGuards(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	// bob copies alice's seal. It is bound to her address, so he can never open it.
	as(cur, bob)
	pay(offerDep)
	Offer(cross(cur), id, OfferSeal(id, alice, 60, salt(1)))

	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "offers cannot be opened now", func() { Open(cross(cur), id, 60, salt(1)) })
	skip(window)

	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "this does not match your sealed offer", func() { Open(cross(cur), id, 61, salt(1)) })
	uassert.AbortsWithMessage(t, cur, "this does not match your sealed offer", func() { Open(cross(cur), id, 60, salt(2)) })
	uassert.AbortsWithMessage(t, cur, "amount out of range", func() { Open(cross(cur), id, 0, salt(1)) })
	uassert.AbortsWithMessage(t, cur, "amount out of range", func() { Open(cross(cur), id, -5, salt(1)) })
	uassert.AbortsWithMessage(t, cur, "salt must be 32 bytes of lowercase hex", func() { Open(cross(cur), id, 60, "ab") })
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Open(cross(cur), id, 60, salt(1)) })

	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "this does not match your sealed offer", func() { Open(cross(cur), id, 60, salt(1)) })
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "you have no offer on this request", func() { Open(cross(cur), id, 60, salt(1)) })

	openAs(cur, id, alice, 60, 1)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "offer already opened", func() { Open(cross(cur), id, 60, salt(1)) })

	// An offer for another request cannot be opened here.
	id2 := post(cur, Paying, 100, "")
	as(cur, carol)
	pay(offerDep)
	Offer(cross(cur), id2, OfferSeal(id, carol, 60, salt(3))) // sealed for the first request
	skip(window)
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "this does not match your sealed offer", func() { Open(cross(cur), id2, 60, salt(3)) })

	skip(step)
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "offers cannot be opened now", func() { Open(cross(cur), id, 60, salt(1)) })
	booksBalance(t)
}

func TestFundGuards(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)

	as(cur, owner)
	claimCoins(60)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
	closeAs(cur, id, true)

	as(cur, alice)
	claimCoins(60)
	uassert.AbortsWithMessage(t, cur, "only the payer can fund", func() { Fund(cross(cur), id) })
	as(cur, owner)
	claimCoins(59)
	uassert.AbortsWithMessage(t, cur, "send exactly 60ugnot", func() { Fund(cross(cur), id) })
	claimCoins(61)
	uassert.AbortsWithMessage(t, cur, "send exactly 60ugnot", func() { Fund(cross(cur), id) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Release(cross(cur), id) })

	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	as(cur, owner)
	claimCoins(60)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Default(cross(cur), id) })
	booksBalance(t)
}

func TestPostGuards(cur realm, t *testing.T) {
	fresh()
	setup()
	as(cur, owner)
	claimCoins(ownerDep)
	try := func(msg string, f func()) {
		t.Helper()
		uassert.AbortsWithMessage(t, cur, msg, f)
	}
	s := sealedLimit(100)

	try("unknown kind", func() {
		Post(cross(cur), "house", "t", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("title must be 1 to 80 bytes of plain text", func() {
		Post(cross(cur), "job", "", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("title must be 1 to 80 bytes of plain text", func() {
		Post(cross(cur), "job", strings.Repeat("x", 81), "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("title must be 1 to 80 bytes of plain text", func() {
		Post(cross(cur), "job", "two\nlines", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("title must be 1 to 80 bytes of plain text", func() {
		Post(cross(cur), "job", "bad \xff bytes", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("details must be at most 500 bytes of plain text", func() {
		Post(cross(cur), "job", "t", strings.Repeat("x", 501), Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("details must be at most 500 bytes of plain text", func() {
		Post(cross(cur), "job", "t", "a\x00b", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("direction must be 0 (paying) or 1 (receiving)", func() {
		Post(cross(cur), "job", "t", "", 2, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	try("sealed limit must be lowercase hex, at most 64 bytes", func() {
		Post(cross(cur), "job", "t", "", Paying, "", plainRule, "", window, step, ownerDep, offerDep)
	})
	try("sealed limit must be lowercase hex, at most 64 bytes", func() {
		Post(cross(cur), "job", "t", "", Paying, "xyz", plainRule, "", window, step, ownerDep, offerDep)
	})
	try("sealed limit must be lowercase hex, at most 64 bytes", func() {
		Post(cross(cur), "job", "t", "", Paying, strings.Repeat("ab", 65), plainRule, "", window, step, ownerDep, offerDep)
	})
	try("unknown limit rule", func() {
		Post(cross(cur), "job", "t", "", Paying, s, "gno.land/r/nobody/rule", "", window, step, ownerDep, offerDep)
	})
	try("unknown offer rule: gno.land/r/nobody/rule", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "gno.land/r/nobody/rule", window, step, ownerDep, offerDep)
	})
	try("offer rule listed twice", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, aliceOnly+","+aliceOnly, window, step, ownerDep, offerDep)
	})
	try("empty offer rule", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, aliceOnly+",", window, step, ownerDep, offerDep)
	})
	try("too many offer rules", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "a,b,c,d,e", window, step, ownerDep, offerDep)
	})
	try("offer window out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", MinWindow-1, step, ownerDep, offerDep)
	})
	try("offer window out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", MaxOfferWindow+1, step, ownerDep, offerDep)
	})
	try("step window out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, MinWindow-1, ownerDep, offerDep)
	})
	try("step window out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, MaxStepWindow+1, ownerDep, offerDep)
	})
	try("owner deposit out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, MinOwnerDeposit-1, offerDep)
	})
	try("owner deposit out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, MaxDeposit+1, offerDep)
	})
	try("offer deposit out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, ownerDep, MinOfferDeposit-1)
	})
	try("offer deposit out of range", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, ownerDep, MaxDeposit+1)
	})

	// The coins sent must be exactly the deposit named.
	claimCoins(ownerDep - 1)
	try("send exactly 2000000ugnot", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/wrapper"))
	claimCoins(ownerDep)
	try("coins must be sent in a direct call from a user", func() {
		Post(cross(cur), "job", "t", "", Paying, s, plainRule, "", window, step, ownerDep, offerDep)
	})

	before := Count()
	id := post(cur, Paying, 100, "")
	uassert.Equal(t, before+1, id)
	uassert.Equal(t, before+1, Count())
	booksBalance(t)
}

func TestOfferRulesDecideWhoMayOffer(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, aliceOnly)
	as(cur, bob)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() {
		Offer(cross(cur), id, OfferSeal(id, bob, 60, salt(2)))
	})
	offerAs(cur, id, alice, 60, 1)
	uassert.Equal(t, 1, len(mustRequest(id).offers))

	// With two rules, both must agree.
	id = post(cur, Paying, 100, noBob+","+aliceOnly)
	as(cur, carol)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() {
		Offer(cross(cur), id, OfferSeal(id, carol, 60, salt(3)))
	})
	offerAs(cur, id, alice, 60, 1)

	id = post(cur, Paying, 100, noBob)
	as(cur, bob)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() {
		Offer(cross(cur), id, OfferSeal(id, bob, 60, salt(2)))
	})
	offerAs(cur, id, carol, 60, 3)
	uassert.False(t, busy)
	booksBalance(t)
}

func TestRuleRegistration(cur realm, t *testing.T) {
	fresh()
	setup()
	yes := OfferRule(func(q OfferQuery) bool { return true })
	lim := LimitRule(func(q LimitQuery) bool { return true })

	// A user cannot register a rule; only a realm can.
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only a realm can register a rule", func() { RegisterOfferRule(cross(cur), yes) })
	uassert.AbortsWithMessage(t, cur, "only a realm can register a rule", func() { RegisterLimitRule(cross(cur), lim) })

	testing.SetRealm(testing.NewCodeRealm("gno.land/r/rules/one"))
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterOfferRule(cross(cur), nil) })
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterLimitRule(cross(cur), nil) })

	uassert.False(t, HasOfferRule("gno.land/r/rules/one"))
	RegisterOfferRule(cross(cur), yes)
	uassert.True(t, HasOfferRule("gno.land/r/rules/one"))
	// A rule is registered once and cannot be swapped for another.
	uassert.AbortsWithMessage(t, cur, "this realm already registered an offer rule", func() { RegisterOfferRule(cross(cur), yes) })

	uassert.False(t, HasLimitRule("gno.land/r/rules/one"))
	RegisterLimitRule(cross(cur), lim)
	uassert.True(t, HasLimitRule("gno.land/r/rules/one"))
	uassert.AbortsWithMessage(t, cur, "this realm already registered a limit rule", func() { RegisterLimitRule(cross(cur), lim) })
}

// The language already stops a rule from calling back into this realm's
// entry points, because a rule is not given a realm value to cross with. The
// busy flag is a second guard. This test checks the flag alone.
func TestEntryPointsRefuseToRunDuringARuleCheck(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	busy = true
	defer func() { busy = false }()
	msg := "parley is in the middle of a rule check"
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, msg, func() { Withdraw(cross(cur)) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Offer(cross(cur), id, OfferSeal(id, alice, 1, salt(1))) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Open(cross(cur), id, 1, salt(1)) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Close(cross(cur), id, true, goodProof) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Expire(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Cancel(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Fund(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Default(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Release(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Claim(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Refund(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() {
		Post(cross(cur), "job", "t", "", Paying, sealedLimit(1), plainRule, "", window, step, ownerDep, offerDep)
	})
	uassert.AbortsWithMessage(t, cur, msg, func() {
		RegisterOfferRule(cross(cur), OfferRule(func(q OfferQuery) bool { return true }))
	})
	uassert.AbortsWithMessage(t, cur, msg, func() {
		RegisterLimitRule(cross(cur), LimitRule(func(q LimitQuery) bool { return true }))
	})
}

func TestWithdraw(cur realm, t *testing.T) {
	fresh()
	stranger := testutils.TestAddress("stranger")
	as(cur, stranger)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { Withdraw(cross(cur)) })

	id := post(cur, Paying, 100, "")
	skip(window)
	as(cur, owner)
	Close(cross(cur), id, false, "") // no offers: the deposit is credited back

	want := CreditOf(owner)
	uassert.True(t, want >= ownerDep)
	as(cur, owner)
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Withdraw(cross(cur)) })

	before := walletOf(owner)
	_, owedBefore, _ := Books()
	as(cur, owner)
	got := Withdraw(cross(cur))
	uassert.Equal(t, want, got)
	uassert.Equal(t, before+want, walletOf(owner))
	uassert.Equal(t, int64(0), CreditOf(owner))
	_, owedAfter, _ := Books()
	uassert.Equal(t, owedBefore-want, owedAfter)

	// A second withdrawal has nothing to take.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { Withdraw(cross(cur)) })
	booksBalance(t)
}

func TestCancel(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only the owner can cancel", func() { Cancel(cross(cur), id) })

	o := CreditOf(owner)
	as(cur, owner)
	Cancel(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "cancelled", StatusOf(id))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "request is not open", func() { Cancel(cross(cur), id) })
	as(cur, alice)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "offers are closed", func() { Offer(cross(cur), id, OfferSeal(id, alice, 1, salt(1))) })

	id = post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "a request with offers cannot be cancelled", func() { Cancel(cross(cur), id) })

	id = post(cur, Paying, 100, "")
	skip(window)
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the offer window is over; close the request instead", func() { Cancel(cross(cur), id) })
	booksBalance(t)
}

func TestOfferSealIsTheDocumentedHash(t *testing.T) {
	// SHA-256 of "parley:offer:v1:7:g1wdjkuer9wgc47h6lta047h6lta047h6l56jtjc:60:abab…ab",
	// worked out outside Gno.
	a := address("g1wdjkuer9wgc47h6lta047h6lta047h6l56jtjc")
	got := OfferSeal(7, a, 60, strings.Repeat("ab", 32))
	uassert.Equal(t, "47adbcf3c21cbc9d9057cd1265d948f622b1c3388df212f50e32a9aa5fd559e5", got)

	// Any change to what is sealed changes the seal.
	base := OfferSeal(7, alice, 60, salt(1))
	uassert.NotEqual(t, base, OfferSeal(8, alice, 60, salt(1)))
	uassert.NotEqual(t, base, OfferSeal(7, bob, 60, salt(1)))
	uassert.NotEqual(t, base, OfferSeal(7, alice, 61, salt(1)))
	uassert.NotEqual(t, base, OfferSeal(7, alice, 60, salt(2)))
}

func TestCloseContext(t *testing.T) {
	c := closeContext(3, 1)
	uassert.Equal(t, 64, len(c))
	// The first byte is zero, so the value always fits as a proof input.
	uassert.Equal(t, "00", c[:2])
	uassert.True(t, isHex(c))
	uassert.Equal(t, c, closeContext(3, 1))
	uassert.NotEqual(t, c, closeContext(3, 2))
	uassert.NotEqual(t, c, closeContext(4, 1))
}

func TestLimitRuleIsAskedAboutTheBestOffer(cur realm, t *testing.T) {
	fresh()
	setup()
	var seen LimitQuery
	const spy = "gno.land/r/test/spy"
	if !limitRules.Has(spy) {
		limitRules.Set(spy, LimitRule(func(q LimitQuery) bool {
			seen = q
			return true
		}))
	}
	as(cur, owner)
	pay(ownerDep)
	id := Post(cross(cur), "swap", "Spy", "", Receiving, "0badc0de", spy, "", window, step, ownerDep, offerDep)
	offerAs(cur, id, alice, 90, 1)
	offerAs(cur, id, bob, 150, 2)
	skip(window)
	openAs(cur, id, alice, 90, 1)
	openAs(cur, id, bob, 150, 2)
	as(cur, owner)
	Close(cross(cur), id, true, "c0ffee")

	uassert.Equal(t, id, seen.RequestID)
	uassert.Equal(t, "0badc0de", seen.Sealed)
	uassert.Equal(t, Receiving, seen.Direction)
	uassert.Equal(t, int64(150), seen.Amount) // the best offer, not the first
	uassert.Equal(t, closeContext(id, 1), seen.Context)
	uassert.True(t, seen.Meets)
	uassert.Equal(t, "c0ffee", seen.Proof)
	uassert.False(t, busy)
	booksBalance(t)
}

func TestViews(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)

	j := RequestJSON(id)
	uassert.True(t, strings.Contains(j, `"id":`+utoa(id)))
	uassert.True(t, strings.Contains(j, `"owner":"`+owner.String()+`"`))
	uassert.True(t, strings.Contains(j, `"title":"Logo for a bakery"`))
	uassert.True(t, strings.Contains(j, `"status":"open"`))
	uassert.True(t, strings.Contains(j, `"phase":"taking offers"`))
	uassert.True(t, strings.Contains(j, `"offers":1`))
	// The limit itself is nowhere in what the realm shows; only its seal is.
	uassert.True(t, strings.Contains(j, `"sealed":"`+sealedLimit(100)+`"`))

	// A sealed offer shows no amount.
	o := OffersJSON(id)
	uassert.True(t, strings.Contains(o, `"filler":"`+alice.String()+`"`))
	uassert.True(t, strings.Contains(o, `"opened":false,"amount":0`))

	uassert.PanicsWithMessage(t, cur, "no offer is opened", func() { ClosingInputs(id) })
	skip(window)
	openAs(cur, id, alice, 60, 1)
	ci := ClosingInputs(id)
	uassert.True(t, strings.Contains(ci, `"offer":0,"amount":60,"direction":0`))
	uassert.True(t, strings.Contains(ci, `"context":"`+closeContext(id, 0)+`"`))
	uassert.True(t, strings.Contains(OffersJSON(id), `"opened":true,"amount":60`))

	uassert.PanicsWithMessage(t, cur, "no such request", func() { RequestJSON(424242) })
	uassert.PanicsWithMessage(t, cur, "no such request", func() { StatusOf(0) })
}

func TestJSONEscaping(t *testing.T) {
	uassert.Equal(t, `"plain"`, jsonString("plain"))
	uassert.Equal(t, `"say \"hi\""`, jsonString(`say "hi"`))
	uassert.Equal(t, `"back\\slash"`, jsonString(`back\slash`))
	uassert.Equal(t, `"two\nlines"`, jsonString("two\nlines"))
	uassert.Equal(t, `"tab\there"`, jsonString("tab\there"))
	uassert.Equal(t, `"bell\u0007"`, jsonString("bell\x07"))
	uassert.Equal(t, `"naïve ✓"`, jsonString("naïve ✓"))
}

func TestRenderCleansWhatUsersTyped(cur realm, t *testing.T) {
	fresh()
	setup()
	as(cur, owner)
	pay(ownerDep)
	title := "Cheap | [click](http://evil.example) <script>"
	details := "# Not a heading\n\n| a | b |\n[link](javascript:alert(1))"
	id := Post(cross(cur), "other", title, details, Paying, sealedLimit(1), plainRule, "", window, step, ownerDep, offerDep)

	home := Render("")
	uassert.True(t, strings.Contains(home, "# Parley"))
	// The title's pipe must not add a column to the table row.
	for _, line := range strings.Split(home, "\n") {
		if strings.Contains(line, "Cheap") {
			uassert.False(t, strings.Contains(line, "| [click]"), "a raw pipe from the title reached the table")
			uassert.False(t, strings.Contains(line, "<script>"), "raw HTML from the title reached the page")
			uassert.False(t, strings.Contains(line, "](http://evil.example)"), "a live link from the title reached the page")
		}
	}

	page := Render(utoa(id))
	uassert.True(t, strings.Contains(page, "# Request "+utoa(id)))
	uassert.False(t, strings.Contains(page, "\n# Not a heading"), "a heading from the details reached the page")
	uassert.False(t, strings.Contains(page, "](javascript:"), "a script link from the details reached the page")
	uassert.False(t, strings.Contains(page, "<script>"), "raw HTML reached the page")
	uassert.False(t, strings.Contains(page, "[link]("), "a live link from the details reached the page")
	uassert.False(t, strings.Contains(page, "\n| a | b |"), "a table row from the details reached the page")
	uassert.True(t, strings.Contains(page, "| Limit | sealed |"))

	// Paths that are not a request id get a plain page, never an echo.
	for _, p := range []string{"0", "abc", "999999999", "1/../2", "<b>x</b>", "-1", "1 "} {
		out := Render(p)
		uassert.True(t, strings.Contains(out, "There is no such page."), "path: "+p)
		uassert.False(t, strings.Contains(out, "<b>"))
	}
}

func TestRenderShowsSealedAndOpenedOffers(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 2000000, "")
	offerAs(cur, id, alice, 1500000, 1)
	offerAs(cur, id, bob, 1250000, 2)
	page := Render(utoa(id))
	uassert.True(t, strings.Contains(page, "| sealed |"))
	uassert.False(t, strings.Contains(page, "1.5 GNOT"))

	skip(window)
	openAs(cur, id, alice, 1500000, 1)
	openAs(cur, id, bob, 1250000, 2)
	closeAs(cur, id, true)
	page = Render(utoa(id))
	uassert.True(t, strings.Contains(page, "1.5 GNOT"))
	uassert.True(t, strings.Contains(page, "1.25 GNOT (won)"))
	uassert.True(t, strings.Contains(page, "| Winning amount | 1.25 GNOT |"))
	// The limit stays sealed even after the request is matched.
	uassert.True(t, strings.Contains(page, "| Limit | sealed |"))
	uassert.False(t, strings.Contains(page, "2 GNOT |\n| Limit"))
}

func TestGnotFormatting(t *testing.T) {
	uassert.Equal(t, "0 GNOT", gnot(0))
	uassert.Equal(t, "1 GNOT", gnot(1000000))
	uassert.Equal(t, "1.5 GNOT", gnot(1500000))
	uassert.Equal(t, "0.000001 GNOT", gnot(1))
	uassert.Equal(t, "12.34 GNOT", gnot(12340000))
}

// One run with requests that end in every different way. At the end
// everyone withdraws, and the realm must be left holding nothing at all.
func TestEveryoneCanWithdrawEverything(cur realm, t *testing.T) {
	fresh()

	// 1. Settled by release.
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	openAs(cur, id, alice, 80, 1)
	openAs(cur, id, bob, 60, 2)
	openAs(cur, id, carol, 120, 3)
	closeAs(cur, id, true)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	as(cur, owner)
	Release(cross(cur), id)

	// 2. No deal.
	id = post(cur, Paying, 10, "")
	offerAs(cur, id, alice, 60, 1)
	skip(window)
	openAs(cur, id, alice, 60, 1)
	closeAs(cur, id, false)

	// 3. Expired, with one offer never opened.
	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, alice, 150, 1)
	offerAs(cur, id, bob, 160, 2)
	skip(window)
	openAs(cur, id, alice, 150, 1)
	skip(2 * step)
	as(cur, dave)
	Expire(cross(cur), id)

	// 4. Defaulted.
	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, carol, 150, 3)
	skip(window)
	openAs(cur, id, carol, 150, 3)
	closeAs(cur, id, true)
	skip(step)
	as(cur, dave)
	Default(cross(cur), id)

	// 5. Refunded.
	id = post(cur, Paying, 100, "")
	offerAs(cur, id, bob, 70, 2)
	skip(window)
	openAs(cur, id, bob, 70, 2)
	closeAs(cur, id, true)
	as(cur, owner)
	pay(70)
	Fund(cross(cur), id)
	as(cur, bob)
	Refund(cross(cur), id)

	// 6. Cancelled, and 7. no offers.
	id = post(cur, Paying, 100, "")
	as(cur, owner)
	Cancel(cross(cur), id)
	id = post(cur, Paying, 100, "")
	skip(window)
	as(cur, owner)
	Close(cross(cur), id, false, "")

	booksBalance(t)
	h, _, _ := Books()
	uassert.Equal(t, int64(0), h, "every request has ended, so nothing should still be locked")

	var paidOut int64
	for _, p := range []address{owner, alice, bob, carol, dave} {
		if CreditOf(p) == 0 {
			continue
		}
		before := walletOf(p)
		as(cur, p)
		got := Withdraw(cross(cur))
		uassert.Equal(t, before+got, walletOf(p))
		paidOut += got
	}
	h, o, b := Books()
	uassert.Equal(t, int64(0), h)
	uassert.Equal(t, int64(0), o)
	uassert.Equal(t, int64(0), b, "the realm is still holding coins that belong to nobody")

	// Everything that came in went back out: 7 owner deposits, 8 offer
	// deposits (3 + 1 + 2 + 1 + 1) and the two payments.
	uassert.Equal(t, 7*ownerDep+8*offerDep+60+70, paidOut)
}
