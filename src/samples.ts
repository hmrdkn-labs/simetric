import type { Env } from "./env";
import { sha256Hex, text } from "./util";

interface Sample {
  cpu_pct: number;
  cpu_cores: number;
  mem_used: number;
  mem_total: number;
  disk_used: number;
  disk_total: number;
}

const MAX_BODY = 4096;

function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

function used(v: unknown, total: unknown): boolean {
  return isInt(v) && isInt(total) && total > 0 && v >= 0 && v <= total;
}

function parse(body: unknown): Sample | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const cpu = b.cpu_pct;
  if (typeof cpu !== "number" || !Number.isFinite(cpu) || cpu < 0 || cpu > 100) return null;
  if (!isInt(b.cpu_cores) || b.cpu_cores < 1) return null;
  if (!used(b.mem_used, b.mem_total) || !used(b.disk_used, b.disk_total)) return null;
  return {
    cpu_pct: cpu,
    cpu_cores: b.cpu_cores,
    mem_used: b.mem_used as number,
    mem_total: b.mem_total as number,
    disk_used: b.disk_used as number,
    disk_total: b.disk_total as number,
  };
}

export async function handleSample(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return text(405, "method not allowed\n", { allow: "POST" });

  const m = /^Bearer ([^\s]+)$/.exec(request.headers.get("authorization") ?? "");
  if (!m) return text(401, "unauthorized\n", { "www-authenticate": "Bearer" });
  const machine = await env.DB.prepare("SELECT id FROM machines WHERE token_hash = ? AND revoked_at IS NULL")
    .bind(await sha256Hex(m[1]!))
    .first<{ id: number }>();
  if (!machine) return text(401, "unauthorized\n", { "www-authenticate": "Bearer" });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return text(400, "body too large\n");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return text(400, "body is not JSON\n");
  }
  const s = parse(json);
  if (!s) return text(400, "invalid sample\n");

  const ts = Math.floor(Date.now() / 60000) * 60;
  await env.DB.prepare(
    `INSERT INTO samples (machine_id, ts, cpu_pct, cpu_cores, mem_used, mem_total, disk_used, disk_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (machine_id, ts) DO UPDATE SET
       cpu_pct = excluded.cpu_pct, cpu_cores = excluded.cpu_cores,
       mem_used = excluded.mem_used, mem_total = excluded.mem_total,
       disk_used = excluded.disk_used, disk_total = excluded.disk_total`,
  )
    .bind(machine.id, ts, s.cpu_pct, s.cpu_cores, s.mem_used, s.mem_total, s.disk_used, s.disk_total)
    .run();
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
