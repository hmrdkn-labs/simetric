import type { Env } from "./env";
import { safeEqual, setVar, text } from "./util";

interface Jwk extends JsonWebKey {
  kid?: string;
}

interface KeyCache {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

const caches = new Map<string, KeyCache>();
const REFETCH_AFTER_MS = 10_000;

/** Test hook: forgets cached Access keys. */
export function resetAccessKeys(): void {
  caches.clear();
}

function b64urlBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): unknown {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
}

async function loadKeys(domain: string): Promise<KeyCache | null> {
  let res: Response;
  try {
    res = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== "RSA") continue;
    try {
      keys.set(
        jwk.kid,
        await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]),
      );
    } catch {
      // skip a key we cannot import
    }
  }
  const cache = { keys, fetchedAt: Date.now() };
  caches.set(domain, cache);
  return cache;
}

async function keyFor(domain: string, kid: string): Promise<CryptoKey | null> {
  let cache = caches.get(domain);
  const known = cache?.keys.get(kid);
  if (known) return known;
  if (!cache || Date.now() - cache.fetchedAt >= REFETCH_AFTER_MS) cache = (await loadKeys(domain)) ?? cache;
  return cache?.keys.get(kid) ?? null;
}

function cookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function verifyAccess(request: Request, domain: string, aud: string): Promise<boolean> {
  const token = request.headers.get("cf-access-jwt-assertion") ?? cookie(request.headers.get("cookie"), "CF_Authorization");
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const header = b64urlJson(parts[0]!) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
    const key = await keyFor(domain, header.kid);
    if (!key) return false;
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlBytes(parts[2]!),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return false;
    const claims = b64urlJson(parts[1]!) as { aud?: string | string[]; exp?: number; nbf?: number; iss?: string };
    const now = Date.now() / 1000;
    if (typeof claims.exp !== "number" || claims.exp <= now) return false;
    if (typeof claims.nbf === "number" && claims.nbf > now) return false;
    if (claims.iss !== `https://${domain}`) return false;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return auds.includes(aud);
  } catch {
    return false;
  }
}

async function verifyBasic(request: Request, password: string): Promise<boolean> {
  const m = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!m) return false;
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  return safeEqual(decoded.slice(i + 1), password);
}

/** Returns null when the viewer may pass, else the refusing response. */
export async function viewerGate(request: Request, env: Env): Promise<Response | null> {
  const domain = setVar(env.ACCESS_TEAM_DOMAIN)?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = setVar(env.ACCESS_AUD);
  if (domain && aud) {
    return (await verifyAccess(request, domain, aud)) ? null : text(403, "forbidden\n");
  }
  const password = setVar(env.VIEW_PASSWORD);
  if (password) {
    return (await verifyBasic(request, password))
      ? null
      : text(401, "sign in\n", { "www-authenticate": 'Basic realm="simetric", charset="UTF-8"' });
  }
  return text(503, "viewer access is not configured\n");
}
