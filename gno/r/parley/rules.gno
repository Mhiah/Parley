package parley

import (
	"chain"
	"strings"
)

// A rule is registered under the path of the realm that registers it, so a
// rule's name is also where its code can be read. A path is registered once
// and cannot be replaced.

func ruleCaller(cur realm) string {
	caller := cur.Previous()
	path := caller.PkgPath()
	if caller.IsUser() || path == "" || strings.Contains(path, "#") || !strings.Contains(path, "/r/") {
		panic("only a realm can register a rule")
	}
	return path
}

// RegisterOfferRule registers the calling realm's offer rule.
func RegisterOfferRule(cur realm, fn OfferRule) {
	enter()
	refuseCoins()
	path := ruleCaller(cur)
	if fn == nil {
		panic("rule is nil")
	}
	if offerRules.Has(path) {
		panic("this realm already registered an offer rule")
	}
	offerRules.Set(path, fn)
	chain.Emit("OfferRuleRegistered", "rule", path)
}

// RegisterLimitRule registers the calling realm's limit rule.
func RegisterLimitRule(cur realm, fn LimitRule) {
	enter()
	refuseCoins()
	path := ruleCaller(cur)
	if fn == nil {
		panic("rule is nil")
	}
	if limitRules.Has(path) {
		panic("this realm already registered a limit rule")
	}
	limitRules.Set(path, fn)
	chain.Emit("LimitRuleRegistered", "rule", path)
}

// HasOfferRule and HasLimitRule report whether a rule is registered.
func HasOfferRule(path string) bool { return offerRules.Has(path) }
func HasLimitRule(path string) bool { return limitRules.Has(path) }

// askOfferRules runs every offer rule of the request. The busy flag is set
// for the whole time foreign code runs. If a rule panics the transaction is
// aborted and nothing here is kept, so the flag cannot get stuck.
func askOfferRules(r *request, filler address) bool {
	q := OfferQuery{RequestID: r.id, Owner: r.owner, Filler: filler}
	busy = true
	ok := true
	for _, path := range r.offerRules {
		fn := offerRules.Get(path).(OfferRule)
		if !fn(q) {
			ok = false
			break
		}
	}
	busy = false
	return ok
}

func askLimitRule(r *request, q LimitQuery) bool {
	fn := limitRules.Get(r.limitRule).(LimitRule)
	busy = true
	ok := fn(q)
	busy = false
	return ok
}

// splitRules turns "a,b" into its parts, refusing blanks and repeats.
func splitRules(list string) []string {
	if list == "" {
		return nil
	}
	parts := strings.Split(list, ",")
	if len(parts) > MaxOfferRules {
		panic("too many offer rules")
	}
	for i, p := range parts {
		if p == "" {
			panic("empty offer rule")
		}
		for j := 0; j < i; j++ {
			if parts[j] == p {
				panic("offer rule listed twice")
			}
		}
	}
	return parts
}
