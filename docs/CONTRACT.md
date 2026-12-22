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

Run from the repo root. It calls `cf d1 raw <database id>` and uses `cf`'s own sign-in, or
`CLOUDFLARE_API_TOKEN` when that is set. How it picks the database is under "Instance config".

- `machine add <name>`: prints the new token, and nothing else, on stdout (so it can be piped
  straight into a file on the machine); everything else goes to stderr. New name: inserts.
  Existing and revoked: issues a new token, clears `revoked_at`, keeps the samples. Existing and
  live: refuses, exit 1.
- `machine revoke <name>`: sets `revoked_at`. Unknown name: exit 1.
- `machine list`: name, created, revoked or live, `alerts on` or `alerts off`.
- `machine alerts <name> on|off`: sets `machines.alert`; `off` also clears `silent_since`.
  Unknown name: exit 1. `machine add` says on stderr how the setting stands and the command to
  change it. A re-issued token keeps `alert`, and clears `silent_since` only when the machine has
  a sample after it (that silence has already ended).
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

---

# Slice 2 (SPEC.md section 9)

Fixed by the second orchestrator on 2026-12-20. Where this part and the part above differ, this
part wins. Deviation from the spec, on purpose: `hourly` also gains three **minima** (9.2 lists
only maxima, 9.1 asks for a band "from the minimum to the maximum"; both cannot hold otherwise).

## Tables and migrations

- `schema.sql` is replaced by `migrations/` (D1 migrations, which record what ran in the table
  `d1_migrations`, so applying twice changes nothing):
  - `migrations/0001_init.sql`: the former `schema.sql`, unchanged (`CREATE TABLE IF NOT EXISTS`,
    so it is harmless on a database made from `schema.sql`).
  - `migrations/0002_reporting.sql`: `ALTER TABLE hourly ADD COLUMN` for `n INTEGER NOT NULL
    DEFAULT 0`, and `cpu_min`, `cpu_max`, `mem_min`, `mem_max`, `disk_min`, `disk_max` (`REAL`,
    nullable, percent 0 to 100), then one `UPDATE hourly` that refills all seven from the minute
    rows of the same machine and hour. A row whose minute rows are gone keeps `n = 0` and nulls;
    readers use `COALESCE(x_max, the row's average)`. No `DELETE`, no `DROP`, no table rebuild.
- Applied with `cf d1 migrations apply <database id> --dir migrations` (`bin/simetric migrate`
  wraps it). In tests with `applyD1Migrations` from `cloudflare:test`.
- `hourly.n` = minute rows in that hour (1 to 60). The hourly run writes all seven new columns.

## Instance config

Since 2026-12-21 the Cloudflare CLI `cf` is the only tool; there is no Wrangler in the repo.

- `cloudflare.config.ts` in git describes the Worker and holds no instance: it reads a copy's
  own values from `simetric.config.json` (git-ignored; `SIMETRIC_CONFIG=<file>` picks another).
  Keys, all optional: `name` (Worker and database, default `simetric`), `domain` (none:
  `workers.dev`), `databaseId`, `accessTeamDomain`, `accessAud`, `retentionDays`.
  `simetric.config.example.json` is the copy to start from.
- Modes: `test` ignores the instance file; `development` (`cf dev`) binds the local database
  with the fixed id `00000000-0000-4000-8000-000000000000`, the one `SIMETRIC_LOCAL=1
  bin/simetric` fills.
- `VIEW_PASSWORD` is declared as a required secret only when the two Access values are not both
  set. A first deploy then needs `cf deploy --secrets-file .secrets`; later deploys keep it.
- `cf deploy` creates the D1 database by name when no `databaseId` is given.
- `bin/simetric` picks the database as: `SIMETRIC_DB_ID`, else `databaseId`, else the one D1
  database whose name is exactly `name`. Subcommand `bin/simetric migrate` (the apply command
  above).
- Build and dev server: Vite with the Cloudflare plugin (`vite.config.ts`). Tests:
  `@cloudflare/vitest-plugin` with `config: true`.
- Runtimes, since 2026-12-21: Bun installs (`bun.lock` is the only lockfile) and runs
  `bin/build-page`, `bin/screenshots` and the JSON helpers in `bin/simetric`. Node runs `cf`,
  `vitest` and the page test (`node --test`), none of which start under Bun 1.4.4.

## `GET /api/series?range=1h|24h|7d|90d|all`

All times Unix seconds, UTC. `E` = `now` floored to the minute: the current minute is never
counted (its sample may not have arrived).

| range | points from | `step` | `averaged` | `from` | `seg` (reporting segment) |
|---|---|---|---|---|---|
| `1h` | minute rows | 60 | false | E − 3600 | 60 (60 segments) |
| `24h` | minute rows | 60 | false | E − 86400 | 1200 (72) |
| `7d` | minute rows, 10-minute buckets | 600 | true | E − 604800, floored to 600 | 7200 (84) |
| `90d` | `hourly` (+ minute rows for hours it lacks) | 7200 | true | E − 7776000, floored to 3600 | 86400 (90) |
| `all` | as `24h` when the span is at most 25 h, as `7d` up to 10 days, else as `90d` with `step` = the hours that keep it under 1,500 points | 60 / 600 / n × 3600 | false / true / true | the earliest first sample of any machine, floored to `step` | span ÷ 90, rounded up to a whole minute (minute sources) or hour (`hourly`); at most 90 segments |

```json
{
  "range": "7d", "now": 1766240012, "from": 1765635000, "to": 1766239980,
  "step": 600, "averaged": true, "seg": 7200,
  "machines": [
    {
      "name": "edge",
      "state": "reporting",
      "first": 1765700040,
      "last": {"ts": 1766239920, "cpu_pct": 3.1, "cpu_cores": 4, "mem_used": 1, "mem_total": 2, "disk_used": 1, "disk_total": 2},
      "points": [[1765700400, 3.1, 41.2, 60.0, 1.0, 9.9, 40.8, 41.9, 60.0, 60.0]],
      "segments": [null, null, 0.5, 1, 1, 0],
      "share": 99.3,
      "stats": {"cpu": {"avg": 3.2, "max": 71.0},
                "mem": {"avg": 41.0, "max": 55.1, "avg_bytes": 1, "max_bytes": 2},
                "disk": {"avg": 60.0, "max": 60.1, "avg_bytes": 1, "max_bytes": 2}}
    }
  ]
}
```

- `to` = `E`. `machines`: **every** row of `machines`, by name, whether or not it has points in
  the range (a silent machine must still be listed).
- `state`: `revoked` when `revoked_at` is set; otherwise from `now − last.ts`: `reporting` under
  180 s, `late` 180 to 900 s, `silent` over 900 s or when it has never sent a sample.
- `first`: the machine's first sample ever (the smaller of `MIN(samples.ts)` and
  `MIN(hourly.ts)`; hour precision once its first minute rows are past the retention). `null` if
  none. `last`: its newest minute row, or `null`.
- `points`: ascending by time; a bucket with no sample has no point (the page breaks the line
  where two points are more than 1.5 × `step` apart). `[t, cpu, mem, disk]` in percent when
  `averaged` is false; `[t, cpu, mem, disk, cpu_min, cpu_max, mem_min, mem_max, disk_min,
  disk_max]` when true. Two decimals.
- **Reporting.** A minute counts when it has a sample. For a machine, the counted span is
  `[max(from, first), min(E, revoked_at))`.
  - `share`: reported minutes in the span ÷ minutes in the span × 100, one decimal; `null` when
    the span is empty. The same number whether the minutes are counted from minute rows or summed
    from `hourly.n` (hours `hourly` lacks are counted from minute rows).
  - `segments`: `ceil((E − from) / seg)` entries, segment `i` covers
    `[from + i·seg, from + (i+1)·seg)` cut to the counted span; each is reported ÷ counted
    minutes (0 to 1, three decimals), or `null` when the segment has no counted minute.
- `stats`: over the points' range; `max` is the true peak (from minute rows or the stored
  maxima), `*_bytes` are used bytes. `null` when the machine has no sample in the range.
- Still `cache-control: no-store`; unknown `range` still 400.
- As built (data brief): `from` is floored, so `90d` returns 91 segments and `7d` 84 or 85: the
  page sizes the bar from `segments.length`. `first` is `MIN(samples.ts)` unless that first
  hour's minute rows are gone. Points on `1h` and `24h` stop before the current minute.

## The page

- Sources live in `page/`: `page.html` (shell), `page.css`, `page.js` (the whole app),
  `demo-data.js` (the made-up data generator). `bin/build-page` (Node, no dependencies) inlines
  them into the two generated, committed files: `src/page-html.ts` (what the Worker serves) and
  `site/demo/index.html` (the same page plus `demo-data.js` and a visible "Demo: made-up data"
  banner). `./check page` fails when either generated file is stale.
- `page.js` gets its data from `window.SIMETRIC_SOURCE(range)` (returns a promise of the JSON
  above) when that is defined, otherwise from `fetch("/api/series?range=" + range)`.
- `demo-data.js` defines `window.SIMETRIC_SOURCE` and exports the same generator for Node
  (`module.exports` when `module` exists). `generate(range, nowSeconds, seed)` is deterministic
  and returns the exact JSON shape above for five machines, including: one silent, one late, one
  with a gap in the middle of the range, one added mid-range, and one above 90% on some meter.
- Routes inside the page: `#/` (overview) and `#/m/<name>` (one machine); `?range=` is not used,
  the range lives in the hash as `#/…?r=24h` so the back button restores it.
- Screenshots: `docs/screenshots/{overview,machine}-{light,dark}-{1440,390}.png` (eight files).

## Sender install, one line

`curl -fsSL https://raw.githubusercontent.com/hmrdkn-labs/simetric/main/sender/install | sh -s -- --url <address> --name <machine>`

- `--name` is the new spelling; `--machine` stays as an alias.
- Run without `simetric-send` beside it (as when piped), the installer downloads it from
  `${SIMETRIC_RAW:-https://raw.githubusercontent.com/hmrdkn-labs/simetric/main}/sender/simetric-send`
  with `curl`, or `wget` where there is no `curl`.
- The token, in this order: `--token-stdin` reads standard input (only possible when the
  installer runs from a file, since a piped installer's standard input is the script); else an
  existing `~/.config/simetric/token` of mode 600 is kept; else it prompts on `/dev/tty` with
  echo off. No option takes a token: `--token <x>` and anything like it is refused with a message
  that says why.

## `./check`

Parts, in this order: `types test page sender secrets site docs`.
- `page`: `bin/build-page --check` (generated files are current), then a Node test that loads the
  built page in a headless DOM (`jsdom`, a dev dependency) with the demo generator as its source
  and fails on any script error, on an empty chart, and unless the overview shows the status
  sentence and five rows and the machine view shows three charts, the reporting bar and the
  average and peak figures.
- `secrets` also fails when `cloudflare.config.ts` or `simetric.config.example.json` holds a D1
  database id (a UUID other than the fixed local one), a team domain or an audience tag, or when
  `simetric.config.json` is in git.
- `site`: every `src`, `href` (stylesheets, scripts, images, fonts, icons), `url(…)`, `@import`,
  `fetch(` and `<form action>` in `site/**` is relative; only plain `<a href>` links may leave.
- `docs` reads the rule tables under both `## 7.` and `### 9.5`.

## Rows read (added after the data brief measured them)

D1's free plan allows 5 million rows read a day, and a failed read refuses samples too. A page
left open must stay far below that, so:

- `7d` is drawn from `hourly` like `90d` (`step` 3600, `averaged` true, `from` = E − 604800
  floored to 3600, `seg` 7200), with minute rows only for hours `hourly` lacks. `all` follows:
  as `24h` up to 25 h, else from `hourly` with `step` = the whole hours that keep it under
  1,500 points. No range groups minute rows into 10-minute buckets any more.
- `GET /api/series?range=…&only=state` returns the same JSON with `points`, `segments`, `share`
  and `stats` left out of every machine (so `name`, `state`, `first`, `last`), reading a few
  rows per machine.
- The page asks for `only=state` every minute while visible and updates the sentence, the state
  words and the meters from it. It asks for the full series when the view or range changes and
  then every minute on `1h`, every 10 minutes on `24h`, every 30 minutes on the longer ranges.
  `window.SIMETRIC_SOURCE(range, only)` gets the second argument (`"state"` or undefined).

---

# Alerts (SPEC.md section 11)

- `migrations/0003_alerts.sql`, columns only: `machines.alert INTEGER NOT NULL DEFAULT 1`,
  `machines.silent_since INTEGER` (time of the last sample when "has not reported" was delivered;
  NULL: no open alert).
- Schedule: one trigger, `*/5 * * * *`. Every run does the look; the run whose
  `scheduledTime` is at minute 5 also does the hourly work. Both run even if one fails, and
  either failure fails the run.
- `ALERTS`: a variable, `on` when the instance file has `"alerts": true`, else empty: no query,
  nothing sent, even when an old address is still on the Worker.
- Email: the binding `EMAIL` (`send_email`, limited to one sender and one recipient) and the variables
  `ALERT_TO` and `ALERT_FROM`, set when the instance file has `alertTo` and `alertFrom`. One without
  the other stops the deploy. Subject: the first line, and `, and N more`. Text: all lines.
- `ALERT_WEBHOOK_URL`: a Worker secret, declared only when alerts are on without email. Used only
  without email. With neither receiver: no query, nothing sent.
- The look covers machines with `alert = 1` and `revoked_at IS NULL`. Silent: `now − last.ts`
  over 900 s. One message, plain text, one line per machine:
  `<name> has not reported for <duration>` or `<name> is reporting again, after <duration>`
  (first sample after `silent_since` minus `silent_since`; durations worded as on the page).
  The webhook gets a `POST`: 10 s limit, redirects not followed, a 2xx means delivered.
  `silent_since` changes only after delivery.
- A machine with an open alert that returned and is silent again by the time of a look: nothing
  is sent, and `silent_since` moves to its newest sample.
