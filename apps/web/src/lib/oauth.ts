// OAuth 2.1 for the MCP endpoint, as the MCP authorization spec asks: an MCP client finds this server from the 401 on
// /mcp, registers itself, sends the person here to sign in and approve, and gets a token it refreshes by itself.
// A token issued here is a row in api_tokens like a pasted one, so revoking it and "agent connected" work the same.
import { env } from "cloudflare:workers";
import { and, eq, gt, isNotNull, isNull, lt, min, or, sql } from "drizzle-orm";
import { getDb, type Db } from "../db";
import { apiTokens, members, oauthClients, oauthCodes, workspaces } from "../db/schema";
import { isReadOnly } from "./access";
import { getSessionUser } from "./auth";
import { randomToken, sha256 } from "./crypto";
import { id, now, parseJsonArray } from "./ids";
import { siteName } from "./site";

export const SCOPE = "mcp";
/** Read-only access. An app that asks for this alone never gets more. */
export const READ_SCOPE = "mcp:read";
const SCOPES = [SCOPE, READ_SCOPE];
const scopeOf = (connection: { access: string | null }) => (isReadOnly(connection) ? READ_SCOPE : SCOPE);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_S = 60 * 60;
// A refresh token left unused this long stops working; each refresh starts the period again.
export const REFRESH_TTL_MS = 30 * DAY_MS;
// Registration is open to anyone, so each address (an IPv6 /64 counts as one) gets this many an hour.
export const REGISTER_LIMIT = 20;
const REGISTER_WINDOW_MS = HOUR_MS;
// A client that never got a token is removed after a day; one that did, after 30 days with none.
const UNUSED_CLIENT_MS = DAY_MS;
const IDLE_CLIENT_MS = 30 * DAY_MS;

// Discovery, registration and the token endpoint are called from MCP clients that run in a browser too.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
};

function origin(request: Request) {
  return new URL(request.url).origin;
}

export function mcpResource(request: Request) {
  return `${origin(request)}/mcp`;
}

export function resourceMetadataUrl(request: Request) {
  return `${origin(request)}/.well-known/oauth-protected-resource/mcp`;
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...extra },
  });
}

function oauthError(error: string, description: string, status = 400) {
  return json({ error, error_description: description }, status, { "cache-control": "no-store" });
}

export function preflight() {
  return new Response(null, { status: 204, headers: CORS });
}

/** RFC 9728: tells a client which authorization server guards /mcp. */
export function protectedResourceMetadata(request: Request) {
  return json({
    resource: mcpResource(request),
    authorization_servers: [origin(request)],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: siteName,
  });
}

/** RFC 8414: where to register, sign in and get tokens. */
export function authorizationServerMetadata(request: Request) {
  const base = origin(request);
  return json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: SCOPES,
    service_documentation: `${base}/docs`,
  });
}

// ---------- Redirect URIs ----------

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REFUSED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"]);

/** https anywhere, http only on this computer, or an app's own scheme (cursor://, vscode://). */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || REFUSED_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
  return true;
}

/** Exact match, except that a loopback address may use any port (RFC 8252 §7.3): local clients pick a free one. */
export function redirectMatches(registered: string[], given: string) {
  if (registered.includes(given)) return true;
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return false;
  return registered.some((entry) => {
    const known = new URL(entry);
    return known.protocol === "http:" && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search;
  });
}

// ---------- PKCE ----------

function base64url(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function pkceChallenge(verifier: string) {
  return base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

// ---------- Registration (RFC 7591) ----------

/** The address a request came from, with IPv6 cut to its /64: one network usually holds all of them. */
export function addressBucket(ip: string) {
  const v4 = ip.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A keyed hash of the address, so the table never holds it in the clear. */
async function registrationSource(request: Request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  return sha256(`${env.SESSION_SECRET || ""}:oauth-register:${addressBucket(ip)}`);
}

/**
 * Removes what nobody can use any more. Runs on registration, which is where rows pile up, so no schedule is needed:
 * expired codes, OAuth connections whose refresh token ran out, clients left without tokens (see UNUSED_CLIENT_MS and
 * IDLE_CLIENT_MS), and the address hashes once their hour is over.
 */
export async function sweep(db: Db) {
  const at = now();
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, at));
  await db
    .delete(apiTokens)
    .where(and(isNotNull(apiTokens.oauthClientId), or(isNull(apiTokens.refreshExpiresAt), lt(apiTokens.refreshExpiresAt, at))));
  await db
    .update(oauthClients)
    .set({ registeredFrom: null })
    .where(and(isNotNull(oauthClients.registeredFrom), lt(oauthClients.createdAt, at - REGISTER_WINDOW_MS)));
  await db.run(sql`DELETE FROM oauth_clients
    WHERE NOT EXISTS (SELECT 1 FROM api_tokens WHERE api_tokens.oauth_client_id = oauth_clients.id)
      AND NOT EXISTS (SELECT 1 FROM oauth_codes WHERE oauth_codes.client_id = oauth_clients.id)
      AND ((last_token_at IS NULL AND created_at < ${at - UNUSED_CLIENT_MS}) OR last_token_at < ${at - IDLE_CLIENT_MS})`);
}

async function register(db: Db, request: Request) {
  const from = await registrationSource(request);
  await sweep(db);
  const recent = await db
    .select({ count: sql<number>`count(*)`, oldest: min(oauthClients.createdAt) })
    .from(oauthClients)
    .where(and(eq(oauthClients.registeredFrom, from), gt(oauthClients.createdAt, now() - REGISTER_WINDOW_MS)))
    .get();
  if (recent && recent.count >= REGISTER_LIMIT) {
    const wait = Math.max(1, Math.ceil(((recent.oldest ?? now()) + REGISTER_WINDOW_MS - now()) / 1000));
    return json(
      { error: "temporarily_unavailable", error_description: `Too many apps registered from this address. Try again in ${Math.ceil(wait / 60)} minutes.` },
      429,
      { "cache-control": "no-store", "retry-after": String(wait) },
    );
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return oauthError("invalid_client_metadata", "Send the client's metadata as JSON.");
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
    return oauthError("invalid_redirect_uri", "Give one to ten redirect_uris.");
  }
  const bad = uris.find((uri) => !validRedirectUri(uri));
  if (bad !== undefined) return oauthError("invalid_redirect_uri", `Not an allowed redirect URI: ${String(bad).slice(0, 200)}`);
  const grants = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code"];
  if (!grants.includes("authorization_code")) return oauthError("invalid_client_metadata", "Only the authorization_code grant is offered.");
  const name = typeof body.client_name === "string" && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : "MCP client";
  const client = { id: id("mcp"), name, redirectUris: JSON.stringify(uris), createdAt: now(), registeredFrom: from };
  await db.insert(oauthClients).values(client);
  return json(
    {
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPES.join(" "),
    },
    201,
  );
}

// ---------- Authorization ----------

type AuthorizeRequest = {
  client: typeof oauthClients.$inferSelect;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string | null;
  /** The app asked for read-only access and nothing else. */
  onlyRead: boolean;
};

/**
 * Checks the request in two steps, as RFC 6749 §4.1.2.1 asks: until client_id and redirect_uri are known good, an
 * error is shown here and never sent to the redirect URI. After that, errors go back to the client.
 */
async function readAuthorize(db: Db, request: Request, params: URLSearchParams): Promise<AuthorizeRequest | Response> {
  const clientId = params.get("client_id") || "";
  const client = clientId ? await db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get() : undefined;
  if (!client) return page("This app isn't registered", "Its sign-in link is missing or out of date. Start the connection again from your agent.", 400);
  const redirectUri = params.get("redirect_uri") || "";
  if (!redirectUri || !redirectMatches(parseJsonArray(client.redirectUris), redirectUri)) {
    return page("This sign-in link doesn't match the app", "Its return address isn't one the app registered. Start the connection again from your agent.", 400);
  }
  const state = params.get("state");
  const fail = (error: string, description: string) => backTo(redirectUri, { error, error_description: description, state }, request);
  if (params.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is offered.");
  const codeChallenge = params.get("code_challenge") || "";
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) || params.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  const resource = params.get("resource");
  if (resource && !sameResource(request, resource)) return fail("invalid_target", `This server only grants access to ${mcpResource(request)}.`);
  const scopes = (params.get("scope") || "").split(" ").filter(Boolean);
  if (!scopes.every((scope) => SCOPES.includes(scope))) return fail("invalid_scope", `The scopes are ${SCOPES.join(" and ")}.`);
  const onlyRead = scopes.length > 0 && !scopes.includes(SCOPE);
  return { client, redirectUri, state, codeChallenge, resource, onlyRead };
}

function sameResource(request: Request, resource: string) {
  try {
    return new URL(resource).origin === origin(request);
  } catch {
    return false;
  }
}

function backTo(redirectUri: string, values: Record<string, string | null>, request: Request) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) if (value) url.searchParams.set(key, value);
  url.searchParams.set("iss", origin(request)); // RFC 9207: lets the client check who answered.
  return new Response(null, { status: 302, headers: { location: url.toString(), "cache-control": "no-store" } });
}

async function workspacesFor(db: Db, userId: string) {
  const rows = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(eq(members.userId, userId));
  return rows;
}

async function authorize(db: Db, request: Request) {
  const url = new URL(request.url);
  const post = request.method === "POST";
  if (post) {
    // The session cookie is SameSite=Lax, so another site's form can't carry it here. The Origin check is a second lock.
    const from = request.headers.get("origin");
    if (from && from !== url.origin) return page("Sign-in refused", "That approval didn't come from this page.", 403);
  }
  const params = post ? new URLSearchParams(await request.text()) : url.searchParams;
  const checked = await readAuthorize(db, request, params);
  if (checked instanceof Response) return checked;

  const user = await getSessionUser(db, request);
  if (!user) {
    if (post) return page("You're signed out", "Sign in and start the connection again from your agent.", 401);
    return new Response(null, { status: 302, headers: { location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` } });
  }
  const choices = await workspacesFor(db, user.id);

  if (!post) return consentPage(request, checked, params, user, choices);

  if (params.get("decision") !== "allow") {
    return backTo(checked.redirectUri, { error: "access_denied", error_description: "The person declined.", state: checked.state }, request);
  }
  const workspaceId = params.get("workspace") || user.workspaceId;
  if (!choices.some((choice) => choice.id === workspaceId)) return page("Workspace not found", "You're not a member of that workspace.", 403);

  const code = randomToken(32);
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now()));
  await db.insert(oauthCodes).values({
    codeHash: await sha256(code),
    clientId: checked.client.id,
    userId: user.id,
    workspaceId,
    redirectUri: checked.redirectUri,
    codeChallenge: checked.codeChallenge,
    scope: checked.onlyRead || (params.get("access") ?? "full") !== "full" ? READ_SCOPE : SCOPE,
    expiresAt: now() + CODE_TTL_MS,
  });
  return backTo(checked.redirectUri, { code, state: checked.state }, request);
}

// ---------- Tokens ----------

async function readForm(request: Request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(body).map(([key, value]) => [key, String(value)]));
  }
  return new URLSearchParams(await request.text());
}

/** HTTP Basic carries client_id for clients that send it that way, with an empty secret. */
function clientIdFrom(request: Request, form: URLSearchParams) {
  const header = request.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    try {
      return decodeURIComponent(atob(header.slice(6)).split(":")[0]);
    } catch {
      return "";
    }
  }
  return form.get("client_id") || "";
}

async function issue() {
  const access = `rlo_${randomToken(24)}`;
  const refresh = `rlr_${randomToken(32)}`;
  return {
    access,
    refresh,
    columns: {
      tokenHash: await sha256(access),
      prefix: access.slice(0, 10),
      refreshHash: await sha256(refresh),
      expiresAt: now() + ACCESS_TTL_S * 1000,
      refreshExpiresAt: now() + REFRESH_TTL_MS,
    },
  };
}

function tokenReply(access: string, refresh: string, scope: string) {
  return json(
    { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope },
    200,
    { "cache-control": "no-store", pragma: "no-cache" },
  );
}

async function token(db: Db, request: Request) {
  const form = await readForm(request);
  const clientId = clientIdFrom(request, form);
  const client = clientId ? await db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get() : undefined;
  if (!client) return oauthError("invalid_client", "Unknown client_id. Register again.", 401);
  const grant = form.get("grant_type");

  if (grant === "authorization_code") {
    const code = form.get("code") || "";
    // Deleted as it's read, so a code works once even when two requests race for it.
    const [row] = code ? await db.delete(oauthCodes).where(eq(oauthCodes.codeHash, await sha256(code))).returning() : [];
    if (!row || row.expiresAt < now() || row.clientId !== client.id) return oauthError("invalid_grant", "The code is unknown, used or expired.");
    if (form.get("redirect_uri") !== row.redirectUri) return oauthError("invalid_grant", "redirect_uri doesn't match the one used to sign in.");
    const verifier = form.get("code_verifier") || "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || (await pkceChallenge(verifier)) !== row.codeChallenge) {
      return oauthError("invalid_grant", "code_verifier doesn't match the code_challenge.");
    }
    const resource = form.get("resource");
    if (resource && !sameResource(request, resource)) return oauthError("invalid_target", `This server only grants access to ${mcpResource(request)}.`);
    // A member removed between consent and now gets nothing.
    const member = await db.select().from(members).where(and(eq(members.userId, row.userId), eq(members.workspaceId, row.workspaceId))).get();
    if (!member) return oauthError("invalid_grant", "You're no longer a member of that workspace.");
    const made = await issue();
    const access = row.scope === SCOPE ? null : "read";
    await db.insert(apiTokens).values({
      id: id("tok"),
      workspaceId: row.workspaceId,
      userId: row.userId,
      name: `${client.name} (signed in)`,
      clientName: null, // initialize fills it in, as for a pasted token.
      machine: null,
      createdAt: now(),
      lastUsedAt: null,
      oauthClientId: client.id,
      access,
      ...made.columns,
    });
    await db.update(oauthClients).set({ lastTokenAt: now() }).where(eq(oauthClients.id, client.id));
    return tokenReply(made.access, made.refresh, scopeOf({ access }));
  }

  if (grant === "refresh_token") {
    const refresh = form.get("refresh_token") || "";
    const oldHash = refresh ? await sha256(refresh) : "";
    const made = await issue();
    // Rotates in one statement: of two requests with the same refresh token, only one gets new tokens.
    const [row] = oldHash
      ? await db
          .update(apiTokens)
          .set(made.columns)
          .where(and(eq(apiTokens.refreshHash, oldHash), eq(apiTokens.oauthClientId, client.id), gt(apiTokens.refreshExpiresAt, now())))
          .returning({ access: apiTokens.access })
      : [];
    if (!row) return oauthError("invalid_grant", "The refresh token is unknown, used, expired or revoked. Sign in again.");
    await db.update(oauthClients).set({ lastTokenAt: now() }).where(eq(oauthClients.id, client.id));
    return tokenReply(made.access, made.refresh, scopeOf(row));
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

// ---------- Pages ----------

function escape(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // Nobody may frame the approve button and trick a click on it.
  "x-frame-options": "DENY",
  // No form-action: browsers apply it to the redirect after the form too, which would block the return to the client.
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  // Not no-referrer: under it browsers send "Origin: null" on the form post, which the Origin check refuses.
  "referrer-policy": "same-origin",
};

function shell(title: string, body: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="theme-color" content="#0a0a0b"><title>${escape(title)} | ${siteName}</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0b;color:#f4f4f5;font:15px/1.55 ui-sans-serif,system-ui,sans-serif;padding:24px}
main{width:100%;max-width:440px;background:#111113;border:1px solid rgb(255 255 255/.09);border-radius:14px;padding:28px}
h1{font-size:20px;line-height:1.3;margin:0 0 10px}p{margin:0 0 14px;color:#a0a0a9}strong{color:#f4f4f5;font-weight:600}
fieldset{margin:0 0 18px;padding:0;border:0;display:grid;gap:8px}legend{font-size:13px;color:#a0a0a9;padding:0;margin:0 0 6px}
.choice{display:flex;gap:12px;align-items:flex-start;margin:0;padding:12px 14px;border:1px solid rgb(255 255 255/.09);border-radius:8px;font-size:14px;cursor:pointer}
.choice:has(:checked){border-color:rgb(255 255 255/.35);background:#19191c}.choice input{margin:4px 0 0;accent-color:#f4f4f5}.choice strong{display:block;font-size:15px}
label{display:block;font-size:13px;color:#a0a0a9;margin:0 0 6px}
select{width:100%;min-height:44px;margin:0 0 18px;background:#19191c;color:#f4f4f5;border:1px solid rgb(255 255 255/.09);border-radius:8px;padding:0 10px;font:inherit}
.row{display:flex;gap:10px}button{flex:1;min-height:44px;border-radius:8px;font:inherit;font-weight:600;cursor:pointer;border:1px solid rgb(255 255 255/.09)}
.allow{background:#f4f4f5;color:#0a0a0b}.deny{background:transparent;color:#f4f4f5}.small{font-size:13px;color:#81818b;margin:16px 0 0}
</style></head><body><main>${body}</main></body></html>`;
}

function page(title: string, message: string, status: number) {
  return new Response(shell(title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`), { status, headers: PAGE_HEADERS });
}

const ACCESS_CHOICE = `<fieldset><legend>What it can do</legend>
<label class="choice"><input type="radio" name="access" value="full" checked><span><strong>Full access</strong>Read and change projects, rules, context pages, notes, topics and work</span></label>
<label class="choice"><input type="radio" name="access" value="read"><span><strong>Read only</strong>Look at everything, change nothing</span></label></fieldset>`;

function consentPage(
  request: Request,
  checked: AuthorizeRequest,
  params: URLSearchParams,
  user: { name: string; email: string; workspaceId: string },
  choices: Array<{ id: string; name: string }>,
) {
  const keep = ["client_id", "redirect_uri", "response_type", "state", "code_challenge", "code_challenge_method", "resource", "scope"];
  const hidden = keep
    .filter((key) => params.get(key) !== null)
    .map((key) => `<input type="hidden" name="${key}" value="${escape(params.get(key)!)}">`)
    .join("");
  const target = new URL(checked.redirectUri);
  const returnTo = target.protocol === "http:" || target.protocol === "https:" ? target.host : `${target.protocol}//`;
  const picker =
    choices.length > 1
      ? `<label for="workspace">Workspace</label><select id="workspace" name="workspace">${choices
          .map((choice) => `<option value="${escape(choice.id)}"${choice.id === user.workspaceId ? " selected" : ""}>${escape(choice.name)}</option>`)
          .join("")}</select>`
      : `<input type="hidden" name="workspace" value="${escape(choices[0]?.id ?? user.workspaceId)}">`;
  const workspaceName = choices.find((choice) => choice.id === user.workspaceId)?.name ?? choices[0]?.name ?? "";
  const body = `<h1>Connect ${escape(checked.client.name)} to ${siteName}?</h1>
<p>Your agent will work in ${choices.length > 1 ? "the workspace you pick" : `<strong>${escape(workspaceName)}</strong>`} as <strong>${escape(user.name)}</strong>.${checked.onlyRead ? " It asked for read-only access: it can look at everything there, but can't change anything." : ""}</p>
<form method="post" action="/oauth/authorize">${hidden}${picker}${checked.onlyRead ? "" : ACCESS_CHOICE}
<div class="row"><button class="deny" type="submit" name="decision" value="deny">Cancel</button><button class="allow" type="submit" name="decision" value="allow">Connect</button></div>
</form>
<p class="small">Afterwards you'll go back to ${escape(returnTo)}. You can disconnect it any time in Settings.</p>`;
  return new Response(shell(`Connect ${checked.client.name}`, body), { status: 200, headers: PAGE_HEADERS });
}

// ---------- Routing ----------

export async function handleOAuth(request: Request, route: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS" && route !== "authorize") return preflight();
  const db = await getDb(env.DB);
  if (route === "register" && method === "POST") return register(db, request);
  if (route === "authorize" && (method === "GET" || method === "POST")) return authorize(db, request);
  if (route === "token" && method === "POST") return token(db, request);
  return json({ error: "Not found" }, 404);
}
