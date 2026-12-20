import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < MINUTE, `${actual} is not close to ${expected}`);

async function signedIn() {
  const relay = startRelay();
  await relay.signIn();
  await relay.addProject();
  return relay;
}

test("signing in saves the refresh token and when both tokens expire", async () => {
  const relay = await signedIn();
  const user = relay.user();
  assert.equal(user.github_access_token, "gho_1");
  assert.equal(user.github_refresh_token, "ghr_1");
  near(user.github_token_expires_at, Date.now() + 8 * HOUR);
  near(user.github_refresh_token_expires_at, Date.now() + 184 * DAY);
});

test("a token with hours left is used without renewing it", async () => {
  const relay = await signedIn();
  const { status, body } = await relay.sync();
  assert.equal(status, 200);
  assert.equal(body.repo.fullName, "acme/app");
  assert.equal(relay.github.renewals.length, 0);
});

test("a token close to expiry is renewed and the new pair is saved", async () => {
  const relay = await signedIn();
  relay.setUser({ github_token_expires_at: Date.now() + MINUTE });
  const { body } = await relay.sync();
  assert.equal(body.repo.fullName, "acme/app");
  assert.deepEqual(relay.github.renewals, [
    { client_id: "client-id", client_secret: "client-secret", grant_type: "refresh_token", refresh_token: "ghr_1" },
  ]);
  assert.ok(relay.github.synced.every((token) => token === "gho_2"));
  const user = relay.user();
  assert.equal(user.github_access_token, "gho_2");
  assert.equal(user.github_refresh_token, "ghr_2");
  near(user.github_token_expires_at, Date.now() + 8 * HOUR);
});

test("the next renewal uses the rotated refresh token", async () => {
  const relay = await signedIn();
  for (const expected of ["ghr_1", "ghr_2"]) {
    relay.setUser({ github_token_expires_at: Date.now() - HOUR });
    assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
    assert.equal(relay.github.renewals.at(-1)?.refresh_token, expected);
  }
});

test("an OAuth app with expiry turned off keeps its token for good", async () => {
  const relay = startRelay();
  relay.github.expiry = false;
  await relay.signIn();
  await relay.addProject();
  const user = relay.user();
  assert.equal(user.github_access_token, "gho_1");
  assert.equal(user.github_refresh_token, null);
  assert.equal(user.github_token_expires_at, null);
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
  assert.equal(relay.github.renewals.length, 0);
});

test("turning expiry off later forgets the old refresh token at the next sign-in", async () => {
  const relay = await signedIn();
  relay.github.expiry = false;
  await relay.signIn();
  const user = relay.user();
  assert.equal(user.github_access_token, "gho_2");
  assert.equal(user.github_refresh_token, null);
  assert.equal(user.github_token_expires_at, null);
  assert.equal(user.github_refresh_token_expires_at, null);
});

test("a user from before refresh tokens is asked to sign in once GitHub refuses the token", async () => {
  const relay = await signedIn();
  relay.setUser({ github_refresh_token: null, github_token_expires_at: null, github_refresh_token_expires_at: null });
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
  relay.github.access.clear();
  assert.deepEqual(await relay.sync(), { status: 200, body: { signInRequired: true } });
  assert.equal(relay.github.renewals.length, 0);
});

test("a revoked refresh token asks for sign-in and is not tried again", async () => {
  const relay = await signedIn();
  relay.github.refresh.clear();
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  for (let i = 0; i < 2; i++) assert.deepEqual(await relay.sync(), { status: 200, body: { signInRequired: true } });
  assert.equal(relay.github.renewals.length, 1);
  await relay.signIn();
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
});

test("a refresh token past its own expiry is not sent to GitHub", async () => {
  const relay = await signedIn();
  relay.setUser({ github_token_expires_at: Date.now() - HOUR, github_refresh_token_expires_at: Date.now() - HOUR });
  assert.deepEqual((await relay.sync()).body, { signInRequired: true });
  assert.equal(relay.github.renewals.length, 0);
});

test("a GitHub outage during renewal keeps the refresh token for the next try", async (t) => {
  t.mock.method(console, "error", () => {});
  const relay = await signedIn();
  relay.github.down = true;
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  assert.deepEqual(await relay.sync(), { status: 200, body: { signInRequired: true } });
  relay.github.down = false;
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
});

test("a failed renewal still uses a token that has minutes left", async (t) => {
  t.mock.method(console, "error", () => {});
  const relay = await signedIn();
  relay.github.down = true;
  relay.setUser({ github_token_expires_at: Date.now() + 2 * MINUTE });
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
  assert.equal(relay.github.renewals.length, 1);
});

test("requests at the same time renew once and all sync", async () => {
  const relay = await signedIn();
  relay.github.delay = 300;
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  const results = await Promise.all([relay.sync(), relay.sync(), relay.sync()]);
  assert.deepEqual(results.map((result) => result.body.repo?.fullName), ["acme/app", "acme/app", "acme/app"]);
  assert.equal(relay.github.renewals.length, 1);
});

test("a renewal that died half way does not block the next one for good", async () => {
  const relay = await signedIn();
  relay.setUser({ github_token_expires_at: Date.now() - HOUR, github_refresh_lock_until: Date.now() + 400 });
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
  assert.equal(relay.github.renewals.length, 1);
});

test("a sign-in that finishes during a renewal is kept", async () => {
  const relay = await signedIn();
  relay.github.delay = 300;
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  const syncing = relay.sync();
  for (let i = 0; i < 50 && !relay.github.renewals.length; i++) await new Promise((done) => setTimeout(done, 5));
  assert.equal(relay.github.renewals.length, 1);
  await relay.signIn();
  const { github_access_token, github_refresh_token } = relay.user();
  assert.equal((await syncing).body.repo.fullName, "acme/app");
  assert.equal(relay.user().github_access_token, github_access_token);
  assert.equal(relay.user().github_refresh_token, github_refresh_token);
});

test("a sync whose token another request just replaced tries again with the new one", async () => {
  const relay = await signedIn();
  relay.github.onSync = () => {
    relay.github.onSync = null;
    relay.github.access.delete("gho_1");
    relay.github.access.add("gho_new");
    relay.setUser({ github_access_token: "gho_new" });
  };
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
});

test("a user who never linked GitHub still syncs with the server's token", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  relay.env.GITHUB_TOKEN = "gho_server";
  relay.github.access.add("gho_server");
  assert.equal((await relay.sync()).body.repo.fullName, "acme/app");
  assert.ok(relay.github.synced.every((token) => token === "gho_server"));
});

test("a repo GitHub cannot find is still reported as an error", async () => {
  const relay = startRelay();
  await relay.signIn();
  await relay.addProject("acme/missing");
  assert.deepEqual(await relay.sync(), { status: 400, body: { error: "GitHub request failed (404)" } });
});

test("no API reply or log line contains a GitHub token", async (t) => {
  const logged: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, level, (...args: unknown[]) => void logged.push(args.map(String).join(" ")));
  }
  const relay = await signedIn();
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  const replies = [await (await relay.api("me")).text(), JSON.stringify(await relay.sync())];
  relay.github.down = true;
  relay.setUser({ github_token_expires_at: Date.now() - HOUR });
  replies.push(JSON.stringify(await relay.sync()));
  assert.match(replies[0], /sam@example\.com/);
  assert.doesNotMatch([...replies, ...logged].join("\n"), /gh[or]_\d|client-secret/);
  assert.match(logged.join("\n"), /503/);
});

test("a database from before refresh tokens gets the new columns and keeps its users", async () => {
  const relay = startRelay((sqlite) => {
    sqlite.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, github_id TEXT, email TEXT NOT NULL, name TEXT NOT NULL, avatar_url TEXT, created_at INTEGER NOT NULL);
      INSERT INTO users VALUES ('usr_old', '7', 'sam@example.com', 'Sam', NULL, 1);
    `);
  });
  await relay.signIn();
  assert.equal(relay.user().id, "usr_old");
  assert.equal(relay.user().github_refresh_token, "ghr_1");
});
