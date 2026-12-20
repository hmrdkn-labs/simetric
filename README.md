# simetric

Simple metrics. CPU, memory and disk use for a handful of machines, one sample a minute, drawn
as a chart per machine. It runs on one Cloudflare Worker and one D1 database. There is nothing
to keep running.

It is not a logging, tracing or alerting tool. It measures three things per machine and shows
them over time. That is all.

## How it works

```
each machine, every minute          Cloudflare                          you
┌────────────────────────┐   HTTPS  ┌────────────────────────────┐
│ cron / launch agent    │ -------> │ Worker  POST /v1/samples   │
│  -> simetric-send      │  token   │    |  checks the token     │
│  reads CPU, mem, disk  │          │    v                       │
└────────────────────────┘          │ D1: samples (one row per   │
                                    │     machine per minute)    │
                                    │    ^                       │ <--- browser
                                    │ Worker, every hour:        │      GET /
                                    │  writes hourly averages,   │      (Access or
                                    │  deletes old minute rows   │       password)
                                    └────────────────────────────┘
```

- The **sender** is a small `sh` script. Cron (Linux) or a launch agent (macOS) starts it each
  minute. It reads the numbers, sends one HTTPS request with `curl` (or `wget`), and exits.
- The **Worker** takes the sample, finds the machine from the token, stamps the time itself
  (floored to the minute), and writes one row to D1. A second sample in the same minute replaces
  the first.
- **Every hour** (minute 5) the Worker writes hourly averages for finished hours, then deletes
  minute rows older than `RETENTION_DAYS` (90 by default). Hourly rows are kept forever.
- **The page** (`GET /`) is drawn by the page itself, with no chart library. Ranges: 1 hour,
  24 hours, 7 days, 90 days, all.

## Why a Worker with D1, and not OpenObserve, Grafana or Prometheus

OpenObserve, Grafana and Prometheus each need three things a Worker does not have:

1. a process that runs all the time,
2. a port it listens on,
3. a local disk to keep data on.

simetric needs none of the three. The Worker runs only when a request or the hourly timer
arrives, Cloudflare owns the port, and D1 holds the data. You do not rent, patch or reboot a
server to watch your servers. The price is that it does less: three numbers per machine, and a
fixed page.

## Size and price

Numbers below are for five machines, one sample a minute each.

**Rows**

- Per machine: 60 × 24 = 1,440 rows a day; 1,440 × 365 = 525,600 rows a year.
- Five machines: 7,200 rows a day; 2,628,000 rows a year.
- Hourly averages: 5 × 24 = 120 rows a day; 43,800 a year.

**Bytes per row.** A row is eight small numbers. The first brief counted about 100 bytes a row;
the design expects 40 to 60. This README uses the range 40 to 100. The measured figure is not
known until a copy has run: `bin/simetric report` prints the database size, and dividing it by
the row count gives bytes per row.

**Database size, five machines**

| | 40 bytes | 60 bytes | 100 bytes |
|---|---|---|---|
| One year, no retention (2,628,000 rows) | 105 MB | 158 MB | 263 MB |
| Steady state with 90-day retention (7,200 × 90 = 648,000 minute rows) | 26 MB | 39 MB | 65 MB |

With retention, add the hourly rows: 43,800 a year, about 2 to 4 MB a year at these row sizes.
Without retention, the database grows by the same amount every year. Both fit in the 5 GB that
D1 includes (see below).

**Requests and D1 rows written per month** (30 days)

| What | Arithmetic | Per month |
|---|---|---|
| Sample requests | 7,200 × 30 | 216,000 |
| Hourly runs | 24 × 30 | 720 |
| Page views (assumed: 100 a day, 2 requests each) | 200 × 30 | 6,000 |
| **Worker requests** | | **about 222,700** |
| Rows written, samples | 7,200 × 30 | 216,000 |
| Rows written, hourly averages | 120 × 30 | 3,600 |
| Rows written, retention deletes (once the database is 90 days old) | 7,200 × 30 | 216,000 |
| **D1 rows written** | | **about 435,600** |

Per day that is about 7,400 requests and 14,500 rows written. Each sample also reads about one
row (the token lookup).

**Against Cloudflare's allowances.** Read on 2026-12-20 from
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/):

| | Workers Free | Workers Paid ($5 a month) | simetric, five machines |
|---|---|---|---|
| Worker requests | 100,000 per day | 10 million per month included | 7,400 per day; 222,700 per month |
| D1 rows written | 100,000 per day | 50 million per month included | 14,500 per day; 435,600 per month |
| D1 rows read | 5 million per day | 25 billion per month included | well under both |
| D1 storage | 5 GB total | 5 GB included | 26 to 65 MB with retention |

Five machines use about 7% of the free daily request allowance and about 15% of the free daily
rows-written allowance. In steady state each machine writes 1,440 + 1,440 + 24 = 2,904 rows a day, so the free daily
limit of 100,000 rows written holds about 34 machines (100,000 ÷ 2,904). Under the Paid plan the
usage is below the included amounts, so no usage charges. Allowances change; check the two pages
above before you rely on these figures. D1 also counts queries you run yourself, including
`bin/simetric` commands.

## Deploy your own copy

You need: a Cloudflare account, Node.js with `npm`, `git`, and a few machines. For a custom
domain, the domain's zone must be on the same Cloudflare account. Without one, use the
`workers.dev` variant in step 4.

Every command below is run from the repository root unless a step says otherwise.

**1. Clone and install.**

```sh
git clone <the URL of this repository> simetric
cd simetric
npm ci
```

**2. Give wrangler a login.** Either log in in a browser:

```sh
node_modules/.bin/wrangler login
```

or use an API token (create one in the Cloudflare dashboard under My Profile > API Tokens, or
under Manage Account > Account API Tokens). The "Edit Cloudflare Workers" template gives
Workers Scripts Write, Workers Routes Write and Account Settings Read; add **D1 Write** (account
level). For a custom domain the token may also need Zone Read. Then:

```sh
export CLOUDFLARE_API_TOKEN='paste-the-token-here'
```

Do not paste a real token into a file in the repository. If your token can see more than one account, also `export CLOUDFLARE_ACCOUNT_ID=` with
the account you want.

**3. Create the D1 database.**

```sh
node_modules/.bin/wrangler d1 create simetric
```

It prints a `database_id` (a UUID). Copy it.

**4. Edit `wrangler.jsonc`.** Only these lines change:

- Line 4, `"name"`: the Worker's name, if you want something other than `simetric`.
- Line 12, `"database_name"`: leave as `simetric`, or the name you gave in step 3.
- Line 14, `"database_id"`: paste the id from step 3.
- Line 22, `"routes"`, and line 8, `"workers_dev"`: the address. Pick one.

  *Custom domain* (a hostname in a zone on your account; Cloudflare creates the DNS record). Keep
  `"workers_dev": false` and set the hostname:

  ```jsonc
  "workers_dev": false,
  // ...
  "routes": [{ "pattern": "metrics.example.com", "custom_domain": true }],
  ```

  *`workers.dev` address.* Set line 8 to `true` and delete line 22 (the whole `routes` line):

  ```jsonc
  "workers_dev": true,
  // no "routes" line
  ```

  The address is then `https://<name>.<your-subdomain>.workers.dev`. `wrangler deploy` prints
  it. On a first deploy wrangler may ask you to register a `workers.dev` subdomain.

Lines 26 to 29 (the Access variables) are step 6.

**5. Apply the schema to the remote database.**

```sh
node_modules/.bin/wrangler d1 execute DB --remote --file schema.sql
```

The schema uses `CREATE TABLE IF NOT EXISTS`, so running it again does no harm.

**6. Decide who may read the page.** The page and `/api/*` are closed until you choose one of
these. With neither, they answer 503.

*Option A, a password.* First empty the two Access values in `wrangler.jsonc`, lines 27 and 29.
The repository ships with its author's values there, and while both are set the Worker uses
Access and ignores the password (every request gets 403):

```jsonc
"ACCESS_TEAM_DOMAIN": "",
"ACCESS_AUD": ""
```

Then, after step 7, because the Worker must exist first:

```sh
node_modules/.bin/wrangler secret put VIEW_PASSWORD
```

Type the password at the prompt. The browser asks for HTTP Basic sign-in; the user name can be
anything.

*Option B, Cloudflare Access.* In the Cloudflare dashboard, go to Zero Trust > Access controls >
Applications and add a self-hosted application for your Worker's hostname, with a policy that
allows only the people you choose. Then:

- The **team domain** is `<your-team-name>.cloudflareaccess.com`.
- The **AUD tag** is on the application: Edit > Additional settings > Application Audience
  (AUD) Tag.
- **Let `/v1/` through.** Senders carry a bearer token, not an Access login. Add a second
  Access application for the path `/v1/` on the same hostname, with a Bypass policy for
  Everyone. (The Worker still checks the token on every request there.) Without this, every
  sender gets an Access login page instead of a 204.
- Put the two values in `wrangler.jsonc`, lines 27 and 29:

  ```jsonc
  "ACCESS_TEAM_DOMAIN": "your-team-name.cloudflareaccess.com",
  "ACCESS_AUD": "the AUD tag from the application"
  ```

The Worker verifies the Access token on every page and `/api` request (signature, audience,
expiry). If both Access and a password are set, Access is used.

**7. Deploy.**

```sh
node_modules/.bin/wrangler deploy
```

Note the address it prints. If you chose option A, run the `secret put` command from step 6
now.

**8. Copy the sender to a machine.** For a machine you reach by `ssh` (use your own user and
host):

```sh
scp -r sender you@machine:/tmp/simetric-sender
```

**9. Add the machine and install its sender in one pipe.** `bin/simetric machine add <name>`
makes a token, stores its hash in D1 and prints the token, and only the token, on stdout (its
other messages go to stderr). Piping it into the installer means the token never lands in shell
history or in a file on the way. Names are 1 to 63 characters of `a-z`, `0-9` and `-`. For
`--url` use your own address: `https://`, no trailing slash, no path.

```sh
bin/simetric machine add laptop | ssh you@machine '/tmp/simetric-sender/install --url https://metrics.example.com --machine laptop --token-stdin'
ssh you@machine 'rm -rf /tmp/simetric-sender'
```

For the machine you are sitting at, skip step 8 and run, from the repository root:

```sh
bin/simetric machine add laptop | sender/install --url https://metrics.example.com --machine laptop --token-stdin
```

The installer copies the script to `~/.local/bin/simetric-send`, writes
`~/.config/simetric/config` and `~/.config/simetric/token` (mode 600), adds the crontab line
(Linux) or a launch agent (macOS), and sends one sample to show it works. On success it prints
`sample accepted: HTTP 204`. It must be run as the plain user, not with `sudo`.

On a Mac with no one logged in at the screen (for example over `ssh`), the launch agent cannot be
loaded. The installer says so and prints the `launchctl bootstrap` command to run when someone
is logged in.

**10. Check that it works.** Wait two or three minutes, then:

```sh
bin/simetric report
```

Each installed machine should show a few rows and a small largest gap (60 seconds when nothing
was missed). Then open your address in a browser, sign in, and look for a chart per machine.

## Day to day

- **List machines:** `bin/simetric machine list`.
- **Revoke a machine:** `bin/simetric machine revoke laptop`. Its next sample gets 401. Other
  machines are not affected. Its samples stay.
- **New token for a machine:** revoke it, then `bin/simetric machine add laptop` again (it keeps
  its samples) and install the new token with the pipe from step 9 (step 8 is only needed once per machine, and only if the `sender/` copy is gone). Running `install` again
  replaces the old token file. `machine add` refuses a name that is live.
- **Remove the sender from a machine:** run `sender/install --remove` there (from the copied
  `sender/` directory, or from this repository). It removes the script, the crontab line or
  launch agent, and the cache. It keeps `~/.config/simetric/`; add `--purge` to remove that too.
  Also revoke the machine so its token stops working.
- **Change the retention:** edit `RETENTION_DAYS` in `wrangler.jsonc` (line 25) and run
  `node_modules/.bin/wrangler deploy`. Lowering it deletes older minute rows at the next hourly
  run. Raising it only stops deleting; rows already deleted do not come back.
- **`~/.cache/simetric/last-error`:** the sender writes one line here (time and reason) when a
  run fails, for example a 401 or no network. The next good run deletes the file. If it is
  there, the last attempt failed.
- **A sleeping laptop:** it sends nothing while asleep, so the line in the chart simply breaks.
  The page does not join points that are far apart. Nothing is filled in.
- **Database size:** `bin/simetric report` ends with `database size: … bytes`.

## What the sender reads

It needs no `sudo`. Cron (a line in the user's own crontab) or a launch agent in
`~/Library/LaunchAgents` starts it as the user.

| | Linux | macOS |
|---|---|---|
| CPU % | `/proc/stat`: busy time ÷ total time since the previous run (the state is a small file in `~/.cache/simetric/`; on the first run it takes two readings one second apart) | the second sample of `top -l 2`: 100 − idle |
| Cores | count of `cpu<N>` lines in `/proc/stat` | `sysctl -n hw.ncpu` |
| Memory used | `/proc/meminfo`: (MemTotal − MemAvailable) × 1024 | `vm_stat`: (anonymous − purgeable + wired + compressor pages) × page size |
| Memory total | `MemTotal` × 1024 | `sysctl -n hw.memsize` |
| Disk | `df -Pk /`: used, and used + available (what a normal user can use) | `df -Pk /System/Volumes/Data`: used, and total size |

One run takes at most about 20 seconds. The sender uses `curl`, or `wget` when there is no
`curl`.

## Security

- One token per machine, `smt_` and 40 hex characters. The Worker stores only its SHA-256, so a
  leaked database does not leak tokens. A token writes only to its own machine; the body cannot
  choose another.
- The token file `~/.config/simetric/token` must be mode 600. The sender refuses to run if
  group or others can read it.
- The page and `/api/*` are closed unless Cloudflare Access or `VIEW_PASSWORD` is set (503
  otherwise). `/v1/samples` is never behind either; it has its own tokens.
- The page loads nothing from other sites: its security policy allows only its own inline
  script and the Worker's own `/api`.
- With a BusyBox `wget` (no `curl`), the token is visible in the process list for the second the
  request takes. With `curl` or GNU `wget` it is not.
- Do not commit `.dev.vars` or a token file. `./check secrets` looks for them.

## Development

`./check` runs everything; `./check <part>` runs one. Parts, in order:

| Part | What it does |
|---|---|
| `types` | `tsc --noEmit` on the Worker |
| `test` | the Worker's tests (in the Workers runtime, locally) and the `bin/simetric` test |
| `sender` | `sh -n` and `shellcheck` (if installed) on the scripts, and the sender's tests with fake `/proc` input |
| `secrets` | no token-shaped strings or secret files in git, history included |
| `docs` | every command named in the rule table of `SPEC.md` exists |

To run the Worker on your machine, on a port other than the default 8787:

```sh
node_modules/.bin/wrangler dev --port 8799
```

Local runs use a local database, not the remote one. Create its tables with
`node_modules/.bin/wrangler d1 execute DB --local --file schema.sql`, and put
`VIEW_PASSWORD=something` in a `.dev.vars` file (it is git-ignored) to open the page. To use
`bin/simetric` against the local database: `SIMETRIC_LOCAL=1 bin/simetric machine list`.

`SPEC.md` says what is built and which command checks each rule. `docs/BRIEF.md` has the
decisions behind it.

## Licence

MIT. See `LICENSE`.
