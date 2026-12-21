import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyFirebaseToken } from "../apps/web/src/lib/firebase-token.ts";

const project = "versolle-test";
const now = 1_800_000_000;

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
const keys = async (kid: string) => (kid === "key-1" ? publicJwk : null);

const b64 = (value: string | Uint8Array) =>
  Buffer.from(value).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "key-1" }) {
  const body = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(body));
  return `${body}.${b64(new Uint8Array(signature))}`;
}

const good = {
  iss: `https://securetoken.google.com/${project}`,
  aud: project,
  sub: "uid-123",
  iat: now - 10,
  auth_time: now - 10,
  exp: now + 3600,
  email: "Ada@Example.com",
  email_verified: true,
  name: "Ada Lovelace",
  picture: "https://lh3.googleusercontent.com/a/photo",
  firebase: { sign_in_provider: "google.com" },
};

test("verifyFirebaseToken accepts a current token from this project", async () => {
  const identity = await verifyFirebaseToken(await sign(good), project, keys, now);
  assert.deepEqual(identity, {
    uid: "uid-123",
    email: "ada@example.com",
    emailVerified: true,
    name: "Ada Lovelace",
    picture: "https://lh3.googleusercontent.com/a/photo",
    provider: "google.com",
  });
});

test("verifyFirebaseToken reports an unverified email", async () => {
  const identity = await verifyFirebaseToken(await sign({ ...good, email_verified: false, firebase: { sign_in_provider: "password" } }), project, keys, now);
  assert.equal(identity?.emailVerified, false);
  assert.equal(identity?.provider, "password");
});

test("verifyFirebaseToken rejects other projects, expired tokens and bad signatures", async () => {
  assert.equal(await verifyFirebaseToken(await sign({ ...good, aud: "other" }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign({ ...good, iss: "https://securetoken.google.com/other" }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign({ ...good, exp: now - 3600 }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign({ ...good, iat: now + 3600 }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign({ ...good, sub: "" }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign({ ...good, email: undefined }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign(good, { alg: "none", kid: "key-1" }), project, keys, now), null);
  assert.equal(await verifyFirebaseToken(await sign(good, { alg: "RS256", kid: "unknown" }), project, keys, now), null);

  const token = await sign(good);
  const [header, , signature] = token.split(".");
  const forged = `${header}.${b64(JSON.stringify({ ...good, email: "eve@example.com" }))}.${signature}`;
  assert.equal(await verifyFirebaseToken(forged, project, keys, now), null);
  assert.equal(await verifyFirebaseToken("not-a-token", project, keys, now), null);
  assert.equal(await verifyFirebaseToken(token, "", keys, now), null);
});
