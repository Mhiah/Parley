# Parley

**Post what you want with your limit sealed, take sealed offers, and let one zero-knowledge proof pick the best. The limit and the offers that lose are never shown.**

Programmable intents and privacy, using ZK. Parley is built on Gno.land for the Gnome Tavern Hackathon. The programs are live on the Onyx testnet, the whole flow has been run there with real proofs, and there is a website where every step is done from a wallet, with the proofs made in the browser: **[parley-olive.vercel.app](https://parley-olive.vercel.app)**.

![The Parley home page: the headline beside three sealed offers, with live numbers read from the chain](docs/img/home.png)

## The problem

In any negotiation, the side that shows its number first loses.

- A client who posts a budget of 500 gets quotes of 490, whatever the job is worth.
- A trader who shows the worst rate they would accept gets exactly that rate.
- A buyer who names a ceiling price pays the ceiling.

A public chain makes this worse. Every number sits in the open for good, including the offers that lost. A supplier who quotes on chain is handing their price list to every competitor.

So people take the negotiation off chain, into private messages, where nothing can be checked and nobody is bound by what they said.

## The idea

Keep the negotiation on chain, and hide the numbers.

1. The person who wants something posts a request, an intent, with their limit sealed. Only a seal goes on chain.
2. Other people send sealed offers.
3. When the request closes, one zero-knowledge proof shows which offer is best and whether it meets the hidden limit.

The winner and the winning amount become public, because the payment needs them. Nothing else does: not the limit, and not any offer that lost.

The conditions on a request are small Gno programs. One decides how things are sealed and checks the proofs. Others decide who may offer. A request names the ones it uses, and anyone can write and register a new one.

## Who it is for

Anyone who negotiates and loses when the other side sees their limit. It is one program with five request types:

| Type | Who uses it | The hidden limit |
|---|---|---|
| Job | Freelancers and clients | The most the client will pay |
| Swap | P2P traders | The worst rate the owner will take |
| Supplies | Buyers and suppliers | The buyer's ceiling price |
| Computing | AI builders buying computing | The most they will pay for the hours |
| Other | Anything else | Whatever the owner seals |

Every request points one of two ways. If the owner is **paying**, the lowest offer is best and it meets the limit when it is at or below it. If the owner is **receiving**, the highest offer is best and it meets the limit when it is at or above it.

## How a request goes

Take Ada, who wants a logo and will pay at most 5 GNOT.

1. **Post.** Ada posts the request and seals her limit of 5 GNOT. She puts down a deposit. A public key goes on chain with the seal; offers will later be locked to it.
2. **Offer.** Three designers each send one sealed offer with a deposit: 4.2, 3.1 and 4.9 GNOT. Nobody can read a sealed offer, Ada included.
3. **Hand over.** Once offers close, each designer hands Ada a locked copy of their offer, with a proof that the copy holds what is behind their seal. Only Ada can read it. Nothing can be handed over while offers are still open, so Ada cannot read one offer and tell a friend what to beat.
4. **Close.** Ada's device reads the three offers and makes one proof: the best offer is the one in slot 1, its amount is 3.1 GNOT, and it meets her sealed limit. The program checks the proof. The 3.1 GNOT offer wins.
5. **Settle.** Ada locks 3.1 GNOT in the program. When the work is done she releases it, and both deposits come back.

At the end, the chain shows that slot 1 won at 3.1 GNOT. It never shows 4.2, 4.9 or 5.

If the best offer had not met the limit, Ada's proof would say only that. No winner, no amount, nothing about any offer.

## What stays hidden

| What | Who can see it |
|---|---|
| The owner's limit | Nobody, ever |
| An offer, while offers are open | Nobody, the owner included |
| An offer, after it is handed over | The owner only |
| The amounts of the offers that lost | The owner only. Never public |
| The winning amount | Everyone, once the request is closed |
| Anything, when there is no deal | Nobody. The proof says only that the best offer did not meet the limit |
| Who posted and who offered | Everyone. Addresses are public |

## The two proofs

Both are Groth16 proofs over the BN254 curve, written in Circom and checked inside a Gno realm.

| | Sealed offer | Best offer |
|---|---|---|
| Who makes it | Each filler, when handing over | The owner, once, at closing |
| What it proves | The locked copy holds exactly the amount and salt behind the seal, and only the owner's key can read it | Which of up to 32 sealed offers is best, and whether it meets the sealed limit |
| What it shows | Nothing | The winner and its amount when there is a deal. Nothing when there is not |
| Circuit | `circuits/sealed_offer.circom` | `circuits/best_offer.circom` |
| Constraints | 8,240 | 21,882 |
| Public values | 8 | 38 |
| Time to make | about 1.1 s | about 1.6 s |
| Gas to check, on Onyx | about 35 million | about 41 to 43 million |

The times were measured in Node on a two-core machine. They have not been measured in a browser yet.

**How sealing works.** A seal is `Poseidon(value, salt)`. The salt is random, so the same amount sealed twice gives two unrelated seals.

**How locking works.** A filler locks their amount and salt to the owner's key on the Baby Jubjub curve, ElGamal-style: they pick a fresh secret `r`, publish `R = r·G`, and add a hash of the shared point `r·(8·ownerKey)` to each value. The owner gets the same shared point from `R` and their secret key. The proof shows the locked copy was made this way from the values behind the seal.

**How closing works.** The owner's proof takes every handed-over offer as a private input, checks each against its seal on chain, and finds the best one. Ties go to the offer sent first. The seals are public inputs, so the owner cannot leave an offer out, add one, or change one.

**Each proof is tied to its place.** A hand-over proof is bound to the chain, the realm, the request and the filler's address. A closing proof is bound to the chain, the realm and the request. A proof copied from anywhere else is refused.

**The checker.** `gno/p/groth16` is a general Groth16 checker for Gno, using Gno's built-in BN254 functions. Other realms can import it. It checks every point of a verifying key before the key is used, and it treats an empty result from a curve function as a failure.

## Rules are Gno programs

A rule is a realm. It registers itself with Parley once, under its own path, so a rule's name is also where its code can be read. A registered rule can never be replaced.

**Privacy rules** decide how limits and offers are sealed, and check the proofs. A privacy rule is three checks:

| Check | Asked when | The question |
|---|---|---|
| Post | A request is posted | Are this sealed limit and this owner key well made? |
| Hand over | A filler hands over an offer | Does the locked copy hold what is behind the seal? |
| Close | The owner closes | Is the owner's claim about the best offer proven? |

`gno/r/zkprivacy` is the privacy rule described above. Someone with a different scheme writes their own and registers it; Parley does not need to change.

**Offer rules** answer one question: may this person send an offer on this request? A request can name up to four, and all must agree.

| Rule | What it allows |
|---|---|
| `gno/r/approved` | Only people the owner has put on their list |
| `gno/r/trackrecord` | Only people who have finished at least so many paid deals on Parley. The count is read from Parley itself |

Writing a new offer rule takes a few lines:

```go
package regulars

import "gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley"

func init(cur realm) {
	parley.RegisterOfferRule(cross(cur), Check)
}

// Only people with three or more finished deals may offer.
func Check(q parley.OfferQuery) bool {
	return parley.Completed(q.Filler) >= 3
}
```

A rule is given plain values only. It gets no way to call back into Parley's entry points, and every entry point refuses to run while a rule is being asked.

## Swaps settle in one transaction

A swap request can name a token and an amount of it. Those two are public. The price in GNOT is the sealed part.

Such a swap settles in one step, whichever side holds the token, and neither side has to trust the other.

**The owner pays GNOT and the winner brings the token.** After closing, the owner locks the payment. The winner then sends one transaction with three calls:

1. get the token
2. approve Parley to take it
3. `Deliver`

Parley takes the token, credits it to the owner and credits the payment to the winner, all inside `Deliver`. If the winner never delivers, the owner gets the payment back along with the winner's deposit.

**The owner holds the token and the winner pays GNOT.** The owner's tokens are locked in Parley when the request is posted; approving and posting go in one transaction. After closing, the winner's payment hands them the tokens in the same call. However the request ends without a deal, the tokens go back to the owner.

**One bad call keeps nothing.** A Gno transaction can carry several calls, and they all happen or none do. On the testnet, a delivery that approved too little was refused, and the faucet call before it in the same transaction was undone as well.

**The script version.** `gno/scripts/settle_swap` is the same settlement written as one Gno script. A script can read the chain and decide, which a list of calls cannot. It runs on a local chain. The Onyx testnet accepts scripts from one approved address only, so there the several-calls transaction is the one to use.

`gno/r/testtoken` is a token with no value and a faucet, for trying swaps on a testnet.

## Money and deposits

Payments and deposits are in GNOT. Coins enter Parley only in a direct call from a user, and leave only when the person they are owed to withdraws them. Tokens are handled the same way, with separate books for each token.

Two rules always hold, and the tests check them after every step:

- GNOT locked in requests plus GNOT owed equals the GNOT Parley holds.
- For each token, the same.

Deposits are what keep each side honest:

| If this happens | Then |
|---|---|
| A filler never hands over their offer | Their deposit goes to the owner |
| The owner never posts the closing proof | The owner's deposit is shared among the fillers who handed over |
| The payer never locks the payment | The payer's deposit goes to the other side |
| The winner of a swap never delivers | The owner gets the payment back, with the winner's deposit |
| Everyone does their part | Every deposit comes back |

## Safety

| What someone might try | What stops it |
|---|---|
| The owner names a friend's worse offer as the winner | The closing proof is refused |
| The owner claims there is no deal when there is one | The closing proof is refused |
| The owner moves the limit after seeing the offers | The limit was sealed at posting, and the proof is checked against that seal |
| The owner leaves an offer out, or adds one | Every seal is a public input of the proof |
| The owner reads offers early and tips off a friend | Nothing can be handed over until offers close |
| A filler hands over a copy that does not match their seal | The hand-over proof is refused |
| Someone copies another filler's offer or proof | Each proof is bound to one filler on one request |
| The owner posts a key that no offer can be locked to, to collect deposits | The privacy rule refuses the key at posting. It must be on the curve and not one of the 8 weak points |
| A rule calls back into Parley while it is being asked | It is given no way to, and every entry point refuses during a rule check |
| A call carries coins through another realm or a script | Refused. Coins must come in a direct call from a user |
| A token that misbehaves | Each token has its own books. Nothing that ends a request calls a token's code |
| Text in a request that tries to break the page | Titles and details are written to the page as plain text |

## Limits, stated plainly

- **The owner reads every offer that is handed over.** Offers are hidden from the public and from other fillers, not from the owner.
- **No deal still says one thing:** the best offer did not meet the limit.
- **Addresses are public.** Everyone can see who posted and who offered.
- **There is no judge.** For work done off chain, the payer releases the payment, or the payee refunds it. If the payer goes silent, the payee can claim it after the deadline. Parley cannot tell whether a logo was good.
- **A key kept on a device is weaker than a wallet app.** It sits in the browser, locked with a password, and anything that can run in the page while it is unlocked could use it. The site says so when the key is made. It is meant for test coins and small amounts.
- **The proving keys are for a testnet.** They came from a setup run on one machine. Whoever runs such a setup could forge proofs. Real funds need a setup run by several independent people.
- **The curve.** BN254 is the curve Gno has built in. It is estimated to give about 100 bits of security, below the 128 bits usually aimed for.
- **A request is only as trustworthy as the rules it names.** A rule is code chosen by the owner. Read it before relying on it.
- **A token is only as trustworthy as its own program,** which can mint and burn.
- **The track record shows that deals were paid, not who is honest.** Two people working together can build a count with small deals.
- **A request takes at most 32 offers.**
- **Scripts are refused on the Onyx testnet** for ordinary accounts, so the script version of settlement has only been run on a local chain.

## Results

### Tests

| What | Tests | Result |
|---|---|---|
| Proof checker, `gno/p/groth16` | 14 | passed |
| Main program, `gno/r/parley` | 53 | passed |
| Privacy rule, `gno/r/zkprivacy`, against real proofs | 15 | passed |
| Approved fillers, `gno/r/approved` | 5 | passed |
| Track record, `gno/r/trackrecord`, with real deals run through Parley | 5 | passed |
| Test token, `gno/r/testtoken` | 5 | passed |
| Sealed offer circuit | 21 | passed |
| Best offer circuit | 34 | passed |
| Whole request, off chain, and the helper code | 6 | passed |
| Both circuits, randomised | 16 | passed |
| Small circuit kept as test data for the proof checker | 20 | passed |
| Website's own sealing, locking and stage code, against the helper code above | 11 | passed |
| Website: what is saved on a device, what is sent to the chain, what a person is told | 22 | passed |
| Whole requests through the website in a real browser, on a local chain | 32 checks | passed |
| A whole request owned from a phone-sized screen with the key kept on the device | 18 checks | passed |

One of the best-offer tests compares the circuit with a second way of getting the answer, written differently on purpose, over 300 random requests.

Six of the main program's tests are randomised. Between them they run 860 made-up requests, with 1 to 32 offers each, some never handed over, some paid and some abandoned by the payer. After every call they check that what the program holds equals what is locked in requests plus what it owes. They check that the recorded winner is the best handed-over offer, and the earlier one on a tie. At the end everyone withdraws, and the program must be left holding nothing, with coins in equal to coins out. One of them tries more than 1,000 wrong closing claims, and every one must be refused. The numbers come from a fixed seed, so a failure can be run again.

The randomised circuit tests run 150 offers from 1 to the largest amount, then 150 more spoiled in 8 different ways and 60 with amounts out of range; the circuit refuses every one. They run 300 requests with amounts and limits across the whole range against the plain answer. They run 400 requests where the owner changes an offer or leaves one out, and no proof can be made for any. They check that offers in a different order give the same deal, that a worse offer added changes nothing and a better one always wins, and that numbers written into an empty slot never change the answer. 16 real proofs are made: none checks for another offer or request (120 tries), and changing any single public value stops a proof checking (308 tries).

The website's tests do the same for the code that runs on a person's device: 5,000 random requests, people and moments to check that each task is offered only to the person and at the time the program accepts; 2,000 random amounts written and read back; 160 tampered locked offers, all caught; and checks that a limit, a price, a recovery phrase and a password never appear in what is sent or saved in the clear.

The main program's tests use a plain stand-in for the privacy rule, with the same three checks and nothing hidden, so every path can be run without making proofs. The real rule is tested in its own realm with real proofs.

### The whole flow on the Onyx testnet

`circuits/scripts/e2e.js` runs whole requests against a live chain with real proofs and checks every step. On 11 December 2026 it passed on the Onyx testnet against the test copy:

- **A job.** Hidden limit of 5 GNOT; three sealed offers; three hand-overs; one closing proof; the winner paid 3.1 GNOT; everyone withdrew. Afterwards neither losing amount, nor the limit, appeared anywhere on chain.
- **A swap where the winner delivered the token,** in one transaction of three calls.
- **A swap where the owner locked the token,** settled by the winner's payment in one transaction.
- **Both offer rules,** alone and together.
- **The books.** GNOT balanced at the end, and Parley held no tokens.

These were tried on the way, and each was refused:

- a request with a weak owner key
- a second offer from the same filler
- a hand-over while offers were still open
- a locked copy holding a different amount
- one filler sending another's locked copy and proof
- the owner naming a worse offer as the winner
- the owner naming a lower winning amount
- the owner claiming there was no deal
- a closing sent by someone other than the owner
- a delivery before the payment was locked
- a transaction that approved too little, twice; nothing from either was kept
- a payment below the winning amount
- an offer from someone not approved, or with no finished deal

That run was against an earlier test copy, where you can still see those requests: [requests 1 to 3](https://onyx.testnets.gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parleytest/parley).

### The whole flow through the website

`web/test/browser_e2e.py` drives the website in a real browser (Chrome), on a local chain running the same programs. Four people each get their own browser profile and their own wallet: an owner and three fillers. The wallet is a stand-in that follows the Adena wallet's documented requests and answers and signs with throwaway test keys, so the site's own wallet code runs unchanged. On 12 December 2026 all 32 checks passed:

- **Posting.** A job, a swap where the winner delivers the token, and a swap where the owner's tokens are locked when posting (faucet, approval and post as one transaction of three calls). A secret file downloads on posting.
- **Sealed offers.** Seven, through the page. The owner sees none of them while offers are open; a filler sees only their own.
- **An offer rule.** The owner approves one person on the Rules page; someone else's offer is refused, and the page says why in the program's own words.
- **Hand-overs.** Seven, each with a proof made in that filler's browser. All seven took 12 seconds together, transactions included.
- **The owner's secret.** With the browser's storage cleared, the owner cannot read offers or close, and is told why. Restoring the downloaded file brings it back.
- **Closing.** The owner sees the three amounts, read on their own device, and closes with one proof made in the browser (about 3 seconds, transaction included). The public page then shows the winner and 3.1 GNOT, and neither losing amount nor the limit. The chain's own data holds neither.
- **Settling.** The job is paid and released. One swap settles by the winner's delivery in one transaction, the other by the winner's payment.
- **Withdrawing.** GNOT and tokens together in one transaction, and Parley's books balance.
- **A phone-sized screen.** Home, request, post and rules fit 390 pixels with no sideways scrolling.
- **The deploy page.** All six programs put on chain from a wallet, under that wallet's own address; the new copy answers and its rules registered themselves.

The same run was repeated on 14 December 2026 after the site's look changed, without the deploy step, and all 31 checks passed.

### A whole request with the real wallet

The run above uses a stand-in wallet. On 14 December 2026 the real Adena wallet took one request from posting to payment on the live site, against the live programs on the Onyx testnet:

1. **Posted** from Adena: a job, "Logo for a bakery", with a sealed limit of 5 GNOT and a 2 GNOT deposit. The secret file downloaded.
2. **Three sealed offers** came from three other addresses: 4.2, 3.1 and 4.9 GNOT. The chain showed three offers and no amounts.
3. **Handed over** after the offer time ended, each with its own proof.
4. **Closed** from Adena with one proof made in that browser. The owner's page showed the three amounts; the chain recorded only the winner and 3.1 GNOT.
5. **Locked and released** from Adena: 3.1 GNOT went into Parley and then to the winner.

Read back from the chain afterwards: request 1 is settled at 3.1 GNOT, the two amounts that lost are nowhere on chain, and Parley's books balance (it owed 6.6 GNOT and held 6.6 GNOT before the withdrawals, and both figures fell together as people withdrew).

![A settled request as everyone sees it: the limit is a sealed bar, and only the winner and the winning amount are shown](docs/img/request.png)

The picture is request 2 on the live copy, seen without a wallet. The limit stays a sealed bar, and the two offers that lost appear nowhere.

This run also found a flaw in the form, since fixed: a number pasted with a hidden character was refused, and the note in red stayed after the box was corrected.

### Two wallets, and phones

Adena is a browser extension, and it does not run on a phone. So the website offers a second wallet: **a key kept on this device.**

- The site makes a 12-word recovery phrase in the browser and shows it once, to be written down.
- The phrase is locked with a password the person chooses (PBKDF2, then AES-GCM), and only the locked form is saved in the browser. The password is asked for again after every reload, at the first signature.
- Before the key signs anything, the page shows the transaction: each call, the coins sent with it, and the fee. Nothing is sent without a press on "Sign and send".
- Signing uses the Gno team's own libraries, `gno-js-client` and `tm2-js-client`. They are loaded only when this wallet is used.
- Both wallets send exactly the same calls, so a request can mix them freely.

`web/test/device_e2e.py` runs a whole request this way on a local chain: the owner is on a phone-sized screen with no Adena, and three people on Adena send the offers. On 15 December 2026 all 18 checks passed: making and restoring a key, refusing a made-up phrase, saving only the locked form, showing the phrase again only with the right password, cancelling a transaction, posting, reading the offers after a reload, closing with a proof made on that screen, paying, releasing and withdrawing.

On the public testnet, a fresh device key sent one sealed offer on request 3 from a phone-sized browser on the same day.

The same day a real phone did it on the public testnet, with no wallet app. The key was made in the phone's browser, request 7 (supplies) was posted from it, three sealed offers came from other keys, and the phone read them, made the closing proof, locked 3.4 GNOT and released it. The settlement was on chain about two minutes after the offer time ended, hand-overs included. The time the proof alone took on the phone was not measured.

### Gas on the Onyx testnet

The testnet charges 1 ugnot for every 1,000 gas. The table lists the gas each step used and the fee for that gas.

**It is not the whole cost.** On top of gas, the chain locks a storage deposit of 100 ugnot for every byte of new data a step writes, taken from the sender. Measured from wallet balances on the live copy:

- The owner of request 1 spent about 1.3 GNOT in fees and storage deposit across posting, closing, locking, releasing and withdrawing (14 December 2026, real Adena wallet).
- Releasing request 2 took 0.66 GNOT from its owner (15 December 2026), and was refused while that account held 0.53 GNOT.

The website also asks for more gas than a step uses, to be safe, and pays 2 ugnot per 1,000 on what it asks for. Per-step storage figures have not been measured yet, and the site's gas settings have not been tightened.

| Step | Gas | Fee |
|---|---|---|
| Post | about 15.5 million | about 0.016 GNOT |
| Offer | about 8 million | about 0.008 GNOT |
| Hand over, with its proof | about 35 million | about 0.035 GNOT |
| Close, with its proof | about 41 to 43 million | about 0.043 GNOT |
| Lock the payment | about 7 million | about 0.007 GNOT |
| Release | about 9 million | about 0.009 GNOT |
| Deliver a token: three calls, one transaction | about 19.5 million | about 0.02 GNOT |

## Live deployment (testnet)

Website: **[parley-olive.vercel.app](https://parley-olive.vercel.app)**. Use the [Adena](https://adena.app) wallet on a computer, switched to the Onyx testnet, or a key kept on the device, which also works on a phone.

Network: Onyx testnet, chain id `onyx-1`.

| Program | Path on chain |
|---|---|
| Main program | [`gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley`](https://onyx.testnets.gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley) |
| Privacy rule | [`…/parley/zkprivacy`](https://onyx.testnets.gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/zkprivacy) |
| Approved fillers | [`…/parley/approved`](https://onyx.testnets.gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/approved) |
| Track record | [`…/parley/trackrecord`](https://onyx.testnets.gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/trackrecord) |
| Test token | [`…/parley/testtoken`](https://onyx.testnets.gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/testtoken) |
| Proof checker | [`gno.land/p/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/groth16`](https://onyx.testnets.gno.land/p/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley/groth16) |

All six were put on chain on 14 December 2026 from an Adena wallet, through the website's own deploy page: the wallet showed each program and signed it, and no key left the wallet. The programs live under that wallet's address, `g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp`.

The code files in this repo's `gno` folder are the files on chain. On the same day each of the 17 was read back from the chain and compared with the repo, and all 17 were identical.

**Requests on the live copy.** As of 15 December 2026 it holds seven requests, all posted through the website:

| Request | Kind | Posted from | State |
|---|---|---|---|
| 1. Logo for a bakery | Job | The Adena wallet | Settled at 3.1 GNOT |
| 2. Translate a product page into French | Job | A test key | Settled at 2.2 GNOT |
| 3. Landing page for a clinic | Job | A test key | Taking offers until 22 December, 4 sealed offers, one of them from a key kept on a device |
| 4. 200 bags of cement, delivered to Ikeja | Supplies | A test key | Taking offers until 22 December, 2 sealed offers |
| 5. 40 GPU hours for a fine-tune | Computing | A test key | Taking offers until 22 December, 2 sealed offers |
| 6. Flyer for a football viewing night | Job | A key kept on a phone | Taking offers until 17 December |
| 7. 50 packs of printer paper, delivered to Yaba | Supplies | A key kept on a phone | Settled at 3.4 GNOT |

Requests 2 to 5 and nearly every offer came from throwaway test keys, to give the site something to show. They are real transactions on the testnet, and they are not real customers. After request 7 settled, Parley's books read: 4.8 GNOT held in open requests, 5.9 GNOT owed in credits, 10.7 GNOT at its address.

![The open requests on the live copy](docs/img/requests.png)

An earlier test copy, put up from a throwaway key on 11 December while building, is still at [`gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parleytest/parley`](https://onyx.testnets.gno.land/r/g15hukngnyq3n6fyzsty4ajn5jg2c5u8tga5q55e/parleytest/parley). The command-line run described above was against that copy.

## Status

| Part | State |
|---|---|
| Circuits, keys and helper code | Done |
| Main program, privacy rule, two offer rules, test token | Done, tested, live on the Onyx testnet |
| Swaps settled in one transaction, and the script version | Done |
| Whole flow on the Onyx testnet | Passed |
| Library for other builders | The proof checker `gno/p/groth16` can be imported now. Nothing else is packaged yet |
| Website | Live at [parley-olive.vercel.app](https://parley-olive.vercel.app). Tested end to end in a browser on a local chain. The real Adena wallet has put all six programs on chain through it and taken a whole request from posting to payment |
| Deployment on the Onyx testnet | Done, from an Adena wallet through the deploy page |
| Deployment on mainnet | Next, from the same wallet. The hackathon's organisers send the GNOT for it to builds that pass their review. The organisers announced that from 15 December 2026 mainnet publishes a new program by itself once it passes the chain's automatic check; before that an approver had to enable each one |
| Demo video | Being made |

## Repository layout

```
circuits/
  sealed_offer.circom      the filler's proof
  best_offer.circom        the owner's closing proof
  keys/                    proving and verifying keys for both (testnet only)
  lib/parley.js            seal, lock, read and prove; used by the tests and
                           the end-to-end run
  scripts/
    build.sh               compile the circuits and make new keys
    make_gno_key.js        write the privacy rule's key file from keys/
    make_vectors.js        write real proofs as test data for the privacy rule
    e2e.js                 run whole requests against a live chain
  test/                    circuit and helper tests
  checker-test/            a small circuit kept as test data for the checker
gno/
  p/groth16/               Groth16 proof checker, importable by any realm
  r/parley/                the main program
  r/zkprivacy/             the privacy rule: checks both proofs
  r/approved/              offer rule: approved fillers
  r/trackrecord/           offer rule: track record
  r/testtoken/             a token with no value, for trying swaps
  scripts/settle_swap/     swap settlement as one Gno script
web/
  src/config.js            the network and the programs' paths, in one place
  src/core/zk.js           seal, lock, read and prove, for the browser
  src/core/chain.js        reads the chain straight from the browser
  src/core/wallet.js       builds each transaction and hands it to the wallet
  src/core/actions.js      every action as the transaction it becomes
  src/core/stage.js        where a request stands and what it waits for
  src/core/secrets.js      limits and prices kept on the device, with a copy
  src/pages/               home, post, request, your desk, rules, deploy
  test/core.test.mjs       checks the browser code against circuits/lib
  test/browser_e2e.py      whole requests through the site in a real browser
  test/fake_wallet.py      the stand-in wallet the browser test uses
```

## Run it

You need Node (version 22 was used here) and the Gno tools (`gno`, `gnokey`, `gnodev`) built from the Gno repository at tag `v1.8.1`.

**Circuit and helper tests**

```bash
cd circuits
npm install
npm test
```

The tests use the keys in `circuits/keys`. `npm run build` makes new keys; if you run it, also run `node scripts/make_gno_key.js` and `node scripts/make_vectors.js`, and redeploy the privacy rule.

**Gno tests**

Fetch each program's dependencies from the testnet once, then run the tests:

```bash
cd gno
for d in p/groth16 r/parley r/zkprivacy r/approved r/trackrecord r/testtoken; do
  (cd $d && gno mod download -remote-overrides gno.land=https://rpc.onyx.testnets.gno.land:443)
done
gno test ./p/groth16 ./r/parley ./r/zkprivacy ./r/approved ./r/trackrecord ./r/testtoken
```

**The whole flow on a local chain**

Start a chain with the programs loaded:

```bash
cd gno
NS=g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp
gnodev local -no-watch -empty-blocks -empty-blocks-interval 1 \
  -paths "gno.land/p/$NS/parley/groth16,gno.land/r/$NS/parley,gno.land/r/$NS/parley/zkprivacy,gno.land/r/$NS/parley/approved,gno.land/r/$NS/parley/trackrecord,gno.land/r/$NS/parley/testtoken" .
```

Make four keys with empty passwords, fund them, and run:

```bash
cd circuits
P=gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley
PARLEY=$P RULE=$P/zkprivacy TESTTOKEN=$P/testtoken SCRIPTS=1 \
APPROVED=$P/approved TRACKRECORD=$P/trackrecord \
OWNER=owner@/path/to/keys FILLERS=f1@/path/to/keys,f2@/path/to/keys,f3@/path/to/keys \
node scripts/e2e.js
```

The top of `circuits/scripts/e2e.js` lists every setting, including the ones for running it against a testnet.

**The website**

```bash
cd web
npm install
npm test          # the browser code against the helper code; needs npm install in circuits/ first
npm run dev       # the site, reading Parley on the Onyx testnet
```

`VITE_NETWORK=local npm run dev` points it at a local chain started as above. People use it with the [Adena](https://adena.app) wallet. Nothing runs on a server: the site reads the chain from the browser, seals and proves in the browser, and the wallet signs.

**The whole flow through the website**

With the local chain running and four funded keys with empty passwords:

```bash
cd web
VITE_NETWORK=local npm run build && npx vite preview --port 4173 &
pip install playwright
KEYS=/path/to/keys NAMES=owner,f1,f2,f3 \
PARLEY=gno.land/r/g127ql8prjxl0zkycdzyseqcvj4eaejj5pnncprp/parley \
python3 test/browser_e2e.py
```

It needs Chrome; `CHROME=/path/to/chrome` says where. `DEPLOY=1` also runs the deploy page, and `SHOTS=/some/folder` saves a picture of each screen.

## Networks

| Network | Chain id | RPC | Web |
|---|---|---|---|
| Onyx testnet | `onyx-1` | `https://rpc.onyx.testnets.gno.land:443` | `https://onyx.testnets.gno.land` |

## Built with

- [Gno](https://gno.land): the realms, the rule system and the proof checker
- [Circom](https://docs.circom.io) and [circomlib](https://github.com/iden3/circomlib): the two circuits
- [snarkjs](https://github.com/iden3/snarkjs): proving keys and proofs
- Poseidon, Baby Jubjub and Groth16 over BN254

## Built by

[Mhiah](https://github.com/Mhiah), a solo developer based in Lagos, Nigeria.

## Licence

Parley's own code is under the [MIT licence](LICENSE).

Two of the libraries it uses, circomlib and snarkjs, are under GPL-3.0 and keep their own licences. The circuits include circomlib's templates, and the website loads snarkjs to make proofs.
