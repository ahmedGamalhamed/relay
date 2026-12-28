import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, mock, test } from "node:test";
import { adminContentFrom } from "../apps/web/src/lib/site.ts";
import { startRelay } from "./support/relay.mts";

type Relay = ReturnType<typeof startRelay>;
const OWNER = "owner@example.com";
const DAY = 86_400_000;
const KINDS = ["projects", "tickets", "handoffs", "comments", "notes", "context", "rules", "topics", "sessions", "checks", "changes", "activity", "invites"];
const opensAt = Date.parse(adminContentFrom);

afterEach(() => mock.timers.reset());
/** The server's clock. Set it before anyone signs in, since a session ends after 30 days. */
const at = (now: number) => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now });
};

const read = async (relay: Relay, path: string) => {
  const res = await relay.api(path);
  return { status: res.status, body: (await res.json()) as any };
};

/** Sam's workspace with something of every kind in it, and then the site's owner signed in. */
async function setup(now = opensAt + DAY) {
  at(now);
  const relay = startRelay();
  relay.env.RELAY_ADMIN_EMAIL = OWNER;
  await relay.devSignIn("sam@example.com", "Sam");
  const sam = await read(relay, "me");
  await relay.addProject();
  const token = await relay.token("codex");
  const work = (await relay.call(token.token, "create_work", { project: "app", type: "task", title: "Fix 100% of search", body: "The body" })).data.id as string;
  await relay.call(token.token, "claim_work", { id: work, agent: "codex", machine: "sams-laptop" });
  await relay.call(token.token, "comment_work", { id: work, body: "A comment", agent: "codex" });
  await relay.call(token.token, "save_note", { title: "Tests", body: "pnpm test", scope: "project", project: "app", agent: "codex" });
  await relay.call(token.token, "leave_handoff", { id: work, summary: "Half done", nextAction: "Finish it", agent: "codex" });
  await relay.api("topics", { method: "POST", body: { name: "seo", description: "Search and AI answers" } });
  const workspace = sam.body.workspace.id as string;
  const put = (sql: string, ...values: (string | number | null)[]) => relay.sqlite.prepare(sql).run(...values);
  put("INSERT INTO invites (id, workspace_id, email, token, created_at) VALUES ('inv_1', ?, 'kim@example.com', 'secret-invite', ?)", workspace, now);
  put(
    "INSERT INTO run_checks (id, run_id, agent_id, workspace_id, work_item_id, tool_use_id, check_id, shown, core, subdir, kind, full, whole, result, ran_at) VALUES ('chk_1', 'run_1', '', ?, ?, 'tool', 'c', 'pnpm test', 'pnpm test', '', 'test', 1, 1, 'passed', ?)",
    workspace, work, now,
  );
  put("UPDATE users SET github_access_token = 'gho_secret', github_refresh_token = 'ghr_secret', github_id = '7' WHERE id = ?", sam.body.user.id);
  await relay.devSignIn(OWNER, "Olly");
  return { relay, sam: sam.body.user.id as string, workspace, token, work };
}

test("only the owner's account opens the admin area, and anyone else gets what an unknown address gives", async () => {
  const { relay, sam, workspace, token } = await setup();
  const routes = ["admin", "admin/overview", "admin/users", `admin/users/${sam}`, "admin/workspaces", `admin/workspaces/${workspace}`, `admin/workspaces/${workspace}/content?kind=notes`];
  assert.equal((await read(relay, "me")).body.user.admin, true);
  for (const route of routes.slice(1)) assert.equal((await read(relay, route)).status, 200, route);

  await relay.devSignIn("sam@example.com");
  const unknown = await read(relay, "no-such-route");
  assert.equal(unknown.status, 404);
  assert.equal((await read(relay, "me")).body.user.admin, false);
  for (const route of routes) assert.deepEqual(await read(relay, route), unknown, route);

  const signedOut = startRelay();
  signedOut.env.RELAY_ADMIN_EMAIL = OWNER;
  for (const route of routes) {
    const res = await signedOut.api(route, { headers: { authorization: `Bearer ${token.token}` } });
    assert.equal(res.status, 401, route);
  }
});

test("an agent's token doesn't open the admin area, not even the owner's own", async () => {
  const { relay } = await setup();
  const { token } = await relay.token("mine");
  await relay.api("auth/logout", { method: "POST" });
  const { handleApi } = await import("../apps/web/src/lib/api.ts");
  const res = await handleApi(new Request("https://relay.test/api/admin/users", { headers: { authorization: `Bearer ${token}` } }), "admin/users");
  assert.equal(res.status, 401);
});

test("the setting may have capitals and spaces, and an empty one makes nobody the admin", async () => {
  const { relay } = await setup();
  relay.env.RELAY_ADMIN_EMAIL = "  Owner@Example.com ";
  assert.equal((await read(relay, "admin/users")).status, 200);
  for (const value of [undefined, "", "   ", "example.com", "owner@example.co"]) {
    relay.env.RELAY_ADMIN_EMAIL = value;
    assert.equal((await read(relay, "admin/users")).status, 404, String(value));
  }
  relay.env.RELAY_ADMIN_EMAIL = "";
  relay.sqlite.prepare("UPDATE users SET email = '' WHERE email = ?").run(OWNER);
  assert.equal((await read(relay, "admin/users")).status, 404);
});

test("the admin area only reads", async () => {
  const { relay, sam } = await setup();
  for (const method of ["POST", "PATCH", "DELETE", "PUT"]) {
    for (const route of ["admin/users", `admin/users/${sam}`]) {
      assert.equal((await relay.api(route, { method, body: { name: "x" } })).status, 404, `${method} ${route}`);
    }
  }
});

test("the overview counts people, use and plans, and gives every one of the last 30 days", async () => {
  const { relay, workspace } = await setup();
  relay.sqlite.prepare("UPDATE workspaces SET plan = 'hosted', subscription_status = 'active' WHERE id = ?").run(workspace);
  relay.sqlite.prepare("UPDATE users SET created_at = ? WHERE email = 'sam@example.com'").run(Date.now() - 10 * DAY);
  const { body } = await read(relay, "admin/overview");
  assert.deepEqual(body.users, { total: 2, week: 1 });
  assert.deepEqual(body.workspaces, { total: 2, paid: 1, overdue: 0 });
  assert.equal(body.usingAgents.week, 1);
  assert.equal(body.usingAgents.ever, 1);
  assert.equal(body.stored.tickets, 1);
  assert.equal(body.stored.notes, 1);
  assert.equal(body.stored.handoffs, 1);
  assert.equal(body.days.length, 30);
  assert.equal(body.days.at(-1).day, new Date().toISOString().slice(0, 10));
  assert.deepEqual([body.days.at(-1).signUps, body.days.at(-1).claims], [1, 1]);
  assert.equal(body.days.at(-11).signUps, 1);
  assert.equal(body.days.reduce((sum: number, day: any) => sum + day.signUps, 0), 2);
});

test("a cancelled plan isn't paid, and a failed renewal is overdue", async () => {
  const { relay, workspace } = await setup();
  const set = relay.sqlite.prepare("UPDATE workspaces SET plan = ?, subscription_status = ? WHERE id = ?");
  set.run("free", "past_due", workspace);
  assert.deepEqual((await read(relay, "admin/overview")).body.workspaces, { total: 2, paid: 0, overdue: 1 });
  set.run("free", "canceled", workspace);
  assert.deepEqual((await read(relay, "admin/overview")).body.workspaces, { total: 2, paid: 0, overdue: 0 });
});

test("the lists show everyone, also someone with nothing yet, newest first", async () => {
  const { relay, sam, workspace } = await setup();
  relay.sqlite.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('usr_new', 'new@example.com', 'New', ?)").run(Date.now() + 1000);
  const { rows, total } = (await read(relay, "admin/users")).body;
  assert.equal(total, 3);
  assert.deepEqual(rows[0], { id: "usr_new", email: "new@example.com", name: "New", createdAt: Date.now() + 1000, github: false, workspaces: 0, agents: 0, lastAgentUse: null });
  const found = rows.find((row: any) => row.id === sam);
  assert.deepEqual([found.github, found.workspaces, found.agents, found.lastAgentUse], [true, 1, 1, Date.now()]);
  const list = (await read(relay, "admin/workspaces")).body;
  const theirs = list.rows.find((row: any) => row.id === workspace);
  assert.deepEqual([theirs.members, theirs.projects, theirs.tickets, theirs.notes, theirs.claims, theirs.owner, theirs.plan], [1, 1, 1, 1, 1, "sam@example.com", "free"]);
  assert.equal(theirs.lastActive, Date.now());
  assert.equal(list.rows.find((row: any) => row.id !== workspace).tickets, 0);
});

test("a search finds what was typed, also a percent sign, and the pages reach every row", async () => {
  const { relay } = await setup();
  const names = async (q: string) => (await read(relay, `admin/users?q=${encodeURIComponent(q)}`)).body.rows.map((row: any) => row.name);
  assert.deepEqual(await names("SAM@"), ["Sam"]);
  assert.deepEqual(await names("%"), []);
  assert.deepEqual(await names("_"), []);
  assert.equal((await read(relay, "admin/workspaces?q=sam")).body.total, 1);
  const add = relay.sqlite.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, 'Many', 1)");
  for (let i = 0; i < 120; i++) add.run(`usr_${i}`, `many${i}@example.com`);
  const pages = [];
  for (const offset of [0, 50, 100]) pages.push((await read(relay, `admin/users?offset=${offset}`)).body);
  assert.deepEqual(pages.map((page) => page.rows.length), [50, 50, 22]);
  assert.equal(new Set(pages.flatMap((page) => page.rows.map((row: any) => row.id))).size, pages[0].total);
  assert.equal((await read(relay, "admin/users?offset=nonsense")).body.rows.length, 50);
  assert.equal((await read(relay, "admin/users?offset=-5")).body.rows.length, 50);
});

test("a person and a workspace open, and an unknown one doesn't", async () => {
  const { relay, sam, workspace } = await setup();
  const person = (await read(relay, `admin/users/${sam}`)).body;
  assert.equal(person.user.email, "sam@example.com");
  assert.deepEqual(person.workspaces.map((row: any) => [row.id, row.role]), [[workspace, "owner"]]);
  assert.deepEqual(person.agents.map((row: any) => [row.name, row.access]), [["codex", "full"]]);
  const place = (await read(relay, `admin/workspaces/${workspace}`)).body;
  assert.equal(place.contentOpen, true);
  assert.deepEqual(place.members.map((row: any) => row.email), ["sam@example.com"]);
  assert.equal(place.counts.tickets, 1);
  assert.deepEqual(Object.keys(place.counts), KINDS);
  for (const route of ["admin/users/usr_nobody", "admin/workspaces/ws_none", "admin/workspaces/ws_none/content?kind=notes", `admin/workspaces/${workspace}/content?kind=users`, `admin/workspaces/${workspace}/content?kind=constructor`]) {
    assert.equal((await read(relay, route)).status, 404, route);
  }
});

test("every kind of content can be read, and only that workspace's", async () => {
  const { relay, workspace, work } = await setup();
  const own = (await read(relay, "me")).body.workspace.id;
  for (const kind of KINDS) {
    const { status, body } = await read(relay, `admin/workspaces/${workspace}/content?kind=${kind}`);
    assert.equal(status, 200, kind);
    assert.ok(body.rows.length > 0, kind);
    const counts = (await read(relay, `admin/workspaces/${workspace}`)).body.counts;
    assert.equal(body.total, counts[kind], kind);
    for (const row of body.rows) assert.deepEqual(Object.keys(row), ["id", "title", "meta", "body", "at"], kind);
  }
  const rows = async (kind: string, id = workspace) => (await read(relay, `admin/workspaces/${id}/content?kind=${kind}`)).body.rows;
  assert.deepEqual((await rows("tickets")).map((row: any) => [row.id, row.title, row.body]), [[work, "Fix 100% of search", "The body"]]);
  assert.match((await rows("handoffs"))[0].body, /Half done[\s\S]*Finish it/);
  for (const kind of ["projects", "tickets", "handoffs", "comments", "notes", "invites"]) assert.deepEqual(await rows(kind, own), [], kind);
});

test("before the date people were told, no content leaves the server, not even a computer's name", async () => {
  const { relay, sam, workspace } = await setup(opensAt - 1);
  for (const kind of KINDS) assert.equal((await read(relay, `admin/workspaces/${workspace}/content?kind=${kind}`)).status, 403, kind);
  const place = (await read(relay, `admin/workspaces/${workspace}`)).body;
  assert.equal(place.contentOpen, false);
  assert.equal(place.counts.tickets, 1);
  const seen = JSON.stringify([place, (await read(relay, `admin/users/${sam}`)).body, (await read(relay, "admin/overview")).body, (await read(relay, "admin/workspaces")).body]);
  for (const text of ["Fix 100%", "The body", "Half done", "A comment", "sams-laptop", "acme/app", "kim@example.com"]) assert.ok(!seen.includes(text), text);
});

test("no reply holds a sign-in secret", async () => {
  const { relay, sam, workspace, token } = await setup();
  const routes = ["admin/overview", "admin/users", `admin/users/${sam}`, "admin/workspaces", `admin/workspaces/${workspace}`, ...KINDS.map((kind) => `admin/workspaces/${workspace}/content?kind=${kind}`)];
  const { token_hash } = relay.sqlite.prepare("SELECT token_hash FROM api_tokens").get() as { token_hash: string };
  for (const route of routes) {
    const res = await relay.api(route);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/, route);
    const text = await res.text();
    for (const secret of ["gho_secret", "ghr_secret", "secret-invite", token_hash, token.token.slice(0, 10)]) assert.ok(!text.includes(secret), `${route}: ${secret}`);
  }
});

test("people are told where the site has an owner's area or is the hosted one, and the policy has the same date", async () => {
  const { relay } = await setup();
  assert.equal((await read(relay, "me")).body.ownerNotice, true);
  relay.env.RELAY_ADMIN_EMAIL = undefined;
  assert.equal((await read(relay, "me")).body.ownerNotice, false);
  relay.env.RELAY_HOSTED = "true";
  assert.equal((await read(relay, "me")).body.ownerNotice, true);
  const policy = readFileSync(new URL("../apps/web/src/legal/privacy.md", import.meta.url), "utf8");
  const day = new Date(adminContentFrom).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  assert.ok(policy.includes(`From ${day}`), day);
});
