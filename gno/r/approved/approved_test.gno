package approved

import (
	"chain"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
)

const self = "gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/approved"

var (
	owner = testutils.TestAddress("owner")
	other = testutils.TestAddress("other owner")
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")
)

// as makes the next calls come straight from a user, with no coins attached.
func as(cur realm, who address) {
	testing.SetRealm(testing.NewUserRealm(who))
	testing.SetOriginSend(chain.Coins{})
}

func asked(owner, filler address) bool {
	return Check(parley.NewOfferQuery(1, owner, filler))
}

func TestRuleIsRegisteredWithParley(t *testing.T) {
	uassert.True(t, parley.HasOfferRule(self))
}

func TestOnlyApprovedPeopleMayOffer(cur realm, t *testing.T) {
	// An empty list lets nobody in.
	uassert.False(t, asked(owner, alice))
	uassert.Equal(t, 0, CountOf(owner))
	uassert.Equal(t, "", ListOf(owner))

	as(cur, owner)
	Approve(cross(cur), alice)
	Approve(cross(cur), bob)
	uassert.True(t, asked(owner, alice))
	uassert.True(t, asked(owner, bob))
	uassert.False(t, asked(owner, carol))
	uassert.Equal(t, 2, CountOf(owner))
	uassert.True(t, IsApproved(owner, alice))

	// A list belongs to one owner. It says nothing about anyone else's requests.
	uassert.False(t, asked(other, alice))
	uassert.False(t, asked(alice, owner))
	uassert.Equal(t, 0, CountOf(other))

	// Removing someone takes effect from the next offer on.
	as(cur, owner)
	Remove(cross(cur), alice)
	uassert.False(t, asked(owner, alice))
	uassert.True(t, asked(owner, bob))
	uassert.Equal(t, 1, CountOf(owner))
	uassert.Equal(t, bob.String(), ListOf(owner))

	Remove(cross(cur), bob)
	uassert.Equal(t, 0, CountOf(owner))
	uassert.Equal(t, "", ListOf(owner))
}

func TestGuards(cur realm, t *testing.T) {
	as(cur, other)
	uassert.AbortsWithMessage(t, cur, "not a valid address", func() { Approve(cross(cur), address("")) })
	uassert.AbortsWithMessage(t, cur, "not a valid address", func() { Approve(cross(cur), address("g1notanaddress")) })
	uassert.AbortsWithMessage(t, cur, "an owner cannot offer on their own request, so cannot approve themselves", func() {
		Approve(cross(cur), other)
	})
	uassert.AbortsWithMessage(t, cur, "not on your list", func() { Remove(cross(cur), alice) })

	Approve(cross(cur), alice)
	uassert.AbortsWithMessage(t, cur, "already approved", func() { Approve(cross(cur), alice) })

	// Nobody can change someone else's list.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "not on your list", func() { Remove(cross(cur), alice) })
	uassert.True(t, asked(other, alice))

	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: 1}})
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Approve(cross(cur), carol) })
	uassert.AbortsWithMessage(t, cur, "this call takes no coins", func() { Remove(cross(cur), carol) })

	as(cur, other)
	Remove(cross(cur), alice)
}

func TestListIsCapped(cur realm, t *testing.T) {
	big := testutils.TestAddress("big list")
	as(cur, big)
	for i := 0; i < MaxPerOwner; i++ {
		Approve(cross(cur), testutils.TestAddress("filler"+string(rune('a'+i%26))+string(rune('a'+i/26))))
	}
	uassert.Equal(t, MaxPerOwner, CountOf(big))
	uassert.AbortsWithMessage(t, cur, "this list is full", func() { Approve(cross(cur), carol) })
	// ListOf returns exactly this owner's entries.
	uassert.Equal(t, MaxPerOwner, len(strings.Split(ListOf(big), ",")))
}

func TestRender(cur realm, t *testing.T) {
	uassert.True(t, strings.Contains(Render(""), "approved fillers"))
	uassert.True(t, strings.Contains(Render("nonsense <b>"), "That is not an address."))
	uassert.False(t, strings.Contains(Render("nonsense <b>"), "<b>"))
	uassert.True(t, strings.Contains(Render(carol.String()), "Nobody yet."))
	as(cur, carol)
	Approve(cross(cur), alice)
	uassert.True(t, strings.Contains(Render(carol.String()), "- "+alice.String()))
}
