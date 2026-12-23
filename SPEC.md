# Spec: simetric

Status: written by the main agent from Dika's brief on 2026-12-20, mode `auto`. The brief and the
build reports are kept out of this repository. Slice 1 was accepted on 2026-12-20.

## 1. What exists when this is done

- **One Worker** (`src/`, TypeScript, no framework) with one D1 database.
  - `POST /v1/samples`: a sender's sample. `Authorization: Bearer <token>`. The machine is taken
    from the token, never from the body. Body: `cpu_pct`, `cpu_cores`, `mem_used`, `mem_total`,
    `disk_used`, `disk_total` (bytes). The Worker stamps the time itself, floored to the minute;
    a second sample in the same minute replaces the first. Bad or revoked token: 401. Bad body: 400.
  - `GET /`: one page, a chart per machine (CPU %, memory %, disk %), ranges 1 hour, 24 hours,
    7 days, 90 days, all. Drawn by the page itself: no chart library, nothing loaded from another
    site.
  - `GET /api/series?range=…`: the page's data, at most about 1,500 points per machine (minute
    rows for short ranges, hourly averages for long ones).
  - **A scheduled run every hour:** writes the hourly averages for finished hours, then deletes
    minute rows older than `RETENTION_DAYS` (90).
- **Who may read** (`GET /` and `/api/*`). Closed unless one of these is set; with neither, 503.
  - `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD`: the Worker verifies the Cloudflare Access token on
    every request (signature, audience, expiry). Dika's instance uses this.
  - `VIEW_PASSWORD` (a Worker secret): HTTP Basic sign-in. For copies without Access.
  - `/v1/samples` is never behind either: it has its own tokens.
- **Tables.** `machines(id, name unique, token_hash unique, created_at, revoked_at)`;
  `samples(machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total)` keyed
  by `(machine_id, ts)`; `hourly` with the same columns as averages. Only the SHA-256 of a token
  is stored.
- **`bin/simetric`** (shell, wraps the Cloudflare CLI's D1 commands): `machine add <name>` prints a new
  token once; `machine revoke <name>`; `machine list`; `report` prints, per machine, rows, first
  and last sample, and the largest gap in a time window, plus the database size.
  There is no admin endpoint on the Worker.
- **The sender** (`sender/simetric-send`, POSIX `sh`): reads the numbers, sends one request with
  `curl` (or `wget` where there is no `curl`), exits. At most 20 seconds. Reads the address and
  machine name from `~/.config/simetric/config` and the token from `~/.config/simetric/token`
  (mode 600; it refuses to run if others can read it).
  - Linux: `/proc/stat` (CPU, averaged since the previous run from a small state file in
    `~/.cache/simetric/`), `/proc/meminfo` (total − available), `df` on `/`.
  - macOS: tools already there (`top` or `iostat`, `vm_stat`, `sysctl`, `df` on the data volume).
  - `sender/install`: copies the script to `~/.local/bin`, writes the config, and adds the user's
    own `crontab` line (Linux) or a user launch agent in `~/Library/LaunchAgents` (macOS).
    `sender/install --remove` undoes it. No `sudo`.
- **`README.md`:** what it is, why a Worker with D1 and not OpenObserve, Grafana or Prometheus
  (no long-running process, no listening port, no local disk), the size and price estimate, and
  the steps to deploy a copy: create the D1 database, apply the schema, set who may read, deploy,
  add a machine, install the sender.
- **`./check`:** parts `types` (tsc), `test` (the Worker's tests, run in the Workers runtime
  locally), `sender` (`sh -n`, `shellcheck` if present, and the sender's own test with fake
  `/proc` input), `secrets` (no token-shaped strings in git), `docs` (every command in the rule
  table exists). No argument runs all.

## 2. Dika's instance

- Worker `simetric`, D1 database `simetric`, at `simetric.hamardikan.com`, `workers.dev` address
  off. Deployed with the `cf` CLI on its own sign-in (section 10); local dev not on port 8787.
- Reading is behind Cloudflare Access, allowing only Dika's email, with `/v1/` let through to the
  Worker's own token check. If the login on home-mbp cannot create an Access application, the
  instance uses `VIEW_PASSWORD` instead (kept in a mode-600 file on home-mbp, not in git) and the
  evidence page says so.
- Five machines, one token each: home-mbp, laptop, workstation, homelab, edge. Linux by `crontab`,
  the Macs by a launch agent loaded by hand. The same agent is declared in
  `~/universe/src/darwin/automation.nix` for the next `darwin-rebuild switch`, which is Dika's.
- Tokens exist in two places only: the machine's own file, and as a hash in D1.

## 3. Out of scope

Logs, traces, alerts (until section 11), more metrics, per-disk or per-process detail, R2, user accounts, a
dashboard builder, making the repo public, changing `bin/infra-status`.

## 4. Open: defaults Dika can change

| Default | Built as | To change it |
|---|---|---|
| Retention | Minute rows 90 days, hourly averages forever | `retentionDays` in `simetric.config.json`. The first deletion is 90 days away. |
| Address | `simetric.hamardikan.com` | `domain` in `simetric.config.json`. |
| Who can open the page | Cloudflare Access, his email only; password for copies without Access | Section 1. |
| Licence | MIT, in `LICENSE`; the repo stays private until he publishes | Replace the file. |

## 5. Disagreements

- **The size estimate looks high.** The brief counts about 100 bytes a row (260 MB a year). A row
  here is eight small numbers; I expect 40 to 60 bytes, so 100 to 160 MB a year without
  retention and well under 70 MB with it. Built as decided; the evidence page gives the measured
  figure.
- **Retention deletes data on a timer,** and deleting data is Dika's. It is the brief's proposed
  default, so it is built, and nothing is deleted for 90 days.

## 6. Used and skipped from the draft `sdlc/SPEC.md`

Used: spec before build, main agent → orchestrator → workers, one `./check`, the rule table with a
command per rule, each new check shown failing once, the evidence page at Accept.
Skipped as too much for one Worker and one script: language profiles and the copied profile
folder, the architecture check, formatter and lint parts, property tests, the `data` and
`storage` parts, the Nix dev shell, several slices, review notes.

## 7. Rules

| Rule | Question type | Method | Command |
|---|---|---|---|
| A sample without a valid, unrevoked token is refused with 401 and stores nothing. | Example | Test | `./check test` |
| A token writes only to its own machine, whatever the body says. | Example | Test | `./check test` |
| Revoking one machine stops that machine and no other. | Example | Test | `./check test` |
| A malformed sample (missing field, negative, used over total, CPU outside 0 to 100) is refused with 400. | Example | Test | `./check test` |
| Two samples in one minute leave one row. | Example | Test | `./check test` |
| The page and `/api/*` answer nobody without a valid Access token or the password, and 503 when neither is configured. | Example | Test | `./check test` |
| The hourly run writes correct averages and removes only minute rows older than the retention. | Example | Test | `./check test` |
| The Worker type-checks. | Shape | Compiler | `./check types` |
| The sender is valid POSIX `sh`, computes the right numbers from known input, and refuses a token file others can read. | Example | Test | `./check sender` |
| No token or other secret is in git. | Pattern | Scan | `./check secrets` |
| Every command this table names exists. | Pattern | Scan | `./check docs` |
| The sender, cron line and launch agent need no `sudo`. | Instruction | Prose, here and in the README; shown by installing as the plain user on five machines | none |
| The page is readable on a laptop. | Judgment | Accept step 2 | none |

## 8. Accept

The five checks in the brief, answered on one evidence page from `bin/simetric report` and
recorded commands. Order of the live steps: deploy, install five senders, revoke and re-issue one
token (check 3), deploy and delete the throwaway copy (check 4), then one untouched hour
(checks 1, 2 and 5).

## 9. Slice 2: a better page, uptime, and a launch

Asked by Dika on 2026-12-20 after he accepted slice 1 and had the repo made public. Mode `auto`.
Sections 1 to 8 stand except where this section says otherwise.

### 9.1 What the page is for, and what that decides

Read for this: public status pages (one sentence of state at the top, a bar of days per
component), Beszel and Netdata (a table of systems with meters, then a page per system), and
Tufte's small multiples (the same small chart repeated on one shared axis, so the eye compares).
Three questions, in the order a person asks them:

1. **Is everything all right now?** One sentence at the top: "All 5 machines reporting", or
   "laptop has not reported for 14 min". Never colour alone: a word goes with every dot.
2. **Which machine, and since when?** One row per machine, all rows on the same time axis:
   name and state, the three current values, each with a level bar (another pattern and colour from
   80% and from 90%, and a word) and what it is a share of, and one strip for the chosen range: CPU in
   dots over an uptime bar (green, amber where part is missing, red where nothing came), with the
   peak and the uptime in large figures beside it. Each metric has one colour everywhere. Silent machines first, then late ones, then by name.
3. **What happened on it?** Choosing a row opens that machine (`#/m/<name>`, the back button
   works): three large charts stacked on one time axis with one shared cursor that reads all
   three values at a time; on ranges drawn from averages, a faint band from the minimum to the
   maximum behind the average line, so a spike is not averaged away; the uptime bar; and per
   metric the average and the peak for the range, with memory and disk also in bytes.

Kept: ranges 1 hour, 24 hours, 7 days, 90 days, all; light and dark from the system setting;
drawn by the page itself, no library, nothing loaded from another site; works with a keyboard
and at phone width; refreshes each minute while visible.

### 9.2 Uptime, said honestly

simetric cannot tell "off" from "asleep" from "no network": it only knows whether a sample
arrived. The page calls the share of those minutes **uptime** (Dika, 2026-12-23), says under the table
what it counts, and never says "down".

- A minute counts as reported when it has a sample. The uptime of a range is reported
  minutes over the minutes since the later of the range's start and the machine's first sample.
- **The uptime bar** is about 60 to 90 segments across the range. Each segment is green
  at 100%, in a pattern when part is missing, red when none arrived, empty before the machine existed.
  Pointing at a segment gives its time and its share. The share for the whole range is printed
  beside it, to one decimal.
- **Stored so it outlives the 90 days:** `hourly` gains `n` (samples in that hour, 0 to 60), and
  `cpu_max`, `mem_max`, `disk_max` (percent) for the band. The change is added columns only,
  applied by a new `migrations/` file that is safe to run twice; existing hourly rows are
  refilled from the minute rows, which all still exist. No row is deleted.
- State words: **reporting** (last sample under 3 minutes old), **late** (3 to 15), **silent**
  (over 15, with "since <time>"), **revoked**.

### 9.3 Launch as a product

- **The repo holds no instance.** The config in git has no instance's values. Dika's values
  live in a git-ignored file (`simetric.config.json` since section 10). (The first values stay
  in git history; none is a secret.)
- **README opens as a product page:** one sentence, a screenshot of the page (light and dark),
  what it costs, then "Deploy your own" in the fewest steps that were actually run. A "Deploy to
  Cloudflare" button goes in only if a real run of it produced a working copy; otherwise it is
  left out and the Report says why.
- **One-line sender install,** so a machine needs no clone:
  `curl -fsSL <raw URL>/sender/install | sh -s -- --url <address> --name <machine>`, the token
  read from standard input or a prompt, never from the command line. Still no `sudo`.
- **A landing page** in `site/` (plain HTML and CSS, no build tool, no tracker, nothing from
  another site): what it is, the screenshot, **a live demo** (the real page code running on
  made-up data generated in the browser, clearly marked as a demo), what it costs, how it
  compares in one honest table (it does less than Beszel, Netdata or Grafana; it needs no
  server), and the deploy steps. Published by GitHub Pages from a workflow, at
  `getsimetric.hamardikan.com` (first `hmrdkn-labs.github.io/simetric`; moved to his own domain
  on 2026-12-20).
- **`./check` runs on every push** in GitHub Actions. A tag `v1.0.0` and a GitHub release with
  short notes. Repo description, topics and homepage set.
- **Not done, Dika's:** announcing it anywhere (Hacker News, X, Reddit), a custom domain for the
  landing page, anything paid.

### 9.4 Open: defaults Dika can change

| Default | Built as |
|---|---|
| The word for uptime | "Uptime" for the share, chosen by Dika on 2026-12-23; "reporting" for the state, because a sleeping laptop and a dead server look the same to it. A per-machine "sleeps sometimes" flag would fix that; not built. |
| Levels | Amber stripes from 80%, solid red from 90%, and a word, for all three metrics. |
| Landing page address | `getsimetric.hamardikan.com`, a DNS record pointing at GitHub Pages. |
| Internal papers in the public repo | Removed on 2026-12-20, from the history too: the brief and the build reports. |

### 9.5 Rules added

| Rule | Question type | Method | Command |
|---|---|---|---|
| The reporting share counts minutes with a sample over minutes since the later of range start and first sample, from minute rows and from hourly `n` alike. | Example | Test | `./check test` |
| The hourly run stores `n` and the three maxima; the migration refills old hourly rows and changes nothing when run twice. | Example | Test | `./check test` |
| `/api/series` returns, per machine, state, points with minimum and maximum where averaged, reporting segments and the range's share. | Example | Test | `./check test` |
| The page's script parses and renders the demo data without an error, overview and machine view. | Example | Test in a headless DOM or browser | `./check page` |
| The config in git holds no database id, team domain or audience tag. | Pattern | Scan | `./check secrets` |
| The installer takes the token from standard input, never from an argument. | Example | Test | `./check sender` |
| The landing page and demo load nothing from another site. | Pattern | Scan | `./check site` |
| The page answers the three questions at a glance, in light and dark, on a laptop and a phone. | Judgment | Screenshots in `docs/screenshots/`, reviewed by the main agent, then Dika | none |

## 10. Slice 3: the `cf` CLI instead of Wrangler

Decided by Dika on 2026-12-21: Cloudflare work uses the `cf` CLI, and simetric moves first.
Where sections 1 to 9 say Wrangler or `wrangler.jsonc`, this section replaces it.

- **One tool.** `cf` deploys, runs the dev server, applies D1 migrations and runs the SQL behind
  `bin/simetric`. Wrangler is not a dependency: the build is Vite with the Cloudflare plugin,
  the tests use `@cloudflare/vitest-plugin`.
- **Config.** `cloudflare.config.ts` describes the Worker (the hourly schedule, the D1 binding,
  the variables, the password secret). It holds no instance: each copy's values are in
  `simetric.config.json`, git-ignored. Retention and address are changed there.
- **A stranger's steps are fewer.** `cf deploy` creates the D1 database by name, so there is no
  id to copy. The password goes in with the first deploy, from a git-ignored file
  (`cf deploy --secrets-file .secrets`), never on a command line.
- **Nothing in the Worker's behaviour changes,** and no table changes.

| Rule | Question type | Method | Command |
|---|---|---|---|
| The Worker builds from `cloudflare.config.ts` with no instance file present. | Example | `cf deploy --dry-run` | `./check types` |
| `bin/simetric` picks the database by `SIMETRIC_DB_ID`, then `databaseId`, then exact name. | Example | Test with a recording stand-in for `cf` | `./check test` |
| The config in git holds no database id, team domain or audience tag, and `simetric.config.json` is not in git. | Pattern | Scan | `./check secrets` |

## 11. Slice 4: one alert, when a machine goes silent

Decided by Dika on 2026-12-22, for v1.1.0. One message when a machine goes silent and one when it
returns, by email or to a webhook the user sets. A machine that is not always on, such as a personal
laptop, never alerts.

- **What counts.** Silent is the page's own word: no sample for more than 15 minutes. The Worker
  looks every 5 minutes, so a message leaves 15 to 21 minutes after the last sample. A return is
  noticed the same way, within about 5 minutes.
- **Two messages, no more.** `nas has not reported for 16 min` and
  `nas is reporting again, after 3 h 14 min`. Nothing repeats while it stays silent. Machines found in
  the same look share one message, a line each. The message holds names and times only.
- **Per machine: `bin/simetric machine alerts <name> on|off`.** On by default, and `machine add` says so
  and gives the command to turn it off: a machine wrongly left on costs one message, a machine wrongly
  left off fails when it matters. `machine list` shows the setting. Turning it off also forgets an open
  alert, so no return message follows. A revoked machine and one that never sent a sample never alert.
- **By email first,** through Cloudflare's own sending, decided by Dika on 2026-12-23: ntfy.sh, the
  first choice, answered 429 to the Worker, because it limits by network address and Workers share theirs.
  `alertTo` and `alertFrom` in `simetric.config.json`; the binding can send only from the one to the other.
- **Or a webhook:** a Worker secret, `ALERT_WEBHOOK_URL`, because anyone who knows it can send. Plain text in a
  POST. Discord and Slack want JSON and are not supported.
- **`"alerts": true` is the switch.** With `false`, or without a receiver, nothing is sent and nothing
  else changes.
- **A failed delivery is tried again** at the next look. The alert is recorded only after the message
  was accepted. No address appears in a log.
- **What it cannot tell.** Off, asleep and no network look the same. If the Worker or Cloudflare is
  down, no message comes.
- **One schedule.** The Worker's single cron trigger becomes every 5 minutes; the hourly work runs on
  minute 5 of the hour, as before.

| Rule | Question type | Method | Command |
|---|---|---|---|
| A machine silent for more than 15 minutes gives one message, and none again until it has returned. | Example | Test | `./check test` |
| A machine that returns after an alert gives one message with how long it was gone. | Example | Test | `./check test` |
| A machine with alerts off, revoked, or without any sample never gives a message, neither silent nor returned. | Example | Test | `./check test` |
| A failed delivery records nothing and is tried again at the next look. | Example | Test | `./check test` |
| Without a receiver nothing is sent, and the hourly work runs as before, once an hour. | Example | Test | `./check test` |
| The migration adds columns only: every machine, token and sample stays. | Example | Test | `./check test` |
| No address is in a log line, and the webhook is not in git. | Pattern | Test and scan | `./check test`, `./check secrets` |

## 12. Slice 5: the landing page, redesigned

Picked by Dika on 2026-12-22 from twelve first screens. It replaces the page described in 9.3; what
9.3 says about its address, publishing and loading nothing from another site stands.

- **One signature:** five made-up machines drawn in dots. A machine that goes silent loses its dots, and
  the sentence above names it in the product's own words. `site/scene.js` holds the facts;
  `site/signature.js` draws them. The visitor moves the light and stops machines.
- **Order:** first screen, live demo, what it tells you, who made it and what it has done, cost,
  comparison, getting it, closing action.
- **It holds** with scripts off, with reduced motion, by keyboard, in light and dark, from 320 px
  wide, and for every set of silent machines. Nothing moves by itself after the first two seconds.
- **`site/preview.png`** is the picture a shared link shows.

| Rule | Question type | Method | Command |
|---|---|---|---|
| The page loads nothing from another site. | Pattern | Scan | `./check site` |
| The sentence, the state words and the picture always agree, and every claim has a source. | Judgment | Review | none |
