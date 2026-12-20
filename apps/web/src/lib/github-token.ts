import { env, waitUntil } from "cloudflare:workers";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import type { Db } from "../db";
import { users } from "../db/schema";
import { GithubError } from "./github";
import { now } from "./ids";

const RENEW_BEFORE = 5 * 60_000;
const GITHUB_TIMEOUT = 10_000;
// Longer than the GitHub timeout, so a lock only runs out when its request died.
const LOCK_TIME = 15_000;
const LONGEST_WAIT = 20_000;

type TokenReply = {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
};
type SignInRequired = { signInRequired: true };
const SIGN_IN: SignInRequired = { signInRequired: true };

/** Trades a sign-in code or a refresh token for an access token. Never throws: a failure has `error` set. */
export async function requestGithubToken(params: Record<string, string>): Promise<TokenReply> {
  try {
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        ...params,
      }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT),
    });
    const reply = (await res.json().catch(() => null)) as TokenReply | null;
    return reply?.access_token || reply?.error ? reply : { error: `HTTP ${res.status}` };
  } catch {
    return { error: "no answer" };
  }
}

/** The columns to save for a new token. GitHub sends no refresh token or expiry when the app's tokens do not expire. */
export function githubTokenColumns(reply: TokenReply) {
  const expiry = (seconds?: number) => (seconds ? now() + seconds * 1000 : null);
  return {
    githubAccessToken: reply.access_token ?? null,
    githubRefreshToken: reply.refresh_token ?? null,
    githubTokenExpiresAt: expiry(reply.expires_in),
    githubRefreshTokenExpiresAt: expiry(reply.refresh_token_expires_in),
    githubRefreshLockUntil: null,
  };
}

/** The user's access token, renewed first if it is about to expire. Null when they never linked GitHub. */
async function getGithubToken(db: Db, userId: string): Promise<{ token: string | null } | SignInRequired> {
  const deadline = now() + LONGEST_WAIT;
  for (let pause = 250; ; pause = Math.min(pause * 2, 4000)) {
    const user = await db.select().from(users).where(eq(users.id, userId)).get();
    const at = now();
    const token = user?.githubAccessToken ?? null;
    const expiresAt = user?.githubTokenExpiresAt;
    if (!token || !expiresAt || expiresAt - at > RENEW_BEFORE) return { token };

    const withoutRenewing = expiresAt > at ? { token } : SIGN_IN;
    const refreshToken = user.githubRefreshToken;
    if (!refreshToken || (user.githubRefreshTokenExpiresAt ?? Infinity) <= at) return withoutRenewing;

    // A refresh token works once, so only the request holding the lock may send it. The others wait for its result.
    const unchanged = and(eq(users.id, userId), eq(users.githubRefreshToken, refreshToken));
    const locked =
      (user.githubRefreshLockUntil ?? 0) <= at &&
      (await db
        .update(users)
        .set({ githubRefreshLockUntil: at + LOCK_TIME })
        .where(and(unchanged, or(isNull(users.githubRefreshLockUntil), lte(users.githubRefreshLockUntil, at))))
        .returning({ id: users.id })
        .get());
    if (!locked) {
      if (at > deadline) return withoutRenewing;
      await new Promise((done) => setTimeout(done, pause));
      continue;
    }

    const reply = await requestGithubToken({ grant_type: "refresh_token", refresh_token: refreshToken });
    // `unchanged` keeps a sign-in that finished in the meantime.
    if (reply.access_token) {
      await db.update(users).set(githubTokenColumns(reply)).where(unchanged);
      return { token: reply.access_token };
    }
    const revoked = reply.error === "bad_refresh_token";
    if (!revoked) console.error(`GitHub token renewal failed: ${reply.error}`);
    await db
      .update(users)
      .set({ githubRefreshLockUntil: null, ...(revoked && { githubRefreshToken: null, githubRefreshTokenExpiresAt: null }) })
      .where(unchanged);
    return withoutRenewing;
  }
}

async function callWithToken<T>(db: Db, userId: string, call: (token: string | null) => Promise<T>) {
  let refused: string | null = null;
  while (true) {
    const access = await getGithubToken(db, userId);
    if ("signInRequired" in access) return access;
    if (refused && access.token === refused) return SIGN_IN;
    try {
      return await call(access.token);
    } catch (error) {
      // Another request may have replaced this token while the call was running, so look once more.
      if (refused || !access.token || !(error instanceof GithubError) || error.status !== 401) throw error;
      refused = access.token;
    }
  }
}

/** Calls GitHub as the user. Resolves to `signInRequired` when only signing in again can help. */
export function withGithubToken<T>(db: Db, userId: string, call: (token: string | null) => Promise<T>) {
  const result = callWithToken(db, userId, call);
  // Closing the page must not stop a renewal after GitHub has retired the old token but before the new one is saved.
  waitUntil(result.catch(() => undefined));
  return result;
}
