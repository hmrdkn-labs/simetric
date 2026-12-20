import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyD1Migrations } from "cloudflare:test";
import { count, migrate, migrations, resetDb } from "./helpers";

const H = Date.parse("2026-12-20T08:00:00Z") / 1000;

async function sample(machine: number, ts: number, cpu: number, memUsed: number, diskUsed: number) {
  await env.DB.prepare("INSERT INTO samples VALUES (?, ?, ?, 4, ?, 1000, ?, 10000)").bind(machine, ts, cpu, memUsed, diskUsed).run();
}
/** An hourly row as the run wrote it before 0002: eight columns. */
async function oldHourly(machine: number, ts: number, cpu: number) {
  await env.DB.prepare(
    "INSERT INTO hourly (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total) VALUES (?, ?, ?, 4, 400, 1000, 2000, 10000)",
  ).bind(machine, ts, cpu).run();
}
const dump = async (table: string) =>
  (await env.DB.prepare(`SELECT * FROM ${table} ORDER BY ${table === "machines" ? "id" : "machine_id, ts"}`).all<Record<string, number | null>>()).results;

// the migration runs on a database made by 0001 alone, with rows written the old way
beforeEach(async () => {
  await resetDb("0002");
  await env.DB.exec("INSERT INTO machines (id, name, token_hash, created_at) VALUES (1, 'a', 'x', 0), (2, 'b', 'y', 0)");
  // machine 1, hour H: minutes at cpu 10, 30, 80 and different memory and disk
  await sample(1, H + 60, 10, 100, 1000);
  await sample(1, H + 120, 30, 500, 2000);
  await sample(1, H + 3000, 80, 300, 9000);
  await oldHourly(1, H, 40);
  // machine 1, hour H+1: its minute rows are gone (retention); machine 2: one row, five minutes
  await oldHourly(1, H + 3600, 55);
  for (let i = 0; i < 5; i++) await sample(2, H + 7200 + i * 60, 5, 250, 1000);
  await oldHourly(2, H + 7200, 5);
});

describe("migration 0002", () => {
  it("refills n and the minima and maxima from the minute rows that still exist", async () => {
    await migrate();
    const rows = await dump("hourly");
    expect(rows.map((r) => [r.machine_id, r.ts! - H, r.n, r.cpu_min, r.cpu_max, r.mem_min, r.mem_max, r.disk_min, r.disk_max])).toEqual([
      [1, 0, 3, 10, 80, 10, 50, 10, 90],
      [1, 3600, 0, null, null, null, null, null, null], // no minute rows left: n = 0 and nulls
      [2, 7200, 5, 5, 5, 25, 25, 10, 10],
    ]);
    // the old columns are untouched
    expect(rows.map((r) => r.cpu_pct)).toEqual([40, 55, 5]);
  });

  it("changes nothing when applied again, and does not fail", async () => {
    await migrate();
    const before = { hourly: await dump("hourly"), samples: await dump("samples"), machines: await dump("machines") };
    await migrate();
    await migrate();
    expect({ hourly: await dump("hourly"), samples: await dump("samples"), machines: await dump("machines") }).toEqual(before);
  });

  it("refills from the minute rows alone: running its UPDATE again gives the same rows", async () => {
    await migrate();
    const before = await dump("hourly");
    const refill = migrations.find((m) => m.name.startsWith("0002"))!.queries.filter((q) => q.trimStart().startsWith("UPDATE"));
    expect(refill.length).toBe(1);
    await applyD1Migrations(env.DB, [{ name: "refill-again", queries: refill }]);
    expect(await dump("hourly")).toEqual(before);
  });

  it("deletes no row of samples or hourly", async () => {
    const [s, h] = [await count("samples"), await count("hourly")];
    expect([s, h]).toEqual([8, 3]);
    await migrate();
    expect([await count("samples"), await count("hourly")]).toEqual([s, h]);
  });
});
