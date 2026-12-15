package parley

// Randomised tests. Each one runs many made-up requests through the realm
// and checks rules that must hold for all of them, not for one hand-picked
// case:
//
//   - after every call, what the realm holds equals what is locked in
//     requests plus what it owes;
//   - the winner the realm records is the best offer among those handed
//     over, and the earlier one on a tie;
//   - every coin that went in comes out again through Withdraw, and nothing
//     is left behind.
//
// The numbers come from a small generator with a fixed seed, so a failure
// can be run again and gives the same request.

import (
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
)

type dice struct{ s uint64 }

func (d *dice) next() uint64 {
	// A 64-bit linear congruential generator (Knuth's constants).
	d.s = d.s*6364136223846793005 + 1442695040888963407
	return d.s >> 33
}

// upTo returns a number from 0 to n-1.
func (d *dice) upTo(n int) int { return int(d.next() % uint64(n)) }

type madeUp struct {
	direction int
	limit     int64
	amounts   []int64
	handed    []bool
}

func fillerNo(i int) address { return testutils.TestAddress("rnd" + itoa(int64(i))) }

// makeUp builds one request: a direction, a limit, 1 to most offers, and
// which of them get handed over. At least one always is.
func makeUp(d *dice, most int, allHanded bool) madeUp {
	m := madeUp{direction: Paying, limit: int64(40 + d.upTo(120))}
	if d.upTo(2) == 1 {
		m.direction = Receiving
	}
	n := 1 + d.upTo(most)
	for i := 0; i < n; i++ {
		m.amounts = append(m.amounts, int64(1+d.upTo(200)))
		m.handed = append(m.handed, allHanded || d.upTo(4) != 0)
	}
	m.handed[d.upTo(n)] = true
	return m
}

// best works out, the slow and obvious way, which handed-over offer should
// win and whether it meets the limit.
func (m madeUp) best() (winner int, amount int64, meets bool) {
	winner = -1
	for i, a := range m.amounts {
		if !m.handed[i] {
			continue
		}
		if winner == -1 || (m.direction == Paying && a < amount) || (m.direction == Receiving && a > amount) {
			winner, amount = i, a
		}
	}
	meets = amount <= m.limit
	if m.direction == Receiving {
		meets = amount >= m.limit
	}
	return
}

// ledger counts the coins that go in and come out during one test.
type ledger struct{ in, out int64 }

// run takes one made-up request up to its closing and checks the result.
// It returns the request and what the right answer was.
func run(cur realm, t *testing.T, m madeUp, l *ledger) (id uint64, winner int, amount int64, meets bool) {
	t.Helper()
	id = post(cur, m.direction, m.limit, "")
	l.in += ownerDep
	booksBalance(t)
	for i, a := range m.amounts {
		offerAs(cur, id, fillerNo(i), a, i)
		l.in += offerDep
		booksBalance(t)
	}
	skip(window)
	all := true
	for i, a := range m.amounts {
		if !m.handed[i] {
			all = false
			continue
		}
		handAs(cur, id, fillerNo(i), a, i)
		booksBalance(t)
	}
	if !all {
		skip(step) // the hand-over window has to end before the owner may close without them
	}
	winner, amount, meets = m.best()
	if meets {
		closeAs(cur, id, true, winner, amount)
	} else {
		closeAs(cur, id, false, 0, 0)
	}
	booksBalance(t)
	return
}

// everyoneWithdraws has the owner and every filler take what they are owed,
// then checks that the realm is left with nothing.
func everyoneWithdraws(cur realm, t *testing.T, most int, l *ledger) {
	t.Helper()
	people := []address{owner, dave}
	for i := 0; i < most; i++ {
		people = append(people, fillerNo(i))
	}
	for _, who := range people {
		if CreditOf(who) == 0 {
			continue
		}
		as(cur, who)
		l.out += Withdraw(cross(cur))
		booksBalance(t)
	}
	h, o, b := Books()
	if h != 0 || o != 0 || b != 0 {
		t.Fatalf("something was left behind: held %d, owed %d, balance %d", h, o, b)
	}
	if l.in != l.out {
		t.Fatalf("coins in %d, coins out %d", l.in, l.out)
	}
}

// 150 made-up requests, every offer handed over, each paid and released.
func TestRandomRequestsSettleAndEveryCoinComesBack(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121501}
	l := &ledger{}
	deals, noDeals := 0, 0
	for k := 0; k < 150; k++ {
		m := makeUp(d, 8, true)
		id, winner, amount, meets := run(cur, t, m, l)
		if !meets {
			noDeals++
			uassert.Equal(t, "no deal", StatusOf(id))
			continue
		}
		deals++
		r := mustRequest(id)
		uassert.Equal(t, winner, r.winner)
		uassert.Equal(t, amount, r.amount)
		uassert.Equal(t, fillerNo(winner), r.offers[r.winner].filler)
		payer := r.payer()
		as(cur, payer)
		pay(amount)
		l.in += amount
		Fund(cross(cur), id)
		booksBalance(t)
		as(cur, payer)
		Release(cross(cur), id)
		booksBalance(t)
		uassert.Equal(t, "settled", StatusOf(id))
	}
	if deals < 20 || noDeals < 20 {
		t.Fatalf("the made-up requests were lopsided: %d deals, %d without", deals, noDeals)
	}
	everyoneWithdraws(cur, t, 8, l)
}

// 150 made-up requests where about a quarter of the offers are never handed
// over. Only handed-over offers may win, and the rest lose their deposits.
func TestRandomRequestsWithOffersThatAreNeverHandedOver(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121502}
	l := &ledger{}
	skipped := 0
	for k := 0; k < 150; k++ {
		m := makeUp(d, 8, false)
		for _, h := range m.handed {
			if !h {
				skipped++
			}
		}
		id, winner, amount, meets := run(cur, t, m, l)
		r := mustRequest(id)
		for i := range m.amounts {
			uassert.Equal(t, m.handed[i], r.offers[i].handed)
		}
		if !meets {
			continue
		}
		uassert.Equal(t, winner, r.winner)
		uassert.Equal(t, amount, r.amount)
		if !m.handed[r.winner] {
			t.Fatalf("request %d was won by an offer that was never handed over", id)
		}
		payer := r.payer()
		as(cur, payer)
		pay(amount)
		l.in += amount
		Fund(cross(cur), id)
		as(cur, payer)
		Release(cross(cur), id)
		booksBalance(t)
	}
	if skipped < 50 {
		t.Fatalf("too few offers were left unhanded to test anything: %d", skipped)
	}
	everyoneWithdraws(cur, t, 8, l)
}

// 100 made-up requests that reach a deal and are then abandoned by the
// payer. The payer's deposit goes to the other side, and the books still
// balance and empty out.
func TestRandomRequestsWhereThePayerNeverFunds(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121503}
	l := &ledger{}
	defaulted := 0
	for k := 0; k < 100; k++ {
		m := makeUp(d, 6, true)
		id, _, _, meets := run(cur, t, m, l)
		if !meets {
			continue
		}
		r := mustRequest(id)
		payer, payee := r.payer(), r.payee()
		before := CreditOf(payee)
		skip(step)
		as(cur, dave)
		Default(cross(cur), id)
		booksBalance(t)
		uassert.Equal(t, "defaulted", StatusOf(id))
		// The payee gets their own deposit back and the payer's on top.
		uassert.Equal(t, before+ownerDep+offerDep, CreditOf(payee))
		if payer == payee {
			t.Fatalf("request %d has the same payer and payee", id)
		}
		defaulted++
	}
	if defaulted < 20 {
		t.Fatalf("too few requests reached a deal: %d", defaulted)
	}
	everyoneWithdraws(cur, t, 6, l)
}

// 40 made-up requests at or near the most offers a request can take.
func TestRandomRequestsNearTheMostOffers(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121504}
	l := &ledger{}
	full := 0
	for k := 0; k < 40; k++ {
		m := makeUp(d, 3, true)
		// Stretch it to between 30 and 32 offers.
		for len(m.amounts) < MaxOffers-d.upTo(3) {
			m.amounts = append(m.amounts, int64(1+d.upTo(200)))
			m.handed = append(m.handed, true)
		}
		if len(m.amounts) == MaxOffers {
			full++
		}
		id, winner, amount, meets := run(cur, t, m, l)
		if !meets {
			continue
		}
		r := mustRequest(id)
		uassert.Equal(t, winner, r.winner)
		uassert.Equal(t, amount, r.amount)
		payer := r.payer()
		as(cur, payer)
		pay(amount)
		l.in += amount
		Fund(cross(cur), id)
		as(cur, payer)
		Release(cross(cur), id)
		booksBalance(t)
	}
	if full < 5 {
		t.Fatalf("too few full requests: %d", full)
	}
	everyoneWithdraws(cur, t, MaxOffers, l)
}

// For 300 made-up requests, the owner tries every wrong closing claim there
// is: each other offer as the winner, the right winner with a wrong amount,
// "no deal" when there is one, and a deal when there is none. All refused.
func TestRandomWrongClosingClaimsAreAllRefused(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121505}
	tried := 0
	for k := 0; k < 300; k++ {
		m := makeUp(d, 5, true)
		id := post(cur, m.direction, m.limit, "")
		for i, a := range m.amounts {
			offerAs(cur, id, fillerNo(i), a, i)
		}
		skip(window)
		for i, a := range m.amounts {
			handAs(cur, id, fillerNo(i), a, i)
		}
		winner, amount, meets := m.best()
		refused := func(meetsClaim bool, w int, a int64) {
			tried++
			// A claimed amount of zero is turned away before the rule is even asked.
			why := "the privacy rule did not accept the proof"
			if meetsClaim && a <= 0 {
				why = "amount out of range"
			}
			as(cur, owner)
			uassert.AbortsWithMessage(t, cur, why, func() {
				Close(cross(cur), id, meetsClaim, w, a, closeContext(id))
			})
		}
		if meets {
			for i := range m.amounts {
				if i != winner {
					refused(true, i, m.amounts[i])
					refused(true, i, amount)
				}
			}
			refused(true, winner, amount+1)
			refused(true, winner, amount-1)
			refused(false, 0, 0)
		} else {
			for i := range m.amounts {
				refused(true, i, m.amounts[i])
			}
		}
		// The true claim still goes through afterwards.
		if meets {
			closeAs(cur, id, true, winner, amount)
		} else {
			closeAs(cur, id, false, 0, 0)
		}
		booksBalance(t)
	}
	if tried < 1000 {
		t.Fatalf("too few wrong claims were tried: %d", tried)
	}
}

// With equal best amounts, the earlier offer wins, whatever the direction
// and wherever the equal offers sit.
func TestRandomTiesGoToTheEarlierOffer(cur realm, t *testing.T) {
	fresh()
	d := &dice{s: 2026121506}
	l := &ledger{}
	for k := 0; k < 120; k++ {
		m := makeUp(d, 8, true)
		if len(m.amounts) < 2 {
			m.amounts = append(m.amounts, 1)
			m.handed = append(m.handed, true)
		}
		// Copy the best amount into one more slot, so there is always a tie for first place.
		first, amount, _ := m.best()
		other := d.upTo(len(m.amounts))
		if other == first {
			other = (other + 1) % len(m.amounts)
		}
		m.amounts[other] = amount
		want := first
		if other < first {
			want = other
		}
		id, winner, _, meets := run(cur, t, m, l)
		uassert.Equal(t, want, winner)
		if meets {
			uassert.Equal(t, want, mustRequest(id).winner)
		}
	}
}
