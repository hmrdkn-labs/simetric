import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHourly } from "../src/hourly";
import type { Env } from "../src/env";
import { addMachine, call, resetDb } from "./helpers";

// 25 s into the minute: E (the current minute, never counted) is 10:30:00.
const NOW = Date.parse("2026-12-20T10:30:25Z");
const NOW_S = NOW / 1000;
const E = Math.floor(NOW_S / 60) * 60;
const t = (hm: string) => Date.parse(`2026-12-20T${hm}:00Z`) / 1000;

interface Machine {
  name: string;
  state: string;
  first: number | null;
  last: { ts: number; cpu_pct: number } | null;
  points: number[][];
  segments: (number | null)[];
  share: number | null;
  stats: {
    cpu: { avg: number; max: number };
    mem: { avg: number; max: number; avg_bytes: number; max_bytes: number };
    disk: { avg: number; max: number; avg_bytes: number; max_bytes: number };
  } | null;
}
interface Series {
  range: string;
  now: number;
  from: number;
  to: number;
  step: number;
  averaged: boolean;
  seg: number;
  machines: Machine[];
}

const auth = { authorization: "Basic " + btoa("u:p") };
const getRaw = (range: string, over: Partial<Env> = {}) =>
  call(new Request(`https://simetric.test/api/series?range=${range}`, { headers: auth }), { VIEW_PASSWORD: "p", ...over });
const series = async (range: string): Promise<Series> => {
  const res = await getRaw(range);
  expect(res.status).toBe(200);
  return (await res.json()) as Series;
};
const byName = (s: Series, name: string) => s.machines.find((m) => m.name === name)!;

/** One minute row every `every` seconds in [from, to), except inside `gaps` ([from, to) pairs). */
async function fill(machine: number, from: number, to: number, opts: { cpu?: number; every?: number; gaps?: [number, number][]; cpuAt?: [number, number][] } = {}) {
  const { cpu = 25, every = 60, gaps = [] } = opts;
  const skip = gaps.map(([a, b]) => `AND NOT (ts >= ${a} AND ts < ${b})`).join(" ");
  await env.DB.prepare(
    `WITH RECURSIVE g(ts) AS (SELECT ?2 UNION ALL SELECT ts + ?4 FROM g WHERE ts + ?4 < ?3)
     INSERT INTO samples SELECT ?1, ts, ?5, 4, 500, 1000, 2500, 10000 FROM g WHERE 1 ${skip}`,
  )
    .bind(machine, from, to, every, cpu)
    .run();
}
const put = (machine: number, ts: number, cpu: number) =>
  env.DB.prepare("INSERT INTO samples VALUES (?, ?, ?, 4, 500, 1000, 2500, 10000)").bind(machine, ts, cpu).run();

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("/api/series: request", () => {
  it("rejects an unknown range with 400 and needs the viewer's credentials", async () => {
    expect((await getRaw("2d")).status).toBe(400);
    const res = await call(new Request("https://simetric.test/api/series?range=1h"), { VIEW_PASSWORD: "p" });
    expect(res.status).toBe(401);
  });

  it("describes each range as the contract's table does", async () => {
    const shape = async (r: string) => {
      const s = await series(r);
      return [s.from, s.to, s.step, s.averaged, s.seg];
    };
    expect(await shape("1h")).toEqual([E - 3600, E, 60, false, 60]);
    expect(await shape("24h")).toEqual([E - 86400, E, 60, false, 1200]);
    expect(await shape("7d")).toEqual([Math.floor((E - 604800) / 3600) * 3600, E, 3600, true, 7200]);
    expect(await shape("90d")).toEqual([Math.floor((E - 7776000) / 3600) * 3600, E, 7200, true, 86400]);
    const s = await series("1h");
    expect(s.now).toBe(NOW_S);
  });
});

describe("/api/series: reporting share", () => {
  /** The same history, written the way the Worker does it: minute rows, and the hourly run at 08:05. */
  async function history() {
    const a = await addMachine("steady"); // first 04:30, every minute, plus a sample in the current minute
    await fill(a.id, t("04:30"), E);
    await put(a.id, E, 25);
    const b = await addMachine("added"); // added mid-range: first 08:15; four minutes missing
    await fill(b.id, t("08:15"), E, { gaps: [[t("09:00"), t("09:04")]] });
    const c = await addMachine("gap"); // an hour without samples
    await fill(c.id, t("04:30"), E, { gaps: [[t("07:00"), t("08:00")]] });
    const d = await addMachine("revoked"); // revoked at 09:00, twenty minutes missing before
    await fill(d.id, t("05:00"), t("09:00"), { gaps: [[t("06:00"), t("06:20")]] });
    await env.DB.prepare("UPDATE machines SET revoked_at = ? WHERE id = ?").bind(t("09:00"), d.id).run();
    await addMachine("never"); // no sample at all
    await runHourly(env as unknown as Env, Date.parse("2026-12-20T08:05:00Z"));
  }
  const expected: Record<string, number | null> = {
    steady: 100, // 360 of 360: the sample of the current minute is not counted
    added: 97.0, // 131 of the 135 minutes since 08:15
    gap: 83.3, // 300 of 360
    revoked: 91.7, // 220 of the 240 minutes until it was revoked
    never: null,
  };

  it("is the same from minute rows (24h, 1h-style) and from hourly n plus minute rows (90d)", async () => {
    await history();
    for (const range of ["24h", "7d", "90d", "all"]) {
      const s = await series(range);
      expect(Object.fromEntries(s.machines.map((m) => [m.name, m.share])), range).toEqual(expected);
    }
  });

  it("counts from the first sample, not from the hour it falls in", async () => {
    await history();
    const s = await series("90d");
    expect(byName(s, "steady").first).toBe(t("04:30"));
    expect(byName(s, "added").first).toBe(t("08:15"));
  });

  it("uses the range start when the machine is older than the range", async () => {
    const a = await addMachine("old");
    await fill(a.id, E - 3 * 3600, E, { gaps: [[E - 1800, E - 1200]] }); // ten minutes missing in the last hour
    const s = await series("1h");
    expect(byName(s, "old").share).toBe(83.3); // 50 of 60
  });
});

describe("/api/series: machines, state, points, stats", () => {
  it("lists every machine, with an empty range for the ones that have no point in it", async () => {
    const a = await addMachine("a");
    const old = await addMachine("old");
    await addMachine("never");
    await fill(a.id, E - 300, E);
    await fill(old.id, E - 3 * 86400, E - 2 * 86400);
    const s = await series("1h");
    expect(s.machines.map((m) => m.name)).toEqual(["a", "never", "old"]);
    expect(byName(s, "a").points.length).toBe(5);
    for (const name of ["never", "old"]) {
      const m = byName(s, name);
      expect([m.points, m.stats, m.state], name).toEqual([[], null, "silent"]);
    }
    expect(byName(s, "never")).toMatchObject({ first: null, last: null, share: null });
    expect(byName(s, "never").segments).toEqual(new Array(60).fill(null));
    // existed for the whole hour, sent nothing in it
    expect(byName(s, "old")).toMatchObject({ first: E - 3 * 86400, last: { ts: E - 2 * 86400 - 60 }, share: 0 });
    expect(byName(s, "old").segments).toEqual(new Array(60).fill(0));
  });

  it("names the four states, with the edges at 180 s and 900 s", async () => {
    const ages: Record<string, number> = { fresh: 179, edge180: 180, edge900: 900, past900: 901 };
    for (const [name, age] of Object.entries(ages)) await put((await addMachine(name)).id, NOW_S - age, 1);
    const r = await addMachine("revoked");
    await put(r.id, NOW_S - 10, 1);
    await env.DB.prepare("UPDATE machines SET revoked_at = ? WHERE id = ?").bind(NOW_S - 5, r.id).run();
    await addMachine("never");
    const s = await series("1h");
    expect(Object.fromEntries(s.machines.map((m) => [m.name, m.state]))).toEqual({
      fresh: "reporting",
      edge180: "late",
      edge900: "late",
      past900: "silent",
      revoked: "revoked",
      never: "silent",
    });
  });

  it("gives plain points on 1h and 24h, and the newest minute row as `last`", async () => {
    const a = await addMachine("a");
    await fill(a.id, E - 600, E, { cpu: 25 });
    await put(a.id, E, 77); // the current minute: `last`, but no point and no count
    for (const range of ["1h", "24h"]) {
      const m = byName(await series(range), "a");
      expect(m.points.length, range).toBe(10);
      expect(m.points[0], range).toEqual([E - 600, 25, 50, 25]);
      expect(m.last).toMatchObject({ ts: E, cpu_pct: 77 });
    }
  });

  it("gives minimum and maximum on averaged ranges, and the true peak as stats.max", async () => {
    const a = await addMachine("spike");
    const spike = t("09:45");
    await fill(a.id, t("09:00"), E, { cpu: 10, gaps: [[spike, spike + 60]] });
    await put(a.id, spike, 90);
    await runHourly(env as unknown as Env, NOW); // hour 09:00 is finished: stored as an hourly row with its maximum
    const bucket = (s: Series, at: number) => byName(s, "spike").points.find((p) => p[0] === at)!;
    // 7d: one-hour buckets, from the hourly row (09:00, one minute at 90) and minute rows (10:00 to 10:29)
    const s7 = await series("7d");
    expect(bucket(s7, t("09:00"))).toEqual([t("09:00"), 11.33, 50, 25, 10, 90, 50, 50, 25, 25]);
    expect(byName(s7, "spike").stats).toEqual({
      cpu: { avg: 10.89, max: 90 }, // 89 minutes at 10 and one at 90, averaged over 90 minutes
      mem: { avg: 50, max: 50, avg_bytes: 500, max_bytes: 500 },
      disk: { avg: 25, max: 25, avg_bytes: 2500, max_bytes: 2500 },
    });
    // 90d: two-hour buckets from hourly rows (09:00) and minute rows (10:00 to 10:29)
    const s90 = await series("90d");
    const m = byName(s90, "spike");
    expect(m.points.map((p) => [p[0], p.length])).toEqual([[t("08:00"), 10], [t("10:00"), 10]]);
    expect(m.points[0]!.slice(4, 6)).toEqual([10, 90]);
    expect(m.stats!.cpu).toEqual({ avg: 10.89, max: 90 });
    expect(m.stats!.mem).toEqual({ avg: 50, max: 50, avg_bytes: 500, max_bytes: 500 });
  });

  it("returns reporting segments: null before the machine existed, a partial one and an empty one", async () => {
    const a = await addMachine("x");
    // first 05:00; 05:30 to 05:45 missing; 06:30 to 08:30 (one whole segment) missing
    await fill(a.id, t("05:00"), E, { gaps: [[t("05:30"), t("05:45")], [t("06:30"), t("08:30")]] });
    const m = byName(await series("7d"), "x");
    // from is E - 7 days floored to the hour (10:00): 85 segments, the last one [10:00, 10:30)
    expect(m.segments.length).toBe(85);
    expect(m.segments.slice(0, 81)).toEqual(new Array(81).fill(null)); // before 04:00 nothing
    expect(m.segments.slice(81)).toEqual([0.75, 0.25, 0.75, 1]); // 04:00 to 06:00 is segment 81
    expect(m.share).toBe(59.1); // 195 of 330 minutes since 05:00
    // 90d: ceil((E - from) / 86400) day-long segments (from is floored to the hour, so one more than 90);
    // the machine is in the last two: [05:00, 10:00) and the half hour after it
    const s90 = (await series("90d")).machines[0]!;
    expect(s90.segments.length).toBe(91);
    expect(s90.segments.slice(0, 89).every((x) => x === null)).toBe(true);
    expect(s90.segments.slice(89)).toEqual([0.55, 1]);
  });
});

describe("/api/series: cost", () => {
  /** Rows read by every statement of one request, from D1's own meta. */
  async function rowsRead(range: string, extra = ""): Promise<number> {
    let total = 0;
    const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(stmt, {
        get(target, prop) {
          if (prop === "bind") return (...a: unknown[]) => wrap(target.bind(...a));
          const v = Reflect.get(target, prop, target);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    const db = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") return (q: string) => wrap(target.prepare(q));
        if (prop === "batch")
          return async (stmts: D1PreparedStatement[]) => {
            const out = await target.batch(stmts);
            for (const r of out) total += r.meta.rows_read ?? 0;
            return out;
          };
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const res = await call(new Request(`https://simetric.test/api/series?range=${range}${extra}`, { headers: auth }), {
      VIEW_PASSWORD: "p",
      DB: db as D1Database,
    });
    expect(res.status).toBe(200);
    return total;
  }

  async function fiveMachines(days: number, minuteDays = 7) {
    const hours = days * 24;
    const thisHour = Math.floor(E / 3600) * 3600;
    for (let i = 0; i < 5; i++) {
      const m = await addMachine(`m${i}`);
      await fill(m.id, E - minuteDays * 86400, E);
      await env.DB.prepare(
        `WITH RECURSIVE g(ts) AS (SELECT ?2 UNION ALL SELECT ts + 3600 FROM g WHERE ts + 3600 < ?3)
         INSERT INTO hourly (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total, n, cpu_min, cpu_max, mem_min, mem_max, disk_min, disk_max)
         SELECT ?1, ts, 20, 4, 500, 1000, 2500, 10000, 60, 1, 2, 3, 4, 5, 6 FROM g`,
      )
        .bind(m.id, thisHour - hours * 3600, thisHour - 3 * 3600)
        .run();
    }
  }

  it("reads few rows: 7d a few thousand at most, 24h under 20,000, the state alone under 50", async () => {
    await fiveMachines(100, 8);
    const r: Record<string, number> = {};
    for (const q of ["1h", "24h", "7d", "90d", "all"]) {
      r[q] = await rowsRead(q);
      r[q + " state"] = await rowsRead(q, "&only=state");
    }
    console.log("rows read, five machines: " + JSON.stringify(r));
    expect(r["7d"]).toBeLessThan(3000);
    expect(r["24h"]).toBeLessThan(20000);
    for (const q of ["1h", "24h", "7d", "90d", "all"]) expect(r[q + " state"], q).toBeLessThan(50);
  });

  it("only=state carries name, state, first and last, and none of the heavy fields", async () => {
    await fiveMachines(100, 8);
    for (const range of ["1h", "7d", "all"]) {
      const res = await call(new Request(`https://simetric.test/api/series?range=${range}&only=state`, { headers: auth }), { VIEW_PASSWORD: "p" });
      const body = (await res.json()) as Series;
      expect(body.machines.length).toBe(5);
      for (const m of body.machines) {
        expect(Object.keys(m), range).toEqual(["name", "state", "first", "last"]);
        expect(m.last, range).toMatchObject({ ts: E - 60 });
      }
    }
  });

  it("keeps every range near 1,500 points or fewer per machine", async () => {
    await fiveMachines(100);
    for (const [range, max] of [["1h", 60], ["24h", 1440], ["7d", 170], ["90d", 1100], ["all", 1500]] as const) {
      const n = (await series(range)).machines[0]!.points.length;
      expect(n, range).toBeLessThanOrEqual(max);
      expect(n, range).toBeGreaterThan(50);
    }
  });
});
