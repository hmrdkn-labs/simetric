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
  /** Alerts when a machine goes silent (see the README). Without the two addresses below, they go to a
   *  webhook, and the deploy needs the secret ALERT_WEBHOOK_URL. */
  alerts?: boolean;
  /** Alerts by email, to a destination address you verified in Cloudflare Email Routing. */
  alertTo?: string;
  /** The sender of those emails: any name at a domain of yours set up for email on Cloudflare. */
  alertFrom?: string;
}

const file = process.env.SIMETRIC_CONFIG ?? new URL("./simetric.config.json", import.meta.url).pathname;

export default defineConfig(({ mode }) => {
  // The tests (mode "test") never see an instance's values.
  const my: Instance = mode !== "test" && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const name = my.name ?? "simetric";
  const access = Boolean(my.accessTeamDomain && my.accessAud);
  if (my.alerts && Boolean(my.alertTo) !== Boolean(my.alertFrom)) throw new Error("simetric.config.json: alertTo and alertFrom go together");
  const email = my.alerts && my.alertTo && my.alertFrom ? { to: my.alertTo, from: my.alertFrom } : null;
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
      ALERT_TO: bindings.text(email?.to ?? ""),
      ALERT_FROM: bindings.text(email?.from ?? ""),
      // The binding itself can send from this one address to this one address only.
      ...(email ? { EMAIL: bindings.sendEmail({ destinationAddress: email.to, allowedSenderAddresses: [email.from] }) } : {}),
      // Declared only when needed: a deploy requires every declared secret.
      ...(my.alerts && !email ? { ALERT_WEBHOOK_URL: bindings.secret() } : {}),
    },
  },
  };
});
