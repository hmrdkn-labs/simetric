import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAccessKeys } from "../src/auth";
import { call, resetDb } from "./helpers";

const DOMAIN = "team.example.cloudflareaccess.com";
const AUD = "aud-tag-123";
const PATHS = ["/", "/api/series?range=1h"];
const req = (path: string, headers: Record<string, string> = {}) => new Request(`https://simetric.test${path}`, { headers });
const basic = (user: string, pass: string) => ({ authorization: "Basic " + btoa(`${user}:${pass}`) });

beforeEach(async () => {
  await resetDb();
  resetAccessKeys();
});
afterEach(() => vi.restoreAllMocks());

describe("neither Access nor password configured", () => {
  it("answers 503 on the page and the API", async () => {
    for (const p of PATHS) expect((await call(req(p))).status).toBe(503);
  });

  it("treats empty-string variables as unset", async () => {
    const res = await call(req("/"), { ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", VIEW_PASSWORD: "" });
    expect(res.status).toBe(503);
  });

  it("still lets /v1/samples through to its own token check", async () => {
    const res = await call(new Request("https://simetric.test/v1/samples", { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
  });
});

describe("password", () => {
  const env = { VIEW_PASSWORD: "correct horse" };

  it("refuses with 401 and a challenge without or with a wrong password", async () => {
    for (const p of PATHS) {
      const none = await call(req(p), env);
      expect(none.status).toBe(401);
      expect(none.headers.get("www-authenticate")).toMatch(/^Basic /);
      expect((await call(req(p, basic("x", "wrong")), env)).status).toBe(401);
    }
  });

  it("accepts the password with any user name, including colons in the password", async () => {
    expect((await call(req("/", basic("anyone", "correct horse")), env)).status).toBe(200);
    expect((await call(req("/api/series?range=1h", basic("", "correct horse")), env)).status).toBe(200);
    expect((await call(req("/", basic("u", "a:b")), { VIEW_PASSWORD: "a:b" })).status).toBe(200);
  });

  it("serves a page whose CSP allows no other origin", async () => {
    const res = await call(req("/", basic("u", "correct horse")), env);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/https?:|\*/);
    const html = await res.text();
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(html).not.toContain("__NONCE__");
  });
});

describe("Cloudflare Access", () => {
  const b64u = (b: ArrayBuffer | string) => {
    const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b);
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const gen = () =>
    crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    ) as Promise<CryptoKeyPair>;

  async function sign(priv: CryptoKey, kid: string, claims: Record<string, unknown>): Promise<string> {
    const head = b64u(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
    const body = b64u(JSON.stringify(claims));
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", priv, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64u(sig)}`;
  }

  const good = (over: Record<string, unknown> = {}) => ({
    aud: [AUD],
    iss: `https://${DOMAIN}`,
    exp: Math.floor(Date.now() / 1000) + 600,
    ...over,
  });
  const env = { ACCESS_TEAM_DOMAIN: DOMAIN, ACCESS_AUD: AUD, VIEW_PASSWORD: "ignored when Access is set" };

  let pair: CryptoKeyPair;
  let other: CryptoKeyPair;
  let certsFetched: number;
  beforeEach(async () => {
    pair = await gen();
    other = await gen();
    certsFetched = 0;
    const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url !== `https://${DOMAIN}/cdn-cgi/access/certs`) throw new Error("unexpected fetch " + url);
      certsFetched++;
      return Response.json({ keys: [jwk] });
    });
  });

  it("accepts a valid token in the header and in the cookie", async () => {
    const t = await sign(pair.privateKey, "k1", good());
    for (const p of PATHS) {
      expect((await call(req(p, { "cf-access-jwt-assertion": t }), env)).status).toBe(200);
      expect((await call(req(p, { cookie: `a=b; CF_Authorization=${t}` }), env)).status).toBe(200);
    }
    expect(certsFetched).toBe(1);
  });

  it("accepts a string audience", async () => {
    const t = await sign(pair.privateKey, "k1", good({ aud: AUD }));
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(200);
  });

  it("refuses with 403 when there is no token, even with the password sent", async () => {
    for (const p of PATHS) {
      expect((await call(req(p), env)).status).toBe(403);
      expect((await call(req(p, basic("u", env.VIEW_PASSWORD)), env)).status).toBe(403);
    }
  });

  it("refuses a token for another audience", async () => {
    const t = await sign(pair.privateKey, "k1", good({ aud: ["someone-else"] }));
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(403);
  });

  it("refuses an expired token", async () => {
    const t = await sign(pair.privateKey, "k1", good({ exp: Math.floor(Date.now() / 1000) - 5 }));
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(403);
  });

  it("refuses a token without exp", async () => {
    const t = await sign(pair.privateKey, "k1", { aud: [AUD], iss: `https://${DOMAIN}` });
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(403);
  });

  it("refuses a token signed with a different key under the right kid", async () => {
    const t = await sign(other.privateKey, "k1", good());
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(403);
  });

  it("refuses a token from another issuer", async () => {
    const t = await sign(pair.privateKey, "k1", good({ iss: "https://evil.example.com" }));
    expect((await call(req("/", { "cf-access-jwt-assertion": t }), env)).status).toBe(403);
  });

  it("refuses a token with a tampered payload", async () => {
    const t = await sign(pair.privateKey, "k1", good({ aud: ["someone-else"] }));
    const [h, , s] = t.split(".");
    const forged = `${h}.${b64u(JSON.stringify(good()))}.${s}`;
    expect((await call(req("/", { "cf-access-jwt-assertion": forged }), env)).status).toBe(403);
  });

  it("refuses alg none and garbage", async () => {
    const none = `${b64u(JSON.stringify({ alg: "none", kid: "k1" }))}.${b64u(JSON.stringify(good()))}.`;
    expect((await call(req("/", { "cf-access-jwt-assertion": none }), env)).status).toBe(403);
    expect((await call(req("/", { "cf-access-jwt-assertion": "a.b.c" }), env)).status).toBe(403);
    expect((await call(req("/", { "cf-access-jwt-assertion": "x" }), env)).status).toBe(403);
  });

  it("refetches the keys on an unknown kid", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t1 = await sign(pair.privateKey, "k1", good());
      expect((await call(req("/", { "cf-access-jwt-assertion": t1 }), env)).status).toBe(200);
      const rotated = await gen();
      const jwk = { ...(await crypto.subtle.exportKey("jwk", rotated.publicKey)), kid: "k2", alg: "RS256" };
      vi.mocked(fetch).mockImplementation(async () => Response.json({ keys: [jwk] }));
      vi.setSystemTime(Date.now() + 60_000);
      const t2 = await sign(rotated.privateKey, "k2", good({ exp: Math.floor(Date.now() / 1000) + 600 }));
      expect((await call(req("/", { "cf-access-jwt-assertion": t2 }), env)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
