import type { Env } from "./env";
import { dur, SILENT_AFTER, setVar } from "./util";

const TIME_LIMIT_MS = 10_000;

interface Row {
  id: number;
  name: string;
  silent_since: number | null;
  last_ts: number | null;
  back_ts: number | null;
}

// Every sample is found by its key (machine_id, ts): the newest, and, while an alert is open, the
// first one after `silent_since`. Never a scan of `samples`; this runs every 5 minutes.
export const LOOK_SQL = `
  SELECT m.id, m.name, m.silent_since,
         (SELECT MAX(ts) FROM samples WHERE machine_id = m.id) AS last_ts,
         (SELECT MIN(ts) FROM samples WHERE machine_id = m.id AND ts > m.silent_since) AS back_ts
  FROM machines m
  WHERE m.alert = 1 AND m.revoked_at IS NULL
  ORDER BY m.name`;

/** Delivers the lines as one message, or throws. What it throws never holds an address. */
type Deliver = (lines: string[]) => Promise<void>;

/** Email when it is set up, else the webhook, else null. */
function receiver(env: Env): Deliver | null {
  const [to, from, url] = [setVar(env.ALERT_TO), setVar(env.ALERT_FROM), setVar(env.ALERT_WEBHOOK_URL)];
  if (env.EMAIL && to && from) return (lines) => mail(env.EMAIL!, to, from, lines);
  if (url) return (lines) => post(url, lines.join("\n"));
  return null;
}

async function mail(email: SendEmail, to: string, from: string, lines: string[]): Promise<void> {
  const subject = lines.length > 1 ? `${lines[0]}, and ${lines.length - 1} more` : lines[0]!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The binding has no time limit of its own. One accepted after ours is sent again at the next look.
    await Promise.race([
      email.send({ to, from: { email: from, name: "simetric" }, subject, text: lines.join("\n") }),
      new Promise((_, late) => {
        timer = setTimeout(() => late(new DOMException("too slow", "TimeoutError")), TIME_LIMIT_MS);
      }),
    ]);
  } catch (e) {
    // The error's own message can quote an address; its code cannot.
    const { code, name } = e as { code?: unknown; name?: unknown };
    throw new Error(`alert not delivered: the email failed (${typeof code === "string" ? code : String(name)})`);
  } finally {
    clearTimeout(timer);
  }
}

/** Throws on anything but a 2xx. */
async function post(url: string, body: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(TIME_LIMIT_MS) });
  } catch (e) {
    // The error's own message can quote the address; its name cannot.
    throw new Error(`alert not delivered: the request failed (${e instanceof Error ? e.name : "unknown error"})`);
  }
  await res.body?.cancel();
  if (!res.ok) throw new Error(`alert not delivered: the address answered ${res.status}`);
}

/**
 * One look (SPEC 11): tells which machines went silent or returned, all in one message, and records
 * that only once it is delivered. Does nothing when alerts are off or there is no receiver: a deploy
 * keeps an old secret, so an address alone does not mean on.
 */
export async function runAlerts(env: Env, nowMs: number): Promise<void> {
  const deliver = receiver(env);
  if (!setVar(env.ALERTS) || !deliver) return;
  const now = Math.floor(nowMs / 1000);
  const { results } = await env.DB.prepare(LOOK_SQL).all<Row>();

  // `alert = 1`: a machine turned off while the message was on its way stays without an open alert.
  const set = env.DB.prepare("UPDATE machines SET silent_since = ?1 WHERE id = ?2 AND alert = 1");
  const lines: string[] = [];
  const told: D1PreparedStatement[] = []; // recorded once the message is delivered
  const moved: D1PreparedStatement[] = []; // recorded either way: nothing to tell

  for (const m of results) {
    if (m.last_ts === null) continue;
    const silent = now - m.last_ts > SILENT_AFTER;
    if (m.silent_since === null) {
      if (!silent) continue;
      lines.push(`${m.name} has not reported for ${dur(now - m.last_ts)}`);
      told.push(set.bind(m.last_ts, m.id));
    } else if (!silent) {
      if (m.back_ts === null) continue;
      lines.push(`${m.name} is reporting again, after ${dur(m.back_ts - m.silent_since)}`);
      told.push(set.bind(null, m.id));
    } else if (m.last_ts > m.silent_since) {
      // It returned and fell silent again with no look in between that could tell: it is silent,
      // which was already said. Keep the alert open and measure the return from the newest sample.
      moved.push(set.bind(m.last_ts, m.id));
    }
  }

  if (moved.length) await env.DB.batch(moved);
  if (!lines.length) return;
  await deliver(lines);
  await env.DB.batch(told);
}
