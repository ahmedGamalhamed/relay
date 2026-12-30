import assert from "node:assert/strict";
import { test } from "node:test";
import { KEPT_NEXT, REFUSED_NEXT } from "./support/next-paths.mts";
import { startRelay } from "./support/relay.mts";

type Relay = ReturnType<typeof startRelay>;

const users = (relay: Relay) => relay.sqlite.prepare("SELECT * FROM users ORDER BY created_at, id").all() as Record<string, any>[];

/** Sam already has an account, made without GitHub. */
async function withAccount(githubId: string | null = null) {
  const relay = startRelay();
  await relay.devSignIn("sam@example.com", "Sam");
  if (githubId) {
    relay.sqlite
      .prepare("UPDATE users SET github_id = ?, github_access_token = 'gho_old' WHERE email = 'sam@example.com'")
      .run(githubId);
  }
  return relay;
}

/** The sign-in was turned down: a message, no session, and nothing written. */
async function assertRefused(relay: Relay, status: number, message: RegExp) {
  const before = users(relay);
  const res = await relay.signIn();
  assert.equal(res.status, status);
  assert.match(((await res.json()) as { error: string }).error, message);
  assert.deepEqual(res.headers.getSetCookie(), []);
  assert.deepEqual(users(relay), before);
}

test("a new GitHub user gets an account with their verified primary email", async () => {
  const relay = startRelay();
  relay.github.user.email = "public@example.com";
  relay.github.emails = [
    { email: "other@example.com", primary: false, verified: true },
    { email: "Sam@Example.com", primary: true, verified: true },
  ];
  const res = await relay.signIn();
  assert.equal(res.status, 302);
  assert.equal(users(relay).length, 1);
  assert.equal(users(relay)[0].github_id, "7");
  assert.equal(users(relay)[0].email, "sam@example.com");
  assert.equal(((await (await relay.api("me")).json()) as any).user.email, "sam@example.com");
});

test("a verified address is used when the primary one is not verified", async () => {
  const relay = startRelay();
  relay.github.emails = [
    { email: "sam@example.com", primary: true, verified: false },
    { email: "7+sam@users.noreply.github.com", primary: false, verified: true },
    { email: "work@example.com", primary: false, verified: true },
  ];
  assert.equal((await relay.signIn()).status, 302);
  assert.equal(users(relay)[0].email, "work@example.com");
});

test("a verified email links GitHub to the account that uses it", async () => {
  const relay = await withAccount();
  const [before] = users(relay);
  assert.equal((await relay.signIn()).status, 302);
  assert.equal(users(relay).length, 1);
  const [after] = users(relay);
  assert.equal(after.id, before.id);
  assert.equal(after.github_id, "7");
  assert.equal(after.github_access_token, "gho_1");
});

test("an unverified email does not link to an account", async () => {
  const relay = await withAccount();
  relay.github.emails = [{ email: "sam@example.com", primary: true, verified: false }];
  await assertRefused(relay, 403, /verified email/);
});

test("an unverified email does not create an account", async () => {
  const relay = startRelay();
  await relay.api("me"); // Creates the tables.
  relay.github.emails = [
    { email: "sam@example.com", primary: true, verified: false },
    { email: "7+sam@users.noreply.github.com", primary: false, verified: true },
  ];
  await assertRefused(relay, 403, /verified email/);
});

test("an account linked to another GitHub user keeps its link", async () => {
  const relay = await withAccount("99");
  await assertRefused(relay, 409, /different GitHub account/);
});

test("a returning user is matched by GitHub id, even after changing email", async () => {
  const relay = startRelay();
  await relay.signIn();
  const [before] = users(relay);
  await relay.devSignIn("new@example.com", "Someone else");
  relay.github.emails = [{ email: "new@example.com", primary: true, verified: true }];
  assert.equal((await relay.signIn()).status, 302);
  assert.equal(users(relay).length, 2);
  const linked = users(relay).filter((user) => user.github_id);
  assert.deepEqual(linked.map((user) => [user.id, user.github_id, user.github_access_token]), [[before.id, "7", "gho_2"]]);
});

test("a failed answer from GitHub stops the sign-in", async () => {
  const relay = await withAccount();
  relay.github.emailsStatus = 503;
  await assertRefused(relay, 502, /GitHub/);
  relay.github.emailsStatus = 200;
  relay.github.emails = { message: "Not Found" };
  await assertRefused(relay, 502, /GitHub/);
  relay.github.user = { message: "Server Error" };
  relay.github.userStatus = 500;
  await assertRefused(relay, 502, /GitHub/);
});

test("the app knows whether Versolle keeps someone's GitHub access, and never sees the token", async () => {
  const relay = await withAccount();
  const me = async () => (await relay.api("me")).text();
  assert.equal(JSON.parse(await me()).user.githubLinked, false);
  await relay.signIn();
  const linked = await me();
  assert.equal(JSON.parse(linked).user.githubLinked, true);
  assert.doesNotMatch(linked, /gho_|ghr_/);
});

test("GitHub sign-in only goes back to our own pages", async () => {
  const relay = startRelay();
  const to = async (next: string) => (await relay.signIn({ next })).headers.get("location");
  for (const next of REFUSED_NEXT) assert.equal(await to(next), "/app", JSON.stringify(next.slice(0, 40)));
  for (const next of KEPT_NEXT) assert.equal(await to(next), next, next.slice(0, 40));
});

test("the way back is checked again when it comes out of the cookie, and a broken one opens the workspace", async () => {
  const relay = startRelay();
  for (const nextCookie of ["%2F%09%2Fevil.com", "%2F%2Fevil.com", "https%3A%2F%2Fevil.com", "%", "%2Fapp%E0%A4%A", ""]) {
    const res = await relay.signIn({ nextCookie });
    assert.equal(res.status, 302, nextCookie);
    assert.equal(res.headers.get("location"), "/app", nextCookie);
  }
});

test("local sign-in only goes back to our own pages", async () => {
  const relay = startRelay();
  relay.env.RELAY_DEV_LOGIN = "true";
  const to = async (next: unknown, query = "") => {
    const res = await relay.api(`auth/dev${query}`, { method: "POST", body: { next } });
    return ((await res.json()) as { next: string }).next;
  };
  for (const next of [...REFUSED_NEXT, 7, ["/app/work/1"], { path: "/app" }]) assert.equal(await to(next), "/app", JSON.stringify(next).slice(0, 40));
  for (const next of KEPT_NEXT) assert.equal(await to(next), next, next.slice(0, 40));
  assert.equal(await to(undefined, "?next=/%09/evil.com"), "/app");
  assert.equal(await to(undefined, "?next=/app/work/1"), "/app/work/1");
});
