package zkprivacy

import (
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
)

// The sealed offers and proofs used here are real. They are in
// vectors_test.gno, written by circuits/scripts/make_vectors.js.

var (
	someOwner  = testutils.TestAddress("owner")
	someFiller = testutils.TestAddress("filler")
)

// tooBig is a 32-byte number above the field size.
var tooBig = strings.Repeat("ff", 32)

// flip changes one hex digit of s at position i, keeping it valid hex.
func flip(s string, i int) string {
	c := byte('0')
	if s[i] == '0' {
		c = '1'
	}
	return s[:i] + string(c) + s[i+1:]
}

func post(direction int, sealed, key string) bool {
	return CheckPost(parley.NewPostQuery(someOwner, direction, sealed, key))
}

func handOver(key string, v offerVector) bool {
	return CheckHandOver(parley.NewHandOverQuery(7, someFiller, key, v.seal, v.locked, v.context, v.proof))
}

func closing(v closeVector) bool {
	return CheckClose(parley.NewCloseQuery(7, v.sealed, v.direction, v.seals, v.context, v.meets, v.winner, v.amount, v.proof))
}

// withSeal returns v with the seal in one slot replaced.
func withSeal(v closeVector, slot int, seal string) closeVector {
	parts := strings.Split(v.seals, ",")
	parts[slot] = seal
	v.seals = strings.Join(parts, ",")
	return v
}

func TestRuleIsRegisteredWithParley(t *testing.T) {
	uassert.True(t, parley.HasPrivacyRule("gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/zkprivacy"))
}

func TestKeysAreValid(t *testing.T) {
	uassert.True(t, offerKey.Valid())
	uassert.Equal(t, 8, offerKey.NumInputs())
	uassert.True(t, closeKey.Valid())
	uassert.Equal(t, 6+parley.MaxOffers, closeKey.NumInputs())
}

// ---- posting a request ----

func TestPostAcceptsARealKeyAndSealedLimit(t *testing.T) {
	uassert.True(t, post(parley.Paying, vecDeal.sealed, vecOwnerKey))
	uassert.True(t, post(parley.Receiving, vecReceiving.sealed, vecOtherKey))
	uassert.True(t, GoodOwnerKey(vecOwnerKey))
	uassert.True(t, GoodOwnerKey(vecOtherKey))
}

func TestPostRefusesEveryWeakKey(t *testing.T) {
	uassert.Equal(t, 8, len(weakKeys))
	seen := map[string]bool{}
	for _, w := range weakKeys {
		// Each weak key is a real point on the curve. Only the list keeps it
		// out, so the list must hold all 8 and hold them exactly.
		xy, ok := fields(w, 2)
		uassert.True(t, ok, "weak key is not two field elements: "+w)
		uassert.True(t, onCurve(xy[0], xy[1]), "weak key is not on the curve: "+w)
		uassert.False(t, GoodOwnerKey(w), "weak key accepted: "+w)
		uassert.False(t, post(parley.Paying, vecDeal.sealed, w))
		seen[w] = true
	}
	uassert.Equal(t, 8, len(seen), "the weak keys are not all different")
	// The neutral point (0, 1) is the best-known of them.
	uassert.True(t, seen[strings.Repeat("0", 64)+strings.Repeat("0", 63)+"1"])
}

func TestPostRefusesAKeyThatIsNotOnTheCurve(t *testing.T) {
	uassert.False(t, GoodOwnerKey(flip(vecOwnerKey, 127)), "y changed")
	uassert.False(t, GoodOwnerKey(flip(vecOwnerKey, 63)), "x changed")
	// The two halves swapped.
	uassert.False(t, GoodOwnerKey(vecOwnerKey[64:]+vecOwnerKey[:64]))
	// x and y of two different good keys.
	uassert.False(t, GoodOwnerKey(vecOwnerKey[:64]+vecOtherKey[64:]))
	uassert.False(t, GoodOwnerKey(strings.Repeat("0", 128)), "(0, 0)")
	uassert.False(t, GoodOwnerKey(strings.Repeat("0", 127)+"2"), "(0, 2)")
}

func TestPostRefusesMalformedInput(t *testing.T) {
	uassert.False(t, GoodOwnerKey(""))
	uassert.False(t, GoodOwnerKey(vecOwnerKey[:126]), "short key")
	uassert.False(t, GoodOwnerKey(vecOwnerKey+"00"), "long key")
	uassert.False(t, GoodOwnerKey("zz"+vecOwnerKey[2:]), "key that is not hex")
	// Hex is lowercase only, so a weak key cannot slip past the list by
	// being written in capitals.
	uassert.False(t, GoodOwnerKey(strings.ToUpper(vecOwnerKey)), "key in capitals")
	for _, w := range weakKeys {
		if up := strings.ToUpper(w); up != w {
			uassert.False(t, GoodOwnerKey(up), "weak key in capitals")
		}
	}
	// A coordinate at or above the field size is refused, even though it
	// stands for the same number as a smaller one: no proof could ever be
	// checked against it.
	uassert.False(t, GoodOwnerKey(tooBig+vecOwnerKey[64:]))
	uassert.False(t, GoodOwnerKey(vecOwnerKey[:64]+tooBig))

	uassert.False(t, post(2, vecDeal.sealed, vecOwnerKey), "direction that is neither paying nor receiving")
	uassert.False(t, post(-1, vecDeal.sealed, vecOwnerKey))
	uassert.False(t, post(parley.Paying, "", vecOwnerKey), "empty sealed limit")
	uassert.False(t, post(parley.Paying, "abcd", vecOwnerKey), "short sealed limit")
	uassert.False(t, post(parley.Paying, vecDeal.sealed+"00", vecOwnerKey), "long sealed limit")
	uassert.False(t, post(parley.Paying, tooBig, vecOwnerKey), "sealed limit above the field size")
}

// ---- handing over an offer ----

func TestHandOverAcceptsRealProofs(t *testing.T) {
	for i, v := range vecOffers {
		uassert.True(t, handOver(vecOwnerKey, v), "offer "+string(rune('0'+i)))
	}
}

func TestHandOverRefusesALockedCopyThatDoesNotMatchTheSeal(t *testing.T) {
	v := vecOffers[0]
	// Each of the four parts of the locked copy, changed by one digit.
	for part := 0; part < 4; part++ {
		bad := v
		bad.locked = flip(v.locked, part*64+63)
		uassert.False(t, handOver(vecOwnerKey, bad), "part "+string(rune('0'+part))+" of the locked copy changed")
	}
	// Another filler's locked copy under this seal.
	bad := v
	bad.locked = vecOffers[1].locked
	uassert.False(t, handOver(vecOwnerKey, bad))
	// This locked copy under another filler's seal.
	bad = v
	bad.seal = vecOffers[1].seal
	uassert.False(t, handOver(vecOwnerKey, bad))
	bad = v
	bad.seal = flip(v.seal, 63)
	uassert.False(t, handOver(vecOwnerKey, bad))
}

func TestHandOverProofIsTiedToOneOwnerAndOneContext(t *testing.T) {
	v := vecOffers[0]
	uassert.False(t, handOver(vecOtherKey, v), "another owner's key")
	// Parley makes the context from the chain, its own path, the request
	// and the filler. A copy posted by anyone else, or anywhere else, is
	// checked against a different context.
	bad := v
	bad.context = vecOffers[1].context
	uassert.False(t, handOver(vecOwnerKey, bad))
	// A whole offer, proof included, taken from another filler still needs
	// that filler's context.
	stolen := vecOffers[1]
	stolen.context = v.context
	uassert.False(t, handOver(vecOwnerKey, stolen))
	// Another filler's proof with this filler's offer.
	bad = v
	bad.proof = vecOffers[1].proof
	uassert.False(t, handOver(vecOwnerKey, bad))
}

func TestHandOverRefusesMalformedInput(t *testing.T) {
	v := vecOffers[0]
	try := func(name string, change func(o *offerVector)) {
		t.Helper()
		bad := v
		change(&bad)
		uassert.False(t, handOver(vecOwnerKey, bad), name)
	}
	try("empty proof", func(o *offerVector) { o.proof = "" })
	try("short proof", func(o *offerVector) { o.proof = o.proof[:len(o.proof)-2] })
	try("long proof", func(o *offerVector) { o.proof += "00" })
	try("proof that is not hex", func(o *offerVector) { o.proof = "zz" + o.proof[2:] })
	try("tampered proof", func(o *offerVector) { o.proof = flip(o.proof, 10) })
	try("empty seal", func(o *offerVector) { o.seal = "" })
	try("short seal", func(o *offerVector) { o.seal = o.seal[2:] })
	try("seal above the field size", func(o *offerVector) { o.seal = tooBig })
	try("empty locked copy", func(o *offerVector) { o.locked = "" })
	try("short locked copy", func(o *offerVector) { o.locked = o.locked[:len(o.locked)-2] })
	try("long locked copy", func(o *offerVector) { o.locked += "00" })
	try("locked copy with a part above the field size", func(o *offerVector) { o.locked = o.locked[:128] + tooBig + o.locked[192:] })
	try("empty context", func(o *offerVector) { o.context = "" })
	try("short context", func(o *offerVector) { o.context = "65" })
	try("context above the field size", func(o *offerVector) { o.context = tooBig })
	uassert.False(t, handOver("", v), "empty owner key")
	uassert.False(t, handOver(vecOwnerKey[:64], v), "half an owner key")
	uassert.False(t, handOver(tooBig+vecOwnerKey[64:], v), "owner key above the field size")
}

// ---- closing ----

func TestCloseAcceptsRealProofs(t *testing.T) {
	uassert.True(t, closing(vecDeal), "paying: slot 1 wins with 3,100,000")
	uassert.True(t, closing(vecNoDeal), "paying: no deal")
	uassert.True(t, closing(vecMissing), "paying, slot 1 not handed over: slot 0 wins")
	uassert.True(t, closing(vecReceiving), "receiving: slot 2 wins with 4,900,000")
}

func TestCloseRefusesAnyOtherClaim(t *testing.T) {
	try := func(name string, v closeVector, change func(c *closeVector)) {
		t.Helper()
		bad := v
		change(&bad)
		uassert.False(t, closing(bad), name)
	}
	// With a proof of a deal.
	try("deal passed off as no deal", vecDeal, func(c *closeVector) { c.meets, c.winner, c.amount = false, 0, 0 })
	try("another winner", vecDeal, func(c *closeVector) { c.winner = 0 })
	try("another winner with its own amount", vecDeal, func(c *closeVector) { c.winner, c.amount = 0, 4200000 })
	try("a winner in an empty slot", vecDeal, func(c *closeVector) { c.winner = 5 })
	try("a lower amount", vecDeal, func(c *closeVector) { c.amount-- })
	try("a higher amount", vecDeal, func(c *closeVector) { c.amount++ })
	try("the other direction", vecDeal, func(c *closeVector) { c.direction = parley.Receiving })
	try("another sealed limit", vecDeal, func(c *closeVector) { c.sealed = vecNoDeal.sealed })
	try("another request's context", vecDeal, func(c *closeVector) { c.context = vecReceiving.context })
	try("another closing's proof", vecDeal, func(c *closeVector) { c.proof = vecMissing.proof })
	// With a proof of no deal.
	try("no deal passed off as a deal", vecNoDeal, func(c *closeVector) { c.meets, c.winner, c.amount = true, 1, 3100000 })
	try("no deal with a winner named", vecNoDeal, func(c *closeVector) { c.winner = 1 })
	try("no deal with an amount named", vecNoDeal, func(c *closeVector) { c.amount = 3100000 })
	// The proof for "no deal" under the stricter limit, used with the
	// looser limit under which there is a deal.
	try("no deal moved to another limit", vecNoDeal, func(c *closeVector) { c.sealed = vecDeal.sealed })
}

func TestCloseIsTiedToExactlyTheOffersHandedOver(t *testing.T) {
	// Leaving out the best offer.
	uassert.False(t, closing(withSeal(vecDeal, 1, "")))
	// Leaving out a losing offer.
	uassert.False(t, closing(withSeal(vecDeal, 0, "")))
	// Adding an offer that was never handed over.
	uassert.False(t, closing(withSeal(vecDeal, 3, vecOffers[0].seal)))
	uassert.False(t, closing(withSeal(vecMissing, 1, vecOffers[1].seal)))
	// Changing an offer.
	uassert.False(t, closing(withSeal(vecDeal, 2, flip(vecOffers[2].seal, 63))))
	// Moving offers to other slots.
	swapped := withSeal(withSeal(vecDeal, 0, vecOffers[1].seal), 1, vecOffers[0].seal)
	uassert.False(t, closing(swapped))
	// An empty slot written as zeros is the same slot, so the same proof.
	uassert.True(t, closing(withSeal(vecDeal, 3, strings.Repeat("0", 64))))
}

func TestCloseRefusesMalformedInput(t *testing.T) {
	try := func(name string, change func(c *closeVector)) {
		t.Helper()
		bad := vecDeal
		change(&bad)
		uassert.False(t, closing(bad), name)
	}
	try("empty proof", func(c *closeVector) { c.proof = "" })
	try("short proof", func(c *closeVector) { c.proof = c.proof[:len(c.proof)-2] })
	try("long proof", func(c *closeVector) { c.proof += "00" })
	try("proof that is not hex", func(c *closeVector) { c.proof = "zz" + c.proof[2:] })
	try("tampered proof", func(c *closeVector) { c.proof = flip(c.proof, 10) })
	try("direction that is neither paying nor receiving", func(c *closeVector) { c.direction = 2 })
	try("negative winner", func(c *closeVector) { c.winner = -1 })
	try("winner past the last slot", func(c *closeVector) { c.winner = parley.MaxOffers })
	try("negative amount", func(c *closeVector) { c.amount = -3100000 })
	try("empty sealed limit", func(c *closeVector) { c.sealed = "" })
	try("sealed limit above the field size", func(c *closeVector) { c.sealed = tooBig })
	try("empty context", func(c *closeVector) { c.context = "" })
	try("context above the field size", func(c *closeVector) { c.context = tooBig })
	try("no seals", func(c *closeVector) { c.seals = "" })
	try("one slot too few", func(c *closeVector) { c.seals = c.seals[:len(c.seals)-1] })
	try("one slot too many", func(c *closeVector) { c.seals += "," })
	try("a short seal", func(c *closeVector) { *c = withSeal(*c, 0, "abcd") })
	try("a seal that is not hex", func(c *closeVector) { *c = withSeal(*c, 0, "zz"+vecOffers[0].seal[2:]) })
	try("a seal above the field size", func(c *closeVector) { *c = withSeal(*c, 4, tooBig) })
}

func TestRenderSaysWhatThisIs(t *testing.T) {
	out := Render("")
	uassert.True(t, strings.Contains(out, "privacy rule"))
	uassert.True(t, strings.Contains(out, "Do not use them for real funds"))
}
