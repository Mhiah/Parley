package parley

import (
	"chain/runtime"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
)

func itoa(n int64) string  { return strconv.FormatInt(n, 10) }
func utoa(n uint64) string { return strconv.FormatUint(n, 10) }
func isHex(s string) bool {
	if len(s)%2 != 0 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// OfferSeal is what a filler sends as a sealed offer. It is the SHA-256, in
// lowercase hex, of the text
//
//	parley:offer:v1:<request id>:<filler address>:<amount>:<salt>
//
// where salt is 32 random bytes in lowercase hex. The request id and the
// filler's address are part of the text, so a seal copied from someone else
// or from another request can never be opened.
func OfferSeal(requestID uint64, filler address, amount int64, salt string) string {
	text := "parley:offer:v1:" + utoa(requestID) + ":" + filler.String() + ":" + itoa(amount) + ":" + salt
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// closeContext is the value a closing proof must be bound to. It is the
// SHA-256 of
//
//	parley:close:v1:<chain id>:<this realm's path>:<request id>:<offer index>
//
// with the first byte set to zero, so the number is always small enough to
// be a public input of the proof. It ties a proof to one offer on one
// request in this realm on this chain.
func closeContext(requestID uint64, offerIndex int) string {
	text := "parley:close:v1:" + runtime.ChainID() + ":" + selfPath + ":" + utoa(requestID) + ":" + itoa(int64(offerIndex))
	sum := sha256.Sum256([]byte(text))
	sum[0] = 0
	return hex.EncodeToString(sum[:])
}
