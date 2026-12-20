# Contract between the Worker, `bin/simetric` and the sender

Fixed by the orchestrator so the pieces can be built in parallel. `SPEC.md` wins where they
differ; tell the orchestrator if they do.

## Request

```
POST <url>/v1/samples
Authorization: Bearer <token>
Content-Type: application/json

{"cpu_pct":12.5,"cpu_cores":8,"mem_used":8123456789,"mem_total":17179869184,"disk_used":123456789012,"disk_total":494384795648}
```

- `cpu_pct`: number, 0 to 100 inclusive. `cpu_cores`: integer, at least 1.
- `mem_used`, `mem_total`, `disk_used`, `disk_total`: integers, bytes, `0 <= used <= total`,
  `total > 0`.
- Unknown fields are ignored (so a body can never choose the machine). No machine name and no
  time in the body: the Worker takes the machine from the token and stamps the time.
- Answers: `204` stored, no body. `401` missing, unknown or revoked token. `400` body is not
  JSON or breaks a rule above. `405` other methods on that path. Error bodies are short plain
  text. The token is checked before the body.

## Token

- Shape: `smt_` followed by 40 lowercase hex characters (20 random bytes). This shape is what
  `./check secrets` scans for, so tests and docs never contain a real-shaped token: build them at
  run time, or use something that does not match (the sender's tests can use `test-token`).
- Stored: `machines.token_hash` = lowercase hex SHA-256 of the whole token string, no newline.
- A machine is live when its row has `revoked_at IS NULL`.

## Tables (`schema.sql`, idempotent: `CREATE TABLE IF NOT EXISTS`)

- `machines(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, revoked_at INTEGER)`
- `samples(machine_id INTEGER NOT NULL, ts INTEGER NOT NULL, cpu_pct REAL NOT NULL, cpu_cores
  INTEGER NOT NULL, mem_used INTEGER NOT NULL, mem_total INTEGER NOT NULL, disk_used INTEGER NOT
  NULL, disk_total INTEGER NOT NULL, PRIMARY KEY (machine_id, ts)) WITHOUT ROWID`
- `hourly`: the same columns and key, values are the hour's averages (REAL where needed).
- All times are Unix seconds, UTC. `samples.ts` is floored to the minute, `hourly.ts` to the hour.
- Machine names match `^[a-z0-9][a-z0-9-]{0,62}$`.

## `bin/simetric`

Run from the repo root. It calls `wrangler d1 execute DB --remote` (the binding name, so it works
on whatever database `wrangler.jsonc` points at) and expects `CLOUDFLARE_API_TOKEN` in the
environment when wrangler needs it.

- `machine add <name>`: prints the new token, and nothing else, on stdout (so it can be piped
  straight into a file on the machine); everything else goes to stderr. New name: inserts.
  Existing and revoked: issues a new token, clears `revoked_at`, keeps the samples. Existing and
  live: refuses, exit 1.
- `machine revoke <name>`: sets `revoked_at`. Unknown name: exit 1.
- `machine list`: name, created, revoked or live.
- `report [--from <UTC time>] [--to <UTC time>]` (default: the last 60 minutes): per machine the
  number of rows, first and last sample, largest gap between consecutive samples in the window;
  then the database size in bytes.

## Sender files on a machine

- `~/.local/bin/simetric-send`: the script.
- `~/.config/simetric/config`: lines `url=https://…` (no trailing slash, no path) and
  `machine=<name>` (used only in the sender's own messages; never sent).
- `~/.config/simetric/token`: the token, one line, mode 600.
- `~/.cache/simetric/`: state (Linux CPU counters) and `last-error` (overwritten, never grows).
- `sender/install --url <url> --machine <name> [--token-stdin]`: with `--token-stdin` it reads
  the token from stdin and writes the token file (umask 077); without it the token file must
  already exist with mode 600. `sender/install --remove` removes the script, the cron line or
  launch agent, and the cache; it leaves `~/.config/simetric/` unless `--purge` is also given.
- macOS launch agent label: `com.simetric.send`, file
  `~/Library/LaunchAgents/com.simetric.send.plist`, `StartCalendarInterval` an empty dict (the
  top of every minute, like cron; a 60-second interval drifts across minute boundaries and
  leaves a minute with two samples and the next with none), `RunAtLoad` true.
- Linux crontab line: `* * * * * "$HOME/.local/bin/simetric-send" >/dev/null 2>&1 # simetric`.

## `./check`

`./check [part…]`, parts `types test sender secrets docs`; no argument runs all, in that order,
and exits non-zero if any part failed. The `sender` part runs `sender/test` (owned by the sender
brief: it does `sh -n`, `shellcheck` when present, and the sender's and installer's tests) and
also `sh -n` plus `shellcheck` on `bin/simetric` and `check` themselves.
