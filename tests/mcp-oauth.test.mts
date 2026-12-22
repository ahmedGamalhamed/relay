import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { startRelay } from "./support/relay.mts";

const { REFRESH_TTL_MS, REGISTER_LIMIT, addressBucket, authorizationServerMetadata, protectedResourceMetadata, redirectMatches, validRedirectUri } = await import(
  "../apps/web/src/lib/oauth.ts"
);

const REDIRECT = "http://127.0.0.1:33418/callback";
const VERIFIER = "a".repeat(20) + "-verifier-that-is-long-enough-1234";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

type Relay = ReturnType<typeof startRelay>;

async function register(relay: Relay, body: Record<string, unknown> = {}) {
  const res = await relay.oauth("register", { method: "POST", json: { client_name: "Claude Code", redirect_uris: [REDIRECT], ...body } });
  return { status: res.status, body: (await res.json()) as any };
}

function authorizeQuery(clientId: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    state: "xyz",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: "https://relay.test/mcp",
    ...extra,
  });
}

/** Signs in, approves the consent page, and returns the redirect back to the client. */
async function approve(relay: Relay, clientId: string, extra: Record<string, string> = {}) {
  const form = authorizeQuery(clientId, extra);
  form.set("decision", "allow");
  const res = await relay.oauth("authorize", { method: "POST", body: form.toString(), headers: { origin: "https://relay.test" } });
  assert.equal(res.status, 302);
  return new URL(res.headers.get("location")!);
}

async function exchange(relay: Relay, clientId: string, code: string, extra: Record<string, string> = {}) {
  const body = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...extra });
  const res = await relay.oauth("token", { method: "POST", body: body.toString() });
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
}

async function refresh(relay: Relay, clientId: string, token: string) {
  const body = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });
  const res = await relay.oauth("token", { method: "POST", body: body.toString() });
  return { status: res.status, body: (await res.json()) as any };
}

async function signedInClient() {
  const relay = startRelay();
  await relay.devSignIn();
  const { body: client } = await register(relay);
  return { relay, clientId: client.client_id as string };
}

async function connect() {
  const { relay, clientId } = await signedInClient();
  const back = await approve(relay, clientId);
  const { body } = await exchange(relay, clientId, back.searchParams.get("code")!);
  return { relay, clientId, tokens: body };
}

test("a 401 on /mcp points the client at the OAuth metadata", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const res = await relay.mcp("", "initialize", {});
  assert.equal(res.status, 401);
  const header = (
    await (await import("../apps/web/src/lib/mcp.ts")).handleMcp(new Request("https://relay.test/mcp", { method: "POST", body: "{}" }))
  ).headers.get("www-authenticate");
  assert.equal(header, 'Bearer resource_metadata="https://relay.test/.well-known/oauth-protected-resource/mcp"');

  const resource = (await protectedResourceMetadata(new Request("https://relay.test/.well-known/oauth-protected-resource/mcp")).json()) as any;
  assert.equal(resource.resource, "https://relay.test/mcp");
  assert.deepEqual(resource.authorization_servers, ["https://relay.test"]);
  const server = (await authorizationServerMetadata(new Request("https://relay.test/.well-known/oauth-authorization-server")).json()) as any;
  assert.equal(server.issuer, "https://relay.test");
  assert.equal(server.registration_endpoint, "https://relay.test/oauth/register");
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
});

test("a client signs in, gets a token, and uses /mcp with it", async () => {
  const { relay, clientId } = await signedInClient();

  // Signed out, the browser goes to sign-in first and comes back to the same page.
  const query = authorizeQuery(clientId).toString();
  const signedOut = await relay.oauth(`authorize?${query}`, { signedOut: true });
  assert.equal(signedOut.status, 302);
  assert.equal(signedOut.headers.get("location"), `/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);

  const consent = await relay.oauth(`authorize?${query}`);
  assert.equal(consent.status, 200);
  assert.equal(consent.headers.get("x-frame-options"), "DENY");
  // no-referrer would make the browser post "Origin: null", and the Origin check would refuse the approval.
  assert.equal(consent.headers.get("referrer-policy"), "same-origin");
  const html = await consent.text();
  assert.match(html, /Connect Claude Code to Versolle\?/);
  assert.match(html, /127\.0\.0\.1:33418/);

  const back = await approve(relay, clientId);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get("state"), "xyz");
  assert.equal(back.searchParams.get("iss"), "https://relay.test");

  const { status, body, headers } = await exchange(relay, clientId, back.searchParams.get("code")!);
  assert.equal(status, 200);
  assert.equal(headers.get("cache-control"), "no-store");
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.expires_in, 3600);
  assert.match(body.access_token, /^rlo_/);
  assert.match(body.refresh_token, /^rlr_/);

  const init = await relay.mcp(body.access_token, "initialize", { clientInfo: { name: "claude-code" } });
  assert.equal(init.status, 200);
  assert.equal((await relay.mcp(body.access_token, "tools/list", {})).status, 200);

  // It shows up with the other connections, without its hashes.
  const list = (await (await relay.api("tokens")).json()) as any[];
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Claude Code (signed in)");
  assert.equal(list[0].clientName, "claude-code");
  assert.equal(list[0].tokenHash, undefined);
  assert.equal(list[0].refreshHash, undefined);
  assert.equal(((await (await relay.api("me")).json()) as any).agentConnected, true);
});

test("a code works once, and only with its verifier and redirect URI", async () => {
  const { relay, clientId } = await signedInClient();
  const wrongVerifier = (await approve(relay, clientId)).searchParams.get("code")!;
  assert.equal((await exchange(relay, clientId, wrongVerifier, { code_verifier: "b".repeat(50) })).body.error, "invalid_grant");
  // A failed attempt still uses the code up.
  assert.equal((await exchange(relay, clientId, wrongVerifier)).body.error, "invalid_grant");

  const wrongRedirect = (await approve(relay, clientId)).searchParams.get("code")!;
  assert.equal((await exchange(relay, clientId, wrongRedirect, { redirect_uri: "http://127.0.0.1:1/other" })).body.error, "invalid_grant");

  const code = (await approve(relay, clientId)).searchParams.get("code")!;
  assert.equal((await exchange(relay, clientId, code)).status, 200);
  assert.equal((await exchange(relay, clientId, code)).body.error, "invalid_grant");
});

test("another client can't redeem the code", async () => {
  const { relay, clientId } = await signedInClient();
  const { body: other } = await register(relay, { client_name: "Other" });
  const code = (await approve(relay, clientId)).searchParams.get("code")!;
  assert.equal((await exchange(relay, other.client_id, code)).body.error, "invalid_grant");
});

test("an expired code is refused", async () => {
  const { relay, clientId } = await signedInClient();
  const code = (await approve(relay, clientId)).searchParams.get("code")!;
  relay.sqlite.prepare("UPDATE oauth_codes SET expires_at = 1").run();
  assert.equal((await exchange(relay, clientId, code)).body.error, "invalid_grant");
});

test("refreshing rotates both tokens", async () => {
  const { relay, clientId, tokens } = await connect();
  const next = await refresh(relay, clientId, tokens.refresh_token);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.access_token, tokens.access_token);
  assert.equal((await relay.mcp(next.body.access_token, "tools/list", {})).status, 200);
  assert.equal((await relay.mcp(tokens.access_token, "tools/list", {})).status, 401);
  // The old refresh token is spent.
  assert.equal((await refresh(relay, clientId, tokens.refresh_token)).body.error, "invalid_grant");
  // Still one connection, not one per refresh.
  assert.equal(((await (await relay.api("tokens")).json()) as any[]).length, 1);
});

test("an expired access token gets invalid_token, and a refresh brings it back", async () => {
  const { relay, clientId, tokens } = await connect();
  relay.sqlite.prepare("UPDATE api_tokens SET expires_at = 1").run();
  const res = await (await import("../apps/web/src/lib/mcp.ts")).handleMcp(
    new Request("https://relay.test/mcp", { method: "POST", headers: { authorization: `Bearer ${tokens.access_token}` }, body: "{}" }),
  );
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate")!, /error="invalid_token"/);
  const next = await refresh(relay, clientId, tokens.refresh_token);
  assert.equal((await relay.mcp(next.body.access_token, "tools/list", {})).status, 200);
});

test("revoking the connection in Settings stops its refresh token too", async () => {
  const { relay, clientId, tokens } = await connect();
  const [row] = (await (await relay.api("tokens")).json()) as any[];
  assert.equal((await relay.api(`tokens/${row.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await relay.mcp(tokens.access_token, "tools/list", {})).status, 401);
  assert.equal((await refresh(relay, clientId, tokens.refresh_token)).body.error, "invalid_grant");
});

test("declining sends access_denied back to the client", async () => {
  const { relay, clientId } = await signedInClient();
  const form = authorizeQuery(clientId);
  form.set("decision", "deny");
  const res = await relay.oauth("authorize", { method: "POST", body: form.toString(), headers: { origin: "https://relay.test" } });
  const back = new URL(res.headers.get("location")!);
  assert.equal(back.searchParams.get("error"), "access_denied");
  assert.equal(back.searchParams.get("state"), "xyz");
  assert.equal(relay.sqlite.prepare("SELECT COUNT(*) AS n FROM oauth_codes").get()!.n, 0);
});

test("an approval posted from another site is refused", async () => {
  const { relay, clientId } = await signedInClient();
  const form = authorizeQuery(clientId);
  form.set("decision", "allow");
  const res = await relay.oauth("authorize", { method: "POST", body: form.toString(), headers: { origin: "https://evil.test" } });
  assert.equal(res.status, 403);
});

test("a bad client or redirect URI gets an error page, never a redirect", async () => {
  const { relay, clientId } = await signedInClient();
  const unknown = await relay.oauth(`authorize?${authorizeQuery("mcp_nope")}`);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.get("location"), null);
  const elsewhere = await relay.oauth(`authorize?${authorizeQuery(clientId, { redirect_uri: "https://evil.test/cb" })}`);
  assert.equal(elsewhere.status, 400);
  assert.equal(elsewhere.headers.get("location"), null);
});

test("other bad requests go back to the client as errors", async () => {
  const { relay, clientId } = await signedInClient();
  const error = async (extra: Record<string, string>) =>
    new URL((await relay.oauth(`authorize?${authorizeQuery(clientId, extra)}`)).headers.get("location")!).searchParams.get("error");
  assert.equal(await error({ code_challenge_method: "plain" }), "invalid_request");
  assert.equal(await error({ code_challenge: "" }), "invalid_request");
  assert.equal(await error({ response_type: "token" }), "unsupported_response_type");
  assert.equal(await error({ resource: "https://other.test/mcp" }), "invalid_target");
  assert.equal(await error({ scope: "admin" }), "invalid_scope");
});

test("a loopback client may come back on another port", async () => {
  const { relay, clientId } = await signedInClient();
  const back = await approve(relay, clientId, { redirect_uri: "http://127.0.0.1:50123/callback" });
  assert.equal(back.host, "127.0.0.1:50123");
  assert.equal(redirectMatches(["http://127.0.0.1:1/callback"], "http://127.0.0.1:2/other"), false);
  assert.equal(redirectMatches(["https://app.test/cb"], "https://app.test:8443/cb"), false);
});

test("registration only takes safe redirect URIs", async () => {
  const relay = startRelay();
  assert.equal((await register(relay, { redirect_uris: ["http://evil.test/cb"] })).status, 400);
  assert.equal((await register(relay, { redirect_uris: ["javascript:alert(1)"] })).status, 400);
  assert.equal((await register(relay, { redirect_uris: [] })).status, 400);
  assert.equal(validRedirectUri("https://claude.ai/api/mcp/auth_callback"), true);
  assert.equal(validRedirectUri("cursor://anysphere.cursor-retrieval/oauth/callback"), true);
  assert.equal(validRedirectUri("http://localhost:8080/cb"), true);
  assert.equal(validRedirectUri("https://app.test/cb#frag"), false);
  const ok = await register(relay);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.token_endpoint_auth_method, "none");
});

test("the consent page escapes the client's name", async () => {
  const relay = startRelay();
  await relay.devSignIn();
  const { body } = await register(relay, { client_name: '<img src=x onerror="alert(1)">' });
  const html = await (await relay.oauth(`authorize?${authorizeQuery(body.client_id)}`)).text();
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&#60;img"));
});

test("a member of two workspaces picks which one the agent works in", async () => {
  const relay = startRelay();
  await relay.devSignIn("other@relay.local", "Other");
  const theirs = ((await (await relay.api("me")).json()) as any).workspace.id;
  await relay.devSignIn();
  const mine = ((await (await relay.api("me")).json()) as any).workspace.id;
  await relay.joinWorkspace(theirs);
  await relay.api("workspaces/switch", { method: "POST", body: { workspaceId: mine } });
  const { body: client } = await register(relay);

  const html = await (await relay.oauth(`authorize?${authorizeQuery(client.client_id)}`)).text();
  assert.match(html, /<select id="workspace"/);
  const back = await approve(relay, client.client_id, { workspace: theirs });
  const { body } = await exchange(relay, client.client_id, back.searchParams.get("code")!);
  const row = relay.sqlite.prepare("SELECT workspace_id FROM api_tokens").get() as any;
  assert.equal(row.workspace_id, theirs);
  assert.equal((await relay.mcp(body.access_token, "tools/list", {})).status, 200);

  // A workspace they don't belong to is refused.
  const form = authorizeQuery(client.client_id);
  form.set("decision", "allow");
  form.set("workspace", "wsp_not_mine");
  const res = await relay.oauth("authorize", { method: "POST", body: form.toString(), headers: { origin: "https://relay.test" } });
  assert.equal(res.status, 403);
});

test("a member removed after approving gets no token", async () => {
  const { relay, clientId } = await signedInClient();
  const code = (await approve(relay, clientId)).searchParams.get("code")!;
  relay.sqlite.prepare("DELETE FROM members").run();
  assert.equal((await exchange(relay, clientId, code)).body.error, "invalid_grant");
});

const DAY = 24 * 60 * 60 * 1000;

function registerFrom(relay: Relay, ip: string) {
  return relay.oauth("register", {
    method: "POST",
    json: { client_name: "Claude Code", redirect_uris: [REDIRECT] },
    headers: { "cf-connecting-ip": ip },
  });
}

test("an address bucket is the IPv4 address, or the IPv6 /64", () => {
  assert.equal(addressBucket("203.0.113.9"), "203.0.113.9");
  assert.equal(addressBucket("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(addressBucket("2001:db8:a:b:1:2:3:4"), "2001:db8:a:b::/64");
  assert.equal(addressBucket("2001:DB8:A:B::1"), "2001:db8:a:b::/64");
  assert.equal(addressBucket("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(addressBucket("2001:0db8:0000:0000::5"), addressBucket("2001:db8::9"));
});

test("registration is limited per address, and the limit lifts after an hour", async () => {
  const relay = startRelay();
  for (let i = 0; i < REGISTER_LIMIT; i++) assert.equal((await registerFrom(relay, "203.0.113.9")).status, 201);
  const refused = await registerFrom(relay, "203.0.113.9");
  assert.equal(refused.status, 429);
  assert.equal(((await refused.json()) as any).error, "temporarily_unavailable");
  const wait = Number(refused.headers.get("retry-after"));
  assert.ok(wait > 3500 && wait <= 3600, `retry-after ${wait}`);
  // Another address isn't held up.
  assert.equal((await registerFrom(relay, "198.51.100.7")).status, 201);
  // The address is never stored as such.
  const stored = relay.sqlite.prepare("SELECT registered_from FROM oauth_clients").all() as any[];
  assert.ok(stored.every((row) => row.registered_from && !String(row.registered_from).includes("203.0.113")));

  relay.sqlite.prepare("UPDATE oauth_clients SET created_at = created_at - 3600001").run();
  assert.equal((await registerFrom(relay, "203.0.113.9")).status, 201);
  // The sweep forgot the hashes from the hour that's over.
  const kept = relay.sqlite.prepare("SELECT count(*) AS n FROM oauth_clients WHERE registered_from IS NOT NULL").get() as any;
  assert.equal(kept.n, 1);
});

test("addresses in one IPv6 /64 share a limit", async () => {
  const relay = startRelay();
  for (let i = 0; i < REGISTER_LIMIT; i++) assert.equal((await registerFrom(relay, `2001:db8:1:2::${i + 1}`)).status, 201);
  assert.equal((await registerFrom(relay, "2001:db8:1:2:ffff::1")).status, 429);
  assert.equal((await registerFrom(relay, "2001:db8:1:3::1")).status, 201);
});

test("a refresh token stops working after 30 days unused, and the connection leaves Settings", async () => {
  const { relay, clientId, tokens } = await connect();
  const before = relay.sqlite.prepare("SELECT refresh_expires_at AS at FROM api_tokens").get() as any;
  assert.ok(Math.abs(before.at - (Date.now() + REFRESH_TTL_MS)) < 60_000);

  // Each refresh starts the 30 days again.
  relay.sqlite.prepare(`UPDATE api_tokens SET refresh_expires_at = ${Date.now() + DAY}`).run();
  const next = await refresh(relay, clientId, tokens.refresh_token);
  assert.equal(next.status, 200);
  const after = relay.sqlite.prepare("SELECT refresh_expires_at AS at FROM api_tokens").get() as any;
  assert.ok(after.at > Date.now() + REFRESH_TTL_MS - 60_000);

  relay.sqlite.prepare(`UPDATE api_tokens SET refresh_expires_at = ${Date.now() - 1}`).run();
  const expired = await refresh(relay, clientId, next.body.refresh_token);
  assert.equal(expired.status, 400);
  assert.equal(expired.body.error, "invalid_grant");
  assert.deepEqual((await (await relay.api("tokens")).json()) as any[], []);
});

test("registration sweeps expired codes, dead connections and clients nobody uses", async () => {
  const { relay, clientId: used } = await connect();
  const { body: fresh } = await register(relay);
  const { body: abandoned } = await register(relay);
  const { body: pending } = await register(relay);
  await approve(relay, pending.client_id); // A code it hasn't redeemed yet.
  relay.sqlite.prepare(`UPDATE oauth_clients SET created_at = ${Date.now() - 2 * DAY} WHERE id IN (?, ?, ?)`).run(used, abandoned.client_id, pending.client_id);
  await register(relay);
  const ids = () => (relay.sqlite.prepare("SELECT id FROM oauth_clients").all() as any[]).map((row) => row.id);
  // The client with a connection, the new one and the one with a live code stay; the abandoned one goes.
  assert.ok(ids().includes(used) && ids().includes(fresh.client_id) && ids().includes(pending.client_id));
  assert.ok(!ids().includes(abandoned.client_id));

  // An expired code goes, and with it the last reason to keep its client.
  relay.sqlite.prepare("UPDATE oauth_codes SET expires_at = 1").run();
  // A connection whose refresh token ran out goes; its client stays for 30 days after its last token.
  relay.sqlite.prepare("UPDATE api_tokens SET refresh_expires_at = 1").run();
  await register(relay);
  assert.equal((relay.sqlite.prepare("SELECT count(*) AS n FROM oauth_codes").get() as any).n, 0);
  assert.equal((relay.sqlite.prepare("SELECT count(*) AS n FROM api_tokens WHERE oauth_client_id IS NOT NULL").get() as any).n, 0);
  assert.ok(ids().includes(used));
  assert.ok(!ids().includes(pending.client_id));

  relay.sqlite.prepare(`UPDATE oauth_clients SET last_token_at = ${Date.now() - 31 * DAY} WHERE id = ?`).run(used);
  await register(relay);
  assert.ok(!ids().includes(used));
});

test("a pasted token is never swept", async () => {
  const { relay } = await connect();
  const made = await relay.api("tokens", { method: "POST", body: { name: "laptop" } });
  assert.ok(made.ok);
  relay.sqlite.prepare("UPDATE api_tokens SET created_at = 1").run();
  await register(relay);
  assert.equal((relay.sqlite.prepare("SELECT count(*) AS n FROM api_tokens WHERE oauth_client_id IS NULL").get() as any).n, 1);
});

const consentHtml = async (relay: Relay, clientId: string, extra: Record<string, string> = {}) =>
  (await relay.oauth(`authorize?${authorizeQuery(clientId, extra)}`)).text();

const canWrite = async (relay: Relay, token: string) =>
  !(await relay.call(token, "save_note", { title: "a", body: "b", scope: "workspace" })).error;

test("the consent page offers full or read-only access, with full selected", async () => {
  const { relay, clientId } = await signedInClient();
  for (const extra of [{}, { scope: "mcp" }, { scope: "mcp mcp:read" }]) {
    const html = await consentHtml(relay, clientId, extra);
    assert.match(html, /<input type="radio" name="access" value="full" checked>/, JSON.stringify(extra));
    assert.match(html, /<input type="radio" name="access" value="read">/, JSON.stringify(extra));
  }
});

test("read-only chosen at sign-in holds for the token and after a refresh", async () => {
  const { relay, clientId } = await signedInClient();
  const back = await approve(relay, clientId, { access: "read" });
  const { body } = await exchange(relay, clientId, back.searchParams.get("code")!);
  assert.equal(body.scope, "mcp:read");
  assert.equal(await canWrite(relay, body.access_token), false);
  const next = await refresh(relay, clientId, body.refresh_token);
  assert.equal(next.body.scope, "mcp:read");
  assert.equal(await canWrite(relay, next.body.access_token), false);
});

test("full access is still what a plain approval gives", async () => {
  const { relay, clientId, tokens } = await connect();
  assert.equal(tokens.scope, "mcp");
  assert.equal(await canWrite(relay, tokens.access_token), true);
  assert.equal((await refresh(relay, clientId, tokens.refresh_token)).body.scope, "mcp");
});

test("an app that asks only to read can't be given more", async () => {
  const { relay, clientId } = await signedInClient();
  const html = await consentHtml(relay, clientId, { scope: "mcp:read" });
  assert.doesNotMatch(html, /type="radio"/);
  assert.match(html, /can't change anything/);
  const back = await approve(relay, clientId, { scope: "mcp:read", access: "full" });
  const { body } = await exchange(relay, clientId, back.searchParams.get("code")!);
  assert.equal(body.scope, "mcp:read");
  assert.equal(await canWrite(relay, body.access_token), false);
});

test("both scopes are advertised", async () => {
  const at = new Request("https://relay.test/.well-known/oauth-authorization-server");
  for (const metadata of [authorizationServerMetadata(at), protectedResourceMetadata(at)]) {
    assert.deepEqual(((await metadata.json()) as any).scopes_supported, ["mcp", "mcp:read"]);
  }
});
