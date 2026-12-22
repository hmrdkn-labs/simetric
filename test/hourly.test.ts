import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { runHourly } from "../src/hourly";
import type { Env } from "../src/env";
import worker from "../src/index";
import { addMachine, count, resetDb } from "./helpers";

const t = (iso: string) => Date.parse(iso) / 1000;
const e = () => env as unknown as Env;

async function put(machine: number, ts: number, cpu: number, memUsed = 100, diskUsed = 1000) {
  await env.DB.prepare("INSERT INTO samples VALUES (?, ?, ?, 4, ?, 1000, ?, 10000)").bind(machine, ts, cpu, memUsed, diskUsed).run();
}
const hourly = async () =>
  (await env.DB.prepare("SELECT machine_id, ts, cpu_pct, cpu_cores, mem_used, disk_used FROM hourly ORDER BY machine_id, ts").all<{
    machine_id: number; ts: number; cpu_pct: number; cpu_cores: number; mem_used: number; disk_used: number;
  }>()).results;

beforeEach(resetDb);

describe("hourly run", () => {
  it("writes the average of each finished hour and leaves the current hour alone", async () => {
    const m = await addMachine("a");
    const h9 = t("2026-12-20T09:00:00Z");
    await put(m.id, h9 + 60, 10, 100, 1000);
    await put(m.id, h9 + 120, 30, 300, 3000);
    await put(m.id, h9 + 3000, 50, 200, 2000);
    await put(m.id, t("2026-12-20T10:01:00Z"), 99);
    await runHourly(e(), Date.parse("2026-12-20T10:05:00Z"));
    expect(await hourly()).toEqual([{ machine_id: m.id, ts: h9, cpu_pct: 30, cpu_cores: 4, mem_used: 200, disk_used: 2000 }]);
  });

  it("stores the minutes counted and the lowest and highest percent of each meter", async () => {
    const m = await addMachine("a");
    const h9 = t("2026-12-20T09:00:00Z");
    await put(m.id, h9 + 60, 10, 100, 1000); // mem 10%, disk 10%
    await put(m.id, h9 + 120, 30, 300, 3000); // 30%, 30%
    await put(m.id, h9 + 3000, 50, 200, 9000); // 20%, 90%
    await runHourly(e(), Date.parse("2026-12-20T10:05:00Z"));
    const r = await env.DB.prepare("SELECT n, cpu_min, cpu_max, mem_min, mem_max, disk_min, disk_max FROM hourly").first();
    expect(r).toEqual({ n: 3, cpu_min: 10, cpu_max: 50, mem_min: 10, mem_max: 30, disk_min: 10, disk_max: 90 });
  });

  it("heals every missed hour, per machine, and does not touch existing rows", async () => {
    const a = await addMachine("a");
    const b = await addMachine("b");
    const h6 = t("2026-12-20T06:00:00Z");
    await put(a.id, h6, 10);
    await put(a.id, h6 + 3600, 20);
    await put(a.id, h6 + 3 * 3600, 40);
    await put(b.id, h6 + 2 * 3600, 70);
    await env.DB.prepare("INSERT INTO hourly (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total) VALUES (?, ?, 5, 4, 1, 1000, 1, 10000)").bind(a.id, h6).run();
    await runHourly(e(), Date.parse("2026-12-20T10:05:00Z"));
    expect((await hourly()).map((r) => [r.machine_id, r.ts - h6, r.cpu_pct])).toEqual([
      [a.id, 0, 5],
      [a.id, 3600, 20],
      [a.id, 3 * 3600, 40],
      [b.id, 2 * 3600, 70],
    ]);
  });

  it("is idempotent", async () => {
    const m = await addMachine("a");
    await put(m.id, t("2026-12-20T08:10:00Z"), 10);
    await runHourly(e(), Date.parse("2026-12-20T10:05:00Z"));
    await runHourly(e(), Date.parse("2026-12-20T10:05:00Z"));
    expect(await count("hourly")).toBe(1);
  });

  it("deletes only minute rows older than the retention, and never hourly rows", async () => {
    const m = await addMachine("a");
    const now = Date.parse("2026-12-20T10:05:00Z");
    const cutoff = now / 1000 - 90 * 86400;
    await put(m.id, cutoff - 3600, 1);
    await put(m.id, cutoff - 60, 2);
    await put(m.id, cutoff + 60, 3);
    await put(m.id, t("2026-12-20T10:01:00Z"), 4);
    await env.DB.prepare("INSERT INTO hourly (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total) VALUES (?, ?, 5, 4, 1, 1000, 1, 10000)").bind(m.id, 1000 * 3600).run();
    await runHourly(e(), now);
    const left = (await env.DB.prepare("SELECT cpu_pct FROM samples ORDER BY ts").all<{ cpu_pct: number }>()).results.map((r) => r.cpu_pct);
    expect(left).toEqual([3, 4]);
    // the old rows were averaged (by hour) before they were deleted, and the pre-existing hourly row is still there
    expect((await hourly()).map((r) => r.cpu_pct)).toEqual([5, 1, 2.5]);
  });

  it("honours RETENTION_DAYS", async () => {
    const m = await addMachine("a");
    const now = Date.parse("2026-12-20T10:05:00Z");
    await put(m.id, now / 1000 - 6 * 86400, 1);
    await put(m.id, now / 1000 - 2 * 86400, 2);
    await runHourly({ ...e(), RETENTION_DAYS: "3" }, now);
    expect(await count("samples")).toBe(1);
  });

  it("runs from the scheduled handler", async () => {
    const m = await addMachine("a");
    await put(m.id, t("2020-01-01T00:10:00Z"), 10);
    await worker.scheduled({ scheduledTime: Date.parse("2026-12-20T10:05:00Z") } as ScheduledController, e());
    expect(await count("hourly")).toBe(1);
    expect(await count("samples")).toBe(0);
  });
});
