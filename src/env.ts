export interface Env {
  DB: D1Database;
  RETENTION_DAYS?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  VIEW_PASSWORD?: string;
  /** "on" when the instance file has `"alerts": true`; empty: no alerts (SPEC 11). */
  ALERTS?: string;
  /** Alerts by email: the binding and both addresses, all three or none. */
  EMAIL?: SendEmail;
  ALERT_TO?: string;
  ALERT_FROM?: string;
  /** Without email: where alerts are POSTed. A secret. Without either there are no alerts. */
  ALERT_WEBHOOK_URL?: string;
}
