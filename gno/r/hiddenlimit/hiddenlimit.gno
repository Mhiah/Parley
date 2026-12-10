// Package hiddenlimit is Parley's limit rule for a limit that stays sealed.
//
// The request owner seals a limit as
//
//	commitment = Poseidon(limit, salt)
//
// and posts only the commitment. At closing, the owner makes a
// zero-knowledge proof (Groth16, over BN254) for the best offer. The proof
// shows whether that offer's amount meets the limit, and shows nothing else:
// not the limit, not the salt.
//
// This realm holds the circuit's verifying key and checks such proofs. It
// keeps no other state and holds no coins.
//
// What a proof is bound to. The public inputs are, in order:
//
//	meets       1 if the amount meets the limit, else 0
//	commitment  the sealed limit posted with the request
//	amount      the offer being judged
//	direction   0 paying (meets when amount <= limit),
//	            1 receiving (meets when amount >= limit)
//	context     a value Parley derives from the chain, its own path, the
//	            request and the offer, so a proof cannot be reused elsewhere
//
// Trust. The key was made by a one-machine setup, which is fine for a
// testnet and not for real funds: whoever ran the setup could forge proofs.
// A launch with real funds needs a setup run by several independent people.
package hiddenlimit

import (
	"encoding/hex"

	"gno.land/p/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/groth16"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
)

// proofSize is A (G1) + B (G2) + C (G1), in bytes.
const proofSize = groth16.G1Size + groth16.G2Size + groth16.G1Size

var vk groth16.VerifyingKey

func init(cur realm) {
	vk = groth16.VerifyingKey{
		Alpha: mustHex(keyAlpha),
		Beta:  mustHex(keyBeta),
		Gamma: mustHex(keyGamma),
		Delta: mustHex(keyDelta),
	}
	for _, p := range keyIC {
		vk.IC = append(vk.IC, mustHex(p))
	}
	// Check every point of the key once, here, so a bad key can never be
	// installed.
	if !vk.Valid() || vk.NumInputs() != 5 {
		panic("hiddenlimit: bad verifying key")
	}
	parley.RegisterLimitRule(cross(cur), Check)
}

func mustHex(s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		panic("hiddenlimit: bad hex in key")
	}
	return b
}

// field returns n as a 32-byte big-endian number.
func field(n uint64) []byte {
	b := make([]byte, groth16.FieldSize)
	for i := 0; i < 8; i++ {
		b[groth16.FieldSize-1-i] = byte(n >> (8 * uint(i)))
	}
	return b
}

// fromHex decodes s if it is exactly size bytes of hex.
func fromHex(s string, size int) ([]byte, bool) {
	if len(s) != 2*size {
		return nil, false
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return nil, false
	}
	return b, true
}

// Check is the limit rule. It reports whether q.Proof proves the claim in q:
// that q.Amount does (q.Meets) or does not (!q.Meets) meet the limit sealed
// in q.Sealed. Anything malformed answers false; it never panics.
func Check(q parley.LimitQuery) bool {
	commitment, ok := fromHex(q.Sealed, groth16.FieldSize)
	if !ok {
		return false
	}
	context, ok := fromHex(q.Context, groth16.FieldSize)
	if !ok {
		return false
	}
	proof, ok := fromHex(q.Proof, proofSize)
	if !ok {
		return false
	}
	if q.Amount < 0 || (q.Direction != parley.Paying && q.Direction != parley.Receiving) {
		return false
	}
	var meets uint64
	if q.Meets {
		meets = 1
	}
	inputs := [][]byte{
		field(meets),
		commitment,
		field(uint64(q.Amount)),
		field(uint64(q.Direction)),
		context,
	}
	p := groth16.Proof{
		A: proof[:groth16.G1Size],
		B: proof[groth16.G1Size : groth16.G1Size+groth16.G2Size],
		C: proof[groth16.G1Size+groth16.G2Size:],
	}
	return groth16.Verify(vk, p, inputs)
}

// Render explains what this realm is.
func Render(_ string) string {
	return "# Parley hidden-limit rule\n\n" +
		"This realm checks zero-knowledge proofs about a sealed limit. " +
		"A proof shows whether an offer meets the limit and shows nothing else.\n\n" +
		"It holds the circuit's verifying key and no coins.\n\n" +
		"**Testnet key.** The key comes from a one-machine setup. Do not use it for real funds.\n"
}
