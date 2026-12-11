// This is the script version of settling a swap on Parley: the winner gets
// the token, delivers it and is paid, in one step. If any line fails, none
// of them happened.
//
// It does the same as the three-call transaction the website builds
// (testtoken.Faucet, testtoken.Approve, parley.Deliver), written as one Gno
// program. A script can do more than a list of calls can: it can read what
// is on chain and decide, loop, or stop. That is what an advanced filler or
// a bot would build on.
//
// To run it, set the two constants below and send it with:
//
//	gnokey maketx run -gas-fee 1000000ugnot -gas-wanted 100000000 \
//	  -chainid <chain id> -remote <rpc> <your key> settle_swap.gno
//
// Note for the Onyx testnet: at the time of writing it only accepts scripts
// from one approved address, so there this file is refused with
// "unauthorized". It runs on a local chain (gnodev), and will run on any
// network that accepts scripts from everyone. The three-call transaction
// works everywhere today.
package main

import (
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley"
	"gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parley/testtoken"
)

const (
	// requestID is the swap request you won.
	requestID uint64 = 1
	// tokenAmount is the amount of the token that request asks for, in the
	// token's smallest unit.
	tokenAmount int64 = 250000000
)

func main(cur realm) {
	// Stop early, before anything is done, if the payment is not locked.
	if parley.StatusOf(requestID) != "funded" {
		panic("the owner has not locked the payment for this request")
	}
	// 1. Get the tokens.
	testtoken.Faucet(cross(cur))
	// 2. Let Parley take exactly what the request asks for.
	testtoken.Approve(cross(cur), parley.Address(), tokenAmount)
	// 3. Deliver. Parley takes the tokens and pays out in this same step.
	parley.Deliver(cross(cur), requestID)
}
