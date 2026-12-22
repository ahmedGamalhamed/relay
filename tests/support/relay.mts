// Runs Versolle's real API in Node: SQLite in memory stands in for D1, and FakeGithub for github.com.
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

const env: Record<string, unknown> = {};
Object.assign(globalThis, { relayTestEnv: env });

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") return { url: "cloudflare:workers", shortCircuit: true };
    // Vite resolves "./auth" to "./auth.ts". Node needs the extension.
    if (/^\.\.?\//.test(specifier) && context.parentURL?.includes("/apps/web/src/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try {
          return next(specifier + suffix, context);
        } catch {
          // Try the next form.
        }
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== "cloudflare:workers") return next(url, context);
    const source = "export const env = globalThis.relayTestEnv; export const waitUntil = () => {};";
    return { format: "module", source, shortCircuit: true };
  },
});

const { handleApi } = await import("../../apps/web/src/lib/api.ts");
const { handleMcp } = await import("../../apps/web/src/lib/mcp.ts");
const { handleOAuth } = await import("../../apps/web/src/lib/oauth.ts");

function d1(sqlite: DatabaseSync) {
  const count = { trips: 0 }; // How many times D1 was asked something, a batch counting once.
  const prepare = (sql: string, params: any[] = []) => {
    const all = () => ({ success: true, results: sqlite.prepare(sql).all(...params) });
    const trip = <T,>(work: () => T) => async () => {
      count.trips++;
      return work();
    };
    return {
      bind: (...next: any[]) => {
        // D1's own limit. SQLite allows far more, so without this a query that fails in production passes here.
        if (next.length > 100) throw new Error("D1_ERROR: too many SQL variables");
        return prepare(sql, next);
      },
      run: trip(() => ({ success: true, meta: sqlite.prepare(sql).run(...params) })),
      all: trip(all),
      raw: trip(() => sqlite.prepare(sql).all(...params).map((row) => Object.values(row))),
      batched: all,
    };
  };
  // D1 runs a batch as one transaction. No await, so no other request gets in between.
  const batch = async (statements: Array<{ batched: () => unknown }>) => {
    count.trips++;
    sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.batched());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  };
  return { prepare, batch, count };
}

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export class FakeGithub {
  expiry = true; // The OAuth app's "Expire user access tokens" setting.
  down = false;
  delay = 0;
  issued = 0;
  access = new Set<string>();
  refresh = new Set<string>();
  renewals: Array<Record<string, string>> = [];
  synced: Array<string | null> = [];
  onSync: (() => void) | null = null;
  user: Record<string, unknown> = { id: 7, login: "sam", name: "Sam", email: "sam@example.com" };
  userStatus = 200;
  emails: unknown = [{ email: "sam@example.com", primary: true, verified: true }];
  emailsStatus = 200;

  issue() {
    const n = ++this.issued;
    this.access.add(`gho_${n}`);
    const token = { access_token: `gho_${n}`, scope: "repo", token_type: "bearer" };
    if (!this.expiry) return token;
    this.refresh.add(`ghr_${n}`);
    return { ...token, expires_in: 28800, refresh_token: `ghr_${n}`, refresh_token_expires_in: 15897600 };
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.host === "github.com") {
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      if (body.grant_type !== "refresh_token") return reply(this.issue());
      this.renewals.push(body);
      const valid = this.refresh.has(body.refresh_token);
      if (this.down) return new Response("<h1>Unicorn!</h1>", { status: 503 });
      // GitHub retires the old pair as soon as it accepts the refresh token.
      if (valid) {
        this.refresh.delete(body.refresh_token);
        this.access.delete(body.refresh_token.replace("ghr_", "gho_"));
      }
      await new Promise((done) => setTimeout(done, this.delay));
      return valid ? reply(this.issue()) : reply({ error: "bad_refresh_token", error_description: "Expired." });
    }
    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? null;
    if (url.pathname.startsWith("/repos/")) {
      this.onSync?.();
      this.synced.push(token);
    }
    if (token && !this.access.has(token)) return reply({ message: "Bad credentials" }, 401);
    if (url.pathname === "/user") return reply(this.user, this.userStatus);
    if (url.pathname === "/user/emails") return reply(this.emails, this.emailsStatus);
    if (url.pathname === "/repos/acme/app") {
      return reply({ full_name: "acme/app", html_url: "https://github.com/acme/app", default_branch: "main", description: null, private: true });
    }
    if (url.pathname.startsWith("/repos/acme/app/")) return reply([]);
    return reply({ message: "Not Found" }, 404);
  };
}

export function startRelay(setup?: (sqlite: DatabaseSync) => void) {
  const sqlite = new DatabaseSync(":memory:");
  setup?.(sqlite);
  const github = new FakeGithub();
  const database = d1(sqlite);
  globalThis.fetch = github.fetch as typeof fetch;
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, {
    DB: database,
    SESSION_SECRET: "test-session-secret",
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    PUBLIC_APP_URL: "https://relay.test",
  });
  let cookie = "";

  const api = (path: string, init: { method?: string; body?: unknown } = {}) =>
    handleApi(
      new Request(`https://relay.test/api/${path}`, {
        method: init.method,
        headers: { cookie },
        body: init.body ? JSON.stringify(init.body) : undefined,
      }),
      path.split("?")[0],
    );
  const keepCookies = (res: Response) => {
    cookie = res.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  };

  const mcp = async (token: string, method: string, params?: unknown) => {
    const res = await handleMcp(
      new Request("https://relay.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const { body } = await mcp(token, "tools/call", { name, arguments: args });
    const text = body.result?.content?.[0]?.text as string | undefined;
    if (body.result?.isError || body.error) return { error: text ?? body.error?.message ?? "Tool failed" };
    return { data: text === undefined ? undefined : JSON.parse(text) };
  };

  // An /oauth/* request, sent by the signed-in browser unless signedOut is set.
  const oauth = (
    route: string,
    init: { method?: string; body?: string; json?: unknown; headers?: Record<string, string>; signedOut?: boolean } = {},
  ) => {
    const headers = new Headers(init.headers);
    if (cookie && !init.signedOut) headers.set("cookie", cookie);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    else if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded");
    const [path] = route.split("?");
    return handleOAuth(
      new Request(`https://relay.test/oauth/${route}`, {
        method: init.method,
        headers,
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      }),
      path,
    );
  };

  return {
    env,
    sqlite,
    trips: () => database.count.trips,
    oauth,
    github,
    api,
    signIn: async () => {
      const start = await api("auth/github");
      keepCookies(start);
      const state = new URL(start.headers.get("location")!).searchParams.get("state");
      const done = await api(`auth/github/callback?code=abc&state=${state}`);
      keepCookies(done);
      return done;
    },
    devSignIn: async (email?: string, name?: string) => {
      env.RELAY_DEV_LOGIN = "true";
      keepCookies(await api("auth/dev", { method: "POST", body: { email, name } }));
    },
    // Joins the signed-in user to a workspace as a plain member, then makes it their current one.
    joinWorkspace: async (workspaceId: string) => {
      const me = (await (await api("me")).json()) as any;
      sqlite
        .prepare("INSERT INTO members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)")
        .run(`mem_${Math.random().toString(36).slice(2)}`, workspaceId, me.user.id, Date.now());
      keepCookies(await api("workspaces/switch", { method: "POST", body: { workspaceId } }));
    },
    token: async (name?: string, access?: "full" | "read") => {
      const res = await api("tokens", { method: "POST", body: { name, access } });
      return (await res.json()) as { id: string; token: string };
    },
    mcp,
    call,
    addProject: (repo = "acme/app") =>
      api("projects", { method: "POST", body: { name: "App", repoUrl: `https://github.com/${repo}` } }),
    sync: async () => {
      const res = await api("projects/app/github");
      return { status: res.status, body: (await res.json()) as any };
    },
    user: () => sqlite.prepare("SELECT * FROM users").get() as Record<string, any>,
    setUser: (values: Record<string, string | number | null>) => {
      const names = Object.keys(values);
      sqlite.prepare(`UPDATE users SET ${names.map((name) => `${name} = ?`).join(", ")}`).run(...Object.values(values));
    },
  };
}
