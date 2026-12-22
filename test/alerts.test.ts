import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOOK_SQL, runAlerts } from "../src/alerts";
import type { Env } from "../src/env";
import worker from "../src/index";
import { dur } from "../src/util";
import { addMachine, count, migrate, resetDb, sha256Hex } from "./helpers";

const ADDRESS = "https://receiver.test/private-hook-name";
const T = Date.parse("2026-12-20T10:00:00Z") / 1000;
const MIN = 60;

const e = (over: Partial<Env> = {}): Env => ({ ...(env as unknown as Env), ALERTS: "on", ALERT_WEBHOOK_URL: ADDRESS, ...over });
/** A look at `ts`, in Unix seconds. */
const look = (ts: number) => runAlerts(e(), ts * 1000);

async function put(machine: number, ts: number) {
  await env.DB.prepare("INSERT INTO samples VALUES (?, ?, 1, 4, 1, 1000, 1, 1000)").bind(machine, ts).run();
}
const set = (name: string, assignment: string) => env.DB.prepare(`UPDATE machines SET ${assignment} WHERE name = ?`).bind(name).run();
const silentSince = async (name: string) =>
  (await env.DB.prepare("SELECT silent_since FROM machines WHERE name = ?").bind(name).first<{ silent_since: number | null }>())!.silent_since;

/** The fake receiver: what was POSTed, and what it answers. */
let got: { url: string; init: RequestInit }[];
let answer: () => Response | Promise<Response>;
let logged: string[];
const bodies = () => got.map((g) => g.init.body);

beforeEach(async () => {
  await resetDb();
  got = [];
  logged = [];
  answer = () => new Response("ok");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    got.push({ url: String(url), init: init! });
    return answer();
  });
  for (const level of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.map(String).join(" ")));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a machine that goes silent", () => {
  it("is not silent at exactly 15 minutes, and gives one message after that", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await look(T + 15 * MIN);
    expect(got).toEqual([]);
    await look(T + 16 * MIN);
    expect(bodies()).toEqual(["nas has not reported for 16 min"]);
    expect(got[0]!.url).toBe(ADDRESS);
    expect(got[0]!.init.method).toBe("POST");
    expect(got[0]!.init.redirect).toBe("manual");
    expect(await silentSince("nas")).toBe(T);
    for (const later of [21, 26, 600, 100_000]) await look(T + later * MIN);
    expect(got.length).toBe(1);
  });

  it("shares one POST with the others found in the same look, a line each", async () => {
    const b = await addMachine("web");
    const a = await addMachine("nas");
    await put(a.id, T);
    await put(b.id, T - 3 * 3600);
    await look(T + 20 * MIN);
    expect(bodies()).toEqual(["nas has not reported for 20 min\nweb has not reported for 3 h 20 min"]);
    expect([await silentSince("nas"), await silentSince("web")]).toEqual([T, T - 3 * 3600]);
  });
});

describe("a machine that returns", () => {
  it("gives one message, with the time from the last sample before to the first one after", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await look(T + 16 * MIN);
    const back = T + (3 * 60 + 14) * MIN;
    for (const i of [0, 1, 2]) await put(m.id, back + i * MIN);
    await look(back + 3 * MIN);
    await look(back + 8 * MIN);
    expect(bodies()).toEqual(["nas has not reported for 16 min", "nas is reporting again, after 3 h 14 min"]);
    expect(await silentSince("nas")).toBeNull();
  });

  it("can go silent and return again", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await look(T + 20 * MIN);
    await put(m.id, T + 30 * MIN);
    await look(T + 31 * MIN);
    await look(T + 50 * MIN);
    await put(m.id, T + 60 * MIN);
    await look(T + 61 * MIN);
    expect(bodies()).toEqual([
      "nas has not reported for 20 min",
      "nas is reporting again, after 30 min",
      "nas has not reported for 20 min",
      "nas is reporting again, after 30 min",
    ]);
  });

  it("but is silent again before a look could tell: nothing is said, and the next return counts from the newest sample", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await look(T + 20 * MIN);
    await put(m.id, T + 60 * MIN);
    await look(T + 90 * MIN);
    expect(got.length).toBe(1);
    expect(await silentSince("nas")).toBe(T + 60 * MIN);
    await put(m.id, T + 100 * MIN);
    await look(T + 101 * MIN);
    expect(bodies()[1]).toBe("nas is reporting again, after 40 min");
  });
});

describe("machines that never give a message", () => {
  const cases = {
    "with alerts off": "alert = 0",
    revoked: "revoked_at = 1",
  };
  for (const [what, assignment] of Object.entries(cases))
    it(`${what}: neither silent nor returned`, async () => {
      const m = await addMachine("laptop");
      await put(m.id, T);
      await set("laptop", assignment);
      await look(T + 60 * MIN);
      // even with an alert still open from before
      await set("laptop", `silent_since = ${T}`);
      await put(m.id, T + 120 * MIN);
      await look(T + 121 * MIN);
      expect(got).toEqual([]);
    });

  it("without any sample", async () => {
    await addMachine("new");
    await look(T);
    expect(got).toEqual([]);
  });

  it("turned off while silent: no return message", async () => {
    const m = await addMachine("laptop");
    await put(m.id, T);
    await look(T + 20 * MIN);
    await set("laptop", "alert = 0, silent_since = NULL"); // what `machine alerts laptop off` does
    await put(m.id, T + 30 * MIN);
    await look(T + 31 * MIN);
    await look(T + 60 * MIN);
    expect(got.length).toBe(1);
  });

  it("turned off while the message is on its way: no alert is recorded", async () => {
    const m = await addMachine("laptop");
    await put(m.id, T);
    answer = async () => {
      await set("laptop", "alert = 0");
      return new Response("ok");
    };
    await look(T + 20 * MIN);
    expect(await silentSince("laptop")).toBeNull();
  });
});

describe("a delivery that fails", () => {
  const failures: [string, () => Response | Promise<Response>, string][] = [
    ["a server error", () => new Response("no", { status: 500 }), "alert not delivered: the address answered 500"],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }), "alert not delivered: the address answered 302"],
    ["no connection", () => Promise.reject(new TypeError(`cannot fetch ${ADDRESS}`)), "alert not delivered: the request failed (TypeError)"],
  ];
  for (const [what, fail, message] of failures)
    it(`with ${what} records nothing and is tried again, without the address in the error`, async () => {
      const m = await addMachine("nas");
      await put(m.id, T);
      answer = fail;
      await expect(look(T + 16 * MIN)).rejects.toThrow(new Error(message));
      expect(await silentSince("nas")).toBeNull();
      answer = () => new Response("ok");
      await look(T + 21 * MIN);
      expect(bodies()).toEqual(["nas has not reported for 16 min", "nas has not reported for 21 min"]);
      expect(await silentSince("nas")).toBe(T);
    });

  it("of a return message keeps the alert open until it gets through", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await look(T + 20 * MIN);
    await put(m.id, T + 30 * MIN);
    answer = () => new Response("busy", { status: 429 });
    await expect(look(T + 31 * MIN)).rejects.toThrow("429");
    expect(await silentSince("nas")).toBe(T);
    answer = () => new Response("ok");
    await put(m.id, T + 36 * MIN);
    await look(T + 36 * MIN);
    expect(bodies()[2]).toBe("nas is reporting again, after 30 min");
  });

  it("is given up after 10 seconds", async () => {
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      return AbortSignal.abort(new DOMException("too slow", "TimeoutError"));
    });
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      init!.signal!.throwIfAborted();
      return new Response("ok");
    });
    const m = await addMachine("nas");
    await put(m.id, T);
    await expect(look(T + 16 * MIN)).rejects.toThrow("alert not delivered: the request failed (TimeoutError)");
    expect(limits).toEqual([10_000]);
  });
});

describe("alerts by email", () => {
  const TO = "me@example.com", FROM = "simetric@example.com";
  let sent: unknown[];
  let refuse: Error | null;
  const EMAIL = { send: async (m: unknown) => {
    sent.push(m);
    if (refuse) throw refuse;
    return { messageId: "1" };
  } } as unknown as SendEmail;
  const mailEnv = (over: Partial<Env> = {}) => e({ EMAIL, ALERT_TO: TO, ALERT_FROM: FROM, ...over });
  const mailLook = (ts: number, over: Partial<Env> = {}) => runAlerts(mailEnv(over), ts * 1000);
  beforeEach(() => {
    sent = [];
    refuse = null;
  });

  it("sends one email, not the webhook, and one when it returns", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    await mailLook(T + 16 * MIN);
    await mailLook(T + 21 * MIN);
    await put(m.id, T + 30 * MIN);
    await mailLook(T + 31 * MIN);
    const words = ["nas has not reported for 16 min", "nas is reporting again, after 30 min"];
    expect(sent).toEqual(words.map((w) => ({ to: TO, from: { email: FROM, name: "simetric" }, subject: w, text: w })));
    expect(got).toEqual([]);
  });

  it("puts several machines in one email, a line each", async () => {
    for (const name of ["a", "b", "c"]) await put((await addMachine(name)).id, T);
    await mailLook(T + 20 * MIN);
    expect(sent).toMatchObject([{
      subject: "a has not reported for 20 min, and 2 more",
      text: "a has not reported for 20 min\nb has not reported for 20 min\nc has not reported for 20 min",
    }]);
  });

  it("that is refused records nothing, is tried again, and names the code but no address", async () => {
    const m = await addMachine("nas");
    await put(m.id, T);
    refuse = Object.assign(new Error(`${TO} is not verified`), { code: "E_RECIPIENT_NOT_ALLOWED" });
    await expect(mailLook(T + 16 * MIN)).rejects.toThrow(new Error("alert not delivered: the email failed (E_RECIPIENT_NOT_ALLOWED)"));
    expect(await silentSince("nas")).toBeNull();
    refuse = null;
    await mailLook(T + 21 * MIN);
    expect(sent.length).toBe(2);
    expect(await silentSince("nas")).toBe(T);
  });

  it("that is refused leaves one log line, without an address", async () => {
    await put((await addMachine("nas")).id, T);
    refuse = Object.assign(new Error(`${TO} is not verified, from ${FROM}`), { code: "E_RECIPIENT_NOT_ALLOWED" });
    const run = { scheduledTime: Date.parse("2026-12-20T10:20:00Z") } as ScheduledController;
    await expect(worker.scheduled(run, mailEnv())).rejects.toThrow("E_RECIPIENT_NOT_ALLOWED");
    expect(logged).toEqual(["Error: alert not delivered: the email failed (E_RECIPIENT_NOT_ALLOWED)"]);
  });

  it("is given up after 10 seconds", async () => {
    await put((await addMachine("nas")).id, T);
    const limits: unknown[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void, ms?: number) => {
      if (ms !== 10_000) return real(f, ms);
      limits.push(ms);
      return real(f, 0);
    }) as typeof setTimeout);
    const hangs = { send: () => new Promise(() => {}) } as unknown as SendEmail;
    await expect(mailLook(T + 16 * MIN, { EMAIL: hangs })).rejects.toThrow("alert not delivered: the email failed (TimeoutError)");
    expect(limits).toEqual([10_000]);
    expect(await silentSince("nas")).toBeNull();
  });

  it("needs both addresses: with one, the webhook is used, or nothing", async () => {
    await put((await addMachine("nas")).id, T);
    for (const one of [{ ALERT_TO: "" }, { ALERT_FROM: "" }]) await mailLook(T + 20 * MIN, { ...one, ALERT_WEBHOOK_URL: "" });
    expect(await silentSince("nas")).toBeNull();
    await mailLook(T + 20 * MIN, { ALERT_TO: "" });
    expect(sent).toEqual([]);
    expect(got.length).toBe(1);
  });

  it("is off when alerts are off", async () => {
    await put((await addMachine("nas")).id, T);
    await mailLook(T + 20 * MIN, { ALERTS: "" });
    expect(sent).toEqual([]);
  });
});

describe("the scheduled run", () => {
  const at = (iso: string) => ({ scheduledTime: Date.parse(iso) }) as ScheduledController;
  const stale = async () => {
    const m = await addMachine("nas");
    await put(m.id, Math.floor(Date.now() / 3600_000) * 3600 - 7200);
    return m;
  };

  it("without the address sends nothing and does the hourly work at minute 5 only", async () => {
    await stale();
    for (const address of [undefined, ""]) {
      await worker.scheduled(at("2026-12-20T10:00:00Z"), e({ ALERT_WEBHOOK_URL: address }));
      await worker.scheduled(at("2026-12-20T10:55:00Z"), e({ ALERT_WEBHOOK_URL: address }));
    }
    expect(await count("hourly")).toBe(0);
    await worker.scheduled(at("2026-12-20T10:00:00Z"), e({ ALERTS: "" })); // the address is still there
    await worker.scheduled(at("2026-12-20T10:05:00Z"), e({ ALERT_WEBHOOK_URL: undefined }));
    expect(await count("hourly")).toBe(1);
    expect(got).toEqual([]);
    expect(await silentSince("nas")).toBeNull();
  });

  it("looks on every run", async () => {
    await stale();
    await worker.scheduled(at("2026-12-20T10:20:00Z"), e());
    expect(got.length).toBe(1);
    expect(await count("hourly")).toBe(0);
  });

  it("does the hourly work when the delivery fails, fails the run, and logs no address", async () => {
    await stale();
    answer = () => Promise.reject(new TypeError(`Invalid URL: ${ADDRESS}`));
    await expect(worker.scheduled(at("2026-12-20T10:05:00Z"), e())).rejects.toThrow("alert not delivered: the request failed (TypeError)");
    expect(await count("hourly")).toBe(1);
    expect(logged).toEqual(["Error: alert not delivered: the request failed (TypeError)"]);
  });

  it("sends the alert when the hourly work fails, and fails the run", async () => {
    await stale();
    await env.DB.prepare("DROP TABLE hourly").run();
    await expect(worker.scheduled(at("2026-12-20T10:05:00Z"), e())).rejects.toThrow("hourly");
    expect(got.length).toBe(1);
    expect(await silentSince("nas")).not.toBeNull();
  });
});

describe("a look", () => {
  it("reads a few rows per machine, however many samples there are", async () => {
    for (let i = 0; i < 5; i++) {
      const m = await addMachine(`m${i}`);
      await env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999)
         INSERT INTO samples SELECT ?1, ?2 + i * 60, 1, 4, 1, 1000, 1, 1000 FROM n`,
      ).bind(m.id, T).run();
    }
    const none = await env.DB.prepare(LOOK_SQL).all();
    await env.DB.prepare("UPDATE machines SET silent_since = ?").bind(T).run();
    const open = await env.DB.prepare(LOOK_SQL).all();
    expect(none.meta.rows_read).toBeLessThanOrEqual(20);
    expect(open.meta.rows_read).toBeLessThanOrEqual(20);
  });
});

describe("migration 0003", () => {
  it("adds columns only: every machine, token and sample stays", async () => {
    await resetDb("0003");
    const hash = await sha256Hex("t");
    await env.DB.prepare("INSERT INTO machines (id, name, token_hash, created_at, revoked_at) VALUES (1, 'a', ?, 5, NULL), (2, 'b', 'y', 6, 7)").bind(hash).run();
    await put(1, T);
    const dump = async () => ({
      machines: (await env.DB.prepare("SELECT * FROM machines ORDER BY id").all()).results,
      samples: (await env.DB.prepare("SELECT * FROM samples").all()).results,
    });
    const before = await dump();
    await migrate();
    const after = await dump();
    expect(after.samples).toEqual(before.samples);
    expect(after.machines).toEqual(before.machines.map((m) => ({ ...m, alert: 1, silent_since: null })));
  });
});

describe("dur", () => {
  it("words a duration as the page does", () => {
    const words = [0, 16 * MIN, 119 * MIN, 120 * MIN, 194 * MIN, 47 * 3600 + 59 * MIN, 48 * 3600, 90 * 86400].map(dur);
    expect(words).toEqual(["1 min", "16 min", "119 min", "2 h", "3 h 14 min", "47 h 59 min", "2 days", "90 days"]);
  });
});
