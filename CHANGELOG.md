# Changelog

What changes for someone who runs a copy. Newest first.

## 1.1.0 (2026-12-23)

- **One alert, when a machine goes silent** (optional): an [email](README.md#alerts), sent free
  through your own Cloudflare account, and one when it returns. Or a webhook. `bin/simetric machine alerts <name>
  on|off`; on by default. `machine list` shows the setting.
- **A new page:** one line per machine, silent ones first. A level bar for CPU, memory and disk,
  used of total, CPU over time in dots with its peak, and uptime with a bar of when it reported.
- **A new D1 migration** (`migrations/0003_alerts.sql`, two columns added to `machines`).
  **Every copy that updates runs `bin/simetric migrate`, before the deploy**, with or without
  alerts: the new `bin/simetric` needs the columns too.
- The Worker's one schedule is now every 5 minutes; the hourly work still runs at minute 5.
- **Cloudflare's `cf` CLI replaces Wrangler**, to deploy, to run locally, and inside
  `bin/simetric`.
- **Bun replaces npm.** You need [Bun](https://bun.sh) and Node.js 22.19 or newer.
- **Your values are in `simetric.config.json`**, not `wrangler.instance.jsonc`.
  `SIMETRIC_CONFIG=<file>` now names a file of that kind.
- **A new copy takes one step less:** the first deploy creates the database, and takes the
  page's password from a `.secrets` file.
- The page has a favicon.
- The senders are unchanged.

### Updating from 1.0.0

There is one new D1 migration, which only adds columns. Your machines, tokens and samples stay
as they are, and **the senders on your machines do not need to be reinstalled**.

You need [Bun](https://bun.sh) and Node.js 22.19 or newer. Run every command from the
repository root.

1. **Keep your old values, then pull.** You should have them in `wrangler.instance.jsonc`. If
   you edited `wrangler.jsonc` itself instead, move your changes out of the way first:

   ```sh
   cp wrangler.jsonc wrangler.instance.jsonc
   git restore wrangler.jsonc
   ```

   Then (the first line matters if you checked out the `v1.0.0` tag):

   ```sh
   git switch main
   git pull
   ```

2. **Install the new tools and sign in.** An exported `CLOUDFLARE_API_TOKEN` with the same
   permissions works instead of signing in.

   ```sh
   rm -rf node_modules
   bun install
   node_modules/.bin/cf auth login
   ```

3. **Move your values across.**

   ```sh
   cp simetric.config.example.json simetric.config.json
   ```

   | In `wrangler.instance.jsonc` | In `simetric.config.json` |
   |---|---|
   | `name` | `name`. It must be the same, or you deploy a second Worker. |
   | `database_id` | `databaseId` (add this line). Without it the database is looked up by `name`. |
   | `routes`, the `pattern` | `domain`. On a `workers.dev` address, delete the `domain` line. |
   | `ACCESS_TEAM_DOMAIN` | `accessTeamDomain` |
   | `ACCESS_AUD` | `accessAud` |
   | `RETENTION_DAYS` | `retentionDays`, a number (add this line if it is not 90) |

4. **Update the tables and check that you reach your database.** The second command should
   list your machines:

   ```sh
   bin/simetric migrate
   bin/simetric machine list
   ```

   If you want [alerts](README.md#alerts), set them up now, before you deploy.

5. **Deploy**, after checking `name` once more (alerts to a webhook also need `--secrets-file .secrets`):

   ```sh
   node_modules/.bin/cf deploy
   ```

   A password you set with `wrangler secret put` stays on the Worker, so you do not need a
   `.secrets` file. If the deploy stops with "required secrets have not been set" and says the
   Worker does not exist yet, `name` is wrong: fix it, do not add a password. If the name is
   right and no password was ever set, [put one in `.secrets`](README.md#deploy-your-own) and
   run `node_modules/.bin/cf deploy --secrets-file .secrets`.

6. **Check, then remove the old file.** Open your page and run `bin/simetric report`: new
   samples should be arriving. Then delete `wrangler.instance.jsonc`. Git no longer ignores it,
   so it could be committed by mistake.

   ```sh
   rm wrangler.instance.jsonc
   ```

## 1.0.0 (2026-12-20)

First release. CPU, memory and disk for a handful of machines, as one page, on one Cloudflare
Worker and one D1 database.

- **The page:** one sentence of state at the top, a row per machine on one time axis, and a page
  per machine with three charts. Light and dark, keyboard, phone width.
- **Reporting, not uptime:** a bar per machine shows which minutes had a sample. simetric cannot
  tell off from asleep, and says so.
- **Senders:** one `sh` script per machine, run by `crontab` (Linux) or a launch agent (macOS),
  installed with one line and no `sudo`.
- **Cost:** nothing for five machines on Cloudflare's free plan.
