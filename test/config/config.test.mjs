// What cloudflare.config.ts makes of an instance file: alerts by email, by webhook, or off.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

let n = 0;
async function env(my) {
  const dir = mkdtempSync(join(tmpdir(), "simetric-"));
  try {
    process.env.SIMETRIC_CONFIG = join(dir, "c.json");
    writeFileSync(process.env.SIMETRIC_CONFIG, JSON.stringify(my));
    const { default: config } = await import(`../../cloudflare.config.ts?${n++}`); // read anew each time
    return config({ mode: "production" }).worker.env;
  } finally { rmSync(dir, { recursive: true }); }
}
const to = "me@example.com", from = "simetric@example.com";

test("alerts by email: the binding sends from one address to one address, and no secret is needed", async () => {
  const e = await env({ alerts: true, alertTo: to, alertFrom: from });
  assert.deepEqual(e.EMAIL, { type: "send-email", destinationAddress: to, allowedSenderAddresses: [from] });
  assert.deepEqual([e.ALERTS.value, e.ALERT_TO.value, e.ALERT_FROM.value], ["on", to, from]);
  assert.equal(e.ALERT_WEBHOOK_URL, undefined);
});

test("alerts by webhook: the secret is needed, no email", async () => {
  const e = await env({ alerts: true, alertTo: "", alertFrom: "" });
  assert.equal(e.ALERT_WEBHOOK_URL.type, "secret");
  assert.equal(e.EMAIL, undefined);
});

test("alerts off: no secret, no email, even with the addresses still there", async () => {
  for (const my of [{}, { alerts: false, alertTo: to, alertFrom: from }]) {
    const e = await env(my);
    assert.deepEqual([e.ALERTS.value, e.ALERT_TO.value, e.ALERT_FROM.value], ["", "", ""]);
    assert.equal(e.ALERT_WEBHOOK_URL, undefined);
    assert.equal(e.EMAIL, undefined);
  }
});

test("one address without the other stops the deploy", async () => {
  await assert.rejects(env({ alerts: true, alertTo: to }), /go together/);
  await assert.rejects(env({ alerts: true, alertFrom: from }), /go together/);
});
