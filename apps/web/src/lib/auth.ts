import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db";
import { apiTokens, members, users, workspaces } from "../db/schema";
import { hmacSign, hmacVerify, sha256 } from "./crypto";
import { now } from "./ids";

const COOKIE = "relay_session";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  githubLinked: boolean;
  workspaceId: string;
  workspaceName: string;
  role: string;
};

function secret() {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (devLoginEnabled()) return "relay-insecure-dev-secret";
  throw new Error("SESSION_SECRET is required when local login is disabled");
}

export async function createSessionCookie(userId: string, workspaceId: string, request?: Request): Promise<string> {
  const payload = btoa(JSON.stringify({ userId, workspaceId, exp: now() + 1000 * 60 * 60 * 24 * 30 }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const signature = await hmacSign(secret(), payload);
  const secure = request ? cookieSecure(request) : "";
  return `${COOKIE}=${payload}.${signature}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

export function clearSessionCookie(request?: Request): string {
  const secure = request ? cookieSecure(request) : "";
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export async function getSessionUser(db: Db, request: Request): Promise<SessionUser | null> {
  const raw = readCookie(request, COOKIE);
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  if (!(await hmacVerify(secret(), payload, signature))) return null;
  try {
    const json = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    if (!json.userId || !json.workspaceId || json.exp < now()) return null;
    const user = await db.select().from(users).where(eq(users.id, json.userId)).get();
    const membership = await db
      .select()
      .from(members)
      .where(and(eq(members.userId, json.userId), eq(members.workspaceId, json.workspaceId)))
      .get();
    const workspace = await db.select().from(workspaces).where(eq(workspaces.id, json.workspaceId)).get();
    if (!user || !membership || !workspace) return null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      githubLinked: user.githubAccessToken !== null,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      role: membership.role,
    };
  } catch {
    return null;
  }
}

export async function getTokenWorkspace(db: Db, request: Request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, tokenHash)).get();
  if (!row) return null;
  if (row.expiresAt && row.expiresAt < now()) return null; // An OAuth access token; the client refreshes it.
  await db.update(apiTokens).set({ lastUsedAt: now() }).where(eq(apiTokens.id, row.id));
  const workspace = await db.select().from(workspaces).where(eq(workspaces.id, row.workspaceId)).get();
  const user = await db.select().from(users).where(eq(users.id, row.userId)).get();
  if (!workspace || !user) return null;
  return { workspace, user, token: row };
}

export function githubConfigured() {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

/** The Firebase web settings for Google and email sign-in, or null when they're off. None of them is secret. */
export function firebasePublicConfig() {
  if (!env.FIREBASE_API_KEY || !env.FIREBASE_AUTH_DOMAIN || !env.FIREBASE_PROJECT_ID || !env.FIREBASE_APP_ID) return null;
  return {
    apiKey: env.FIREBASE_API_KEY,
    authDomain: env.FIREBASE_AUTH_DOMAIN,
    projectId: env.FIREBASE_PROJECT_ID,
    appId: env.FIREBASE_APP_ID,
  };
}

export function devLoginEnabled() {
  return env.RELAY_DEV_LOGIN === "true";
}

export { safeNextPath } from "@relay/shared";

export function cookieSecure(request: Request) {
  return new URL(request.url).protocol === "https:" ? "; Secure" : "";
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") || "";
  const parts = header.split(";").map((part) => part.trim());
  for (const part of parts) {
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return null;
}

/** A cookie written with encodeURIComponent. Null when there is none or it's broken. */
export function readEncodedCookie(request: Request, name: string): string | null {
  try {
    return decodeURIComponent(readCookie(request, name) ?? "") || null;
  } catch {
    return null;
  }
}
