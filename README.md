# simetric

CPU, memory and disk for a handful of machines, as one page, on one Cloudflare Worker and one D1 database, with nothing to keep running.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark-1440.png">
  <img alt="The overview page: one line per machine, silent ones first, with level bars for CPU, memory and disk, CPU over the last 24 hours in dots, and when each machine reported." src="docs/screenshots/overview-light-1440.png">
</picture>

**[Live demo](https://getsimetric.hamardikan.com/demo/)**: the real page, on made-up data.

## What it costs

Nothing, for five machines, on Cloudflare's free plan. Five machines sending one sample a
minute use about 8% of the free daily request allowance and about 15% of the free daily
rows-written allowance. One page left open all day reads at most about a fifth of the free
daily rows-read allowance (the worst case, on the 24 hours view, is worked out below). The
free plan holds about 34 machines. Numbers and arithmetic are in
[Size and price](#size-and-price).

## Deploy your own

You need a Cloudflare account, [Bun](https://bun.sh), Node.js 22.19 or newer, `git`, and the
machines you want to watch. Bun installs the packages and runs simetric's own scripts; Node.js
is what the Cloudflare CLI runs on. Run every command from the repository root.

1. **Clone, install, sign in.**

   ```sh
   git clone https://github.com/hmrdkn-labs/simetric
   cd simetric
   bun install
   node_modules/.bin/cf auth login
   ```

   `cf` is the Cloudflare CLI; `bun install` installs it. For a script or CI, use an API token
   instead: `export CLOUDFLARE_API_TOKEN=...`. Give it Workers Scripts Write, Workers Routes
   Write, Account Settings Read and D1 Write. Never put a token in a file in the repository.

2. **Make your own config.** Your values go in a file that git ignores:

   ```sh
   cp simetric.config.example.json simetric.config.json
   ```

   In `simetric.config.json`:

   - `name`: the Worker's name and the database's name. Keep `simetric` unless it is taken.
   - `domain`: a hostname in a zone on your Cloudflare account, such as `metrics.example.com`.
     Delete the line to get a `workers.dev` address instead.
   - `accessTeamDomain` and `accessAud`: leave empty unless you use Cloudflare Access (step 3).

3. **Say who may read the page.** The page and `/api/*` are closed to everyone else.

   *A password.* Put it in a file named `.secrets`, which git ignores, readable only by you:

   ```sh
   (umask 077; printf 'VIEW_PASSWORD=%s\n' 'choose-a-long-password' > .secrets)
   ```

   The browser asks for HTTP Basic sign-in; the user name can be anything.

   *Cloudflare Access.* In the dashboard, under Zero Trust > Access controls > Applications,
   add a self-hosted application for your hostname with a policy that allows only the people
   you choose. Put its team domain (`<team>.cloudflareaccess.com`) in `accessTeamDomain` and
   its Application Audience (AUD) tag in `accessAud`, both in `simetric.config.json`. Add a
   second application for the path `/v1/` on the same hostname with a Bypass policy for
   Everyone: senders carry a token, not an Access login, and the Worker checks that token on
   every request. With both Access values set, the password is not used and no `.secrets` file
   is needed.

4. **Deploy.** With a password:

   ```sh
   node_modules/.bin/cf deploy --secrets-file .secrets
   ```

   With Cloudflare Access:

   ```sh
   node_modules/.bin/cf deploy
   ```

   The first deploy creates the D1 database (named as `name`) and prints the address. Later
   deploys keep the password, so plain `cf deploy` is enough; to change the password, edit
   `.secrets` and deploy with `--secrets-file` again.

5. **Create the tables.**

   ```sh
   bin/simetric migrate
   ```

   Run it again after an update; it applies only what is new. `bin/simetric` finds the database
   by the `name` in `simetric.config.json`.

6. **Add a machine.** Names are 1 to 63 characters of `a-z`, `0-9` and `-`.

   ```sh
   bin/simetric machine add laptop
   ```

   It prints a token, once. Only its hash is stored.

7. **Install the sender on that machine.** Run this on the machine, as the plain user (no
   `sudo`). It asks for the token; paste it. Typing is hidden.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/hmrdkn-labs/simetric/main/sender/install | sh -s -- --url https://metrics.example.com --name laptop
   ```

   `--url` is your address: `https://`, no trailing slash, no path. The installer downloads
   `simetric-send`, puts it in `~/.local/bin`, adds a crontab line (Linux) or a launch agent
   (macOS), and sends one sample. On success it prints `sample accepted: HTTP 204`.

   There is no option that takes the token, so it never lands in your shell history or in the
   process list. To install without a terminal, save the installer to a file and pipe the token
   in (here from your own machine over `ssh`):

   ```sh
   bin/simetric machine add laptop | ssh you@laptop 'curl -fsSL -o /tmp/simetric-install https://raw.githubusercontent.com/hmrdkn-labs/simetric/main/sender/install && sh /tmp/simetric-install --url https://metrics.example.com --name laptop --token-stdin; rm -f /tmp/simetric-install'
   ```

   On a Mac with nobody logged in at the screen, the launch agent cannot be loaded. The
   installer says so and prints the `launchctl bootstrap` command to run later.

8. **Check.** Wait two or three minutes, then:

   ```sh
   bin/simetric report
   ```

   Each machine should show a few rows and a small largest gap (60 seconds when nothing was
   missed). Then open your address, sign in, and look for a row per machine.

## Alerts

Optional. One message when a machine goes silent, and one when it returns:

```
nas has not reported for 16 min
nas is reporting again, after 3 h 14 min
```

Silent means what it means on the page: no sample for more than 15 minutes. The Worker looks
every 5 minutes, so the first message leaves 15 to 21 minutes after the last sample, and a
return is told within about 5 minutes. Nothing repeats while a machine stays silent. Machines
found in the same look share one message, a line each. The message holds names and times only.

They come by **email, through your own Cloudflare account**: free on every plan, because they go
to an address you have confirmed. It needs a domain on that account.
Without a domain, or for another app, use [a webhook](#alerts-to-a-webhook) instead.

A copy that is already running updates first (`git pull`, `bun install`). Then, from the
repository root:

1. **Set up the sender and confirm your address,** in the Cloudflare dashboard under Compute, Email
   Service:
   - **Email Sending, Onboard Domain.** This adds records under `cf-bounce.<your domain>` and leaves
     the records that receive your mail alone. If the domain has no DMARC record it also adds one that
     says `p=reject`: if you send mail from this domain through another provider, check that its mail
     passes DMARC first. A domain that already has Email Routing also works without this step;
     Cloudflare calls that the older way.
   - **Email Routing, Destination Addresses.** Add your own address and press the link in the email
     you get.
2. **Turn alerts on for this copy,** in `simetric.config.json`:

   ```json
   "alerts": true,
   "alertTo": "you@gmail.com",
   "alertFrom": "simetric@example.com"
   ```

   `alertTo` is the address you confirmed. `alertFrom` is any name at your domain; it does not have
   to exist.
3. **Update the tables:** `bin/simetric migrate`.
4. **Turn alerts off for machines that are not always on,** such as a personal laptop, **before
   you deploy.** Alerts are on for every machine otherwise, and the first look reports every one
   that is silent.

   ```sh
   bin/simetric machine alerts laptop off
   bin/simetric machine list
   ```

5. **Deploy:** `node_modules/.bin/cf deploy`
6. **See that it works:** stop the sender on one machine that has alerts on, wait
   about 20 minutes for the first message, start it again, and wait about 5 minutes for the
   second.

   | | Stop | Start again |
   |---|---|---|
   | Linux | `crontab -e`, put `#` before the `simetric` line | remove the `#` |
   | macOS | `launchctl bootout gui/$(id -u)/com.simetric.send` | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.simetric.send.plist` |

   No email? Look in the spam folder first. A refused message makes that scheduled run fail and is
   tried again at the next look; the Worker's log (dashboard, the Worker, Observability) says
   `alert not delivered` and why, never an address.

To stop alerts for one machine, `bin/simetric machine alerts <name> off` (this also forgets an
open alert, so no return message follows). To stop them altogether, set `"alerts": false` in
`simetric.config.json` and deploy.

**What it cannot tell.** Off, asleep and no network look the same. If the Worker, D1 or
Cloudflare is down, no message comes, so no message does not prove that all is well. An accepted
message does not prove that you saw it. And it is silence only: a full disk or a busy
CPU sends nothing.

### Alerts to a webhook

Instead of email, the same text can go as a plain text `POST` to an address you choose, such as
your own [ntfy](https://docs.ntfy.sh/install/) server. **The public `ntfy.sh` did not work for us:** it
limits free use by the sender's network address, and Workers share theirs with many others, so it
answered 429. Discord and Slack want JSON and are not supported.

Leave `alertTo` and `alertFrom` empty, set `"alerts": true`, put the address in `.secrets` (git
ignores it; anyone who knows it can send you messages), and give that file to the deploy:

```sh
(umask 077; echo 'ALERT_WEBHOOK_URL=<your address>' >>.secrets)
node_modules/.bin/cf deploy --secrets-file .secrets
```

It must answer 2xx within 10 seconds; redirects are not followed. Later deploys keep the address.
After you stop using it, `node_modules/.bin/cf workers secrets delete ALERT_WEBHOOK_URL --worker simetric`.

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
                                    │    |                       │      GET /
                                    │    |                       │      (Access or
                                    │ Worker, on a timer:        │       password)
                                    │  hourly rows, old minute   │
                                    │  rows, alerts              │ ---> your phone
                                    └────────────────────────────┘
```

- The **sender** is a small `sh` script. Cron (Linux) or a launch agent (macOS) starts it each
  minute. It reads the numbers, sends one HTTPS request with `curl` (or `wget`), and exits.
- The **Worker** takes the sample, finds the machine from the token, stamps the time itself
  (floored to the minute), and writes one row to D1. A second sample in the same minute replaces
  the first.
- **Every 5 minutes** the Worker runs on its one schedule. With [alerts](#alerts) it then looks
  for machines that went silent or returned.
- **Every hour** (at minute 5) it writes one `hourly` row per machine for each finished
  hour: the number of minute rows (`n`) and the average, minimum and maximum of CPU, memory and
  disk. Then it deletes minute rows older than `RETENTION_DAYS` (90 by default). Hourly rows are
  kept forever.
- **The page** (`GET /`) is drawn by the page itself, with no chart library. Ranges: 1 hour,
  24 hours, 7 days, 90 days, all. For each machine it shows the three charts, the average and
  the peak, and how much of the range the machine reported.
- **Reporting, not uptime.** A minute counts as reported when a sample for it arrived. That
  says the sender reached the Worker. It does not say the machine was up and serving, and a
  sleeping laptop shows as not reporting.

## Why a Worker with D1, and not OpenObserve, Grafana or Prometheus

OpenObserve, Grafana and Prometheus each need a process that runs all the time, a port it
listens on, and a local disk to keep data on. simetric needs none of the three. The Worker
runs only when a request arrives or the five-minute timer fires, Cloudflare owns the port, and D1 holds
the data. You do not rent, patch or reboot a server to watch your servers.

The price is that it does less: three numbers per machine, a fixed page, and one
[alert](#alerts), for silence. It is not a logging or tracing tool.

## Size and price

Numbers are for five machines, one sample a minute each.

**Rows.** Per machine: 1,440 a day, 525,600 a year. Five machines: 7,200 a day, 2,628,000 a
year. Hourly rows: 120 a day, 43,800 a year.

**Bytes per row.** A minute row is eight small numbers. The first brief counted about 100
bytes; the design expects 40 to 60. This README uses 40 to 100. The measured figure is not
known until a copy has run: `bin/simetric report` prints the database size, and dividing it by
the row count gives bytes per row. An hourly row carries seven more numbers than a minute row
and is larger; at 150 bytes, 43,800 of them are about 7 MB.

| Database size, five machines | 40 bytes | 60 bytes | 100 bytes |
|---|---|---|---|
| One year, no retention (2,628,000 rows) | 105 MB | 158 MB | 263 MB |
| Steady state, 90-day retention (648,000 minute rows) | 26 MB | 39 MB | 65 MB |

Both fit in the 5 GB that D1 includes.

**Requests and D1 rows written per month** (30 days)

| What | Arithmetic | Per month |
|---|---|---|
| Sample requests | 7,200 × 30 | 216,000 |
| Scheduled runs (every 5 minutes) | 288 × 30 | 8,640 |
| Page views (assumed: 100 a day, 2 requests each) | 200 × 30 | 6,000 |
| **Worker requests** | | **about 230,600** |
| Rows written, samples | 7,200 × 30 | 216,000 |
| Rows written, hourly rows | 120 × 30 | 3,600 |
| Rows written, retention deletes (once the database is 90 days old) | 7,200 × 30 | 216,000 |
| **D1 rows written** | | **about 435,600** |

Page views are an assumption, not a measurement. Each sample also reads about one row (the
token lookup). With alerts, each look reads 10 rows for five machines (15 while every one of
them has an open alert), measured in `test/alerts.test.ts`: at most 4,320 a day. Each alert or
return writes one row.

**Against Cloudflare's allowances,** read on 2026-12-20 from
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/):

| | Workers Free | Workers Paid ($5 a month) | simetric, five machines |
|---|---|---|---|
| Worker requests | 100,000 per day | 10 million per month included | 7,700 per day; 230,600 per month |
| D1 rows written | 100,000 per day | 50 million per month included | 14,500 per day; 435,600 per month |
| D1 rows read | 5 million per day | 25 billion per month included | 0.2 to 1.1 million a day per tab left open, see below |
| D1 storage | 5 GB total | 5 GB included | 26 to 65 MB with retention |

**D1 rows read by an open page.** Measured with `meta.rows_read` in `test/series.test.ts`: five
machines, a minute row for each of the last 8 days, hourly rows for 100 days. The page asks for
the full series when you open it or change the range, then every minute for the state only
(25 rows: the machines, their first and newest sample), and for the full series again every
minute on 1 hour, every 10 minutes on 24 hours, every 30 minutes on the longer ranges.

| Range | Rows, one full request | Rows, one `only=state` request | Full + state requests a day | Rows a day, one tab open all day | Share of the free 5 million |
|---|---|---|---|---|---|
| 1 hour | 334 | 25 | 1,440 + 0 | 480,960 | 10% |
| 24 hours | 7,234 | 25 | 144 + 1,296 | 1,074,096 | 21% |
| 7 days | 2,973 | 25 | 48 + 1,392 | 177,504 | 4% |
| 90 days | 12,933 | 25 | 48 + 1,392 | 655,584 | 13% |
| All (100 days of history) | 14,133 | 25 | 48 + 1,392 | 713,184 | 14% |

**Worst case: one tab on the 24 hours view, left open all day, reads about 1.07 million rows,
21% of the free allowance.** Five such tabs spend all of it; D1 then refuses every query,
including the senders' token lookups, until the day rolls over. The senders themselves read
about 7,200 rows a day (one token lookup per sample). A hidden tab asks for nothing. The `all`
range reads more as the history grows (one hourly row per machine per hour, 43,800 a year for
five machines in each full request), so a tab left on `all` for a database a year old reads
about 2.1 million rows a day.

Each machine writes 1,440 + 1,440 + 24 = 2,904 rows a day, so the free limit of 100,000 rows
written a day holds about 34 machines. Allowances change; check the two pages above before you
rely on these figures. D1 also counts queries you run yourself, including `bin/simetric`
commands.

## Day to day

- **List machines:** `bin/simetric machine list`.
- **Alerts per machine:** `bin/simetric machine alerts laptop off` (or `on`). See
  [Alerts](#alerts).
- **Revoke a machine:** `bin/simetric machine revoke laptop`. Its next sample gets 401. Other
  machines are not affected. Its samples stay.
- **New token for a machine:** revoke it, run `bin/simetric machine add laptop` again (it keeps
  its samples), then install again with the token piped in (the second form in step 7). Given a
  token on standard input, the installer replaces the token file. `machine add` refuses a name
  that is live. The machine keeps its alerts setting; with alerts on, install promptly, or
  its silence is reported.
- **Remove the sender from a machine:** download the installer and run it with `--remove`:

  ```sh
  curl -fsSL -o /tmp/simetric-install https://raw.githubusercontent.com/hmrdkn-labs/simetric/main/sender/install
  sh /tmp/simetric-install --remove
  ```

  It removes the script, the crontab line or launch agent, and the cache. It keeps
  `~/.config/simetric/`; add `--purge` to remove that too. Also revoke the machine so its token
  stops working.
- **Update the Worker:** `git pull`, `bun install`, `bin/simetric migrate`, then
  `node_modules/.bin/cf deploy`. What changed is in [CHANGELOG.md](CHANGELOG.md); a copy of
  1.0.0 needs [these steps](CHANGELOG.md#updating-from-100) once.
- **Change the retention:** set `"retentionDays"` in `simetric.config.json` and deploy.
  Lowering it deletes older minute rows at the next hourly run. Raising it only stops
  deleting; rows already deleted do not come back.
- **`~/.cache/simetric/last-error`:** the sender writes one line here (time and reason) when a
  run fails, for example a 401 or no network. The next good run deletes the file. If it is
  there, the last attempt failed.
- **A sleeping laptop:** it sends nothing while asleep, so its line breaks and its reporting
  share drops. Nothing is filled in.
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
- No installer option takes a token. It comes from standard input, from a file, or from a
  hidden prompt, so it stays out of shell history and the process list.
- The token file `~/.config/simetric/token` must be mode 600. The sender refuses to run if
  group or others can read it.
- The page and `/api/*` are closed unless Cloudflare Access or `VIEW_PASSWORD` is set (503
  otherwise). `/v1/samples` is never behind either; it has its own tokens.
- The alert address is a Worker secret. It is not in any log line or in git.
- The page loads nothing from other sites: its security policy allows only its own inline
  script and the Worker's own `/api`.
- With a BusyBox `wget` (no `curl`), the token is visible in the process list for the second the
  request takes. With `curl` or GNU `wget` it is not.
- Do not commit `simetric.config.json`, `.secrets`, `.dev.vars` or a token file. They are
  git-ignored, and `./check secrets` looks for them and for database ids and Access values in
  `cloudflare.config.ts`.

To report a security problem, see [SECURITY.md](SECURITY.md).

## Development

`./check` runs everything; `./check <part>` runs one. GitHub Actions runs `./check` on every
push and pull request. Parts, in order:

| Part | What it does |
|---|---|
| `types` | `tsc --noEmit` on the Worker, and `cf deploy --dry-run` (builds it, uploads nothing) |
| `test` | the Worker's tests (in the Workers runtime, locally) and the `bin/simetric` test |
| `page` | the generated page files are current, and the page renders the demo data in a headless DOM |
| `sender` | `sh -n` and `shellcheck` (if installed) on the scripts, and the sender's and installer's tests with fake `/proc` input |
| `secrets` | no token-shaped strings, alert addresses or secret files in git, history included; no instance values in `cloudflare.config.ts` |
| `site` | `site/` loads nothing from another site |
| `docs` | every command named in the rule tables of `SPEC.md` exists |

To run the Worker on your machine, on a port other than the default 8787:

```sh
node_modules/.bin/cf dev -- --port 8799
```

Local runs use a local database, not the remote one. Create its tables with
`SIMETRIC_LOCAL=1 bin/simetric migrate`, and put `VIEW_PASSWORD=something` in a `.dev.vars`
file (it is git-ignored) to open the page. `SIMETRIC_LOCAL=1 bin/simetric machine list` then
reads the local database. `SIMETRIC_CONFIG=<file>` picks another instance file than
`simetric.config.json`.

The Worker is described in `cloudflare.config.ts` and built by Vite (`vite.config.ts`); there
is no Wrangler in this repository.

`SPEC.md` says what is built and which command checks each rule.

## Licence

MIT. See `LICENSE`.
