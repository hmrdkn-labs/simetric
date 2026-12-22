#!/bin/sh
# Drives bin/simetric against a local D1 (cf --local) in a temporary directory.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
STATE=$(mktemp -d)
trap 'rm -rf "$STATE"' EXIT
S=bin/simetric
fail() { echo "FAIL: $*" >&2; exit 1; }
# The caller's own settings must not pick the database here.
unset SIMETRIC_LOCAL SIMETRIC_PERSIST SIMETRIC_CONFIG SIMETRIC_DB_ID SIMETRIC_CF
CF=node_modules/.bin/cf
LOCAL_DB=00000000-0000-4000-8000-000000000000

# --- which database cf is given (a fake cf records its arguments and answers `d1 list`)
# A copy of the script in a scratch tree, so a real simetric.config.json is never read.
FAKE=$STATE/fake
mkdir -p "$FAKE/tree/bin"
cp bin/simetric "$FAKE/tree/bin/simetric"
cat >"$FAKE/cf" <<'ENDF'
#!/bin/sh
echo "$*" >>"$FAKE_LOG"
case "$1 $2" in
  'd1 list') echo '[{"uuid":"11111111-1111-4111-8111-111111111111","name":"simetric-other"},{"uuid":"22222222-2222-4222-8222-222222222222","name":"mine"}]' ;;
  'd1 raw') echo '[{"results":{"columns":["l"],"rows":[]},"meta":{}}]' ;;
esac
ENDF
chmod +x "$FAKE/cf"
run_fake() { : >"$FAKE/log"; FAKE_LOG="$FAKE/log" SIMETRIC_CF="$FAKE/cf" sh "$FAKE/tree/bin/simetric" "$@" >/dev/null 2>&1 || true; tail -n 1 "$FAKE/log"; }
got=$(SIMETRIC_DB_ID=33333333-3333-4333-8333-333333333333 run_fake migrate)
[ "$got" = "d1 migrations apply 33333333-3333-4333-8333-333333333333 --dir $FAKE/tree/migrations" ] || fail "SIMETRIC_DB_ID should pick the database, got: $got"
echo '{ "name": "mine", "databaseId": "44444444-4444-4444-8444-444444444444" }' >"$FAKE/tree/simetric.config.json"
got=$(run_fake machine list)
case $got in
  "d1 raw 44444444-4444-4444-8444-444444444444 --sql "*) ;;
  *) fail "databaseId in simetric.config.json should pick the database, got: $got" ;;
esac
echo '{ "name": "mine" }' >"$FAKE/other.json"
got=$(SIMETRIC_CONFIG="$FAKE/other.json" run_fake machine list)
case $got in
  "d1 raw 22222222-2222-4222-8222-222222222222 --sql "*) ;;
  *) fail "with no id, the database is the one whose name is exactly the instance's name; SIMETRIC_CONFIG wins over simetric.config.json; got: $got" ;;
esac
rm "$FAKE/tree/simetric.config.json"
got=$(run_fake machine list)
case $got in
  'd1 list --name simetric '*) ;;
  *) fail "no database named simetric: should stop after the lookup, got: $got" ;;
esac
got=$(SIMETRIC_LOCAL=1 SIMETRIC_PERSIST=/tmp/p run_fake migrate)
[ "$got" = "d1 migrations apply $LOCAL_DB --dir $FAKE/tree/migrations --local --persist-to /tmp/p" ] || fail "local: got: $got"
echo "bin/simetric database choice: ok"

# --- the real cf against a local database
export SIMETRIC_LOCAL=1 SIMETRIC_PERSIST="$STATE" SIMETRIC_CONFIG="$STATE/none.json"
raw() { "$CF" d1 raw "$LOCAL_DB" --local --persist-to "$STATE" --sql "$1"; }
$S migrate >/dev/null 2>&1 || fail "migrate failed"
$S machine list >/dev/null 2>&1 || fail "migrate did not create the tables"
second=$($S migrate 2>&1) || fail "migrate, second run, failed"
[ "$(printf '%s' "$second" | tr -d ' \n')" = '[]' ] || fail "migrate twice should find nothing to apply: $second"
echo "bin/simetric migrate: ok"

t1=$($S machine add alpha 2>/dev/null)
echo "$t1" | grep -Eq '^smt_[0-9a-f]{40}$' || fail "add did not print only a token: $t1"
$S machine list | grep -q '^alpha .*live' || fail "alpha not listed live"

# stored hash is the SHA-256 of the token, never the token
h=$(printf '%s' "$t1" | shasum -a 256 | cut -d' ' -f1)
out=$(raw "SELECT token_hash AS l FROM machines WHERE name = 'alpha'")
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
raw "INSERT INTO samples SELECT id, CAST(strftime('%s','now') AS INTEGER) - 120, 1, 1, 1, 2, 1, 2 FROM machines WHERE name = 'alpha'" >/dev/null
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
# --- alerts
errf=$STATE/err
out=$($S machine add gamma 2>"$errf")
{ [ "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" = 1 ] && echo "$out" | grep -Eq '^smt_[0-9a-f]{40}$'; } || fail "add with the alerts note: stdout is not the token alone: $out"
grep -q "alerts are on for 'gamma'" "$errf" || fail "add does not say that alerts are on"
grep -q 'bin/simetric machine alerts gamma off' "$errf" || fail "add does not give the command to turn alerts off"
$S machine list | grep -q '^gamma .*live  alerts on$' || fail "gamma not listed with alerts on"

# column <name> <expression>: one value of that machine's row
column() { raw "SELECT COALESCE($2, 'null') AS v FROM machines WHERE name = '$1'" | tr -d ' \n' | sed 's/.*"rows":\[\["*\([^]"]*\)"*\]\].*/\1/'; }
raw "UPDATE machines SET silent_since = 1000 WHERE name IN ('gamma', 'beta')" >/dev/null
$S machine alerts gamma off 2>/dev/null || fail "alerts off failed"
[ "$(column gamma silent_since)" = null ] || fail "alerts off did not clear the open alert"
[ "$(column beta silent_since)" = 1000 ] || fail "alerts off cleared another machine's alert"
$S machine list | grep -q '^gamma .*alerts off$' || fail "gamma not listed with alerts off"
$S machine list | grep -q '^beta .*alerts on$' || fail "beta should still have alerts on"
if $S machine alerts nope off >/dev/null 2>&1; then fail "alerts for an unknown machine should fail"; fi
if $S machine alerts nope on >/dev/null 2>&1; then fail "alerts on for an unknown machine should fail"; fi
if $S machine alerts gamma maybe >/dev/null 2>&1; then fail "alerts takes only on or off"; fi

# a new token keeps the setting
$S machine revoke gamma 2>/dev/null
$S machine add gamma >/dev/null 2>"$errf"
[ "$(column gamma alert)" = 0 ] || fail "a new token turned alerts back on"
grep -q "alerts are off for 'gamma'" "$errf" || fail "re-add does not say that alerts are off"
$S machine alerts gamma on 2>/dev/null
$S machine list | grep -q '^gamma .*alerts on$' || fail "gamma not back on"

# a new token keeps an open alert while the machine is still silent, and closes it once it has reported since
raw "INSERT INTO samples SELECT id, 1000, 1, 1, 1, 2, 1, 2 FROM machines WHERE name = 'gamma'" >/dev/null
raw "UPDATE machines SET silent_since = 1000 WHERE name = 'gamma'" >/dev/null
$S machine revoke gamma 2>/dev/null
$S machine add gamma >/dev/null 2>&1
[ "$(column gamma silent_since)" = 1000 ] || fail "a new token closed the alert of a machine that is still silent"
raw "INSERT INTO samples SELECT id, 2000, 1, 1, 1, 2, 1, 2 FROM machines WHERE name = 'gamma'" >/dev/null
$S machine revoke gamma 2>/dev/null
$S machine add gamma >/dev/null 2>&1
[ "$(column gamma silent_since)" = null ] || fail "a new token kept an alert for a silence that had ended"
echo "bin/simetric: ok"
