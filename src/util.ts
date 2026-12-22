const enc = new TextEncoder();

export function hex(buf: ArrayBuffer): string {
  let out = "";
  for (const b of new Uint8Array(buf)) out += b.toString(16).padStart(2, "0");
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

/** Compares two strings without leaking where they differ: both are hashed to equal length first. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

/** Empty strings count as unset. */
export function setVar(v: string | undefined): string | undefined {
  return v === undefined || v === "" ? undefined : v;
}

/** A machine with no sample for more than this many seconds is silent (SPEC 9.2, 11). */
export const SILENT_AFTER = 900;

/** A duration in words, worded as `dur` in page/page.js: "16 min", "3 h 14 min", "3 days". */
export function dur(sec: number): string {
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 120) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.round(h / 24)} days`;
}
