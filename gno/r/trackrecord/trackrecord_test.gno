package trackrecord

import (
	"chain"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
)

const (
	self       = "gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/trackrecord"
	parleyPath = "gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
	// yesRule is a privacy rule that accepts everything. It lets these
	// tests run real deals through Parley without proofs; what is tested
	// here is who may offer, not what an offer says.
	yesRule = "gno.land/r/test/yes"

	ownerDep int64 = 2000000
	offerDep int64 = 500000
	window   int64 = 600
	step     int64 = 300
)

var (
	owner = testutils.TestAddress("owner")
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")

	parleyAddr = chain.PackageAddress(parleyPath)
)

func as(cur realm, who address) {
	testing.SetRealm(testing.NewUserRealm(who))
	testing.SetOriginSend(chain.Coins{})
}

// pay attaches coins to the next call and puts them in Parley's account,
// which is what a real transaction does.
func pay(amount int64) {
	coins := chain.Coins{{Denom: "ugnot", Amount: amount}}
	testing.SetOriginSend(coins)
	testing.IssueCoins(parleyAddr, coins)
}

func skip(seconds int64) { testing.SkipHeights(seconds / 5) }

func registerYesRule(cur realm) {
	if parley.HasPrivacyRule(yesRule) {
		return
	}
	testing.SetRealm(testing.NewCodeRealm(yesRule))
	testing.SetOriginSend(chain.Coins{})
	parley.RegisterPrivacyRule(cross(cur),
		func(q parley.PostQuery) bool { return true },
		func(q parley.HandOverQuery) bool { return true },
		func(q parley.CloseQuery) bool { return true })
}

func post(cur realm, who address, offerRules string) uint64 {
	registerYesRule(cur)
	as(cur, who)
	pay(ownerDep)
	return parley.Post(cross(cur), "job", "A job", "", parley.Paying, "aa", "bb", yesRule, offerRules,
		window, step, ownerDep, offerDep, "", 0)
}

// finishDeal runs one whole paid deal on Parley between payer and filler.
func finishDeal(cur realm, payer, filler address) {
	id := post(cur, payer, "")
	as(cur, filler)
	pay(offerDep)
	parley.Offer(cross(cur), id, "cc")
	skip(window)
	as(cur, filler)
	parley.HandOver(cross(cur), id, "dd", "")
	as(cur, payer)
	parley.Close(cross(cur), id, true, 0, 60, "")
	as(cur, payer)
	pay(60)
	parley.Fund(cross(cur), id)
	as(cur, payer)
	parley.Release(cross(cur), id)
}

func asked(owner, filler address) bool {
	return Check(parley.NewOfferQuery(1, owner, filler))
}

func TestRuleIsRegisteredWithParley(t *testing.T) {
	uassert.True(t, parley.HasOfferRule(self))
}

func TestOnlyPeopleWithFinishedDealsMayOffer(cur realm, t *testing.T) {
	// Nobody has finished a deal yet, and one is required by default.
	uassert.Equal(t, 1, MinimumOf(owner))
	uassert.False(t, asked(owner, alice))
	uassert.False(t, asked(owner, bob))

	finishDeal(cur, carol, bob)
	uassert.Equal(t, 1, parley.Completed(bob))
	uassert.True(t, asked(owner, bob))
	uassert.False(t, asked(owner, alice))
	// The payer of a finished deal has a record too.
	uassert.True(t, asked(owner, carol))

	// An owner can ask for more.
	as(cur, owner)
	SetMinimum(cross(cur), 2)
	uassert.Equal(t, 2, MinimumOf(owner))
	uassert.False(t, asked(owner, bob))
	// That is this owner's setting only.
	uassert.True(t, asked(carol, bob))

	finishDeal(cur, carol, bob)
	uassert.Equal(t, 2, parley.Completed(bob))
	uassert.True(t, asked(owner, bob))

	as(cur, owner)
	SetMinimum(cross(cur), 1)
	uassert.True(t, asked(owner, bob))
}

// The rule at work inside Parley: a request that names it turns away a
// newcomer and takes an offer from someone with a finished deal.
func TestParleyAsksThisRule(cur realm, t *testing.T) {
	dave := testutils.TestAddress("dave")
	erin := testutils.TestAddress("erin")
	finishDeal(cur, carol, dave)

	id := post(cur, owner, self)
	as(cur, erin)
	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: offerDep}})
	uassert.AbortsWithMessage(t, cur, "an offer rule refused this offer", func() { parley.Offer(cross(cur), id, "cc") })

	as(cur, dave)
	pay(offerDep)
	parley.Offer(cross(cur), id, "cc")
	uassert.True(t, strings.Contains(parley.OffersJSON(id), dave.String()))
}

func TestSetMinimumGuards(cur realm, t *testing.T) {
	as(cur, alice)
	bad := "the minimum must be from 1 to 1000"
	uassert.AbortsWithMessage(t, cur, bad, func() { SetMinimum(cross(cur), 0) })
	uassert.AbortsWithMessage(t, cur, bad, func() { SetMinimum(cross(cur), -3) })
	uassert.AbortsWithMessage(t, cur, bad, func() { SetMinimum(cross(cur), MaxMinimum+1) })
	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: 1}})
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { SetMinimum(cross(cur), 3) })
	as(cur, alice)
	SetMinimum(cross(cur), MaxMinimum)
	uassert.Equal(t, MaxMinimum, MinimumOf(alice))
}

func TestRender(t *testing.T) {
	uassert.True(t, strings.Contains(Render(""), "track record"))
	uassert.True(t, strings.Contains(Render(""), "does not show who is honest"))
}
