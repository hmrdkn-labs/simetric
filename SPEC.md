# Spec: simetric

Status: written by the main agent from `docs/BRIEF.md` on 2026-12-20, mode `auto`. Dika has not
read it; he accepts at the end. One slice: there is nothing smaller worth accepting alone.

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
- **`bin/simetric`** (shell, wraps `wrangler d1 execute`): `machine add <name>` prints a new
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
  off. Wrangler is given `CLOUDFLARE_API_TOKEN=$(~/.local/bin/cf-oauth-token)`; never
  `wrangler login`; local dev not on port 8787.
- Reading is behind Cloudflare Access, allowing only Dika's email, with `/v1/` let through to the
  Worker's own token check. If the login on home-mbp cannot create an Access application, the
  instance uses `VIEW_PASSWORD` instead (kept in a mode-600 file on home-mbp, not in git) and the
  evidence page says so.
- Five machines, one token each: home-mbp, laptop, workstation, homelab, edge. Linux by `crontab`,
  the Macs by a launch agent loaded by hand. The same agent is declared in
  `~/universe/src/darwin/automation.nix` for the next `darwin-rebuild switch`, which is Dika's.
- Tokens exist in two places only: the machine's own file, and as a hash in D1.

## 3. Out of scope

Logs, traces, alerts, more metrics, per-disk or per-process detail, R2, user accounts, a
dashboard builder, making the repo public, changing `bin/infra-status`.

## 4. Open: defaults Dika can change

| Default | Built as | To change it |
|---|---|---|
| Retention | Minute rows 90 days, hourly averages forever | `RETENTION_DAYS` in `wrangler.jsonc`. The first deletion is 90 days away. |
| Address | `simetric.hamardikan.com` | The route in `wrangler.jsonc`. |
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

The five checks in `docs/BRIEF.md`, answered on one evidence page from `bin/simetric report` and
recorded commands. Order of the live steps: deploy, install five senders, revoke and re-issue one
token (check 3), deploy and delete the throwaway copy (check 4), then one untouched hour
(checks 1, 2 and 5).
