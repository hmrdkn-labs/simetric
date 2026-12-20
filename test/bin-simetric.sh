#!/bin/sh
# Drives bin/simetric against a local D1 (wrangler --local) in a temporary directory.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
STATE=$(mktemp -d)
trap 'rm -rf "$STATE"' EXIT
export SIMETRIC_LOCAL=1 SIMETRIC_PERSIST="$STATE"
S=bin/simetric
fail() { echo "FAIL: $*" >&2; exit 1; }
WR=node_modules/.bin/wrangler

"$WR" d1 execute DB --local --persist-to "$STATE" --file schema.sql >/dev/null

t1=$($S machine add alpha 2>/dev/null)
echo "$t1" | grep -Eq '^smt_[0-9a-f]{40}$' || fail "add did not print only a token: $t1"
$S machine list | grep -q '^alpha .*live' || fail "alpha not listed live"

# stored hash is the SHA-256 of the token, never the token
h=$(printf '%s' "$t1" | shasum -a 256 | cut -d' ' -f1)
out=$("$WR" d1 execute DB --local --persist-to "$STATE" --json --command "SELECT token_hash AS l FROM machines WHERE name = 'alpha'")
echo "$out" | grep -q "$h" || fail "hash of the token is not stored"
echo "$out" | grep -q "$t1" && fail "the token itself is stored"

if $S machine add alpha >/dev/null 2>&1; then fail "adding a live machine should fail"; fi
if $S machine revoke nope >/dev/null 2>&1; then fail "revoking an unknown machine should fail"; fi
if $S machine add 'bad name;--' >/dev/null 2>&1; then fail "a bad name should be refused"; fi
if $S machine add 'x'"'"'y' >/dev/null 2>&1; then fail "a quote in a name should be refused"; fi

$S machine add beta >/dev/null 2>&1
$S machine revoke alpha 2>/dev/null
$S machine list | grep -q '^alpha .*revoked' || fail "alpha not listed revoked"
$S machine list | grep -q '^beta .*live' || fail "beta should still be live"

# a sample row for alpha, then add alpha again: new token, samples kept
"$WR" d1 execute DB --local --persist-to "$STATE" --command "INSERT INTO samples SELECT id, CAST(strftime('%s','now') AS INTEGER) - 120, 1, 1, 1, 2, 1, 2 FROM machines WHERE name = 'alpha'" >/dev/null
t2=$($S machine add alpha 2>/dev/null)
echo "$t2" | grep -Eq '^smt_[0-9a-f]{40}$' || fail "re-add did not print a token"
[ "$t1" != "$t2" ] || fail "re-add reused the token"
$S machine list | grep -q '^alpha .*live' || fail "alpha not live after re-add"

rep=$($S report --from '2000-01-01 00:00' )
echo "$rep" | grep -q '^alpha .*rows     1' || fail "report row count wrong: $rep"
echo "$rep" | grep -q '^beta .*rows     0' || fail "report beta wrong: $rep"
echo "$rep" | grep -q '^database size:' || fail "report has no database size"
$S report --from '2000-01-01T00:00:00Z' --to '2000-01-02' | grep -q '^alpha .*rows     0' || fail "report window ignored"
if $S report --from "x'; DROP TABLE machines; --" >/dev/null 2>&1; then fail "bad time should be refused"; fi
echo "bin/simetric: ok"
