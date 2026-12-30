// Runs Versolle's real API in Node: SQLite in memory stands in for D1, and FakeGithub for github.com.
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

const env: Record<string, unknown> = {};
// What the app is still doing after its replies.
const background: Array<Promise<unknown>> = [];
Object.assign(globalThis, { relayTestEnv: env, relayTestBackground: background });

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
    const source =
      "export const env = globalThis.relayTestEnv; export const waitUntil = (promise) => void globalThis.relayTestBackground.push(promise);";
    return { format: "module", source, shortCircuit: true };
  },
});

const { handleApi } = await import("../../apps/web/src/lib/api.ts");
const { handleMcp } = await import("../../apps/web/src/lib/mcp.ts");
const { handleOAuth } = await import("../../apps/web/src/lib/oauth.ts");

function d1(sqlite: DatabaseSync) {
  const count = { trips: 0 }; // How many times D1 was asked something, a batch counting once.
  const ran: string[] = [];
  const prepare = (sql: string, params: any[] = []) => {
    const statement = () => {
      ran.push(sql);
      return sqlite.prepare(sql);
    };
    const all = () => ({ success: true, results: statement().all(...params) });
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
      run: trip(() => ({ success: true, meta: statement().run(...params) })),
      all: trip(all),
      raw: trip(() => statement().all(...params).map((row) => Object.values(row))),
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
  return { prepare, batch, count, ran };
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
  defaultBranch = "main";
  // acme/app's history. A pull request with no mergedAt was closed without merging. headRepo is the id of the repo
  // its branch is in: acme/app is 1, and null is a fork since deleted.
  pulls: Array<{ number: number; branch: string; base: string; mergedAt: string | null; commits: string[]; headRepo?: number | null }> = [];
  // onMain means on the default branch. A null date is a commit GitHub gives no committer for.
  commits: Record<string, { date: string | null; onMain: boolean }> = {};
  refs: Record<string, string> = {}; // Tags and other branches, by name.
  requests: string[] = [];
  // Who can see acme/app, by token; null is asking without one. Everyone when not set.
  readers: Set<string | null> | null = null;
  // Repo requests with `part` in their address get this status, or no reply for 0.
  failing: { part: string; status: number; headers?: Record<string, string> } | null = null;

  // GitHub takes a short hash, or the name of a tag or branch for its newest commit.
  find(ref: string) {
    const all = Object.entries(this.commits);
    if (ref === this.defaultBranch || ref === "HEAD") {
      return all.filter(([, commit]) => commit.onMain).sort(([, a], [, b]) => Date.parse(b.date ?? "") - Date.parse(a.date ?? ""))[0];
    }
    const wanted = this.refs[ref] ?? ref.toLowerCase();
    return all.find(([sha]) => sha.startsWith(wanted));
  }

  history(url: URL) {
    const path = url.pathname.slice("/repos/acme/app/".length);
    const query = url.searchParams;
    const page = <T>(list: T[]) => list.slice(0, Number(query.get("per_page") ?? 30));
    const notFound = () => reply({ message: "Not Found" }, 404);
    if (path === "pulls") {
      // Every pull request here is closed, and GitHub lists open ones unless asked otherwise.
      if ((query.get("state") ?? "open") === "open") return reply([]);
      const head = query.get("head");
      const base = query.get("base");
      const found = this.pulls
        .filter((pull) => !head?.includes(":") || head === `acme:${pull.branch}`)
        .filter((pull) => !base || pull.base === base)
        .sort((a, b) => b.number - a.number);
      return reply(
        page(found).map((pull) => ({
          number: pull.number,
          html_url: `https://github.com/acme/app/pull/${pull.number}`,
          merged_at: pull.mergedAt,
          head: { ref: pull.branch, sha: pull.commits.at(-1), repo: pull.headRepo === null ? null : { id: pull.headRepo ?? 1 } },
          base: { ref: pull.base, repo: { id: 1 } },
        })),
      );
    }
    const commitsOfPull = path.match(/^pulls\/(\d+)\/commits$/);
    if (commitsOfPull) {
      const pull = this.pulls.find((one) => one.number === Number(commitsOfPull[1]));
      return pull ? reply(page(pull.commits).map((sha) => ({ sha }))) : notFound();
    }
    const one = path.match(/^commits\/(.+)$/);
    if (one) {
      const found = this.find(decodeURIComponent(one[1]));
      if (!found) return notFound();
      const [sha, commit] = found;
      const committer = commit.date === null ? null : { date: commit.date };
      return reply({ sha, html_url: `https://github.com/acme/app/commit/${sha}`, commit: { committer } });
    }
    const compare = path.match(/^compare\/(.+)\.\.\.(.+)$/);
    if (compare) {
      if (decodeURIComponent(compare[1]) !== this.defaultBranch) return notFound();
      const found = this.find(decodeURIComponent(compare[2]));
      if (!found) return notFound();
      const [sha, commit] = found;
      const head = this.find(this.defaultBranch);
      // The merge base is the compared commit itself only when the default branch holds it.
      if (commit.onMain) return reply({ status: head?.[0] === sha ? "identical" : "behind", merge_base_commit: { sha } });
      const status = !head || Date.parse(commit.date ?? "") > Date.parse(head[1].date ?? "") ? "ahead" : "diverged";
      return reply({ status, merge_base_commit: { sha: head?.[0] ?? "0".repeat(40) } });
    }
    return reply([]);
  }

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
    this.requests.push(url.pathname + url.search);
    if (url.pathname.startsWith("/repos/")) {
      this.onSync?.();
      this.synced.push(token);
    }
    if (this.failing && url.pathname.startsWith("/repos/") && String(url).includes(this.failing.part)) {
      if (!this.failing.status) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ message: "Failed" }), this.failing);
    }
    if (token && !this.access.has(token)) return reply({ message: "Bad credentials" }, 401);
    if (url.pathname === "/user") return reply(this.user, this.userStatus);
    if (url.pathname === "/user/emails") return reply(this.emails, this.emailsStatus);
    if (url.pathname.startsWith("/repos/") && this.readers && !this.readers.has(token)) return reply({ message: "Not Found" }, 404);
    if (url.pathname === "/repos/acme/app") {
      return reply({ full_name: "acme/app", html_url: "https://github.com/acme/app", default_branch: this.defaultBranch, description: null, private: true });
    }
    if (url.pathname.startsWith("/repos/acme/app/")) return this.history(url);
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
  background.length = 0;
  Object.assign(env, {
    DB: database,
    SESSION_SECRET: "test-session-secret",
    GITHUB_CLIENT_ID: "client-id",
    GITHUB_CLIENT_SECRET: "client-secret",
    PUBLIC_APP_URL: "https://relay.test",
  });
  let cookie = "";

  const api = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    handleApi(
      new Request(`https://relay.test/api/${path}`, {
        method: init.method,
        headers: { ...init.headers, cookie },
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
    // Every statement that D1 ran, in order.
    sql: () => database.ran,
    oauth,
    github,
    api,
    // Waits for the work the app does after its replies, and for what that starts in turn.
    settled: async () => {
      while (background.length) await Promise.all(background.splice(0));
    },
    // `nextCookie` replaces what the first step stored about the way back.
    signIn: async ({ next, nextCookie }: { next?: string; nextCookie?: string } = {}) => {
      const start = await api(`auth/github${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`);
      keepCookies(start);
      if (nextCookie !== undefined) cookie = cookie.replace(/(relay_oauth_next=)[^;]*/, `$1${nextCookie}`);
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
      api("repos", { method: "POST", body: { name: "App", repoUrl: `https://github.com/${repo}` } }),
    sync: async () => {
      const res = await api("repos/app/github");
      return { status: res.status, body: (await res.json()) as any };
    },
    user: () => sqlite.prepare("SELECT * FROM users").get() as Record<string, any>,
    setUser: (values: Record<string, string | number | null>) => {
      const names = Object.keys(values);
      sqlite.prepare(`UPDATE users SET ${names.map((name) => `${name} = ?`).join(", ")}`).run(...Object.values(values));
    },
  };
}
