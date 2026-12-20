import type { Env } from "./env";
import { text } from "./util";

const RANGES = ["1h", "24h", "7d", "90d", "all"] as const;
type Range = (typeof RANGES)[number];
const MAX_POINTS = 1500;
const MAX_SEGMENTS = 90;

const LATE_AFTER = 180;
const SILENT_AFTER = 900;

/** What a range reads and how it is drawn. All times Unix seconds. */
interface Plan {
  from: number; // inclusive start of the range
  step: number; // seconds per point
  averaged: boolean; // points carry minimum and maximum
  hourly: boolean; // rows come from `hourly` (plus minute rows, per hour, for hours it lacks); else minute rows
  seg: number; // seconds per reporting segment
}

/** One stored row (a minute, or an hour): how many minutes had a sample, and the meters in percent and bytes. */
interface Unit {
  machine_id: number;
  t: number;
  n: number;
  cpu: number;
  cpu_min: number;
  cpu_max: number;
  mem: number;
  mem_min: number;
  mem_max: number;
  disk: number;
  disk_min: number;
  disk_max: number;
  mem_b: number;
  mem_bmax: number;
  disk_b: number;
  disk_bmax: number;
}

interface MachineRow {
  id: number;
  name: string;
  revoked_at: number | null;
  smin: number | null;
  hmin: number | null;
  ts: number | null;
  cpu_pct: number | null;
  cpu_cores: number | null;
  mem_used: number | null;
  mem_total: number | null;
  disk_used: number | null;
  disk_total: number | null;
}

// One seek per machine for each of: first minute row, first hourly row, newest minute row (never a
// scan of `samples`; this runs once a minute for every open page).
const MACHINES_SQL = `
  SELECT m.id, m.name, m.revoked_at,
         (SELECT MIN(ts) FROM samples WHERE machine_id = m.id) AS smin,
         (SELECT MIN(ts) FROM hourly WHERE machine_id = m.id) AS hmin,
         s.ts, s.cpu_pct, s.cpu_cores, s.mem_used, s.mem_total, s.disk_used, s.disk_total
  FROM machines m
  LEFT JOIN samples s ON s.machine_id = m.id AND s.ts = (SELECT MAX(ts) FROM samples WHERE machine_id = m.id)
  ORDER BY m.name`;

const HOUR_COLUMNS = `
  machine_id, (ts / 3600) * 3600 AS t, COUNT(*) AS n,
  AVG(cpu_pct) AS cpu, MIN(cpu_pct) AS cpu_min, MAX(cpu_pct) AS cpu_max,
  AVG(mp) AS mem, MIN(mp) AS mem_min, MAX(mp) AS mem_max,
  AVG(dp) AS disk, MIN(dp) AS disk_min, MAX(dp) AS disk_max,
  AVG(mem_used) AS mem_b, MAX(mem_used) AS mem_bmax, AVG(disk_used) AS disk_b, MAX(disk_used) AS disk_bmax`;

// Every unit query is driven by `machines` (CROSS JOIN pins the order), so `samples` and `hourly`
// are read by primary-key range per machine. A bare `WHERE ts >= ?` would scan the whole table:
// their keys start with machine_id.
const PCT_COLUMNS = `m.id AS machine_id, s.ts, s.cpu_pct, s.mem_used, s.mem_total, s.disk_used, s.disk_total,
  100.0 * s.mem_used / s.mem_total AS mp, 100.0 * s.disk_used / s.disk_total AS dp`;

/** Minute rows in [?1, ?2); when `afterHourly`, only those after the machine's newest `hourly` row. */
function minuteRows(afterHourly: boolean): string {
  const lo = afterHourly ? "max(COALESCE((SELECT MAX(ts) + 3600 FROM hourly WHERE machine_id = m.id), 0), ?1)" : "?1";
  return `SELECT ${PCT_COLUMNS} FROM machines m CROSS JOIN samples s ON s.machine_id = m.id AND s.ts >= ${lo} AND s.ts < ?2`;
}

/** Minute rows in [?1, ?2): the rows themselves, or (`byHour`) grouped by hour. */
function minuteUnits(env: Env, byHour: boolean, from: number, to: number, afterHourly = false): D1PreparedStatement {
  const sql = !byHour
      ? `SELECT machine_id, ts AS t, 1 AS n, cpu_pct AS cpu, cpu_pct AS cpu_min, cpu_pct AS cpu_max,
                mp AS mem, mp AS mem_min, mp AS mem_max, dp AS disk, dp AS disk_min, dp AS disk_max,
                mem_used AS mem_b, mem_used AS mem_bmax, disk_used AS disk_b, disk_used AS disk_bmax
         FROM (${minuteRows(afterHourly)})`
      : `SELECT ${HOUR_COLUMNS} FROM (${minuteRows(afterHourly)}) GROUP BY machine_id, t`;
  return env.DB.prepare(sql).bind(from, to);
}

function hourlyUnits(env: Env, from: number, to: number): D1PreparedStatement {
  return env.DB.prepare(
    `SELECT machine_id, ts AS t, n, cpu_pct AS cpu, COALESCE(cpu_min, cpu_pct) AS cpu_min, COALESCE(cpu_max, cpu_pct) AS cpu_max,
            mp AS mem, COALESCE(mem_min, mp) AS mem_min, COALESCE(mem_max, mp) AS mem_max,
            dp AS disk, COALESCE(disk_min, dp) AS disk_min, COALESCE(disk_max, dp) AS disk_max,
            mem_used AS mem_b, COALESCE(mem_max, mp) / 100.0 * mem_total AS mem_bmax,
            disk_used AS disk_b, COALESCE(disk_max, dp) / 100.0 * disk_total AS disk_bmax
     FROM (SELECT m.id AS machine_id, h.ts, h.n, h.cpu_pct, h.cpu_min, h.cpu_max, h.mem_used, h.mem_total, h.mem_min, h.mem_max,
                  h.disk_used, h.disk_total, h.disk_min, h.disk_max, 100.0 * h.mem_used / h.mem_total AS mp, 100.0 * h.disk_used / h.disk_total AS dp
           FROM machines m CROSS JOIN hourly h ON h.machine_id = m.id AND h.ts >= ?1 AND h.ts < ?2)`,
  ).bind(from, to);
}

const floorTo = (t: number, step: number) => Math.floor(t / step) * step;
const ceilTo = (t: number, step: number) => Math.ceil(t / step) * step;

function fixedPlan(range: Exclude<Range, "all">, E: number): Plan {
  switch (range) {
    case "1h":
      return { from: E - 3600, step: 60, averaged: false, hourly: false, seg: 60 };
    case "24h":
      return { from: E - 86400, step: 60, averaged: false, hourly: false, seg: 1200 };
    case "7d":
      return { from: floorTo(E - 7 * 86400, 3600), step: 3600, averaged: true, hourly: true, seg: 7200 };
    case "90d":
      return { from: floorTo(E - 90 * 86400, 3600), step: 7200, averaged: true, hourly: true, seg: 86400 };
  }
}

/** `all`: the shape of 24h, or else of 90d with a step that keeps it under MAX_POINTS. */
function allPlan(E: number, first: number): Plan {
  const span = Math.max(0, E - first);
  const segFor = (from: number, unit: number) => Math.max(unit, ceilTo((E - from) / MAX_SEGMENTS, unit));
  if (span <= 25 * 3600) {
    const from = floorTo(first, 60);
    return { from, step: 60, averaged: false, hourly: false, seg: segFor(from, 60) };
  }
  const step = Math.max(1, Math.ceil(Math.ceil(span / 3600) / MAX_POINTS)) * 3600;
  const from = floorTo(first, step);
  return { from, step, averaged: true, hourly: true, seg: segFor(from, 3600) };
}

function unitStatements(env: Env, p: Plan, E: number): D1PreparedStatement[] {
  if (!p.hourly) return [minuteUnits(env, false, p.from, E)];
  return [hourlyUnits(env, p.from, E), minuteUnits(env, true, p.from, E, true)];
}

const round = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The machine's first sample ever; hour precision once its first minute rows are past the retention. */
function firstSample(m: MachineRow): number | null {
  if (m.hmin !== null && (m.smin === null || m.smin >= m.hmin + 3600)) return m.hmin;
  return m.smin;
}

function stateOf(m: MachineRow, now: number): string {
  if (m.revoked_at !== null) return "revoked";
  if (m.ts === null) return "silent";
  const age = now - m.ts;
  return age < LATE_AFTER ? "reporting" : age <= SILENT_AFTER ? "late" : "silent";
}

/** Whole minutes in [lo, hi). */
const minutesIn = (lo: number, hi: number) => (hi > lo ? Math.ceil((hi - lo) / 60) : 0);

/** What the machine is now: name, state, first sample, newest minute row. */
function machineHead(m: MachineRow, now: number) {
  return {
    name: m.name,
    state: stateOf(m, now),
    first: firstSample(m),
    last:
      m.ts === null
        ? null
        : { ts: m.ts, cpu_pct: m.cpu_pct, cpu_cores: m.cpu_cores, mem_used: m.mem_used, mem_total: m.mem_total, disk_used: m.disk_used, disk_total: m.disk_total },
  };
}

function machineBody(m: MachineRow, units: Unit[], p: Plan, now: number, E: number) {
  const head = machineHead(m, now);
  const first = head.first;

  // Points: weigh each unit by its minutes, so a bucket's average is the average of its samples.
  const points: number[][] = [];
  let acc: { t: number; w: number; s: number[]; lo: number[]; hi: number[] } | null = null;
  const flush = () => {
    if (!acc) return;
    const v = acc.s.map((x) => round(x / acc!.w));
    points.push(
      p.averaged
        ? [acc.t, v[0]!, v[1]!, v[2]!, round(acc.lo[0]!), round(acc.hi[0]!), round(acc.lo[1]!), round(acc.hi[1]!), round(acc.lo[2]!), round(acc.hi[2]!)]
        : [acc.t, v[0]!, v[1]!, v[2]!],
    );
  };
  let W = 0;
  const sum = [0, 0, 0, 0, 0];
  const peak = [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity];
  for (const u of units) {
    const w = Math.max(u.n, 1);
    const t = floorTo(u.t, p.step);
    if (!acc || acc.t !== t) {
      flush();
      acc = { t, w: 0, s: [0, 0, 0], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    }
    const mean = [u.cpu, u.mem, u.disk];
    const lo = [u.cpu_min, u.mem_min, u.disk_min];
    const hi = [u.cpu_max, u.mem_max, u.disk_max];
    acc.w += w;
    for (let i = 0; i < 3; i++) {
      acc.s[i]! += mean[i]! * w;
      acc.lo[i] = Math.min(acc.lo[i]!, lo[i]!);
      acc.hi[i] = Math.max(acc.hi[i]!, hi[i]!);
      peak[i] = Math.max(peak[i]!, hi[i]!);
      sum[i]! += mean[i]! * w;
    }
    sum[3]! += u.mem_b * w;
    sum[4]! += u.disk_b * w;
    peak[3] = Math.max(peak[3]!, u.mem_bmax);
    peak[4] = Math.max(peak[4]!, u.disk_bmax);
    W += w;
  }
  flush();

  const stats =
    W === 0
      ? null
      : {
          cpu: { avg: round(sum[0]! / W), max: round(peak[0]!) },
          mem: { avg: round(sum[1]! / W), max: round(peak[1]!), avg_bytes: Math.round(sum[3]! / W), max_bytes: Math.round(peak[3]!) },
          disk: { avg: round(sum[2]! / W), max: round(peak[2]!), avg_bytes: Math.round(sum[4]! / W), max_bytes: Math.round(peak[4]!) },
        };

  // Reporting: minutes with a sample over the minutes since the later of the range start and the
  // first sample (up to the revocation, never the current minute).
  const segCount = Math.ceil((E - p.from) / p.seg);
  const spanLo = first === null ? E : Math.max(p.from, first);
  const spanHi = Math.min(E, m.revoked_at ?? E);
  const reportedIn = new Array<number>(segCount).fill(0);
  let reported = 0;
  for (const u of units) {
    reported += u.n;
    const i = Math.floor((u.t - p.from) / p.seg);
    if (i >= 0 && i < segCount) reportedIn[i]! += u.n;
  }
  const segments = reportedIn.map((r, i) => {
    const counted = minutesIn(Math.max(spanLo, p.from + i * p.seg), Math.min(spanHi, p.from + (i + 1) * p.seg));
    return counted === 0 ? null : round3(r / counted);
  });
  const counted = minutesIn(spanLo, spanHi);

  return {
    ...head,
    points,
    segments,
    share: counted === 0 ? null : round1((reported / counted) * 100),
    stats,
  };
}

export async function handleSeries(request: Request, env: Env): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const range = params.get("range") ?? "";
  if (!(RANGES as readonly string[]).includes(range)) return text(400, "range must be one of 1h, 24h, 7d, 90d, all\n");
  const stateOnly = params.get("only") === "state";

  const now = Math.floor(Date.now() / 1000);
  const E = floorTo(now, 60);

  // One round trip, except `all`, whose plan depends on the earliest first sample.
  let machines: MachineRow[];
  let p: Plan;
  let unitResults: D1Result<Unit>[];
  if (range === "all") {
    machines = (await env.DB.batch<MachineRow>([env.DB.prepare(MACHINES_SQL)]))[0]!.results;
    const firsts = machines.map(firstSample).filter((t): t is number => t !== null);
    p = allPlan(E, firsts.length ? Math.min(...firsts) : E);
    unitResults = stateOnly ? [] : await env.DB.batch<Unit>(unitStatements(env, p, E));
  } else {
    p = fixedPlan(range as Exclude<Range, "all">, E);
    const [m, ...rest] = await env.DB.batch<MachineRow | Unit>([env.DB.prepare(MACHINES_SQL), ...(stateOnly ? [] : unitStatements(env, p, E))]);
    machines = m!.results as MachineRow[];
    unitResults = rest as D1Result<Unit>[];
  }

  const byMachine = new Map<number, Unit[]>();
  for (const r of unitResults)
    for (const u of r.results) {
      let list = byMachine.get(u.machine_id);
      if (!list) byMachine.set(u.machine_id, (list = []));
      list.push(u);
    }

  const body = {
    range,
    now,
    from: p.from,
    to: E,
    step: p.step,
    averaged: p.averaged,
    seg: p.seg,
    machines: machines.map((m) => (stateOnly ? machineHead(m, now) : machineBody(m, byMachine.get(m.id) ?? [], p, now, E))),
  };
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
