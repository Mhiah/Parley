package hiddenlimit

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
)

// Real proofs, made by snarkjs from the hidden-limit circuit with the
// committed key files (circuits/scripts/make_vectors.js). In all three the
// sealed limit is 100.
const (
	commitment = "1b89f9f03b773d7959360e1f942dea86ade36f3b6ad47e71bedb4099140a3b71"

	// amount 60, paying, context 42: meets.
	proofPayingMeets = "0a1ef023920aabd0e54b972bf3518a9fc09493a271b6b8fe27286778c19fd9670010aa4666cd0a40244290706c62f6649e7f49f836542f51dc33f6de5188cca01f068fd08b5a7b435b819083141ae314b739c4db15e5262406e6597105107c21084057227d645d710b83c2381f883611ddc79d5e733bed7ba178fa1efa94c1ed2b15bc2d35c6de31ea5d0b9987537b077f736ee04bccf27a9fa07134f110e8b6151f45e4b37faf6576dfb9b668971d0c59111c92171efa1fb45357a6c4cef42e117845d0e9873493c48d29517b645899cf8182d0789d47d98c273a4d20ee0d0c0537cf550f514fbff91dab6f2d18e11d42bb1b77a00b706d0e4472653a0a7ecf"
	// amount 101, paying, context 42: does not meet.
	proofPayingFails = "159666d60bd927329f2908d52a94a6480aa992e5a56d0f9e3025949aaa600916199f0e406beb3ef4aec79517d48e87106dfc6ed5860fdc43a626d24499ff8966245b8a06f20986a7d97ac9ca6c5683a0e4d19aa382a655639ef0b261116322732ae8b55045492b3684fcab5bcf203fc97dd807402b142ab92bf29b154a9e266f2605757425420d7d91a5bea9736e5ccc2a229fa837fff6193a574247c608dff203d88941751b6d7c9797f8a11199a515bcd4d289a7859867d81b837a887c576018ee7dbf7a0facb556cad2e5a9f3ed148be46a85f7644fd06abcd9c0df7565022b3c0a7d84efc0589d24b1fb9d757fc6d2c981c0030b6e30433f2754ac621aee"
	// amount 150, receiving, context 7: meets.
	proofReceivingMeets = "2d00dabdf9be674341de63986ee1efe384cb6821694f34457b0905d64b0bc4dd0da330a6d1db4011463c4c4e6308dfb203597bbe9de8647b6acbf48df6db1f812e396b16e96d98808913fa50a0a3275851be65336ecd1b4ffee36cd698f56c1524135e527fd8717fd9210d4a5d8895a121e3e7a2fe377d29a2b9cb283ca94a7f0f8be2dc8a03b5d969f80d41036da0f42f9c58afa31cb2d9850cdcd1444c363b09df5d77b1f77e4fb48943f971a6a87767a0456ce32a1d41212b77d4a706c9b401d19a93ea6dfca3748f4edd23b70a102ef8b5045c1859c13297ac1ecd328d190871af416698da3b78afb62ff8caa251496e145a3db351de672084a8b56271fb"
)

func ctx(n uint64) string {
	const digits = "0123456789abcdef"
	b := field(n)
	var s strings.Builder
	for _, c := range b {
		s.WriteByte(digits[c>>4])
		s.WriteByte(digits[c&0xf])
	}
	return s.String()
}

func ask(amount int64, direction int, context string, meets bool, proof string) bool {
	return Check(parley.NewLimitQuery(1, commitment, direction, amount, context, meets, proof))
}

func TestRuleIsRegisteredWithParley(t *testing.T) {
	uassert.True(t, parley.HasLimitRule("gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/hiddenlimit"))
}

func TestAcceptsRealProofs(t *testing.T) {
	uassert.True(t, ask(60, parley.Paying, ctx(42), true, proofPayingMeets), "60 meets a paying limit of 100")
	uassert.True(t, ask(101, parley.Paying, ctx(42), false, proofPayingFails), "101 does not meet a paying limit of 100")
	uassert.True(t, ask(150, parley.Receiving, ctx(7), true, proofReceivingMeets), "150 meets a receiving limit of 100")
}

func TestRefusesTheOppositeClaim(t *testing.T) {
	// The owner cannot say "does not meet" with a proof of "meets", or the
	// other way round.
	uassert.False(t, ask(60, parley.Paying, ctx(42), false, proofPayingMeets))
	uassert.False(t, ask(101, parley.Paying, ctx(42), true, proofPayingFails))
	uassert.False(t, ask(150, parley.Receiving, ctx(7), false, proofReceivingMeets))
}

func TestRefusesAProofForAnotherOffer(t *testing.T) {
	uassert.False(t, ask(61, parley.Paying, ctx(42), true, proofPayingMeets), "another amount")
	uassert.False(t, ask(60, parley.Receiving, ctx(42), true, proofPayingMeets), "another direction")
	uassert.False(t, ask(60, parley.Paying, ctx(43), true, proofPayingMeets), "another context")
	uassert.False(t, ask(60, parley.Paying, ctx(42), true, proofPayingFails), "another proof")
	other := "00" + commitment[2:]
	if other == commitment {
		other = "01" + commitment[2:]
	}
	uassert.False(t, Check(parley.NewLimitQuery(1, other, parley.Paying, 60, ctx(42), true, proofPayingMeets)), "another sealed limit")
}

func TestRefusesMalformedInput(t *testing.T) {
	good := proofPayingMeets
	uassert.False(t, ask(60, parley.Paying, ctx(42), true, ""), "empty proof")
	uassert.False(t, ask(60, parley.Paying, ctx(42), true, good[:len(good)-2]), "short proof")
	uassert.False(t, ask(60, parley.Paying, ctx(42), true, good+"00"), "long proof")
	uassert.False(t, ask(60, parley.Paying, ctx(42), true, "zz"+good[2:]), "proof that is not hex")
	uassert.False(t, ask(60, parley.Paying, "2a", true, good), "short context")
	uassert.False(t, ask(60, parley.Paying, "", true, good), "empty context")
	uassert.False(t, ask(-1, parley.Paying, ctx(42), true, good), "negative amount")
	uassert.False(t, ask(60, 2, ctx(42), true, good), "direction that is neither paying nor receiving")
	uassert.False(t, Check(parley.NewLimitQuery(1, "abcd", parley.Paying, 60, ctx(42), true, good)), "short sealed limit")
	uassert.False(t, Check(parley.NewLimitQuery(1, "", parley.Paying, 60, ctx(42), true, good)), "empty sealed limit")

	// A sealed limit or context at or above the field size is refused, so
	// one proof cannot stand for two different-looking values.
	tooBig := strings.Repeat("ff", 32)
	uassert.False(t, Check(parley.NewLimitQuery(1, tooBig, parley.Paying, 60, ctx(42), true, good)))
	uassert.False(t, ask(60, parley.Paying, tooBig, true, good))
}

func TestKeyIsValid(t *testing.T) {
	uassert.True(t, vk.Valid())
	uassert.Equal(t, 5, vk.NumInputs())
}
