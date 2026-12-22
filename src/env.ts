export interface Env {
  DB: D1Database;
  RETENTION_DAYS?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  VIEW_PASSWORD?: string;
  /** "on" when the instance file has `"alerts": true`; empty: no alerts (SPEC 11). */
  ALERTS?: string;
  /** Where alerts are POSTed. A secret; without it there are no alerts. */
  ALERT_WEBHOOK_URL?: string;
}
