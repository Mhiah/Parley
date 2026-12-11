package groth16

import (
	"bytes"
	"encoding/hex"
	"testing"
)

// The key and proofs below are real: they were made by snarkjs from the
// small hidden-limit circuit in /circuits/checker-test with its committed
// key files (make_vectors.js in that folder prints them). Public inputs
// are, in order: meets, commitment, amount, direction, context.

func unhex(s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		panic(err)
	}
	return b
}

func testKey() VerifyingKey {
	return VerifyingKey{
		Alpha: unhex("0368a0525dc52c4e0c0780823df71de4685d5e67224748563fe70ae57b09aa6023de784caaec7d9cfe31d77133fd86c48e8bd94b7ae4a4f83195f057d63ea620"),
		Beta:  unhex("113867b976c9df31e509eb601c5b711a9fb555e9b5cc2255bd9abcbb04c8d3c7180144b818a34a3ad75183cd6b3628952a231824805f0158b7513caaa4f806321fa20f8d9b9f8b772c4bd2b43313c5483d97691416908fc19db7fbcd54e131b4243adb080626403a36830c9f66219e001ca7479884ce590095be70b0fc38011f"),
		Gamma: unhex("198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c21800deef121f1e76426a00665e5c4479674322d4f75edadd46debd5cd992f6ed090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acdadcd122975b12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa"),
		Delta: unhex("28f58418c15c163ed9454783079f3d3e9480d3d669c36aea67aeb3537dab67b227be6170e0c25b05e6cd3d4abd39da5343637926fd3cd24ceb0b71a2cd8ac7922bf39d7433236a61ad2f051627c2926989675c6a4630b635c4225d1cdedc22e902f841e2c462feaedd0da7b9ab624456ca61f8ee2d62a6925eb164e366310f9e"),
		IC: [][]byte{
			unhex("0b7a259790f367828a81314e590bedacc1721bdbcadca149bcafea18e8fdd8e00ddbe3d7d77723a8356ce2303d627f033e626b345f0083ca1abed0be8ce7f27d"),
			unhex("224fdcd9cb0834ed322466db14a15997cc151990366992b313455d8a705b35f51efb9c82e2f26ff7cfc893c00171bd400345f5acfcd55c249c68d03ba1adff6c"),
			unhex("08c0760ddcfc177c7aa61eec5ad1679cb959a47e3fdbc19c4f758a7c85545e081839f8021a6706c08b47bbbad5466459545778eb5e6db2c1b5961c95dd275e1b"),
			unhex("10efa10be4b473dc81a0f102ad24911affa8ebfde8cc99eff5679d0b26680892229ed10be0e8eb162deafe0bd0ae9dae8bfb7f5ff8d744ee179d52c67262710a"),
			unhex("11868a359c084935d1da36e74e79ca25b0aa15809aebc24320e9fc93c4ac22162006ea4c64579d1b734cb4d4c626ae1e820c6bd8ecf473fb51f534e964a9fd02"),
			unhex("147b98744a45ab6f011d134cea07435c211b21434dd3e67b14bfc1943f97acaf1eef66b9bba2008dafebb0ff499a3be0f0e7693fa95fa26f79cb337d2cff3063"),
		},
	}
}

type vector struct {
	name   string
	proof  Proof
	inputs [][]byte
}

func vectors() []vector {
	return []vector{
		{
			name: "paying_meets",
			proof: Proof{
				A: unhex("0a1ef023920aabd0e54b972bf3518a9fc09493a271b6b8fe27286778c19fd9670010aa4666cd0a40244290706c62f6649e7f49f836542f51dc33f6de5188cca0"),
				B: unhex("1f068fd08b5a7b435b819083141ae314b739c4db15e5262406e6597105107c21084057227d645d710b83c2381f883611ddc79d5e733bed7ba178fa1efa94c1ed2b15bc2d35c6de31ea5d0b9987537b077f736ee04bccf27a9fa07134f110e8b6151f45e4b37faf6576dfb9b668971d0c59111c92171efa1fb45357a6c4cef42e"),
				C: unhex("117845d0e9873493c48d29517b645899cf8182d0789d47d98c273a4d20ee0d0c0537cf550f514fbff91dab6f2d18e11d42bb1b77a00b706d0e4472653a0a7ecf"),
			},
			inputs: [][]byte{
				unhex("0000000000000000000000000000000000000000000000000000000000000001"),
				unhex("1b89f9f03b773d7959360e1f942dea86ade36f3b6ad47e71bedb4099140a3b71"),
				unhex("000000000000000000000000000000000000000000000000000000000000003c"),
				unhex("0000000000000000000000000000000000000000000000000000000000000000"),
				unhex("000000000000000000000000000000000000000000000000000000000000002a"),
			},
		},
		{
			name: "paying_fails",
			proof: Proof{
				A: unhex("159666d60bd927329f2908d52a94a6480aa992e5a56d0f9e3025949aaa600916199f0e406beb3ef4aec79517d48e87106dfc6ed5860fdc43a626d24499ff8966"),
				B: unhex("245b8a06f20986a7d97ac9ca6c5683a0e4d19aa382a655639ef0b261116322732ae8b55045492b3684fcab5bcf203fc97dd807402b142ab92bf29b154a9e266f2605757425420d7d91a5bea9736e5ccc2a229fa837fff6193a574247c608dff203d88941751b6d7c9797f8a11199a515bcd4d289a7859867d81b837a887c5760"),
				C: unhex("18ee7dbf7a0facb556cad2e5a9f3ed148be46a85f7644fd06abcd9c0df7565022b3c0a7d84efc0589d24b1fb9d757fc6d2c981c0030b6e30433f2754ac621aee"),
			},
			inputs: [][]byte{
				unhex("0000000000000000000000000000000000000000000000000000000000000000"),
				unhex("1b89f9f03b773d7959360e1f942dea86ade36f3b6ad47e71bedb4099140a3b71"),
				unhex("0000000000000000000000000000000000000000000000000000000000000065"),
				unhex("0000000000000000000000000000000000000000000000000000000000000000"),
				unhex("000000000000000000000000000000000000000000000000000000000000002a"),
			},
		},
		{
			name: "receiving_meets",
			proof: Proof{
				A: unhex("2d00dabdf9be674341de63986ee1efe384cb6821694f34457b0905d64b0bc4dd0da330a6d1db4011463c4c4e6308dfb203597bbe9de8647b6acbf48df6db1f81"),
				B: unhex("2e396b16e96d98808913fa50a0a3275851be65336ecd1b4ffee36cd698f56c1524135e527fd8717fd9210d4a5d8895a121e3e7a2fe377d29a2b9cb283ca94a7f0f8be2dc8a03b5d969f80d41036da0f42f9c58afa31cb2d9850cdcd1444c363b09df5d77b1f77e4fb48943f971a6a87767a0456ce32a1d41212b77d4a706c9b4"),
				C: unhex("01d19a93ea6dfca3748f4edd23b70a102ef8b5045c1859c13297ac1ecd328d190871af416698da3b78afb62ff8caa251496e145a3db351de672084a8b56271fb"),
			},
			inputs: [][]byte{
				unhex("0000000000000000000000000000000000000000000000000000000000000001"),
				unhex("1b89f9f03b773d7959360e1f942dea86ade36f3b6ad47e71bedb4099140a3b71"),
				unhex("0000000000000000000000000000000000000000000000000000000000000096"),
				unhex("0000000000000000000000000000000000000000000000000000000000000001"),
				unhex("0000000000000000000000000000000000000000000000000000000000000007"),
			},
		},
	}
}

// field returns n as a 32-byte big-endian field element.
func field(n uint64) []byte {
	b := make([]byte, FieldSize)
	for i := 0; i < 8; i++ {
		b[FieldSize-1-i] = byte(n >> (8 * uint(i)))
	}
	return b
}

func cloneInputs(in [][]byte) [][]byte {
	out := make([][]byte, len(in))
	for i := range in {
		out[i] = append([]byte(nil), in[i]...)
	}
	return out
}

func cloneProof(p Proof) Proof {
	return Proof{
		A: append([]byte(nil), p.A...),
		B: append([]byte(nil), p.B...),
		C: append([]byte(nil), p.C...),
	}
}

// addBytes returns a + b for two 32-byte big-endian numbers. The tests only
// use it where the sum fits in 32 bytes.
func addBytes(a, b []byte) []byte {
	out := make([]byte, FieldSize)
	carry := 0
	for i := FieldSize - 1; i >= 0; i-- {
		s := int(a[i]) + int(b[i]) + carry
		out[i] = byte(s)
		carry = s >> 8
	}
	if carry != 0 {
		panic("addBytes overflow")
	}
	return out
}

func TestVerifyAcceptsRealProofs(t *testing.T) {
	vk := testKey()
	for _, v := range vectors() {
		if !Verify(vk, v.proof, v.inputs) {
			t.Errorf("%s: a real proof was refused", v.name)
		}
	}
}

func TestVerifyRefusesChangedInputs(t *testing.T) {
	vk := testKey()
	v := vectors()[0] // meets=1, amount=60, direction=0, context=42

	changes := []struct {
		name  string
		index int
		value []byte
	}{
		{"meets flipped to 0", 0, field(0)},
		{"commitment changed", 1, field(12345)},
		{"amount changed", 2, field(61)},
		{"direction changed", 3, field(1)},
		{"context changed", 4, field(43)},
	}
	for _, c := range changes {
		inputs := cloneInputs(v.inputs)
		inputs[c.index] = c.value
		if Verify(vk, v.proof, inputs) {
			t.Errorf("%s: proof was accepted", c.name)
		}
	}
}

func TestVerifyRefusesAnotherProofsAnswer(t *testing.T) {
	vk := testKey()
	vs := vectors()
	// The proof that says "101 does not meet the limit" must not pass with
	// the public inputs of the proof that says "60 meets the limit".
	if Verify(vk, vs[1].proof, vs[0].inputs) {
		t.Errorf("a proof was accepted for inputs it was not made for")
	}
	if Verify(vk, vs[0].proof, vs[1].inputs) {
		t.Errorf("a proof was accepted for inputs it was not made for")
	}
}

func TestVerifyRefusesTamperedProof(t *testing.T) {
	vk := testKey()
	v := vectors()[0]

	a := cloneProof(v.proof)
	a.A[10] ^= 0x01
	if Verify(vk, a, v.inputs) {
		t.Errorf("proof with a changed A was accepted")
	}
	b := cloneProof(v.proof)
	b.B[70] ^= 0x01
	if Verify(vk, b, v.inputs) {
		t.Errorf("proof with a changed B was accepted")
	}
	c := cloneProof(v.proof)
	c.C[40] ^= 0x01
	if Verify(vk, c, v.inputs) {
		t.Errorf("proof with a changed C was accepted")
	}
	// A and C swapped.
	s := cloneProof(v.proof)
	s.A, s.C = s.C, s.A
	if Verify(vk, s, v.inputs) {
		t.Errorf("proof with A and C swapped was accepted")
	}
}

// An input written as (value + r) stands for the same number as value inside
// the curve maths. Verify must refuse it, or one proof would pass for two
// different-looking inputs.
func TestVerifyRefusesInputsAtOrAboveModulus(t *testing.T) {
	vk := testKey()
	v := vectors()[0]

	for i := range v.inputs {
		inputs := cloneInputs(v.inputs)
		inputs[i] = addBytes(v.inputs[i], scalarModulus)
		if Verify(vk, v.proof, inputs) {
			t.Errorf("input %d written as value+r was accepted", i)
		}
	}

	inputs := cloneInputs(v.inputs)
	inputs[2] = append([]byte(nil), scalarModulus...)
	if Verify(vk, v.proof, inputs) {
		t.Errorf("an input equal to the modulus was accepted")
	}
}

func TestVerifyRefusesMalformed(t *testing.T) {
	vk := testKey()
	v := vectors()[0]

	if Verify(vk, v.proof, v.inputs[:4]) {
		t.Errorf("too few inputs accepted")
	}
	if Verify(vk, v.proof, append(cloneInputs(v.inputs), field(1))) {
		t.Errorf("too many inputs accepted")
	}
	if Verify(vk, v.proof, nil) {
		t.Errorf("no inputs accepted")
	}

	short := cloneInputs(v.inputs)
	short[2] = short[2][1:]
	if Verify(vk, v.proof, short) {
		t.Errorf("a 31-byte input was accepted")
	}

	p := cloneProof(v.proof)
	p.A = p.A[:63]
	if Verify(vk, p, v.inputs) {
		t.Errorf("a short A was accepted")
	}
	p = cloneProof(v.proof)
	p.B = append(p.B, 0)
	if Verify(vk, p, v.inputs) {
		t.Errorf("a long B was accepted")
	}
	if Verify(vk, Proof{}, v.inputs) {
		t.Errorf("an empty proof was accepted")
	}
	if Verify(VerifyingKey{}, v.proof, v.inputs) {
		t.Errorf("an empty key was accepted")
	}

	bad := testKey()
	bad.IC = bad.IC[:5]
	if Verify(bad, v.proof, v.inputs) {
		t.Errorf("a key with a missing IC point was accepted")
	}
	bad = testKey()
	bad.Gamma = bad.Gamma[:100]
	if Verify(bad, v.proof, v.inputs) {
		t.Errorf("a key with a short gamma was accepted")
	}
}

func TestVerifyRefusesPointsOffTheCurve(t *testing.T) {
	vk := testKey()
	v := vectors()[0]

	// A.y at the modulus: not a reduced coordinate.
	p := cloneProof(v.proof)
	copy(p.A[FieldSize:], baseModulus)
	if Verify(vk, p, v.inputs) {
		t.Errorf("a proof with A.y = p was accepted")
	}
	// A = (1, 1): not on the curve.
	p = cloneProof(v.proof)
	copy(p.A, append(field(1), field(1)...))
	if Verify(vk, p, v.inputs) {
		t.Errorf("a proof with A off the curve was accepted")
	}
	// All-zero proof: every point is the point at infinity.
	zero := Proof{A: make([]byte, G1Size), B: make([]byte, G2Size), C: make([]byte, G1Size)}
	if Verify(vk, zero, v.inputs) {
		t.Errorf("an all-zero proof was accepted")
	}
}

func TestVerifyDoesNotChangeItsArguments(t *testing.T) {
	vk := testKey()
	v := vectors()[0]
	before := cloneProof(v.proof)
	ic0 := append([]byte(nil), vk.IC[0]...)
	Verify(vk, v.proof, v.inputs)
	if !bytes.Equal(before.A, v.proof.A) || !bytes.Equal(before.B, v.proof.B) || !bytes.Equal(before.C, v.proof.C) {
		t.Errorf("Verify changed the proof")
	}
	if !bytes.Equal(ic0, vk.IC[0]) {
		t.Errorf("Verify changed the key")
	}
}

func TestNegateG1(t *testing.T) {
	// The curve generator is (1, 2); its negative is (1, p-2).
	g := append(field(1), field(2)...)
	neg, ok := negateG1(g)
	if !ok {
		t.Fatalf("generator refused")
	}
	want := unhex("0000000000000000000000000000000000000000000000000000000000000001" +
		"30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd45")
	if !bytes.Equal(neg, want) {
		t.Errorf("negate(G) = %x, want %x", neg, want)
	}
	back, ok := negateG1(neg)
	if !ok || !bytes.Equal(back, g) {
		t.Errorf("negating twice did not give the point back")
	}

	inf := make([]byte, G1Size)
	negInf, ok := negateG1(inf)
	if !ok || !bytes.Equal(negInf, inf) {
		t.Errorf("the point at infinity must be its own negative")
	}

	tooBig := append(field(1), baseModulus...)
	if _, ok := negateG1(tooBig); ok {
		t.Errorf("y = p was accepted")
	}
	tooBig = append(append([]byte(nil), baseModulus...), field(2)...)
	if _, ok := negateG1(tooBig); ok {
		t.Errorf("x = p was accepted")
	}
}

func TestLess(t *testing.T) {
	if !less(field(1), field(2)) || less(field(2), field(1)) || less(field(2), field(2)) {
		t.Errorf("less is wrong on small numbers")
	}
	hi := make([]byte, FieldSize)
	hi[0] = 1
	if !less(field(1<<63), hi) || less(hi, field(1<<63)) {
		t.Errorf("less is wrong across bytes")
	}
}

func TestKeyShape(t *testing.T) {
	vk := testKey()
	if !vk.WellFormed() {
		t.Fatalf("the real key is reported as malformed")
	}
	if vk.NumInputs() != 5 {
		t.Errorf("NumInputs = %d, want 5", vk.NumInputs())
	}
}

// A key with a point that is not on the curve must never verify anything.
//
// This guards a real trap: when Gno's curve functions are given a bad point
// they return an EMPTY slice, not nil. A check written as "== nil" misses it,
// and the missing point is then read as "nothing to add", so the public
// input it belongs to stops counting. Here that would let a proof for
// "does not meet" pass as "meets".
func TestVerifyRefusesKeyWithBadPoint(t *testing.T) {
	vs := vectors()
	doesNotMeet := vs[1] // a real proof whose first input (meets) is 0

	bad := testKey()
	bad.IC[1] = append(field(1), field(1)...) // (1, 1) is not on the curve

	// With the bad key, the honest inputs must be refused.
	if Verify(bad, doesNotMeet.proof, doesNotMeet.inputs) {
		t.Errorf("a key with a bad IC point verified a proof")
	}
	// And the same proof must not pass with meets changed to 1.
	lie := cloneInputs(doesNotMeet.inputs)
	lie[0] = field(1)
	if Verify(bad, doesNotMeet.proof, lie) {
		t.Errorf("a key with a bad IC point let a changed input through")
	}

	for i := range bad.IC {
		k := testKey()
		k.IC[i] = append(field(2), field(2)...)
		if k.Valid() {
			t.Errorf("Valid accepted a key whose IC[%d] is off the curve", i)
		}
		for _, v := range vs {
			if Verify(k, v.proof, v.inputs) {
				t.Errorf("IC[%d] off the curve: %s verified", i, v.name)
			}
		}
	}

	k := testKey()
	k.Alpha = append(field(1), field(1)...)
	if k.Valid() {
		t.Errorf("Valid accepted a key whose alpha is off the curve")
	}
	k = testKey()
	k.Gamma = make([]byte, G2Size)
	k.Gamma[G2Size-1] = 1
	if k.Valid() {
		t.Errorf("Valid accepted a key whose gamma is off the curve")
	}
	if !testKey().Valid() {
		t.Errorf("Valid refused the real key")
	}
}

// The curve functions report failure with an empty slice. Pin that down so a
// change in Gno's behaviour is noticed here first.
func TestCurveFailureIsAnEmptySlice(t *testing.T) {
	offCurve := append(field(1), field(1)...)
	if _, ok := g1Add(offCurve, make([]byte, G1Size)); ok {
		t.Errorf("g1Add accepted a point off the curve")
	}
	if _, ok := g1Mul(offCurve, field(5)); ok {
		t.Errorf("g1Mul accepted a point off the curve")
	}
	gen := append(field(1), field(2)...)
	sum, ok := g1Add(gen, make([]byte, G1Size))
	if !ok || !bytes.Equal(sum, gen) {
		t.Errorf("G + infinity should be G")
	}
	if _, ok := g1Add(gen[:63], gen); ok {
		t.Errorf("g1Add accepted a short point")
	}
	if _, ok := g1Mul(gen, field(5)[:31]); ok {
		t.Errorf("g1Mul accepted a short scalar")
	}
}

func TestInField(t *testing.T) {
	one := make([]byte, FieldSize)
	one[FieldSize-1] = 1
	if !InField(make([]byte, FieldSize)) || !InField(one) {
		t.Fatal("0 and 1 are field elements")
	}
	// The largest field element is the modulus minus one.
	top := append([]byte(nil), scalarModulus...)
	top[FieldSize-1]--
	if !InField(top) {
		t.Fatal("modulus - 1 is a field element")
	}
	if InField(scalarModulus) {
		t.Fatal("the modulus itself is not a field element")
	}
	all := bytes.Repeat([]byte{0xff}, FieldSize)
	if InField(all) {
		t.Fatal("a number above the modulus is not a field element")
	}
	if InField(nil) || InField(one[1:]) || InField(append([]byte{0}, one...)) {
		t.Fatal("only 32-byte values are field elements")
	}
}
