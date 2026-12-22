export interface Env {
  DB: D1Database;
  RETENTION_DAYS?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  VIEW_PASSWORD?: string;
  /** Where alerts are POSTed (SPEC 11). A secret; without it there are no alerts. */
  ALERT_WEBHOOK_URL?: string;
}
