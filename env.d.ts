declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    RETENTION_DAYS: string;
    ACCESS_TEAM_DOMAIN: string;
    ACCESS_AUD: string;
  }
}
declare module "*.sql?raw" {
  const sql: string;
  export default sql;
}
