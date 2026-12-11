package testtoken

import (
	"chain"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/nt/grc20reg/v0"
)

var (
	alice = testutils.TestAddress("alice")
	bob   = testutils.TestAddress("bob")
	carol = testutils.TestAddress("carol")
)

func as(cur realm, who address) {
	testing.SetRealm(testing.NewUserRealm(who))
	testing.SetOriginSend(chain.Coins{})
}

func TestTokenIsRegistered(t *testing.T) {
	uassert.Equal(t, "gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/testtoken.PTT", Key())
	uassert.True(t, grc20reg.Get(Key()) == Token)
	uassert.Equal(t, "PTT", Token.GetSymbol())
	uassert.Equal(t, 6, Token.GetDecimals())
}

func TestFaucetTransferAndApprove(cur realm, t *testing.T) {
	as(cur, alice)
	Faucet(cross(cur))
	uassert.Equal(t, FaucetAmount, BalanceOf(alice))
	uassert.Equal(t, FaucetAmount, TotalSupply())

	Transfer(cross(cur), bob, 250)
	uassert.Equal(t, FaucetAmount-250, BalanceOf(alice))
	uassert.Equal(t, int64(250), BalanceOf(bob))

	// carol can move alice's tokens only up to what alice approved.
	Approve(cross(cur), carol, 100)
	uassert.Equal(t, int64(100), Allowance(alice, carol))
	as(cur, carol)
	uassert.AbortsWithMessage(t, cur, "insufficient allowance", func() { TransferFrom(cross(cur), alice, carol, 101) })
	TransferFrom(cross(cur), alice, bob, 60)
	uassert.Equal(t, int64(310), BalanceOf(bob))
	uassert.Equal(t, int64(40), Allowance(alice, carol))

	// Nobody can spend more than they hold.
	as(cur, bob)
	uassert.AbortsWithMessage(t, cur, "insufficient balance", func() { Transfer(cross(cur), alice, 311) })
}

func TestFaucetHasALimit(cur realm, t *testing.T) {
	dave := testutils.TestAddress("dave")
	as(cur, dave)
	for i := int64(0); i < MaxFromFaucet/FaucetAmount; i++ {
		Faucet(cross(cur))
	}
	uassert.Equal(t, MaxFromFaucet, BalanceOf(dave))
	uassert.AbortsWithMessage(t, cur, "you already hold plenty of test tokens", func() { Faucet(cross(cur)) })
}

func TestCallsTakeNoCoins(cur realm, t *testing.T) {
	as(cur, alice)
	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: 1}})
	msg := "this call takes no coins"
	uassert.AbortsWithMessage(t, cur, msg, func() { Faucet(cross(cur)) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Transfer(cross(cur), bob, 1) })
	uassert.AbortsWithMessage(t, cur, msg, func() { Approve(cross(cur), bob, 1) })
	uassert.AbortsWithMessage(t, cur, msg, func() { TransferFrom(cross(cur), bob, alice, 1) })
}

func TestRender(cur realm, t *testing.T) {
	uassert.True(t, strings.Contains(Render(""), "Parley Test Token (PTT)"))
	uassert.True(t, strings.Contains(Render(""), Key()))
	erin := testutils.TestAddress("erin")
	as(cur, erin)
	Faucet(cross(cur))
	Transfer(cross(cur), bob, 500000)
	uassert.Equal(t, "999.5 PTT\n", Render("balance/"+erin.String()))
	uassert.Equal(t, "That is not an address.\n", Render("balance/<b>"))
	uassert.Equal(t, "0", units(0))
	uassert.Equal(t, "1", units(1000000))
	uassert.Equal(t, "0.000001", units(1))
	uassert.Equal(t, "12.05", units(12050000))
}
