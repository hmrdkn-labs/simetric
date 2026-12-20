#!/bin/sh
# Drives bin/simetric against a local D1 (wrangler --local) in a temporary directory.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
STATE=$(mktemp -d)
trap 'rm -rf "$STATE"' EXIT
export SIMETRIC_LOCAL=1 SIMETRIC_PERSIST="$STATE" WRANGLER_HIDE_BANNER=true
S=bin/simetric
fail() { echo "FAIL: $*" >&2; exit 1; }
WR=node_modules/.bin/wrangler

# --- which config wrangler gets, and that migrate passes it on (a fake wrangler records its arguments)
# A copy of the script in a scratch tree, so a real wrangler.instance.jsonc is never touched.
FAKE=$STATE/fake
mkdir -p "$FAKE/tree/bin"
cp bin/simetric "$FAKE/tree/bin/simetric"
cat >"$FAKE/wrangler" <<'ENDF'
#!/bin/sh
echo "$*" >>"$FAKE_LOG"
ENDF
chmod +x "$FAKE/wrangler"
run_fake() { : >"$FAKE/log"; FAKE_LOG="$FAKE/log" SIMETRIC_WRANGLER="$FAKE/wrangler" SIMETRIC_LOCAL='' sh "$FAKE/tree/bin/simetric" "$@" >/dev/null 2>&1 || true; cat "$FAKE/log"; }
case $(run_fake migrate) in
  'd1 migrations apply DB --remote') ;;
  *) fail "neither config: migrate should run plain 'd1 migrations apply DB --remote', got: $(run_fake migrate)" ;;
esac
touch "$FAKE/tree/wrangler.instance.jsonc"
case $(run_fake migrate) in
  "d1 migrations apply DB --remote -c $FAKE/tree/wrangler.instance.jsonc") ;;
  *) fail "wrangler.instance.jsonc exists: migrate should pass it with -c, got: $(run_fake migrate)" ;;
esac
case $(SIMETRIC_CONFIG=other.jsonc run_fake migrate) in
  "d1 migrations apply DB --remote -c $PWD/other.jsonc") ;;
  *) fail "SIMETRIC_CONFIG set: migrate should pass it, and not the instance file, got: $(SIMETRIC_CONFIG=other.jsonc run_fake migrate)" ;;
esac
case $(run_fake machine list) in
  "d1 execute DB --remote --json --command "*" -c $FAKE/tree/wrangler.instance.jsonc") ;;
  *) fail "machine list should use the instance config too" ;;
esac
rm "$FAKE/tree/wrangler.instance.jsonc"
echo "bin/simetric config choice: ok"

# --- migrate against a real local database, with a config of its own pointing at the migrations
MIG=$STATE/migrations
mkdir -p "$MIG"
cp migrations/*.sql "$MIG"/
cat >"$STATE/config.jsonc" <<ENDC
{
  "name": "simetric-test",
  "compatibility_date": "2026-08-22",
  "d1_databases": [{ "binding": "DB", "database_name": "simetric", "database_id": "local-test", "migrations_dir": "$MIG" }]
}
ENDC
export SIMETRIC_CONFIG="$STATE/config.jsonc"
$S migrate >/dev/null 2>&1 || fail "migrate failed"
$S machine list >/dev/null 2>&1 || fail "migrate did not create the tables"
second=$($S migrate 2>&1) || fail "migrate, second run, failed"
echo "$second" | grep -qi 'no migrations to apply' || fail "migrate twice should find nothing to apply: $second"
echo "bin/simetric migrate: ok"

t1=$($S machine add alpha 2>/dev/null)
echo "$t1" | grep -Eq '^smt_[0-9a-f]{40}$' || fail "add did not print only a token: $t1"
$S machine list | grep -q '^alpha .*live' || fail "alpha not listed live"

# stored hash is the SHA-256 of the token, never the token
h=$(printf '%s' "$t1" | shasum -a 256 | cut -d' ' -f1)
out=$("$WR" d1 execute DB --local -c "$SIMETRIC_CONFIG" --persist-to "$STATE" --json --command "SELECT token_hash AS l FROM machines WHERE name = 'alpha'")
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
"$WR" d1 execute DB --local -c "$SIMETRIC_CONFIG" --persist-to "$STATE" --command "INSERT INTO samples SELECT id, CAST(strftime('%s','now') AS INTEGER) - 120, 1, 1, 1, 2, 1, 2 FROM machines WHERE name = 'alpha'" >/dev/null
t2=$($S machine add alpha 2>/dev/null)
echo "$t2" | grep -Eq '^smt_[0-9a-f]{40}$' || fail "re-add did not print a token"
[ "$t1" != "$t2" ] || fail "re-add reused the token"
$S machine list | grep -q '^alpha .*live' || fail "alpha not live after re-add"

rep=$($S report --from '2000-01-01 00:00' )
echo "$rep" | grep -q '^alpha .*rows     1' || fail "report row count wrong: $rep"
echo "$rep" | grep -q '^beta .*rows     0' || fail "report beta wrong: $rep"
echo "$rep" | grep -q '^database size:' || fail "report has no database size"
# captured, not piped into grep -q: grep exits at the first match and the script's last echo would get a closed pipe
rep=$($S report --from '2000-01-01T00:00:00Z' --to '2000-01-02')
echo "$rep" | grep -q '^alpha .*rows     0' || fail "report window ignored"
if $S report --from "x'; DROP TABLE machines; --" >/dev/null 2>&1; then fail "bad time should be refused"; fi
echo "bin/simetric: ok"
