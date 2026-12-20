import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMachine, count, makeToken, post, resetDb, sample } from "./helpers";

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ now: new Date("2026-12-20T10:00:30Z"), toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("authentication", () => {
  it("refuses a missing, unknown or revoked token with 401 and stores nothing", async () => {
    const m = await addMachine("a");
    expect((await post(null, sample())).status).toBe(401);
    expect((await post(makeToken(), sample())).status).toBe(401);
    await env.DB.prepare("UPDATE machines SET revoked_at = 1 WHERE id = ?").bind(m.id).run();
    expect((await post(m.token, sample())).status).toBe(401);
    expect(await count("samples")).toBe(0);
  });

  it("checks the token before the body", async () => {
    expect((await post(makeToken(), "not json", true)).status).toBe(401);
  });

  it("answers other methods on the path with 405", async () => {
    const { call } = await import("./helpers");
    const res = await call(new Request("https://simetric.test/v1/samples", { method: "GET" }));
    expect(res.status).toBe(405);
  });
});

describe("machine identity", () => {
  it("writes only to the token's machine, whatever the body says", async () => {
    const a = await addMachine("a");
    const b = await addMachine("b");
    const res = await post(a.token, sample({ machine_id: b.id, machine: "b", name: "b", ts: 5 }));
    expect(res.status).toBe(204);
    const rows = (await env.DB.prepare("SELECT machine_id, ts FROM samples").all<{ machine_id: number; ts: number }>()).results;
    expect(rows).toEqual([{ machine_id: a.id, ts: Date.parse("2026-12-20T10:00:00Z") / 1000 }]);
  });
});

describe("revocation", () => {
  it("stops the revoked machine and no other", async () => {
    const a = await addMachine("a");
    const b = await addMachine("b");
    expect((await post(a.token, sample())).status).toBe(204);
    await env.DB.prepare("UPDATE machines SET revoked_at = 1 WHERE id = ?").bind(a.id).run();
    expect((await post(a.token, sample())).status).toBe(401);
    expect((await post(b.token, sample())).status).toBe(204);
  });
});

describe("validation", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["missing field", (({ disk_total: _d, ...rest }) => rest)(sample())],
    ["negative used", sample({ mem_used: -1 })],
    ["used over total", sample({ disk_used: 600_000_000_000 })],
    ["zero total", sample({ mem_used: 0, mem_total: 0 })],
    ["cpu above 100", sample({ cpu_pct: 100.1 })],
    ["cpu below 0", sample({ cpu_pct: -0.1 })],
    ["cpu as string", sample({ cpu_pct: "5" })],
    ["zero cores", sample({ cpu_cores: 0 })],
    ["fractional bytes", sample({ mem_used: 1.5 })],
  ];
  for (const [name, body] of bad) {
    it(`refuses ${name} with 400`, async () => {
      const m = await addMachine("a");
      expect((await post(m.token, body)).status).toBe(400);
      expect(await count("samples")).toBe(0);
    });
  }

  it("refuses a body that is not JSON, and a JSON array", async () => {
    const m = await addMachine("a");
    expect((await post(m.token, "{nope", true)).status).toBe(400);
    expect((await post(m.token, "[1]", true)).status).toBe(400);
  });

  it("accepts the boundaries", async () => {
    const m = await addMachine("a");
    const edge = sample({ cpu_pct: 100, mem_used: 0, disk_used: 500_000_000_000 });
    expect((await post(m.token, edge)).status).toBe(204);
    expect((await post(m.token, sample({ cpu_pct: 0 }))).status).toBe(204);
  });
});

describe("one row per minute", () => {
  it("replaces the first sample of a minute with the second", async () => {
    const m = await addMachine("a");
    await post(m.token, sample({ cpu_pct: 10 }));
    vi.setSystemTime(new Date("2026-12-20T10:00:55Z"));
    await post(m.token, sample({ cpu_pct: 90 }));
    const rows = (await env.DB.prepare("SELECT cpu_pct FROM samples").all<{ cpu_pct: number }>()).results;
    expect(rows).toEqual([{ cpu_pct: 90 }]);
  });

  it("keeps a row per minute when minutes differ", async () => {
    const m = await addMachine("a");
    await post(m.token, sample());
    vi.setSystemTime(new Date("2026-12-20T10:01:05Z"));
    await post(m.token, sample());
    expect(await count("samples")).toBe(2);
  });
});
