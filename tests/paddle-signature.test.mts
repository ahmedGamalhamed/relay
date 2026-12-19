import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyPaddleSignature } from "../apps/web/src/lib/paddle-signature.ts";

async function sign(secret: string, ts: string, rawBody: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${rawBody}`));
  return [...new Uint8Array(signed)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("verifyPaddleSignature accepts a current HMAC", async () => {
  const secret = "pdl_test_secret";
  const rawBody = '{"event_id":"evt_1"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await sign(secret, ts, rawBody);
  assert.equal(await verifyPaddleSignature(rawBody, `ts=${ts};h1=${h1}`, secret), true);
});

test("verifyPaddleSignature rejects a bad or stale signature", async () => {
  const secret = "pdl_test_secret";
  const rawBody = '{"event_id":"evt_1"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const h1 = await sign(secret, ts, rawBody);
  assert.equal(await verifyPaddleSignature(rawBody, `ts=${ts};h1=${h1}`, "other"), false);
  assert.equal(await verifyPaddleSignature(rawBody, null, secret), false);
  const stale = String(Math.floor(Date.now() / 1000) - 60 * 10);
  const staleH1 = await sign(secret, stale, rawBody);
  assert.equal(await verifyPaddleSignature(rawBody, `ts=${stale};h1=${staleH1}`, secret), false);
});
