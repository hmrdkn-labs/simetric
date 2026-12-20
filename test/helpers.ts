import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import schema from "../schema.sql?raw";

export const BASE = "https://simetric.test";

export async function resetDb(): Promise<void> {
  const stmts = schema
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  await env.DB.batch(stmts.map((s) => env.DB.prepare(s)));
  await env.DB.batch(["samples", "hourly", "machines"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A token of the real shape, built at run time so the source never contains one. */
export function makeToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(20));
  return "smt_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function addMachine(name: string, token = makeToken()): Promise<{ id: number; token: string }> {
  const r = await env.DB.prepare("INSERT INTO machines (name, token_hash, created_at) VALUES (?, ?, ?) RETURNING id")
    .bind(name, await sha256Hex(token), Math.floor(Date.now() / 1000))
    .first<{ id: number }>();
  return { id: r!.id, token };
}

export const sample = (over: Record<string, unknown> = {}) => ({
  cpu_pct: 12.5,
  cpu_cores: 8,
  mem_used: 8_000_000_000,
  mem_total: 16_000_000_000,
  disk_used: 100_000_000_000,
  disk_total: 500_000_000_000,
  ...over,
});

export function post(token: string | null, body: unknown, raw = false): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return call(new Request(`${BASE}/v1/samples`, { method: "POST", headers, body: raw ? (body as string) : JSON.stringify(body) }));
}

export function call(req: Request, over: Partial<Env> = {}): Promise<Response> {
  // The viewer settings in wrangler.jsonc are one instance's; a test sets its own.
  return worker.fetch(req, { ...(env as unknown as Env), ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", ...over });
}

export async function count(table: string): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
}
