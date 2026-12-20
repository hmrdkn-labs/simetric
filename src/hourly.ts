import type { Env } from "./env";

const DEFAULT_RETENTION_DAYS = 90;

function retentionDays(env: Env): number {
  const n = Number(env.RETENTION_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_RETENTION_DAYS;
}

/**
 * Writes hourly averages (with the minute count and the minima and maxima) for every finished hour that has none yet (per machine, starting after
 * its newest hourly row, so a missed run heals), then deletes minute rows older than the retention.
 * `hourly` is never deleted from.
 */
export async function runHourly(env: Env, nowMs: number): Promise<void> {
  const now = Math.floor(nowMs / 1000);
  const thisHour = Math.floor(now / 3600) * 3600;

  await env.DB.prepare(
    `INSERT OR IGNORE INTO hourly (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total,
                                   n, cpu_min, cpu_max, mem_min, mem_max, disk_min, disk_max)
     SELECT machine_id, (ts / 3600) * 3600, AVG(cpu_pct), CAST(ROUND(AVG(cpu_cores)) AS INTEGER),
            AVG(mem_used), AVG(mem_total), AVG(disk_used), AVG(disk_total),
            COUNT(*), MIN(cpu_pct), MAX(cpu_pct),
            MIN(100.0 * mem_used / mem_total), MAX(100.0 * mem_used / mem_total),
            MIN(100.0 * disk_used / disk_total), MAX(100.0 * disk_used / disk_total)
     FROM samples
     WHERE ts < ?1
       AND ts >= COALESCE((SELECT MAX(h.ts) + 3600 FROM hourly h WHERE h.machine_id = samples.machine_id), 0)
     GROUP BY machine_id, (ts / 3600) * 3600`,
  )
    .bind(thisHour)
    .run();

  await env.DB.prepare("DELETE FROM samples WHERE ts < ?")
    .bind(now - retentionDays(env) * 86400)
    .run();
}
