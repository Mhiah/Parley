package parley

// Direction says which way the owner's limit points.
const (
	// Paying: the owner pays. The lowest offer is best, and an offer meets
	// the limit when it is at or below it.
	Paying = 0
	// Receiving: the owner is paid. The highest offer is best, and an offer
	// meets the limit when it is at or above it.
	Receiving = 1
)

// Status of a request.
const (
	StatusOpen      = iota // taking offers, opening them, or waiting for the closing proof
	StatusMatched          // a winner is chosen; waiting for the payer to lock the payment
	StatusFunded           // the payment is locked; waiting for release
	StatusSettled          // the payee was paid
	StatusRefunded         // the payee sent the payment back
	StatusNoDeal           // the best offer did not meet the limit
	StatusNoOffers         // no offer was opened
	StatusExpired          // the owner did not post the closing proof in time
	StatusDefaulted        // the payer did not lock the payment in time
	StatusCancelled        // the owner cancelled before any offer came in
)

var statusNames = []string{
	"open", "matched", "funded", "settled", "refunded",
	"no deal", "no offers", "expired", "defaulted", "cancelled",
}

const (
	denom = "ugnot"

	// MinOwnerDeposit and MinOfferDeposit are the smallest deposits allowed.
	MinOwnerDeposit int64 = 1000000 // 1 GNOT
	MinOfferDeposit int64 = 100000  // 0.1 GNOT
	// MaxDeposit caps a deposit so sums of deposits cannot overflow.
	MaxDeposit int64 = 1000000000000 // 1,000,000 GNOT

	// MaxOffers caps the offers on one request, which caps the work of
	// closing it.
	MaxOffers = 32
	// MaxOfferRules caps the offer rules on one request.
	MaxOfferRules = 4

	MaxTitle   = 80
	MaxDetails = 500
	// MaxSealed and MaxProof cap, in hex characters, what is stored or
	// passed to a limit rule.
	MaxSealed = 128
	MaxProof  = 4096

	// Time windows, in seconds.
	MinWindow      int64 = 60
	MaxOfferWindow int64 = 30 * 24 * 60 * 60
	MaxStepWindow  int64 = 7 * 24 * 60 * 60

	// MaxAmount is the largest offer amount. It keeps amounts inside what
	// the hidden-limit circuit can compare.
	MaxAmount int64 = 1<<62 - 1
)

var kinds = []string{"job", "swap", "supplies", "computing", "other"}

// OfferQuery is what an offer rule is asked. It is declared here, in this
// realm, so that only another realm can write a function that takes it.
type OfferQuery struct {
	RequestID uint64
	Owner     address
	Filler    address
}

// OfferRule answers whether Filler may send an offer on the request.
type OfferRule func(q OfferQuery) bool

// LimitQuery is what a limit rule is asked: "is it proven that Amount does
// (Meets = true) or does not (Meets = false) meet the sealed limit?"
//
// Every field is a plain value, so a rule never holds a reference into this
// realm's state.
type LimitQuery struct {
	RequestID uint64
	Sealed    string // the sealed limit, as the owner posted it (hex)
	Direction int    // Paying or Receiving
	Amount    int64  // the offer being judged
	Context   string // ties a proof to this chain, realm, request and offer (hex, 32 bytes)
	Meets     bool   // the owner's claim
	Proof     string // the owner's proof (hex)
}

// LimitRule answers whether the claim in q is proven.
type LimitRule func(q LimitQuery) bool

// NewOfferQuery and NewLimitQuery build a query. Another realm cannot write
// these structs itself, because they are declared here; a rule's own tests
// use these to make one.
func NewOfferQuery(requestID uint64, owner, filler address) OfferQuery {
	return OfferQuery{RequestID: requestID, Owner: owner, Filler: filler}
}

func NewLimitQuery(requestID uint64, sealed string, direction int, amount int64, context string, meets bool, proof string) LimitQuery {
	return LimitQuery{
		RequestID: requestID,
		Sealed:    sealed,
		Direction: direction,
		Amount:    amount,
		Context:   context,
		Meets:     meets,
		Proof:     proof,
	}
}

type offer struct {
	filler  address
	seal    string // hex sha256, see OfferSeal
	deposit int64  // held by this realm; 0 once returned or lost
	opened  bool
	amount  int64 // known once opened
}

type request struct {
	id         uint64
	owner      address
	kind       string
	title      string
	details    string
	direction  int
	sealed     string
	limitRule  string
	offerRules []string

	ownerDeposit int64 // held by this realm; 0 once returned or lost
	offerDeposit int64 // what each offer must attach
	step         int64 // length of each later window, in seconds

	postedAt   int64
	offerEnd   int64 // offers are taken before this time
	revealEnd  int64 // offers are opened before this time
	proofEnd   int64 // the owner must close before this time
	fundEnd    int64 // set at close: the payer must fund before this time
	confirmEnd int64 // set at funding: after this time the payee may claim

	status  int
	offers  []*offer
	nOpened int
	winner  int   // index into offers, or -1
	amount  int64 // the winning amount
	payment int64 // held by this realm while funded
}

func (r *request) payer() address {
	if r.direction == Paying {
		return r.owner
	}
	return r.offers[r.winner].filler
}

func (r *request) payee() address {
	if r.direction == Paying {
		return r.offers[r.winner].filler
	}
	return r.owner
}

func (r *request) offerOf(filler address) (int, *offer) {
	for i, o := range r.offers {
		if o.filler == filler {
			return i, o
		}
	}
	return -1, nil
}

// best returns the index of the best opened offer, or -1 if none is opened.
// Paying: the lowest amount. Receiving: the highest. On a tie the earlier
// offer wins.
func (r *request) best() int {
	b := -1
	for i, o := range r.offers {
		if !o.opened {
			continue
		}
		if b == -1 {
			b = i
			continue
		}
		if r.direction == Paying && o.amount < r.offers[b].amount {
			b = i
		}
		if r.direction == Receiving && o.amount > r.offers[b].amount {
			b = i
		}
	}
	return b
}
