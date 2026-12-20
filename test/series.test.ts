import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHourly } from "../src/hourly";
import type { Env } from "../src/env";
import { addMachine, call, resetDb } from "./helpers";

const NOW = Date.parse("2026-12-20T10:30:00Z");
const get = (range: string) =>
  call(new Request(`https://simetric.test/api/series?range=${range}`), { VIEW_PASSWORD: "p" } as Partial<Env>);
const auth = { authorization: "Basic " + btoa("u:p") };
const series = async (range: string) => {
  const res = await call(new Request(`https://simetric.test/api/series?range=${range}`, { headers: auth }), { VIEW_PASSWORD: "p" });
  expect(res.status).toBe(200);
  return (await res.json()) as { step: number; machines: { name: string; revoked: boolean; last: { cpu_pct: number } | null; points: number[][] }[] };
};

async function fill(machine: number, fromSec: number, toSec: number, everySec: number, cpu: number) {
  const stmts = [];
  for (let ts = fromSec; ts < toSec; ts += everySec)
    stmts.push(env.DB.prepare("INSERT INTO samples VALUES (?, ?, ?, 4, 500, 1000, 2500, 10000)").bind(machine, ts, cpu));
  for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
}

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("/api/series", () => {
  it("rejects an unknown range with 400", async () => {
    const res = await call(new Request("https://simetric.test/api/series?range=2d", { headers: auth }), { VIEW_PASSWORD: "p" });
    expect(res.status).toBe(400);
    expect((await get("1h")).status).toBe(401);
  });

  it("returns minute rows for 1h with percentages and the latest values, revoked machines included", async () => {
    const a = await addMachine("a");
    const b = await addMachine("b");
    await env.DB.prepare("UPDATE machines SET revoked_at = 1 WHERE id = ?").bind(b.id).run();
    const now = NOW / 1000;
    await fill(a.id, now - 600, now, 60, 25);
    await fill(b.id, now - 1200, now - 1100, 60, 5);
    const s = await series("1h");
    expect(s.machines.map((m) => [m.name, m.revoked])).toEqual([["a", false], ["b", true]]);
    expect(s.machines[0]!.points.length).toBe(10);
    expect(s.machines[0]!.points[0]!.slice(1)).toEqual([25, 50, 25]);
    expect(s.machines[0]!.last!.cpu_pct).toBe(25);
  });

  it("leaves out a machine with no data in the range", async () => {
    const a = await addMachine("a");
    await addMachine("empty");
    await fill(a.id, NOW / 1000 - 300, NOW / 1000, 60, 1);
    expect((await series("1h")).machines.map((m) => m.name)).toEqual(["a"]);
  });

  it("keeps every range near 1,500 points or fewer per machine", async () => {
    const a = await addMachine("a");
    const now = NOW / 1000;
    await fill(a.id, now - 7 * 86400, now, 60, 10);
    // 100 days of hourly rows
    const hrs = [];
    for (let h = 1; h <= 100 * 24; h++) hrs.push(env.DB.prepare("INSERT OR IGNORE INTO hourly VALUES (?, ?, 20, 4, 500, 1000, 2500, 10000)").bind(a.id, Math.floor(now / 3600) * 3600 - h * 3600));
    for (let i = 0; i < hrs.length; i += 500) await env.DB.batch(hrs.slice(i, i + 500));
    for (const [range, max] of [["1h", 61], ["24h", 1441], ["7d", 1500], ["90d", 1500], ["all", 1500]] as const) {
      const n = (await series(range)).machines[0]!.points.length;
      expect(n, range).toBeLessThanOrEqual(max);
      expect(n, range).toBeGreaterThan(50);
    }
  });

  it("fills the unfinished hour of the long ranges from minute rows", async () => {
    const a = await addMachine("a");
    const now = NOW / 1000;
    const hour = Math.floor(now / 3600) * 3600;
    await fill(a.id, hour - 3 * 3600, now, 60, 40);
    await runHourly(env as unknown as Env, NOW);
    for (const range of ["90d", "all"]) {
      const pts = (await series(range)).machines[0]!.points;
      expect(pts.at(-1)![0] + (await series(range)).step, range).toBeGreaterThan(hour);
      expect(pts.at(-1)![1]).toBe(40);
    }
  });

  it("serves the page", async () => {
    const res = await call(new Request("https://simetric.test/", { headers: auth }), { VIEW_PASSWORD: "p" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });
});
