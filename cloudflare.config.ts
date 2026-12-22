import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, triggers } from "cf/config";

// Your own values go in simetric.config.json (git-ignored), not here:
//   cp simetric.config.example.json simetric.config.json
// SIMETRIC_CONFIG=<file> picks another file. Every key is optional.
interface Instance {
  /** The Worker's name and the D1 database's name. Default "simetric". */
  name?: string;
  /** A hostname in a zone on your account. Without it the Worker is on its workers.dev address. */
  domain?: string;
  /** An existing D1 database's id. Without it `cf deploy` finds the database by name, or creates it. */
  databaseId?: string;
  /** Cloudflare Access: your team domain, <team>.cloudflareaccess.com */
  accessTeamDomain?: string;
  /** Cloudflare Access: the application's AUD tag. */
  accessAud?: string;
  /** Days to keep minute rows. Hourly rows are kept forever. Default 90. */
  retentionDays?: number;
  /** Alerts when a machine goes silent. Declares the secret ALERT_WEBHOOK_URL (see the README). */
  alerts?: boolean;
}

const file = process.env.SIMETRIC_CONFIG ?? new URL("./simetric.config.json", import.meta.url).pathname;

export default defineConfig(({ mode }) => {
  // The tests (mode "test") never see an instance's values.
  const my: Instance = mode !== "test" && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const name = my.name ?? "simetric";
  const access = Boolean(my.accessTeamDomain && my.accessAud);
  // `cf dev` (mode "development") uses the local database that `SIMETRIC_LOCAL=1 bin/simetric` fills.
  const databaseId = mode === "development" ? "00000000-0000-4000-8000-000000000000" : my.databaseId;
  return {
  worker: {
    name,
    compatibilityDate: "2026-08-22",
    entrypoint: "src/index.ts",
    // The page must only be reachable on one address, behind the viewer gate.
    workersDev: !my.domain,
    domains: my.domain ? [my.domain] : [],
    // Every 5 minutes: the alert look; at minute 5 of the hour also the hourly work (src/index.ts).
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    // Keeps what the Worker says when something fails, such as an alert not delivered. Not requests.
    observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
    env: {
      DB: bindings.d1(databaseId ? { name, id: databaseId } : { name }),
      RETENTION_DAYS: bindings.text(String(my.retentionDays ?? 90)),
      ACCESS_TEAM_DOMAIN: bindings.text(my.accessTeamDomain ?? ""),
      ACCESS_AUD: bindings.text(my.accessAud ?? ""),
      // Without Access, the page's password. Its value is never in a file in git (see the README).
      ...(access ? {} : { VIEW_PASSWORD: bindings.secret() }),
      // The switch: the secret stays on the Worker after "alerts" goes back to false.
      ALERTS: bindings.text(my.alerts ? "on" : ""),
      // Declared only when asked for: a deploy requires every declared secret.
      ...(my.alerts ? { ALERT_WEBHOOK_URL: bindings.secret() } : {}),
    },
  },
  };
});
