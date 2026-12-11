package parley

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/testtoken"
)

// These tests use a plain stand-in for the privacy rule so every path of the
// request flow can be exercised without making zero-knowledge proofs. The
// real rule is tested in its own realm, with real proofs.
//
// The stand-in keeps the same shape as the real rule, with nothing hidden:
//
//	sealed limit   the hex of the limit written as a decimal number
//	owner key      the fixed value plainKey
//	sealed offer   the hex of "<amount>:<n>", n being any number
//	locked copy    lockedPrefix followed by the sealed offer
//	proof          the context the proof must be bound to
//
// So a "proof" made for one filler or one request is refused for another,
// which is what the real proofs do too.

const (
	plainRule    = "gno.land/r/test/plain"
	aliceOnly    = "gno.land/r/test/aliceonly"
	noBob        = "gno.land/r/test/nobob"
	plainKey     = "0b0b"
	lockedPrefix = "10cced"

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

func plainLimit(sealed string) (int64, bool) {
	raw, err := hex.DecodeString(sealed)
	if err != nil {
		return 0, false
	}
	limit, err := strconv.ParseInt(string(raw), 10, 64)
	return limit, err == nil
}

func plainAmount(seal string) (int64, bool) {
	raw, err := hex.DecodeString(seal)
	if err != nil {
		return 0, false
	}
	parts := strings.Split(string(raw), ":")
	if len(parts) != 2 {
		return 0, false
	}
	amount, err := strconv.ParseInt(parts[0], 10, 64)
	return amount, err == nil && amount > 0
}

func plainPost(q PostQuery) bool {
	_, ok := plainLimit(q.Sealed)
	return ok && q.OwnerKey == plainKey
}

func plainHandOver(q HandOverQuery) bool {
	_, ok := plainAmount(q.Seal)
	return ok && q.OwnerKey == plainKey && q.Locked == lockedPrefix+q.Seal && q.Proof == q.Context
}

// plainClose works out the answer the slow, obvious way and accepts the
// owner's claim only when it is exactly that answer.
func plainClose(q CloseQuery) bool {
	limit, ok := plainLimit(q.Sealed)
	if !ok || q.Proof != q.Context {
		return false
	}
	seals := strings.Split(q.Seals, ",")
	if len(seals) != MaxOffers {
		return false
	}
	best := -1
	var bestAmount int64
	for i, s := range seals {
		if s == "" {
			continue
		}
		amount, ok := plainAmount(s)
		if !ok {
			return false
		}
		better := best == -1 ||
			(q.Direction == Paying && amount < bestAmount) ||
			(q.Direction == Receiving && amount > bestAmount)
		if better {
			best, bestAmount = i, amount
		}
	}
	if best == -1 {
		return false
	}
	meets := bestAmount <= limit
	if q.Direction == Receiving {
		meets = bestAmount >= limit
	}
	if !meets {
		return !q.Meets && q.Winner == 0 && q.Amount == 0
	}
	return q.Meets && q.Winner == best && q.Amount == bestAmount
}

func setup() {
	if rulesReady {
		return
	}
	rulesReady = true
	privacyRules.Set(plainRule, &privacyRule{post: plainPost, handOver: plainHandOver, closing: plainClose})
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

func seal(amount int64, n int) string {
	return hex.EncodeToString([]byte(itoa(amount) + ":" + itoa(int64(n))))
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
		sealedLimit(limit), plainKey, plainRule, rules, window, step, ownerDep, offerDep, "", 0)
	as(cur, owner)
	return id
}

func offerAs(cur realm, id uint64, who address, amount int64, n int) {
	as(cur, who)
	pay(offerDep)
	Offer(cross(cur), id, seal(amount, n))
	as(cur, who)
}

func handAs(cur realm, id uint64, who address, amount int64, n int) {
	as(cur, who)
	HandOver(cross(cur), id, lockedPrefix+seal(amount, n), HandOverContext(id, who))
}

// closeAs closes as the owner. With meets false, winner and amount are 0.
func closeAs(cur realm, id uint64, meets bool, winner int, amount int64) {
	as(cur, owner)
	Close(cross(cur), id, meets, winner, amount, closeContext(id))
}

// threeOffers posts a request, takes offers from alice, bob and carol, and
// moves to the hand-over window.
func threeOffers(cur realm, direction int, limit, a, b, c int64) uint64 {
	id := post(cur, direction, limit, "")
	offerAs(cur, id, alice, a, 1)
	offerAs(cur, id, bob, b, 2)
	offerAs(cur, id, carol, c, 3)
	skip(window)
	return id
}

// oneOffer posts a request, takes alice's offer and hands it over.
func oneOffer(cur realm, direction int, limit, amount int64) uint64 {
	id := post(cur, direction, limit, "")
	offerAs(cur, id, alice, amount, 1)
	skip(window)
	handAs(cur, id, alice, amount, 1)
	return id
}

func TestPayingRequestFromStartToFinish(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	booksBalance(t)
	uassert.Equal(t, "handing over offers", Phase(id))

	handAs(cur, id, alice, 80, 1)
	handAs(cur, id, bob, 60, 2)
	handAs(cur, id, carol, 120, 3)
	uassert.Equal(t, "waiting for the owner to close", Phase(id))

	// The lowest offer, bob's 60 in slot 1, is best and meets the limit of 100.
	closeAs(cur, id, true, 1, 60)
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
	uassert.Equal(t, 1, Completed(owner))
	uassert.Equal(t, 1, Completed(bob))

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
	handAs(cur, id, alice, 90, 1)
	handAs(cur, id, bob, 150, 2)
	handAs(cur, id, carol, 120, 3)

	// The highest offer, bob's 150, is best and meets the limit of 100.
	closeAs(cur, id, true, 1, 150)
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

// The point of sealed offers: once a request is closed, the realm holds the
// winning amount and nothing about any other offer.
func TestLosingOffersAreNeverStoredOrShown(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 2000000, 1500000, 1250000, 1750000)
	handAs(cur, id, alice, 1500000, 1)
	handAs(cur, id, bob, 1250000, 2)
	handAs(cur, id, carol, 1750000, 3)
	closeAs(cur, id, true, 1, 1250000)

	// The realm has no place to keep an offer's amount.
	uassert.False(t, strings.Contains(OffersJSON(id), "amount"))
	// The one amount it does hold is the winner's.
	uassert.True(t, strings.Contains(RequestJSON(id), `"winner":1,"amount":1250000`))
	page := Render(utoa(id))
	uassert.True(t, strings.Contains(page, "1.25 GNOT (won)"))
	uassert.False(t, strings.Contains(page, "1.5 GNOT"), "a losing amount is on the page")
	uassert.False(t, strings.Contains(page, "1.75 GNOT"), "a losing amount is on the page")
	uassert.False(t, strings.Contains(page, "2 GNOT |"), "the limit is on the page")

	// With no deal, not even the best amount is kept.
	id = threeOffers(cur, Paying, 1000000, 1500000, 1250000, 1750000)
	handAs(cur, id, alice, 1500000, 1)
	handAs(cur, id, bob, 1250000, 2)
	handAs(cur, id, carol, 1750000, 3)
	closeAs(cur, id, false, 0, 0)
	uassert.True(t, strings.Contains(RequestJSON(id), `"winner":-1,"amount":0`))
	page = Render(utoa(id))
	uassert.False(t, strings.Contains(page, "(won)"))
	uassert.False(t, strings.Contains(page, "1.25 GNOT"))
	booksBalance(t)
}

func TestBestOfferDoesNotMeetTheLimit(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 50, "")
	offerAs(cur, id, alice, 60, 1)
	offerAs(cur, id, bob, 70, 2)
	skip(window)
	handAs(cur, id, alice, 60, 1)
	handAs(cur, id, bob, 70, 2)

	// The owner cannot claim the best offer meets the limit when it does not.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the privacy rule did not accept the proof", func() {
		Close(cross(cur), id, true, 0, 60, closeContext(id))
	})

	a, b, o := CreditOf(alice), CreditOf(bob), CreditOf(owner)
	closeAs(cur, id, false, 0, 0)
	booksBalance(t)
	uassert.Equal(t, "no deal", StatusOf(id))
	uassert.Equal(t, a+offerDep, CreditOf(alice))
	uassert.Equal(t, b+offerDep, CreditOf(bob))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))

	// A finished request cannot be closed, expired or funded again.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "request is not open", func() { Close(cross(cur), id, false, 0, 0, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, "request is not open", func() { Expire(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
}

func TestOwnerCannotDenyAnOfferThatMeetsTheLimit(cur realm, t *testing.T) {
	fresh()
	id := oneOffer(cur, Paying, 100, 60)

	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the privacy rule did not accept the proof", func() {
		Close(cross(cur), id, false, 0, 0, closeContext(id))
	})
	uassert.AbortsWithMessage(t, cur, "the privacy rule did not accept the proof", func() {
		Close(cross(cur), id, true, 0, 60, "bb")
	})
	uassert.AbortsWithMessage(t, cur, "proof must be lowercase hex", func() {
		Close(cross(cur), id, true, 0, 60, "zz")
	})
	closeAs(cur, id, true, 0, 60)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestOwnerCannotPickAnyOfferButTheBest(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 70)
	handAs(cur, id, alice, 80, 1)
	handAs(cur, id, bob, 60, 2)
	handAs(cur, id, carol, 70, 3)

	as(cur, owner)
	refused := "the privacy rule did not accept the proof"
	// A friend's worse offer, with its true amount.
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 0, 80, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 2, 70, closeContext(id)) })
	// A friend's worse offer, passed off with the best amount.
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 0, 60, closeContext(id)) })
	// The right winner at a different price.
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 1, 59, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 1, 61, closeContext(id)) })
	// A proof made for another request.
	other := post(cur, Paying, 100, "")
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, refused, func() { Close(cross(cur), id, true, 1, 60, closeContext(other)) })

	closeAs(cur, id, true, 1, 60)
	uassert.Equal(t, bob, mustRequest(id).offers[mustRequest(id).winner].filler)
	booksBalance(t)
}

func TestCloseGuards(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 70)
	handAs(cur, id, alice, 80, 1)
	handAs(cur, id, carol, 70, 3)
	skip(step) // bob, in slot 1, never hands over

	as(cur, owner)
	notHanded := "the winner must be an offer that was handed over"
	uassert.AbortsWithMessage(t, cur, notHanded, func() { Close(cross(cur), id, true, -1, 60, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, notHanded, func() { Close(cross(cur), id, true, 3, 60, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, notHanded, func() { Close(cross(cur), id, true, MaxOffers, 60, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, notHanded, func() { Close(cross(cur), id, true, 1, 60, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, "amount out of range", func() { Close(cross(cur), id, true, 2, 0, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, "amount out of range", func() { Close(cross(cur), id, true, 2, -70, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, "amount out of range", func() {
		Close(cross(cur), id, true, 2, MaxAmount+1, closeContext(id))
	})
	noDeal := "with no deal, winner and amount must be 0"
	uassert.AbortsWithMessage(t, cur, noDeal, func() { Close(cross(cur), id, false, 2, 0, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, noDeal, func() { Close(cross(cur), id, false, 0, 70, closeContext(id)) })
	uassert.AbortsWithMessage(t, cur, "proof must be lowercase hex", func() {
		Close(cross(cur), id, true, 2, 70, strings.Repeat("ab", MaxProof/2+1))
	})
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Close(cross(cur), id, true, 2, 70, closeContext(id)) })

	// carol's 70 is the best of the offers that were handed over.
	closeAs(cur, id, true, 2, 70)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestOfferExactlyAtTheLimitMeetsIt(cur realm, t *testing.T) {
	fresh()
	id := oneOffer(cur, Paying, 100, 100)
	closeAs(cur, id, true, 0, 100)
	uassert.Equal(t, "matched", StatusOf(id))

	id = oneOffer(cur, Receiving, 100, 100)
	closeAs(cur, id, true, 0, 100)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestTieGoesToTheEarlierOffer(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 70, 60, 60)
	handAs(cur, id, carol, 60, 3)
	handAs(cur, id, bob, 60, 2)
	handAs(cur, id, alice, 70, 1)
	// bob and carol both offered 60. bob's offer was sent first, whatever
	// order the offers were handed over in.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the privacy rule did not accept the proof", func() {
		Close(cross(cur), id, true, 2, 60, closeContext(id))
	})
	closeAs(cur, id, true, 1, 60)
	r := mustRequest(id)
	uassert.Equal(t, bob, r.offers[r.winner].filler)

	id = threeOffers(cur, Receiving, 100, 150, 150, 120)
	handAs(cur, id, alice, 150, 1)
	handAs(cur, id, bob, 150, 2)
	handAs(cur, id, carol, 120, 3)
	closeAs(cur, id, true, 0, 150)
	r = mustRequest(id)
	uassert.Equal(t, alice, r.offers[r.winner].filler)
	booksBalance(t)
}

func TestOfferThatIsNeverHandedOverLosesItsDeposit(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	handAs(cur, id, alice, 80, 1)
	// bob, who had the lowest offer, and carol do not hand theirs over.
	skip(step)

	a, b, c, o := CreditOf(alice), CreditOf(bob), CreditOf(carol), CreditOf(owner)
	// Only handed-over offers count, so alice wins.
	closeAs(cur, id, true, 0, 80)
	booksBalance(t)
	r := mustRequest(id)
	uassert.Equal(t, alice, r.offers[r.winner].filler)
	uassert.Equal(t, a, CreditOf(alice)) // her deposit stays locked until the deal ends
	uassert.Equal(t, b, CreditOf(bob))
	uassert.Equal(t, c, CreditOf(carol))
	uassert.Equal(t, o+2*offerDep, CreditOf(owner))
}

func TestNoOfferHandedOver(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 80, 1)
	skip(window)

	// The owner must wait out the hand-over window while an offer is still
	// to come.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() {
		Close(cross(cur), id, false, 0, 0, "")
	})
	skip(step)

	o := CreditOf(owner)
	// No proof is needed when nothing was handed over.
	as(cur, owner)
	Close(cross(cur), id, false, 0, 0, "")
	booksBalance(t)
	uassert.Equal(t, "no offers", StatusOf(id))
	uassert.Equal(t, o+ownerDep+offerDep, CreditOf(owner))

	// A request nobody offered on can be closed as soon as offers end.
	id = post(cur, Paying, 100, "")
	skip(window)
	o = CreditOf(owner)
	as(cur, owner)
	Close(cross(cur), id, false, 0, 0, "")
	uassert.Equal(t, "no offers", StatusOf(id))
	uassert.Equal(t, o+ownerDep, CreditOf(owner))
	booksBalance(t)
}

func TestOwnerWhoDoesNotCloseLosesTheDeposit(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 100, 80, 60, 120)
	handAs(cur, id, alice, 80, 1)
	handAs(cur, id, bob, 60, 2)
	// carol does not hand hers over.

	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "the owner still has time to close", func() { Expire(cross(cur), id) })
	skip(2 * step)
	uassert.Equal(t, "owner is late; anyone can expire it", Phase(id))

	// Too late for the owner.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "the request cannot be closed now", func() {
		Close(cross(cur), id, true, 1, 60, closeContext(id))
	})

	a, b, c, o := CreditOf(alice), CreditOf(bob), CreditOf(carol), CreditOf(owner)
	as(cur, dave) // anyone can do this
	Expire(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, "expired", StatusOf(id))

	// The pool is the owner's deposit plus carol's deposit:
	// 2,000,000 + 500,000 = 2,500,000, shared by the two who handed over.
	uassert.Equal(t, a+offerDep+1250000, CreditOf(alice))
	uassert.Equal(t, b+offerDep+1250000, CreditOf(bob))
	uassert.Equal(t, c, CreditOf(carol))
	uassert.Equal(t, o, CreditOf(owner))
}

func TestExpireGivesTheRemainderToTheEarliestFiller(cur realm, t *testing.T) {
	fresh()
	run := func(deposit int64, title string) uint64 {
		as(cur, owner)
		pay(deposit)
		id := Post(cross(cur), "other", title, "", Paying, sealedLimit(100), plainKey, plainRule, "", window, step, deposit, offerDep, "", 0)
		offerAs(cur, id, alice, 80, 1)
		offerAs(cur, id, bob, 60, 2)
		offerAs(cur, id, carol, 70, 3)
		skip(window)
		handAs(cur, id, alice, 80, 1)
		handAs(cur, id, bob, 60, 2)
		handAs(cur, id, carol, 70, 3)
		skip(2 * step)
		return id
	}

	// 2,000,001 = 3 * 666,667, so nothing is left over.
	id := run(ownerDep+1, "Odd deposit")
	a, b, c := CreditOf(alice), CreditOf(bob), CreditOf(carol)
	as(cur, dave)
	Expire(cross(cur), id)
	booksBalance(t)
	uassert.Equal(t, a+offerDep+666667, CreditOf(alice))
	uassert.Equal(t, b+offerDep+666667, CreditOf(bob))
	uassert.Equal(t, c+offerDep+666667, CreditOf(carol))

	// 2,000,002 = 3 * 666,667 + 1. The one left over goes to alice.
	id = run(ownerDep+2, "Odd deposit two")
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
	id := oneOffer(cur, Paying, 100, 60)
	closeAs(cur, id, true, 0, 60)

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
	id = oneOffer(cur, Receiving, 100, 150)
	closeAs(cur, id, true, 0, 150)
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
	id := oneOffer(cur, Paying, 100, 60)
	closeAs(cur, id, true, 0, 60)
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
	id := oneOffer(cur, Paying, 100, 60)
	closeAs(cur, id, true, 0, 60)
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

func TestOwnerMayCloseEarlyOnceEveryOfferIsHandedOver(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	offerAs(cur, id, bob, 70, 2)

	tooEarly := "the request cannot be closed now"
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, tooEarly, func() { Close(cross(cur), id, true, 0, 60, closeContext(id)) })
	skip(window)
	handAs(cur, id, alice, 60, 1)
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, tooEarly, func() { Close(cross(cur), id, true, 0, 60, closeContext(id)) })
	handAs(cur, id, bob, 70, 2)
	// Still inside the hand-over window, but nothing is left to hand over.
	closeAs(cur, id, true, 0, 60)
	uassert.Equal(t, "matched", StatusOf(id))
	booksBalance(t)
}

func TestOnlyTheOwnerCanClose(cur realm, t *testing.T) {
	fresh()
	id := oneOffer(cur, Paying, 100, 60)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only the owner can close", func() { Close(cross(cur), id, true, 0, 60, closeContext(id)) })
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/else"))
	uassert.AbortsWithMessage(t, cur, "only the owner can close", func() { Close(cross(cur), id, true, 0, 60, closeContext(id)) })
	closeAs(cur, id, true, 0, 60)
	booksBalance(t)
}

func TestOfferGuards(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	good := seal(60, 1)

	as(cur, owner)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "the owner cannot offer on their own request", func() {
		Offer(cross(cur), id, good)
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
	badSeal := "seal must be lowercase hex, at most 64 bytes"
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, "") })
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, "abc") })
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, "xy") })
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, "ab,cd") })
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, strings.ToUpper(good)) })
	uassert.AbortsWithMessage(t, cur, badSeal, func() { Offer(cross(cur), id, strings.Repeat("ab", 65)) })
	uassert.AbortsWithMessage(t, cur, "no such request", func() { Offer(cross(cur), 999999, good) })

	// A call that passes through another realm cannot carry a deposit: the
	// coins might never have arrived.
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/wrapper"))
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "coins must be sent in a direct call from a user", func() { Offer(cross(cur), id, good) })

	offerAs(cur, id, alice, 60, 1)
	as(cur, alice)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "one offer per person", func() { Offer(cross(cur), id, seal(55, 9)) })

	skip(window)
	as(cur, bob)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "offers are closed", func() { Offer(cross(cur), id, seal(60, 2)) })
	booksBalance(t)
}

func TestRequestTakesAtMostMaxOffers(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	for i := 0; i < MaxOffers; i++ {
		who := testutils.TestAddress("filler" + itoa(int64(i)))
		offerAs(cur, id, who, int64(90-i), i)
	}
	as(cur, dave)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "this request has the most offers it can take", func() {
		Offer(cross(cur), id, seal(10, 1))
	})
	// Closing a full request still works. The best offer is the last one.
	skip(window)
	for i := 0; i < MaxOffers; i++ {
		who := testutils.TestAddress("filler" + itoa(int64(i)))
		handAs(cur, id, who, int64(90-i), i)
	}
	lowest := int64(90 - (MaxOffers - 1))
	closeAs(cur, id, true, MaxOffers-1, lowest)
	r := mustRequest(id)
	uassert.Equal(t, lowest, r.amount)
	uassert.Equal(t, MaxOffers-1, r.winner)
	booksBalance(t)
}

func TestHandOverGuards(cur realm, t *testing.T) {
	fresh()
	id := post(cur, Paying, 100, "")
	offerAs(cur, id, alice, 60, 1)
	// bob copies alice's seal.
	as(cur, bob)
	pay(offerDep)
	Offer(cross(cur), id, seal(60, 1))

	locked := lockedPrefix + seal(60, 1)
	aliceProof := HandOverContext(id, alice)
	tooEarlyOrLate := "offers cannot be handed over now"
	refused := "the privacy rule did not accept the proof"

	// Nothing can be handed over while offers are still being taken, so the
	// owner cannot read one offer and tell a friend what to beat.
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, tooEarlyOrLate, func() { HandOver(cross(cur), id, locked, aliceProof) })
	skip(window)

	as(cur, alice)
	// A locked copy that does not hold what is behind the seal.
	uassert.AbortsWithMessage(t, cur, refused, func() { HandOver(cross(cur), id, lockedPrefix+seal(61, 1), aliceProof) })
	uassert.AbortsWithMessage(t, cur, refused, func() { HandOver(cross(cur), id, locked, "bb") })
	uassert.AbortsWithMessage(t, cur, refused, func() { HandOver(cross(cur), id, locked, "") })
	badLocked := "locked copy must be lowercase hex, at most 256 bytes"
	uassert.AbortsWithMessage(t, cur, badLocked, func() { HandOver(cross(cur), id, "", aliceProof) })
	uassert.AbortsWithMessage(t, cur, badLocked, func() { HandOver(cross(cur), id, "xyz", aliceProof) })
	uassert.AbortsWithMessage(t, cur, badLocked, func() { HandOver(cross(cur), id, strings.Repeat("ab", 257), aliceProof) })
	uassert.AbortsWithMessage(t, cur, "proof must be lowercase hex", func() { HandOver(cross(cur), id, locked, "zz") })
	uassert.AbortsWithMessage(t, cur, "proof must be lowercase hex", func() {
		HandOver(cross(cur), id, locked, strings.Repeat("ab", MaxProof/2+1))
	})
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { HandOver(cross(cur), id, locked, aliceProof) })

	// bob cannot hand over alice's locked copy with alice's proof: the proof
	// is bound to her address.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, refused, func() { HandOver(cross(cur), id, locked, aliceProof) })
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "you have no offer on this request", func() { HandOver(cross(cur), id, locked, aliceProof) })

	handAs(cur, id, alice, 60, 1)
	uassert.Equal(t, 1, mustRequest(id).nHanded)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "offer already handed over", func() { HandOver(cross(cur), id, locked, aliceProof) })

	// A proof made for one request cannot be used on another.
	id2 := post(cur, Paying, 100, "")
	offerAs(cur, id2, alice, 60, 1)
	skip(window)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, refused, func() { HandOver(cross(cur), id2, locked, aliceProof) })
	handAs(cur, id2, alice, 60, 1)

	// The hand-over window of the first request is over by now.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, tooEarlyOrLate, func() { HandOver(cross(cur), id, locked, HandOverContext(id, bob)) })
	booksBalance(t)
}

func TestFundGuards(cur realm, t *testing.T) {
	fresh()
	id := oneOffer(cur, Paying, 100, 60)

	as(cur, owner)
	claimCoins(60)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
	closeAs(cur, id, true, 0, 60)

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
	s := sealedLimit(100)
	k := plainKey

	// try posts with one thing changed from a good request and expects msg.
	type args struct {
		kind, title, details string
		direction            int
		sealed, key, rule    string
		offerRules           string
		window, step         int64
		ownerDep, offerDep   int64
		token                string
		tokenAmount          int64
	}
	good := args{"job", "t", "", Paying, s, k, plainRule, "", window, step, ownerDep, offerDep, "", 0}
	try := func(msg string, change func(a *args)) {
		t.Helper()
		a := good
		change(&a)
		uassert.AbortsWithMessage(t, cur, msg, func() {
			Post(cross(cur), a.kind, a.title, a.details, a.direction, a.sealed, a.key, a.rule, a.offerRules,
				a.window, a.step, a.ownerDep, a.offerDep, a.token, a.tokenAmount)
		})
	}

	try("unknown kind", func(a *args) { a.kind = "house" })
	badTitle := "title must be 1 to 80 bytes of plain text"
	try(badTitle, func(a *args) { a.title = "" })
	try(badTitle, func(a *args) { a.title = strings.Repeat("x", 81) })
	try(badTitle, func(a *args) { a.title = "two\nlines" })
	try(badTitle, func(a *args) { a.title = "bad \xff bytes" })
	badDetails := "details must be at most 500 bytes of plain text"
	try(badDetails, func(a *args) { a.details = strings.Repeat("x", 501) })
	try(badDetails, func(a *args) { a.details = "a\x00b" })
	try("direction must be 0 (paying) or 1 (receiving)", func(a *args) { a.direction = 2 })
	badSealed := "sealed limit must be lowercase hex, at most 64 bytes"
	try(badSealed, func(a *args) { a.sealed = "" })
	try(badSealed, func(a *args) { a.sealed = "xyz" })
	try(badSealed, func(a *args) { a.sealed = strings.Repeat("ab", 65) })
	badKey := "owner key must be lowercase hex, at most 64 bytes"
	try(badKey, func(a *args) { a.key = "" })
	try(badKey, func(a *args) { a.key = "0B0B" })
	try(badKey, func(a *args) { a.key = strings.Repeat("ab", 65) })
	try("unknown privacy rule", func(a *args) { a.rule = "gno.land/r/nobody/rule" })
	// The privacy rule itself is asked, and can refuse.
	refused := "the privacy rule refused this sealed limit or owner key"
	try(refused, func(a *args) { a.key = "ffff" })
	try(refused, func(a *args) { a.sealed = "abcd" })
	try("unknown offer rule: gno.land/r/nobody/rule", func(a *args) { a.offerRules = "gno.land/r/nobody/rule" })
	try("offer rule listed twice", func(a *args) { a.offerRules = aliceOnly + "," + aliceOnly })
	try("empty offer rule", func(a *args) { a.offerRules = aliceOnly + "," })
	try("too many offer rules", func(a *args) { a.offerRules = "a,b,c,d,e" })
	try("offer window out of range", func(a *args) { a.window = MinWindow - 1 })
	try("offer window out of range", func(a *args) { a.window = MaxOfferWindow + 1 })
	try("step window out of range", func(a *args) { a.step = MinWindow - 1 })
	try("step window out of range", func(a *args) { a.step = MaxStepWindow + 1 })
	try("owner deposit out of range", func(a *args) { a.ownerDep = MinOwnerDeposit - 1 })
	try("owner deposit out of range", func(a *args) { a.ownerDep = MaxDeposit + 1 })
	try("offer deposit out of range", func(a *args) { a.offerDep = MinOfferDeposit - 1 })
	try("offer deposit out of range", func(a *args) { a.offerDep = MaxDeposit + 1 })

	// The coins sent must be exactly the deposit named.
	claimCoins(ownerDep - 1)
	try("send exactly 2000000ugnot", func(a *args) {})
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/someone/wrapper"))
	claimCoins(ownerDep)
	try("coins must be sent in a direct call from a user", func(a *args) {})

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
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() { Offer(cross(cur), id, seal(60, 2)) })
	offerAs(cur, id, alice, 60, 1)
	uassert.Equal(t, 1, len(mustRequest(id).offers))

	// With two rules, both must agree.
	id = post(cur, Paying, 100, noBob+","+aliceOnly)
	as(cur, carol)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() { Offer(cross(cur), id, seal(60, 3)) })
	offerAs(cur, id, alice, 60, 1)

	id = post(cur, Paying, 100, noBob)
	as(cur, bob)
	claimCoins(offerDep)
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() { Offer(cross(cur), id, seal(60, 2)) })
	offerAs(cur, id, carol, 60, 3)
	uassert.False(t, busy)
	booksBalance(t)
}

func TestRuleRegistration(cur realm, t *testing.T) {
	fresh()
	setup()
	yes := OfferRule(func(q OfferQuery) bool { return true })
	p := PostCheck(func(q PostQuery) bool { return true })
	h := HandOverCheck(func(q HandOverQuery) bool { return true })
	c := CloseCheck(func(q CloseQuery) bool { return true })

	// A user cannot register a rule; only a realm can.
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only a realm can register a rule", func() { RegisterOfferRule(cross(cur), yes) })
	uassert.AbortsWithMessage(t, cur, "only a realm can register a rule", func() { RegisterPrivacyRule(cross(cur), p, h, c) })

	testing.SetRealm(testing.NewCodeRealm("gno.land/r/rules/one"))
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterOfferRule(cross(cur), nil) })
	// A privacy rule needs all three of its checks.
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterPrivacyRule(cross(cur), nil, h, c) })
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterPrivacyRule(cross(cur), p, nil, c) })
	uassert.AbortsWithMessage(t, cur, "rule is nil", func() { RegisterPrivacyRule(cross(cur), p, h, nil) })

	uassert.False(t, HasOfferRule("gno.land/r/rules/one"))
	RegisterOfferRule(cross(cur), yes)
	uassert.True(t, HasOfferRule("gno.land/r/rules/one"))
	// A rule is registered once and cannot be swapped for another.
	uassert.AbortsWithMessage(t, cur, "this realm already registered an offer rule", func() { RegisterOfferRule(cross(cur), yes) })

	uassert.False(t, HasPrivacyRule("gno.land/r/rules/one"))
	RegisterPrivacyRule(cross(cur), p, h, c)
	uassert.True(t, HasPrivacyRule("gno.land/r/rules/one"))
	uassert.AbortsWithMessage(t, cur, "this realm already registered a privacy rule", func() {
		RegisterPrivacyRule(cross(cur), p, h, c)
	})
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
	uassert.AbortsWithMessage(t, cur, msg, func() { Offer(cross(cur), id, seal(1, 1)) })
	uassert.AbortsWithMessage(t, cur, msg, func() { HandOver(cross(cur), id, "aa", "aa") })
	uassert.AbortsWithMessage(t, cur, msg, func() { Close(cross(cur), id, true, 0, 1, "aa") })
	uassert.AbortsWithMessage(t, cur, msg, func() { Expire(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Cancel(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Fund(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Default(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Release(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Claim(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Refund(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Deliver(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, msg, func() { WithdrawTokens(cross(cur), testtoken.Key()) })
	uassert.AbortsWithMessage(t, cur, msg, func() {
		Post(cross(cur), "job", "t", "", Paying, sealedLimit(1), plainKey, plainRule, "", window, step, ownerDep, offerDep, "", 0)
	})
	uassert.AbortsWithMessage(t, cur, msg, func() {
		RegisterOfferRule(cross(cur), OfferRule(func(q OfferQuery) bool { return true }))
	})
	uassert.AbortsWithMessage(t, cur, msg, func() {
		RegisterPrivacyRule(cross(cur),
			PostCheck(func(q PostQuery) bool { return true }),
			HandOverCheck(func(q HandOverQuery) bool { return true }),
			CloseCheck(func(q CloseQuery) bool { return true }))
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
	Close(cross(cur), id, false, 0, 0, "") // no offers: the deposit is credited back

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
	uassert.AbortsWithMessage(t, cur, "offers are closed", func() { Offer(cross(cur), id, seal(1, 1)) })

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

func TestContexts(t *testing.T) {
	h := handOverContext(3, alice)
	c := closeContext(3)
	for _, v := range []string{h, c} {
		uassert.Equal(t, 64, len(v))
		// The first byte is zero, so the value always fits as a proof input.
		uassert.Equal(t, "00", v[:2])
		uassert.True(t, isHex(v))
	}
	uassert.Equal(t, h, handOverContext(3, alice))
	uassert.NotEqual(t, h, handOverContext(3, bob))
	uassert.NotEqual(t, h, handOverContext(4, alice))
	uassert.Equal(t, c, closeContext(3))
	uassert.NotEqual(t, c, closeContext(4))
	// A hand-over proof can never stand in for a closing proof.
	uassert.NotEqual(t, h, c)

	// The documented text, hashed here the long way.
	want := func(text string) string {
		sum := sha256.Sum256([]byte(text))
		sum[0] = 0
		return hex.EncodeToString(sum[:])
	}
	uassert.Equal(t, want("parley:close:v2:"+runtime.ChainID()+":"+selfPath+":3"), c)
	uassert.Equal(t, want("parley:handover:v1:"+runtime.ChainID()+":"+selfPath+":3:"+alice.String()), h)
}

// A rule is told exactly what is on chain, and nothing it could use to reach
// back into this realm.
func TestRulesAreAskedTheRightQuestions(cur realm, t *testing.T) {
	fresh()
	setup()
	var (
		posted PostQuery
		handed HandOverQuery
		closed CloseQuery
	)
	const spy = "gno.land/r/test/spy"
	if !privacyRules.Has(spy) {
		privacyRules.Set(spy, &privacyRule{
			post:     func(q PostQuery) bool { posted = q; return true },
			handOver: func(q HandOverQuery) bool { handed = q; return true },
			closing:  func(q CloseQuery) bool { closed = q; return true },
		})
	}
	as(cur, owner)
	pay(ownerDep)
	id := Post(cross(cur), "swap", "Spy", "", Receiving, "0badc0de", "c0de", spy, "", window, step, ownerDep, offerDep, "", 0)
	uassert.Equal(t, owner, posted.Owner)
	uassert.Equal(t, Receiving, posted.Direction)
	uassert.Equal(t, "0badc0de", posted.Sealed)
	uassert.Equal(t, "c0de", posted.OwnerKey)

	as(cur, alice)
	pay(offerDep)
	Offer(cross(cur), id, "a11ce0")
	as(cur, bob)
	pay(offerDep)
	Offer(cross(cur), id, "b0b0")
	as(cur, carol)
	pay(offerDep)
	Offer(cross(cur), id, "ca401e")
	skip(window)

	as(cur, carol)
	HandOver(cross(cur), id, "10c4ed", "c0ffee")
	uassert.Equal(t, id, handed.RequestID)
	uassert.Equal(t, carol, handed.Filler)
	uassert.Equal(t, "c0de", handed.OwnerKey)
	uassert.Equal(t, "ca401e", handed.Seal)
	uassert.Equal(t, "10c4ed", handed.Locked)
	uassert.Equal(t, handOverContext(id, carol), handed.Context)
	uassert.Equal(t, "c0ffee", handed.Proof)
	// The locked copy is kept for the owner to read.
	uassert.True(t, strings.Contains(OffersJSON(id), `"handed":true,"locked":"10c4ed"`))

	as(cur, alice)
	HandOver(cross(cur), id, "aa", "")
	skip(step) // bob does not hand over

	as(cur, owner)
	// Even with a rule that says yes to everything, the winner must be an
	// offer that was handed over.
	uassert.AbortsWithMessage(t, cur, "the winner must be an offer that was handed over", func() {
		Close(cross(cur), id, true, 1, 150, "d00d")
	})
	Close(cross(cur), id, true, 2, 150, "d00d")
	uassert.Equal(t, id, closed.RequestID)
	uassert.Equal(t, "0badc0de", closed.Sealed)
	uassert.Equal(t, Receiving, closed.Direction)
	uassert.Equal(t, closeContext(id), closed.Context)
	uassert.True(t, closed.Meets)
	uassert.Equal(t, 2, closed.Winner)
	uassert.Equal(t, int64(150), closed.Amount)
	uassert.Equal(t, "d00d", closed.Proof)
	// One entry per slot. bob's slot is empty because he did not hand over,
	// and so are the 29 slots nobody used.
	uassert.Equal(t, "a11ce0,,ca401e"+strings.Repeat(",", MaxOffers-3), closed.Seals)
	uassert.Equal(t, MaxOffers, len(strings.Split(closed.Seals, ",")))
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
	uassert.True(t, strings.Contains(j, `"offers":1,"handed":0`))
	uassert.True(t, strings.Contains(j, `"ownerKey":"`+plainKey+`"`))
	uassert.True(t, strings.Contains(j, `"privacyRule":"`+plainRule+`"`))
	// The limit itself is nowhere in what the realm shows; only its seal is.
	uassert.True(t, strings.Contains(j, `"sealed":"`+sealedLimit(100)+`"`))

	o := OffersJSON(id)
	uassert.True(t, strings.Contains(o, `"filler":"`+alice.String()+`"`))
	uassert.True(t, strings.Contains(o, `"seal":"`+seal(60, 1)+`","handed":false,"locked":""`))

	uassert.PanicsWithMessage(t, cur, "no offer is handed over", func() { ClosingInputs(id) })
	skip(window)
	handAs(cur, id, alice, 60, 1)
	ci := ClosingInputs(id)
	uassert.True(t, strings.Contains(ci, `{"direction":0,"sealed":"`+sealedLimit(100)+`"`))
	uassert.True(t, strings.Contains(ci, `"context":"`+closeContext(id)+`"`))
	uassert.True(t, strings.Contains(ci, `"seals":["`+seal(60, 1)+`",""`))
	uassert.Equal(t, MaxOffers-1, strings.Count(ci, `""`))
	uassert.True(t, strings.Contains(OffersJSON(id), `"handed":true,"locked":"`+lockedPrefix+seal(60, 1)+`"`))
	uassert.Equal(t, handOverContext(id, alice), HandOverContext(id, alice))

	uassert.PanicsWithMessage(t, cur, "no such request", func() { RequestJSON(424242) })
	uassert.PanicsWithMessage(t, cur, "no such request", func() { StatusOf(0) })
	uassert.PanicsWithMessage(t, cur, "no such request", func() { HandOverContext(424242, alice) })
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
	id := Post(cross(cur), "other", title, details, Paying, sealedLimit(1), plainKey, plainRule, "", window, step, ownerDep, offerDep, "", 0)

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

func TestRenderShowsEachStageOfAnOffer(cur realm, t *testing.T) {
	fresh()
	id := threeOffers(cur, Paying, 2000000, 1500000, 1250000, 1100000)
	row := func(n int) string {
		for _, line := range strings.Split(Render(utoa(id)), "\n") {
			if strings.HasPrefix(line, "| "+itoa(int64(n))+" | ") {
				return line
			}
		}
		return ""
	}
	uassert.True(t, strings.HasSuffix(row(1), "| sealed |"))

	handAs(cur, id, alice, 1500000, 1)
	handAs(cur, id, bob, 1250000, 2)
	uassert.True(t, strings.HasSuffix(row(1), "| sealed, handed to the owner |"))
	uassert.True(t, strings.HasSuffix(row(3), "| sealed |"))

	// carol, with the lowest offer, never hands hers over.
	skip(step)
	uassert.True(t, strings.HasSuffix(row(3), "| sealed, not handed over |"))

	closeAs(cur, id, true, 1, 1250000)
	uassert.True(t, strings.HasSuffix(row(1), "| sealed, handed to the owner |"))
	uassert.True(t, strings.HasSuffix(row(2), "| 1.25 GNOT (won) |"))
	uassert.True(t, strings.HasSuffix(row(3), "| sealed, not handed over |"))
	page := Render(utoa(id))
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
	handAs(cur, id, alice, 80, 1)
	handAs(cur, id, bob, 60, 2)
	handAs(cur, id, carol, 120, 3)
	closeAs(cur, id, true, 1, 60)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	as(cur, owner)
	Release(cross(cur), id)

	// 2. No deal.
	id = oneOffer(cur, Paying, 10, 60)
	closeAs(cur, id, false, 0, 0)

	// 3. Expired, with one offer never handed over.
	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, alice, 150, 1)
	offerAs(cur, id, bob, 160, 2)
	skip(window)
	handAs(cur, id, alice, 150, 1)
	skip(2 * step)
	as(cur, dave)
	Expire(cross(cur), id)

	// 4. Defaulted.
	id = post(cur, Receiving, 100, "")
	offerAs(cur, id, carol, 150, 3)
	skip(window)
	handAs(cur, id, carol, 150, 3)
	closeAs(cur, id, true, 0, 150)
	skip(step)
	as(cur, dave)
	Default(cross(cur), id)

	// 5. Refunded.
	id = post(cur, Paying, 100, "")
	offerAs(cur, id, bob, 70, 2)
	skip(window)
	handAs(cur, id, bob, 70, 2)
	closeAs(cur, id, true, 0, 70)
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
	Close(cross(cur), id, false, 0, 0, "")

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

// ---- swaps that move a token ----
//
// These use the real test token realm. Its balances carry over from one
// test to the next, so each test checks changes, not totals, and ends with
// every token withdrawn from Parley.

const swapAmount int64 = 250000000 // 250 PTT

// tokenBooksBalance checks the token's version of the money rule: what the
// realm holds equals what is locked in requests plus what it owes.
func tokenBooksBalance(t *testing.T) {
	t.Helper()
	h, o, b := TokenBooks(testtoken.Key())
	if h+o != b || h < 0 || o < 0 {
		t.Fatalf("token books do not balance: held %d + owed %d != balance %d", h, o, b)
	}
}

// tokenBooksEmpty checks that Parley is holding no tokens at all.
func tokenBooksEmpty(t *testing.T) {
	t.Helper()
	h, o, b := TokenBooks(testtoken.Key())
	if h != 0 || o != 0 || b != 0 {
		t.Fatalf("Parley still has tokens: held %d, owed %d, balance %d", h, o, b)
	}
}

// getTokens gives who enough test tokens for one swap and approves Parley to
// take approve of them.
func getTokens(cur realm, who address, approve int64) {
	as(cur, who)
	if testtoken.BalanceOf(who) < swapAmount {
		testtoken.Faucet(cross(cur))
	}
	testtoken.Approve(cross(cur), selfAddr, approve)
}

func withdrawTokens(cur realm, who address) int64 {
	as(cur, who)
	return WithdrawTokens(cross(cur), testtoken.Key())
}

func postSwap(cur realm, direction int, limit int64) uint64 {
	setup()
	if direction == Receiving {
		getTokens(cur, owner, swapAmount)
	}
	as(cur, owner)
	pay(ownerDep)
	id := Post(cross(cur), "swap", "250 PTT", "", direction, sealedLimit(limit), plainKey, plainRule, "",
		window, step, ownerDep, offerDep, testtoken.Key(), swapAmount)
	as(cur, owner)
	return id
}

// matchedSwap posts a swap, takes offers from alice and bob, and closes it
// with bob as the winner at price.
func matchedSwap(cur realm, direction int, limit, aliceOffer, price int64) uint64 {
	id := postSwap(cur, direction, limit)
	offerAs(cur, id, alice, aliceOffer, 1)
	offerAs(cur, id, bob, price, 2)
	skip(window)
	handAs(cur, id, alice, aliceOffer, 1)
	handAs(cur, id, bob, price, 2)
	closeAs(cur, id, true, 1, price)
	return id
}

func TestSwapWhereTheWinnerDeliversTheToken(cur realm, t *testing.T) {
	fresh()
	// The owner pays GNOT for 250 PTT. The lowest price wins.
	id := matchedSwap(cur, Paying, 100, 80, 60)
	uassert.True(t, strings.Contains(RequestJSON(id), `"token":"`+testtoken.Key()+`","tokenAmount":250000000,"tokensHeld":0`))
	// Nothing was taken from the owner at posting: the owner brings GNOT.
	tokenBooksEmpty(t)

	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	uassert.Equal(t, "funded", StatusOf(id))
	uassert.Equal(t, "waiting for the winner to deliver", Phase(id))

	// The winner's one transaction: get the tokens, approve, deliver.
	getTokens(cur, bob, swapAmount)
	bobTokens, ownerTokens := testtoken.BalanceOf(bob), testtoken.BalanceOf(owner)
	bobCredit, ownerCredit := CreditOf(bob), CreditOf(owner)
	doneBob, doneOwner := Completed(bob), Completed(owner)
	as(cur, bob)
	Deliver(cross(cur), id)

	uassert.Equal(t, "settled", StatusOf(id))
	// In that one step: the tokens left the winner, are owed to the owner,
	// and the payment and both deposits are credited.
	uassert.Equal(t, bobTokens-swapAmount, testtoken.BalanceOf(bob))
	uassert.Equal(t, swapAmount, TokenCreditOf(owner, testtoken.Key()))
	uassert.Equal(t, bobCredit+60+offerDep, CreditOf(bob))
	uassert.Equal(t, ownerCredit+ownerDep, CreditOf(owner))
	uassert.Equal(t, doneBob+1, Completed(bob))
	uassert.Equal(t, doneOwner+1, Completed(owner))
	uassert.Equal(t, int64(0), testtoken.Allowance(bob, selfAddr))
	booksBalance(t)
	tokenBooksBalance(t)

	uassert.Equal(t, swapAmount, withdrawTokens(cur, owner))
	uassert.Equal(t, ownerTokens+swapAmount, testtoken.BalanceOf(owner))
	uassert.Equal(t, int64(0), TokenCreditOf(owner, testtoken.Key()))
	tokenBooksEmpty(t)

	// It cannot be delivered twice.
	getTokens(cur, bob, swapAmount)
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Deliver(cross(cur), id) })
}

func TestDeliverGuards(cur realm, t *testing.T) {
	fresh()
	id := matchedSwap(cur, Paying, 100, 80, 60)
	getTokens(cur, bob, swapAmount)

	// Not before the owner has locked the payment.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Deliver(cross(cur), id) })
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)

	// Only the winner, even if someone else has the tokens ready.
	getTokens(cur, alice, swapAmount)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "only the winner can deliver", func() { Deliver(cross(cur), id) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "only the winner can deliver", func() { Deliver(cross(cur), id) })

	as(cur, bob)
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Deliver(cross(cur), id) })

	// Without enough approved, nothing moves and nothing changes.
	bobTokens, bobCredit := testtoken.BalanceOf(bob), CreditOf(bob)
	as(cur, bob)
	testtoken.Approve(cross(cur), selfAddr, swapAmount-1)
	uassert.AbortsWithMessage(t, cur, "insufficient allowance", func() { Deliver(cross(cur), id) })
	testtoken.Approve(cross(cur), selfAddr, 0)
	uassert.AbortsWithMessage(t, cur, "insufficient allowance", func() { Deliver(cross(cur), id) })
	uassert.Equal(t, "funded", StatusOf(id))
	uassert.Equal(t, bobTokens, testtoken.BalanceOf(bob))
	uassert.Equal(t, bobCredit, CreditOf(bob))
	uassert.Equal(t, int64(0), TokenCreditOf(owner, testtoken.Key()))
	tokenBooksEmpty(t)

	// Approved, but the winner does not hold enough.
	carol2 := testutils.TestAddress("holds nothing")
	as(cur, bob)
	testtoken.Transfer(cross(cur), carol2, testtoken.BalanceOf(bob)-1)
	testtoken.Approve(cross(cur), selfAddr, swapAmount)
	uassert.AbortsWithMessage(t, cur, "insufficient balance", func() { Deliver(cross(cur), id) })
	uassert.Equal(t, "funded", StatusOf(id))
	tokenBooksEmpty(t)

	// The payment moves only when the token does: no release, no claim.
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "this request settles by delivery", func() { Release(cross(cur), id) })
	skip(step)
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "this request settles by delivery", func() { Claim(cross(cur), id) })

	// A request with no token, and a swap where the owner holds the token,
	// do not settle by delivery.
	plain := oneOffer(cur, Paying, 100, 60)
	closeAs(cur, plain, true, 0, 60)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), plain)
	as(cur, alice)
	uassert.AbortsWithMessage(t, cur, "this request does not settle by delivery", func() { Deliver(cross(cur), plain) })
	sale := matchedSwap(cur, Receiving, 100, 120, 150)
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "this request does not settle by delivery", func() { Deliver(cross(cur), sale) })
	uassert.AbortsWithMessage(t, cur, "no such request", func() { Deliver(cross(cur), 999999) })

	// Clean up: the sale is paid, and everyone takes their tokens out.
	as(cur, bob)
	pay(150)
	Fund(cross(cur), sale)
	withdrawTokens(cur, bob)
	as(cur, dave)
	Default(cross(cur), id)
	tokenBooksEmpty(t)
	booksBalance(t)
}

func TestWinnerWhoDoesNotDeliverLosesTheDeposit(cur realm, t *testing.T) {
	fresh()
	id := matchedSwap(cur, Paying, 100, 80, 60)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)

	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "the winner still has time to deliver", func() { Default(cross(cur), id) })
	skip(step)
	uassert.Equal(t, "winner is late; anyone can default it", Phase(id))

	bobCredit, ownerCredit := CreditOf(bob), CreditOf(owner)
	as(cur, dave) // anyone can do this
	Default(cross(cur), id)
	uassert.Equal(t, "defaulted", StatusOf(id))
	// The owner has the payment back, with both deposits.
	uassert.Equal(t, ownerCredit+60+ownerDep+offerDep, CreditOf(owner))
	uassert.Equal(t, bobCredit, CreditOf(bob))
	uassert.Equal(t, int64(0), mustRequest(id).payment)
	booksBalance(t)

	getTokens(cur, bob, swapAmount)
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Deliver(cross(cur), id) })
	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Default(cross(cur), id) })
	tokenBooksEmpty(t)
}

func TestLateDeliveryStillSettlesIfNobodyDefaultedIt(cur realm, t *testing.T) {
	fresh()
	id := matchedSwap(cur, Paying, 100, 80, 60)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)
	skip(step)

	getTokens(cur, bob, swapAmount)
	as(cur, bob)
	Deliver(cross(cur), id)
	uassert.Equal(t, "settled", StatusOf(id))
	as(cur, dave)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Default(cross(cur), id) })
	withdrawTokens(cur, owner)
	tokenBooksEmpty(t)
	booksBalance(t)
}

func TestWinnerCanGiveADeliverySwapBack(cur realm, t *testing.T) {
	fresh()
	id := matchedSwap(cur, Paying, 100, 80, 60)
	as(cur, owner)
	pay(60)
	Fund(cross(cur), id)

	bobCredit, ownerCredit := CreditOf(bob), CreditOf(owner)
	as(cur, bob)
	Refund(cross(cur), id)
	uassert.Equal(t, "refunded", StatusOf(id))
	uassert.Equal(t, ownerCredit+60+ownerDep, CreditOf(owner))
	uassert.Equal(t, bobCredit+offerDep, CreditOf(bob))
	tokenBooksEmpty(t)
	booksBalance(t)
}

func TestSwapWhereTheOwnerLocksTheToken(cur realm, t *testing.T) {
	fresh()
	getTokens(cur, owner, swapAmount)
	ownerTokens := testtoken.BalanceOf(owner)

	// The owner sells 250 PTT for GNOT. The highest price wins.
	id := postSwap(cur, Receiving, 100)
	// The tokens were locked in the posting call.
	uassert.Equal(t, ownerTokens-swapAmount, testtoken.BalanceOf(owner))
	uassert.Equal(t, swapAmount, mustRequest(id).tokensHeld)
	h, o, b := TokenBooks(testtoken.Key())
	uassert.Equal(t, swapAmount, h)
	uassert.Equal(t, int64(0), o)
	uassert.Equal(t, swapAmount, b)

	offerAs(cur, id, alice, 120, 1)
	offerAs(cur, id, bob, 150, 2)
	skip(window)
	handAs(cur, id, alice, 120, 1)
	handAs(cur, id, bob, 150, 2)
	closeAs(cur, id, true, 1, 150)
	uassert.Equal(t, "matched", StatusOf(id))
	uassert.Equal(t, bob, mustRequest(id).payer())

	// The winner's payment is the whole settlement.
	bobTokens := testtoken.BalanceOf(bob)
	bobCredit, ownerCredit := CreditOf(bob), CreditOf(owner)
	doneBob, doneOwner := Completed(bob), Completed(owner)
	as(cur, bob)
	pay(150)
	Fund(cross(cur), id)

	uassert.Equal(t, "settled", StatusOf(id))
	uassert.Equal(t, ownerCredit+150+ownerDep, CreditOf(owner))
	uassert.Equal(t, bobCredit+offerDep, CreditOf(bob))
	uassert.Equal(t, swapAmount, TokenCreditOf(bob, testtoken.Key()))
	uassert.Equal(t, int64(0), mustRequest(id).tokensHeld)
	uassert.Equal(t, int64(0), mustRequest(id).payment)
	uassert.Equal(t, doneBob+1, Completed(bob))
	uassert.Equal(t, doneOwner+1, Completed(owner))
	booksBalance(t)
	tokenBooksBalance(t)

	uassert.Equal(t, swapAmount, withdrawTokens(cur, bob))
	uassert.Equal(t, bobTokens+swapAmount, testtoken.BalanceOf(bob))
	tokenBooksEmpty(t)

	// Nothing is left to release, claim, refund or default.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Release(cross(cur), id) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "no payment is locked", func() { Refund(cross(cur), id) })
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Default(cross(cur), id) })
	as(cur, bob)
	claimCoins(150)
	uassert.AbortsWithMessage(t, cur, "request is not waiting for payment", func() { Fund(cross(cur), id) })
}

func TestSellingATokenNeedsItApprovedAndHeld(cur realm, t *testing.T) {
	fresh()
	setup()
	seller := testutils.TestAddress("seller")
	post := func() {
		Post(cross(cur), "swap", "250 PTT", "", Receiving, sealedLimit(100), plainKey, plainRule, "",
			window, step, ownerDep, offerDep, testtoken.Key(), swapAmount)
	}
	before := Count()

	// No approval.
	as(cur, seller)
	testtoken.Faucet(cross(cur))
	claimCoins(ownerDep)
	uassert.AbortsWithMessage(t, cur, "insufficient allowance", post)
	// Approved for less than the amount.
	as(cur, seller)
	testtoken.Approve(cross(cur), selfAddr, swapAmount-1)
	claimCoins(ownerDep)
	uassert.AbortsWithMessage(t, cur, "insufficient allowance", post)
	// Approved, but not holding enough.
	as(cur, seller)
	testtoken.Transfer(cross(cur), dave, testtoken.BalanceOf(seller)-1)
	testtoken.Approve(cross(cur), selfAddr, swapAmount)
	claimCoins(ownerDep)
	uassert.AbortsWithMessage(t, cur, "insufficient balance", post)

	uassert.Equal(t, before, Count())
	uassert.Equal(t, int64(1), testtoken.BalanceOf(seller))
	tokenBooksEmpty(t)
	booksBalance(t)
}

// However a sale ends without a deal, the owner's tokens come back.
func TestLockedTokensGoBackOnEveryEnding(cur realm, t *testing.T) {
	fresh()
	key := testtoken.Key()
	returned := func(name string, id uint64) {
		t.Helper()
		uassert.Equal(t, int64(0), mustRequest(id).tokensHeld, name)
		uassert.Equal(t, swapAmount, TokenCreditOf(owner, key), name)
		tokenBooksBalance(t)
		uassert.Equal(t, swapAmount, withdrawTokens(cur, owner), name)
		tokenBooksEmpty(t)
		booksBalance(t)
	}

	// Cancelled.
	id := postSwap(cur, Receiving, 100)
	as(cur, owner)
	Cancel(cross(cur), id)
	returned("cancelled", id)

	// Nobody offered.
	id = postSwap(cur, Receiving, 100)
	skip(window)
	as(cur, owner)
	Close(cross(cur), id, false, 0, 0, "")
	returned("no offers", id)

	// An offer came, and was never handed over.
	id = postSwap(cur, Receiving, 100)
	offerAs(cur, id, alice, 150, 1)
	skip(window + step)
	as(cur, owner)
	Close(cross(cur), id, false, 0, 0, "")
	returned("offer not handed over", id)

	// The best offer did not meet the limit.
	id = postSwap(cur, Receiving, 100)
	offerAs(cur, id, alice, 90, 1)
	skip(window)
	handAs(cur, id, alice, 90, 1)
	closeAs(cur, id, false, 0, 0)
	returned("no deal", id)

	// The owner never closed. The deposit is lost; the tokens are not.
	id = postSwap(cur, Receiving, 100)
	offerAs(cur, id, alice, 150, 1)
	skip(window)
	handAs(cur, id, alice, 150, 1)
	skip(2 * step)
	as(cur, dave)
	Expire(cross(cur), id)
	uassert.Equal(t, "expired", StatusOf(id))
	returned("expired", id)

	// Expired with nothing handed over.
	id = postSwap(cur, Receiving, 100)
	skip(window + 2*step)
	as(cur, dave)
	Expire(cross(cur), id)
	uassert.Equal(t, "no offers", StatusOf(id))
	returned("expired with no offers", id)

	// The winner never paid.
	id = matchedSwap(cur, Receiving, 100, 120, 150)
	skip(step)
	ownerCredit, bobCredit := CreditOf(owner), CreditOf(bob)
	as(cur, dave)
	Default(cross(cur), id)
	uassert.Equal(t, "defaulted", StatusOf(id))
	uassert.Equal(t, ownerCredit+ownerDep+offerDep, CreditOf(owner))
	uassert.Equal(t, bobCredit, CreditOf(bob))
	returned("winner did not pay", id)
}

func TestPostTokenGuards(cur realm, t *testing.T) {
	fresh()
	setup()
	as(cur, owner)
	claimCoins(ownerDep)
	key := testtoken.Key()
	try := func(msg, kind, token string, amount int64) {
		t.Helper()
		uassert.AbortsWithMessage(t, cur, msg, func() {
			Post(cross(cur), kind, "t", "", Paying, sealedLimit(100), plainKey, plainRule, "",
				window, step, ownerDep, offerDep, token, amount)
		})
	}
	try("a token amount needs a token", "swap", "", 5)
	try("a token amount needs a token", "job", "", 5)
	try("only a swap can name a token", "job", key, swapAmount)
	try("only a swap can name a token", "other", key, swapAmount)
	try("unknown token", "swap", "gno.land/r/nobody/token.NOPE", swapAmount)
	try("unknown token", "swap", "PTT", swapAmount)
	try("unknown token", "swap", key+strings.Repeat("x", MaxToken), swapAmount)
	try("token amount out of range", "swap", key, 0)
	try("token amount out of range", "swap", key, -1)
	try("token amount out of range", "swap", key, MaxAmount+1)

	// A swap with no token is still fine: it settles like a job.
	as(cur, owner)
	pay(ownerDep)
	id := Post(cross(cur), "swap", "Naira for GNOT", "", Paying, sealedLimit(100), plainKey, plainRule, "",
		window, step, ownerDep, offerDep, "", 0)
	uassert.True(t, strings.Contains(RequestJSON(id), `"token":"","tokenAmount":0,"tokensHeld":0`))
	booksBalance(t)
}

func TestWithdrawTokensGuards(cur realm, t *testing.T) {
	fresh()
	key := testtoken.Key()
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { WithdrawTokens(cross(cur), key) })
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { WithdrawTokens(cross(cur), "no.such.TOKEN") })

	id := postSwap(cur, Receiving, 100)
	as(cur, owner)
	Cancel(cross(cur), id)
	// Only the person owed can take them, and only for the right token.
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { WithdrawTokens(cross(cur), key) })
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { WithdrawTokens(cross(cur), "no.such.TOKEN") })
	claimCoins(1)
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { WithdrawTokens(cross(cur), key) })

	before := testtoken.BalanceOf(owner)
	uassert.Equal(t, swapAmount, withdrawTokens(cur, owner))
	uassert.Equal(t, before+swapAmount, testtoken.BalanceOf(owner))
	as(cur, owner)
	uassert.AbortsWithMessage(t, cur, "nothing to withdraw", func() { WithdrawTokens(cross(cur), key) })
	tokenBooksEmpty(t)

	uassert.Equal(t, selfAddr, Address())
	h, o, b := TokenBooks("no.such.TOKEN")
	uassert.Equal(t, int64(0), h+o+b)
}

func TestRenderShowsTheSwap(cur realm, t *testing.T) {
	fresh()
	id := postSwap(cur, Paying, 100)
	page := Render(utoa(id))
	uassert.True(t, strings.Contains(page, "| Swap | The owner pays GNOT for 250 PTT. The winner delivers it. |"))
	// The token's name is written with its dots escaped, so it stays plain text.
	uassert.True(t, strings.Contains(page, `/parley/testtoken\.PTT |`))

	sale := postSwap(cur, Receiving, 100)
	page = Render(utoa(sale))
	uassert.True(t, strings.Contains(page, "| Swap | The owner sells 250 PTT for GNOT. The tokens are locked here. |"))
	as(cur, owner)
	Cancel(cross(cur), sale)
	withdrawTokens(cur, owner)

	// A request with no token says nothing about a swap.
	uassert.False(t, strings.Contains(Render(utoa(post(cur, Paying, 100, ""))), "| Swap |"))

	uassert.Equal(t, "250 PTT", tokenUnits(testtoken.Key(), 250000000))
	uassert.Equal(t, "0.5 PTT", tokenUnits(testtoken.Key(), 500000))
	uassert.Equal(t, "0.000001 PTT", tokenUnits(testtoken.Key(), 1))
	uassert.Equal(t, "1.25 PTT", tokenUnits(testtoken.Key(), 1250000))
	uassert.Equal(t, "7", tokenUnits("no.such.TOKEN", 7))
	tokenBooksEmpty(t)
}
