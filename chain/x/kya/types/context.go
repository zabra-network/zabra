package types

import "context"

type spendAuthorizedKey struct{}

// WithSpendAlreadyAuthorized marks a context whose agent spend has already been
// checked and recorded (e.g. by x/settlement) so x/bank's SendRestrictionFn does
// not double-count the same outbound transfer.
func WithSpendAlreadyAuthorized(ctx context.Context) context.Context {
	return context.WithValue(ctx, spendAuthorizedKey{}, true)
}

// IsSpendAlreadyAuthorized reports whether agent spend for this call has already
// been authorized and recorded higher up the call stack.
func IsSpendAlreadyAuthorized(ctx context.Context) bool {
	ok, _ := ctx.Value(spendAuthorizedKey{}).(bool)
	return ok
}
