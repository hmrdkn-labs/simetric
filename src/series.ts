import type { Env } from "./env";
import { text } from "./util";

const RANGES = ["1h", "24h", "7d", "90d", "all"] as const;
type Range = (typeof RANGES)[number];
const MAX_POINTS = 1500;

const PCT = (used: string, total: string) => `100.0 * ${used} / ${total}`;

interface Row {
  machine_id: number;
  t: number;
  cpu: number;
  mem: number;
  disk: number;
}

interface Plan {
  from: number; // inclusive start, Unix seconds
  step: number; // seconds between points
  rows: Row[];
}

async function minuteRows(env: Env, from: number): Promise<Row[]> {
  const r = await env.DB.prepare(
    `SELECT machine_id, ts AS t, cpu_pct AS cpu, ${PCT("mem_used", "mem_total")} AS mem,
            ${PCT("disk_used", "disk_total")} AS disk
     FROM samples WHERE ts >= ? ORDER BY machine_id, ts`,
  )
    .bind(from)
    .all<Row>();
  return r.results;
}

async function tenMinuteRows(env: Env, from: number): Promise<Row[]> {
  const r = await env.DB.prepare(
    `SELECT machine_id, (ts / 600) * 600 AS t, AVG(cpu_pct) AS cpu,
            AVG(${PCT("mem_used", "mem_total")}) AS mem, AVG(${PCT("disk_used", "disk_total")}) AS disk
     FROM samples WHERE ts >= ? GROUP BY machine_id, (ts / 600) * 600 ORDER BY machine_id, t`,
  )
    .bind(from)
    .all<Row>();
  return r.results;
}

/** Hourly rows, plus minute rows (rolled into hours) for hours the hourly run has not covered yet. */
async function hourlyRows(env: Env, from: number, bucket: number): Promise<Row[]> {
  const r = await env.DB.prepare(
    `SELECT machine_id, (h / CAST(?1 AS INTEGER)) * CAST(?1 AS INTEGER) AS t, AVG(cpu) AS cpu, AVG(mem) AS mem, AVG(disk) AS disk FROM (
       SELECT machine_id, ts AS h, cpu_pct AS cpu, ${PCT("mem_used", "mem_total")} AS mem,
              ${PCT("disk_used", "disk_total")} AS disk
       FROM hourly WHERE ts >= ?2
       UNION ALL
       SELECT machine_id, (ts / 3600) * 3600 AS h, AVG(cpu_pct), AVG(${PCT("mem_used", "mem_total")}),
              AVG(${PCT("disk_used", "disk_total")})
       FROM samples
       WHERE ts >= ?2
         AND ts >= COALESCE((SELECT MAX(x.ts) + 3600 FROM hourly x WHERE x.machine_id = samples.machine_id), 0)
       GROUP BY machine_id, (ts / 3600) * 3600
     ) GROUP BY machine_id, t ORDER BY machine_id, t`,
  )
    .bind(bucket, from)
    .all<Row>();
  return r.results;
}

async function plan(env: Env, range: Range, now: number): Promise<Plan> {
  switch (range) {
    case "1h":
      return { from: now - 3600, step: 60, rows: await minuteRows(env, now - 3600) };
    case "24h":
      return { from: now - 86400, step: 60, rows: await minuteRows(env, now - 86400) };
    case "7d":
      return { from: now - 7 * 86400, step: 600, rows: await tenMinuteRows(env, now - 7 * 86400) };
    case "90d": {
      const from = now - 90 * 86400;
      const bucket = Math.ceil((90 * 24) / MAX_POINTS) * 3600;
      return { from, step: bucket, rows: await hourlyRows(env, from, bucket) };
    }
    case "all": {
      const first = await env.DB.prepare(
        "SELECT MIN(t) AS t FROM (SELECT MIN(ts) AS t FROM hourly UNION ALL SELECT MIN(ts) FROM samples)",
      ).first<{ t: number | null }>();
      const from = first?.t ?? now;
      const hours = Math.max(1, Math.ceil((now - from) / 3600));
      const bucket = Math.max(1, Math.ceil(hours / MAX_POINTS)) * 3600;
      return { from, step: bucket, rows: await hourlyRows(env, from, bucket) };
    }
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

export async function handleSeries(request: Request, env: Env): Promise<Response> {
  const range = new URL(request.url).searchParams.get("range") ?? "";
  if (!(RANGES as readonly string[]).includes(range)) return text(400, "range must be one of 1h, 24h, 7d, 90d, all\n");

  const now = Math.floor(Date.now() / 1000);
  const [p, machines, latest] = await Promise.all([
    plan(env, range as Range, now),
    env.DB.prepare("SELECT id, name, revoked_at FROM machines ORDER BY name").all<{
      id: number;
      name: string;
      revoked_at: number | null;
    }>(),
    env.DB.prepare(
      `SELECT s.machine_id, s.ts, s.cpu_pct, s.cpu_cores, s.mem_used, s.mem_total, s.disk_used, s.disk_total
       FROM samples s JOIN (SELECT machine_id, MAX(ts) AS ts FROM samples GROUP BY machine_id) m
         ON m.machine_id = s.machine_id AND m.ts = s.ts`,
    ).all<{
      machine_id: number;
      ts: number;
      cpu_pct: number;
      cpu_cores: number;
      mem_used: number;
      mem_total: number;
      disk_used: number;
      disk_total: number;
    }>(),
  ]);

  const points = new Map<number, number[][]>();
  for (const r of p.rows) {
    let list = points.get(r.machine_id);
    if (!list) points.set(r.machine_id, (list = []));
    list.push([r.t, round(r.cpu), round(r.mem), round(r.disk)]);
  }
  const lastBy = new Map(latest.results.map((l) => [l.machine_id, l]));

  const body = {
    range,
    now,
    from: p.from,
    step: p.step,
    machines: machines.results
      .filter((m) => points.has(m.id))
      .map((m) => {
        const l = lastBy.get(m.id);
        return {
          name: m.name,
          revoked: m.revoked_at !== null,
          last: l ?? null,
          points: points.get(m.id)!,
        };
      }),
  };
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
