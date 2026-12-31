import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startRelay } from "./support/relay.mts";
import type { FakeGithub } from "./support/relay.mts";

const { getDb } = await import("../apps/web/src/db/index.ts");
const { checkMerges, mergeMove } = await import("../apps/web/src/lib/merges.ts");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (hours: number) => Date.now() - hours * HOUR;
const sha = (letter: string) => letter.repeat(40);

type Pull = FakeGithub["pulls"][number];
type Left = { branch?: string; commit?: string; remaining?: string[]; hours?: number };

/** Sam is signed in with GitHub (token gho_1) and has the project App, whose repo is acme/app. */
async function setup() {
  const relay = startRelay();
  await relay.signIn();
  const { token } = await relay.token();
  await relay.addProject();
  const all = (sql: string, ...values: any[]) => relay.sqlite.prepare(sql).all(...values) as any[];
  const run = (sql: string, ...values: any[]) => void relay.sqlite.prepare(sql).run(...values);
  const row = (id: string) => all("SELECT * FROM work_items WHERE id = ?", id)[0];
  const project = (slug = "app") => all("SELECT * FROM projects WHERE slug = ?", slug)[0];
  const workspaceId = project().workspace_id as string;
  const userId = relay.user().id as string;

  // Every turn taken or given back, so one that was taken for nothing shows too.
  relay.sqlite.exec(`CREATE TABLE turns (slug TEXT);
    CREATE TRIGGER turn AFTER UPDATE OF merges_checked_at ON projects BEGIN INSERT INTO turns VALUES (NEW.slug); END`);
  const turns = () => all("SELECT DISTINCT slug FROM turns").map((one) => one.slug);

  // A ticket made 10 hours ago.
  const make = async (status = "active", slug = "app") => {
    const { data } = await relay.call(token, "create_work", { project: slug, type: "task", title: "Ticket", status });
    run("UPDATE work_items SET created_at = ? WHERE id = ?", ago(10), data.id);
    return data.id as string;
  };
  const handOff = async (id: string, { branch, commit, remaining = [], hours = 5 }: Left = {}) => {
    await relay.call(token, "leave_handoff", { id, summary: "Stopped", remaining, gitBranch: branch, gitCommit: commit });
    run("UPDATE handoffs SET created_at = ? WHERE rowid = (SELECT max(rowid) FROM handoffs WHERE work_item_id = ?)", ago(hours), id);
  };
  const ticket = async (left: Left & { status?: string; project?: string } = {}) => {
    const id = await make(left.status, left.project);
    await handOff(id, { branch: "feature", ...left });
    return id;
  };
  const session = (id: string, workId: string, status = "active") =>
    run(
      `INSERT INTO sessions (id, workspace_id, project_id, work_item_id, actor_type, actor_name, status, started_at)
       VALUES (?, ?, (SELECT project_id FROM work_items WHERE id = ?), ?, 'agent', 'Codex', ?, ?)`,
      id, workspaceId, workId, workId, status, ago(8),
    );
  const checkpoint = (sessionId: string, branch: string, commit: string, hours: number) =>
    run(
      "INSERT INTO checkpoints (session_id, workspace_id, git_branch, git_commit, subject, updated_at) VALUES (?, ?, ?, ?, 'Work', ?)",
      sessionId, workspaceId, branch, commit, ago(hours),
    );
  // Another person who linked GitHub, in this workspace unless told otherwise.
  const member = (name: string, workspace = workspaceId) => {
    run("INSERT INTO users (id, email, name, github_access_token, created_at) VALUES (?, ?, ?, ?, 1)", name, `${name}@example.com`, name, `gho_${name}`);
    run("INSERT INTO members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)", `mem_${name}`, workspace, name, Date.now());
    relay.github.access.add(`gho_${name}`);
  };
  const merge = (values: Partial<Pull> = {}) =>
    void relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: new Date(ago(2)).toISOString(), commits: [sha("a")], ...values });

  const open = async (path = "repos/app") => {
    const res = await relay.api(path);
    await relay.settled();
    assert.equal(res.status, 200);
    return (await res.json()) as any;
  };
  const passTurn = () => run("UPDATE projects SET merges_checked_at = merges_checked_at - ?", 2 * MINUTE + 1);
  const openLater = (path?: string) => {
    passTurn();
    return open(path);
  };
  const patch = async (body: unknown, slug = "app") => {
    const res = await relay.api(`repos/${slug}`, { method: "PATCH", body });
    await relay.settled();
    return res.status;
  };
  const check = async (when?: "at once") => checkMerges(await getDb(relay.env.DB as D1Database), workspaceId, userId, [project().id], when);
  // Runs `change` right before the app's next statement that matches.
  const rightBefore = (statement: RegExp, change: () => void) => {
    const db = relay.env.DB as { prepare: (sql: string) => unknown };
    const { prepare } = db;
    db.prepare = (sql) => {
      if (statement.test(sql)) {
        db.prepare = prepare;
        change();
      }
      return prepare(sql);
    };
  };
  const moves = (id: string) => all("SELECT actor_name, body FROM activity WHERE work_item_id = ? AND kind = 'status' ORDER BY rowid", id).map((one) => `${one.actor_name}: ${one.body}`);
  // Tokens the repo itself was asked for with, one for each access tried.
  const tried = () => relay.github.synced.filter((_, i) => relay.github.requests.filter((path) => path.startsWith("/repos/"))[i] === "/repos/acme/app");
  return {
    relay, github: relay.github, token, all, run, row, project, workspaceId, make, handOff, ticket, session, checkpoint, member, merge,
    open, passTurn, openLater, patch, check, rightBefore, moves, tried, turns,
  };
}

function hushErrors(t: TestContext) {
  const logged: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => void logged.push(args.map(String).join(" ")));
  return logged;
}

test("what a merge does to a ticket", () => {
  const free = { held: false, todosLeft: 0, remaining: [] as string[] | null, releases: null as "yes" | "no" | null, acted: null as "built" | "released" | null };
  const yes = { ...free, releases: "yes" as const };
  const no = { ...free, releases: "no" as const };
  const cases: Array<[string, Partial<typeof free>, "built" | "released" | null]> = [
    ["active", free, "built"],
    ["active", no, "built"],
    ["active", yes, "released"],
    ["active", { ...yes, held: true }, null],
    ["active", { ...yes, todosLeft: 2 }, null],
    ["active", { ...yes, remaining: ["Deploy"] }, null],
    ["active", { ...yes, remaining: null }, null],
    ["active", { ...yes, acted: "built" }, null],
    ["active", { ...yes, acted: "released" }, null],
    ["built", { ...yes, remaining: ["Deploy"] }, "released"],
    ["built", { ...yes, remaining: ["Deploy"], acted: "built" }, "released"],
    ["built", { ...yes, held: true }, null],
    ["built", { ...yes, acted: "released" }, null],
    ["built", free, null],
    ["built", no, null],
    ["built", { ...no, acted: "built" }, null],
    ["blocked", yes, null],
    ["next", yes, null],
    ["inbox", yes, null],
  ];
  for (const [status, values, expected] of cases) {
    assert.equal(mergeMove({ ...free, ...values, status }), expected, `${status} ${JSON.stringify(values)}`);
  }
});

test("the project page replies before GitHub answers, then the ticket moves", async () => {
  const { relay, row, ticket, merge, moves, all } = await setup();
  const id = await ticket();
  merge();
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    await held;
    return relay.github.fetch(input, init);
  }) as typeof fetch;

  const res = await relay.api("repos/app");
  assert.equal(((await res.json()) as any).items[0].status, "active");
  assert.equal(relay.github.requests.filter((path) => path.startsWith("/repos/")).length, 0);
  answer();
  await relay.settled();

  const { status, merged_at, merged_pr, merged_url, merge_acted } = row(id);
  assert.deepEqual({ status, merged_pr, merged_url, merge_acted }, {
    status: "built", merged_pr: 34, merged_url: "https://github.com/acme/app/pull/34", merge_acted: "built",
  });
  assert.equal(merged_at, Date.parse(relay.github.pulls[0].mergedAt!));
  assert.deepEqual(moves(id), ["Merge of PR 34: Moved to built"]);
  assert.equal(all("SELECT * FROM comments").length + all("SELECT * FROM notifications").length, 0);
});

test("a commit on main without a pull request releases as Merge to main", async () => {
  const { github, row, ticket, patch, open, moves } = await setup();
  const id = await ticket({ status: "built", branch: "main", commit: sha("c") });
  github.commits[sha("c")] = { date: new Date(ago(6)).toISOString(), onMain: true };
  await open();
  assert.equal(row(id).status, "built");
  assert.equal(row(id).merged_pr, null);
  assert.equal(row(id).merged_url, `https://github.com/acme/app/commit/${sha("c")}`);
  await patch({ mergeReleases: "yes" });
  assert.equal(row(id).status, "released");
  assert.deepEqual(moves(id), ["Merge to main: Moved to released"]);
});

test("a held ticket shows its merge and stays active", async () => {
  const { row, ticket, session, merge, open, moves } = await setup();
  const id = await ticket();
  session("ses_1", id);
  merge();
  await open();
  assert.equal(row(id).status, "active");
  assert.equal(row(id).merged_pr, 34);
  assert.equal(row(id).merge_acted, null);
  assert.deepEqual(moves(id), []);
});

test("a person can move a merged ticket back", async () => {
  const { relay, row, ticket, merge, open, openLater, moves } = await setup();
  const id = await ticket();
  merge();
  await open();
  assert.equal(row(id).status, "built");
  await relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } });
  await openLater();
  assert.equal(row(id).status, "active");
  merge({ number: 35, mergedAt: new Date(ago(1)).toISOString() });
  await openLater();
  assert.equal(row(id).status, "built");
  assert.equal(row(id).merged_pr, 35);
  assert.deepEqual(moves(id), ["Merge of PR 34: Moved to built", "Sam: Moved to active", "Merge of PR 35: Moved to built"]);
});

test("a person's move back stands when the merge was only recorded", async () => {
  const { relay, token, row, handOff, make, merge, patch, open, openLater, moves } = await setup();
  const id = await make();
  await handOff(id, { branch: "feature" });
  await relay.call(token, "mark_built", { id });
  merge();
  await open();
  assert.deepEqual([row(id).status, row(id).merged_pr, row(id).merge_acted], ["built", 34, null]);
  await relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } });
  await openLater();
  assert.equal(row(id).status, "active");
  // Built again, it can still be released.
  await relay.call(token, "mark_built", { id });
  await patch({ mergeReleases: "yes" });
  assert.equal(row(id).status, "released");
  assert.deepEqual(moves(id), ["Sam: Moved to active", "Merge of PR 34: Moved to released"]);
});

test("a built ticket claimed again isn't finished by the merge it already had", async () => {
  const { relay, token, row, handOff, ticket, merge, open, openLater } = await setup();
  const id = await ticket({ status: "built" });
  merge();
  await open();
  await relay.call(token, "claim_work", { id });
  assert.equal(row(id).status, "active");
  await handOff(id, { branch: "feature" });
  await openLater();
  assert.deepEqual([row(id).status, row(id).merge_acted], ["active", "built"]);
});

test("a ticket taken back stays, also when a later merge wasn't on record yet", async () => {
  for (const how of ["the app", "claim_work"]) {
    const { relay, token, row, handOff, ticket, merge, open, openLater } = await setup();
    const id = await ticket({ status: "built" });
    merge();
    await open();
    // On record, so nobody asks GitHub about this one.
    merge({ number: 35, mergedAt: new Date(ago(1)).toISOString() });
    await openLater();
    assert.equal(row(id).merged_pr, 34);
    if (how === "the app") await relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } });
    else {
      await relay.call(token, "claim_work", { id });
      await handOff(id, { branch: "feature", commit: sha("a"), hours: 0 });
    }
    await openLater();
    await openLater();
    assert.deepEqual([row(id).status, row(id).merged_pr, row(id).merge_acted], ["active", 35, "built"], how);
    merge({ number: 36, mergedAt: new Date(Date.now() + 1000).toISOString() });
    await openLater();
    assert.deepEqual([row(id).status, row(id).merged_pr], ["built", 36], how);
  }
});

test("a ticket released by hand and set back to built isn't released again", async () => {
  const { relay, row, ticket, merge, patch, open } = await setup();
  const id = await ticket({ status: "built" });
  merge();
  await open();
  for (const status of ["released", "built"]) await relay.api(`work/${id}`, { method: "PATCH", body: { status } });
  await patch({ mergeReleases: "yes" });
  assert.deepEqual([row(id).status, row(id).merge_acted], ["built", "released"]);
});

test("every way out of built or released uses up the recorded merge", async () => {
  const { relay, token, run, row, make } = await setup();
  const app = (path: string, method: string, body: unknown) => (id: string) => relay.api(`work/${id}${path}`, { method, body });
  const agent = (name: string, args: Record<string, unknown> = {}) => (id: string) => relay.call(token, name, { id, ...args });
  const writers: Array<[string, string, (id: string) => Promise<unknown>]> = [
    ["the app", "active", app("", "PATCH", { status: "active" })],
    ["the app's claim", "active", app("/claim", "POST", {})],
    ["the app's handoff", "next", app("/handoff", "POST", { summary: "S", status: "next" })],
    ["update_work", "next", agent("update_work", { status: "next" })],
    ["claim_work", "active", agent("claim_work")],
    ["leave_handoff", "blocked", agent("leave_handoff", { summary: "S", blockers: ["Key"] })],
    ["block_work", "blocked", agent("block_work", { reason: "Key" })],
  ];
  const left = async (from: string, merged: boolean, acted: string | null, write: (id: string) => Promise<unknown>) => {
    const id = await make(from);
    if (merged) run("UPDATE work_items SET merged_at = 5, merged_pr = 34, merged_url = 'x', merge_acted = ? WHERE id = ?", acted, id);
    await write(id);
    return [row(id).status, row(id).merge_acted];
  };
  for (const [name, to, write] of writers) {
    assert.deepEqual(await left("built", true, null, write), [to, "built"], name);
    assert.deepEqual(await left("released", true, "built", write), [to, "released"], name);
    assert.deepEqual(await left("built", true, "released", write), [to, "released"], name);
    assert.deepEqual(await left("inbox", true, null, write), [to, null], name);
    assert.deepEqual(await left("built", false, null, write), [to, null], name);
  }
  const markBuilt = async (id: string) => {
    await relay.call(token, "leave_handoff", { id, summary: "S" });
    await relay.call(token, "mark_built", { id });
  };
  assert.deepEqual(await left("released", true, null, markBuilt), ["released", null]);
  assert.deepEqual(await left("built", true, null, markBuilt), ["built", null]);
  assert.deepEqual(await left("built", true, null, app("", "PATCH", { title: "Renamed" })), ["built", null]);
});

test("mark_built leaves a ticket that was just released where it is", async () => {
  const { relay, token, row, make, merge, patch, open, openLater, moves } = await setup();
  await patch({ mergeReleases: "yes" });
  const id = await make("next");
  await relay.call(token, "claim_work", { id });
  merge();
  // The agent's two calls, with a check between them.
  await relay.call(token, "leave_handoff", { id, summary: "Merged it", nextAction: "None", gitBranch: "feature", gitCommit: sha("a") });
  await open();
  assert.equal(row(id).status, "released");
  assert.equal((await relay.call(token, "mark_built", { id })).data.status, "released");
  await openLater();
  assert.deepEqual([row(id).status, row(id).merge_acted], ["released", "released"]);
  assert.deepEqual(moves(id), ["Merge of PR 34: Moved to released"]);
  // Claimed again, there is new work to mark built.
  await relay.call(token, "claim_work", { id });
  assert.equal((await relay.call(token, "mark_built", { id })).data.status, "built");
  assert.equal(row(id).status, "built");
});

test("mark_built sees a release that lands while it runs", async () => {
  const { relay, token, run, row, ticket, rightBefore } = await setup();
  const id = await ticket();
  rightBefore(/^update "work_items"/, () => run("UPDATE work_items SET status = 'released', merged_at = 5, merge_acted = NULL WHERE id = ?", id));
  assert.equal((await relay.call(token, "mark_built", { id })).data.status, "released");
  assert.deepEqual([row(id).status, row(id).merge_acted], ["released", null]);
});

test("a handoff without a status leaves alone a release that lands while it is saved", async () => {
  const { relay, token, run, row, ticket, rightBefore } = await setup();
  const leave: Record<string, (id: string, more?: object) => Promise<string>> = {
    leave_handoff: async (id, more) => (await relay.call(token, "leave_handoff", { id, summary: "S", ...more })).data.status,
    "the app's handoff": async (id, more) => {
      assert.equal((await relay.api(`work/${id}/handoff`, { method: "POST", body: { summary: "S", ...more } })).status, 201);
      return row(id).status;
    },
  };
  for (const [name, send] of Object.entries(leave)) {
    const id = await ticket({ status: "built" });
    run("UPDATE work_items SET updated_at = 1 WHERE id = ?", id);
    rightBefore(/^update "work_items"/, () => run("UPDATE work_items SET status = 'released', merged_at = 5, merge_acted = 'built' WHERE id = ?", id));
    assert.equal(await send(id), "released", name);
    assert.deepEqual([row(id).status, row(id).merge_acted], ["released", "built"], name);
    assert.ok(row(id).updated_at > 1, name);
    // A status that was given, or that blockers decide, is still written.
    assert.equal(await send(id, { status: "next" }), "next", name);
    assert.equal(await send(id, { blockers: ["Key"] }), "blocked", name);
  }
});

test("a merge and a person's edit at the same moment both stay", async () => {
  const { relay, run, row, ticket, merge, patch, open, rightBefore, moves, all } = await setup();
  await patch({ mergeReleases: "yes" });
  const id = await ticket({ status: "built" });
  merge();
  rightBefore(/^update "work_items"/, () => run("UPDATE work_items SET title = 'New', body = 'Typed', priority = 'high', assignee_id = 'ann', type = 'issue' WHERE id = ?", id));
  await open();
  const { status, title, body, priority, assignee_id, type } = row(id);
  assert.deepEqual({ status, title, body, priority, assignee_id, type }, { status: "released", title: "New", body: "Typed", priority: "high", assignee_id: "ann", type: "issue" });

  run("UPDATE work_items SET status = 'built', merge_acted = 'built' WHERE id = ?", id);
  rightBefore(/^update "work_items"/, () => run("UPDATE work_items SET status = 'released', merge_acted = 'released', body = 'Newer' WHERE id = ?", id));
  await relay.api(`work/${id}`, { method: "PATCH", body: { title: "Renamed", assigneeId: null } });
  assert.deepEqual([row(id).title, row(id).assignee_id, row(id).status, row(id).merge_acted, row(id).body], ["Renamed", null, "released", "released", "Newer"]);
  assert.deepEqual(moves(id), ["Merge of PR 34: Moved to released"]);
  assert.equal(all("SELECT body FROM activity WHERE work_item_id = ? AND kind = 'assign'", id)[0].body, "Unassigned");
});

test("renaming the repo doesn't make an old merge look new", async () => {
  const { relay, github, row, ticket, merge, patch, open, openLater } = await setup();
  const byPull = await ticket();
  const byCommit = await ticket({ status: "built", branch: "main", commit: sha("c") });
  merge();
  github.commits[sha("c")] = { date: new Date(ago(6)).toISOString(), onMain: true };
  await patch({ mergeReleases: "yes" });
  assert.deepEqual([row(byPull).status, row(byCommit).status], ["released", "released"]);
  await relay.api(`work/${byPull}`, { method: "PATCH", body: { status: "active" } });
  await relay.api(`work/${byCommit}`, { method: "PATCH", body: { status: "built" } });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const res = await github.fetch(input, init);
    return new Response((await res.text()).replaceAll("github.com/acme/app/", "github.com/acme/renamed/"), res);
  }) as typeof fetch;
  await openLater();
  assert.deepEqual([row(byPull).status, row(byCommit).status], ["active", "built"]);
  assert.equal(row(byPull).merged_url, "https://github.com/acme/renamed/pull/34");
  assert.equal(row(byCommit).merged_url, `https://github.com/acme/renamed/commit/${sha("c")}`);
  // Another commit on main is another merge.
  github.commits[sha("e")] = { date: new Date(ago(4)).toISOString(), onMain: true };
  await relay.call((await relay.token()).token, "leave_handoff", { id: byCommit, summary: "S", gitBranch: "main", gitCommit: sha("e") });
  await openLater();
  assert.equal(row(byCommit).status, "released");
});

test("a pull request with the same number, or merged at the same time, can be another merge", async () => {
  for (const change of [{ mergedAt: new Date(ago(1)).toISOString() }, { number: 35 }]) {
    const { relay, github, row, ticket, merge, open, openLater } = await setup();
    const id = await ticket();
    merge();
    await open();
    await relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } });
    await openLater();
    github.pulls = [{ ...github.pulls[0], ...change }];
    await openLater();
    assert.equal(row(id).status, "built", JSON.stringify(change));
  }
});

test("a merge that stops counting is cleared, unless it moved the ticket", async () => {
  const { relay, row, handOff, ticket, merge, open, openLater } = await setup();
  const moved = await ticket();
  const waiting = await ticket({ branch: "other", remaining: ["Deploy"] });
  merge();
  merge({ number: 36, branch: "other" });
  await open();
  assert.equal(row(waiting).merged_pr, 36);
  await relay.api(`work/${moved}`, { method: "PATCH", body: { status: "active" } });
  // Newer work that neither pull request holds.
  await handOff(moved, { branch: "feature", commit: sha("d"), hours: 1 });
  await handOff(waiting, { branch: "other", commit: sha("e"), hours: 1 });
  await openLater();
  assert.deepEqual([row(waiting).merged_at, row(waiting).merged_pr, row(waiting).merged_url], [null, null, null]);
  assert.equal(row(moved).merged_pr, 34);
  assert.equal(row(moved).merge_acted, "built");
  // The first merge counts again, and is still the one that already moved it.
  await handOff(moved, { branch: "feature", commit: sha("a"), hours: 0.5 });
  await openLater();
  assert.equal(row(moved).status, "active");
});

test("a merge on record isn't asked about again, and Yes still releases its ticket", async () => {
  const { github, row, ticket, merge, open, openLater, patch, turns, run, moves } = await setup();
  const id = await ticket({ status: "built" });
  const onMain = await ticket({ status: "built", branch: "main", commit: sha("c") });
  const waiting = await ticket({ branch: "other", remaining: ["Deploy"] });
  merge();
  merge({ number: 36, branch: "other" });
  github.commits[sha("c")] = { date: new Date(ago(6)).toISOString(), onMain: true };
  await open();
  const asked = github.requests.length;
  run("DELETE FROM turns");
  await openLater();
  await openLater();
  assert.equal(github.requests.length, asked);
  // The turn is used all the same, or every refresh would read the tickets.
  assert.deepEqual(turns(), ["app"]);
  await patch({ mergeReleases: "yes" });
  assert.equal(github.requests.length, asked);
  assert.deepEqual([id, onMain, waiting].map((one) => row(one).status), ["released", "released", "active"]);
  assert.deepEqual([...moves(id), ...moves(onMain)], ["Merge of PR 34: Moved to released", "Merge to main: Moved to released"]);
});

test("a merge on record moves its ticket when nothing holds it back any more", async () => {
  const { relay, github, run, row, ticket, merge, open, openLater } = await setup();
  const id = await ticket();
  merge();
  run("UPDATE projects SET merge_releases = 'yes'");
  run("INSERT INTO sessions (id, workspace_id, project_id, work_item_id, actor_type, actor_name, status, started_at) SELECT 'ses_1', workspace_id, project_id, id, 'agent', 'Codex', 'active', 1 FROM work_items WHERE id = ?", id);
  await open();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", 34]);
  const asked = github.requests.length;
  run("UPDATE sessions SET status = 'ended'");
  await openLater();
  assert.equal(row(id).status, "released");
  assert.equal(github.requests.length, asked);
  // A person takes it back: only a newer merge can move it now, so GitHub is asked.
  await relay.api(`work/${id}`, { method: "PATCH", body: { status: "active" } });
  await openLater();
  assert.equal(row(id).status, "active");
  merge({ number: 35, mergedAt: new Date(ago(1)).toISOString() });
  await openLater();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["released", 35]);
});

test("whatever can change a recorded merge has GitHub asked again", async () => {
  type Kit = Awaited<ReturnType<typeof setup>>;
  const changes: Record<string, [(kit: Kit, id: string) => unknown, number | null]> = {
    "a new handoff": [({ handOff }, id) => handOff(id, { branch: "feature", commit: sha("d"), hours: 1 }), null],
    "a new handoff that names the merged commit": [({ handOff }, id) => handOff(id, { branch: "feature", commit: sha("a"), hours: 1 }), 34],
    "another branch": [({ handOff }, id) => handOff(id, { branch: "other", hours: 1 }), null],
    "a new commit": [({ session, checkpoint }, id) => (session("ses_1", id, "ended"), checkpoint("ses_1", "feature", sha("d"), 1)), null],
    "another ticket on the branch": [({ ticket }) => ticket({ status: "next" }), null],
    "another repo": [({ patch }) => patch({ repoUrl: "https://github.com/acme/other" }), null],
  };
  for (const [what, [change, pr]] of Object.entries(changes)) {
    const kit = await setup();
    const { github, row, ticket, merge, open, openLater, patch } = kit;
    const id = await ticket({ status: "built" });
    merge();
    await open();
    assert.equal(row(id).merged_pr, 34);
    await change(kit, id);
    // Another repo has none of these pull requests.
    if (what === "another repo") github.pulls = [];
    globalThis.fetch = ((input: string, init?: RequestInit) => github.fetch(input.replace("repos/acme/other", "repos/acme/app"), init)) as typeof fetch;
    const asked = github.requests.length;
    await openLater();
    assert.ok(github.requests.length > asked, what);
    assert.equal(row(id).merged_pr, pr, what);
    await patch({ mergeReleases: "yes" });
    assert.equal(row(id).status, pr ? "released" : "built", what);
  }
});

test("a project that lost and regained access says so, even when every merge is on record", async () => {
  const { github, row, project, ticket, merge, open, openLater, patch, run } = await setup();
  const id = await ticket({ status: "built" });
  merge();
  await open();
  const unseen = await ticket({ status: "built", branch: "two" });
  github.readers = new Set();
  await openLater();
  run("UPDATE work_items SET status = 'dropped' WHERE id = ?", unseen);
  await openLater();
  assert.equal(project().merges_problem, "no_access");
  github.readers = null;
  await openLater();
  assert.equal(project().merges_problem, null);
  // Without access, Yes still releases what is on record.
  run("UPDATE projects SET merges_problem = 'no_access'");
  github.readers = new Set();
  await patch({ mergeReleases: "yes" });
  assert.equal(row(id).status, "released");
});

test("a merge that no longer counts for a ticket it moved doesn't release it", async () => {
  const { row, handOff, ticket, merge, open, openLater, patch } = await setup();
  const id = await ticket();
  merge();
  await open();
  assert.deepEqual([row(id).status, row(id).merge_acted], ["built", "built"]);
  await handOff(id, { branch: "feature", commit: sha("d"), hours: 1 });
  await openLater();
  await patch({ mergeReleases: "yes" });
  await openLater();
  assert.equal(row(id).status, "built");
});

test("a page asks GitHub at most every 2 minutes", async () => {
  const { github, ticket, open, openLater } = await setup();
  await ticket();
  await open();
  const once = github.requests.length;
  assert.ok(once > 0);
  await open();
  assert.equal(github.requests.length, once);
  await openLater();
  assert.ok(github.requests.length > once);
});

test("two pages opened at the same moment ask GitHub once", async () => {
  const { tried, ticket, check } = await setup();
  await ticket();
  // Both read the project before either takes the turn.
  await Promise.all([check(), check()]);
  assert.equal(tried().length, 1);
});

test("a project whose open work has no branch yet uses its turn too, or every refresh would read the handoffs", async () => {
  const { relay, github, row, project, make, handOff, merge, open, openLater, patch, turns } = await setup();
  const asked = github.requests.length;
  const early = await make("active");
  await handOff(await make("built"));
  /** How many times the check's reads of the handoffs are among what a page asks. */
  const reads = async (page: () => Promise<unknown>) => {
    const from = relay.sql().length;
    await page();
    return relay.sql().slice(from).filter((sql) => /from "handoffs" inner join "work_items"/.test(sql)).length;
  };
  assert.deepEqual([await reads(open), await reads(open), await reads(() => open("home"))], [1, 0, 0]);
  assert.deepEqual([turns(), github.requests.length], [["app"], asked]);

  // The branch comes within those 2 minutes, and is asked about when they are over.
  await handOff(early, { branch: "feature" });
  merge();
  await open();
  assert.deepEqual([row(early).status, github.requests.length], ["active", asked]);
  assert.equal(await reads(openLater), 1);
  assert.deepEqual([row(early).status, row(early).merged_pr], ["built", 34]);

  // An answer goes for the merge on record, whoever has the turn.
  const until = project().merges_checked_at;
  await patch({ mergeReleases: "yes" });
  assert.deepEqual([row(early).status, project().merges_checked_at], ["released", until]);
});

test("a project without open work makes no request and keeps its turn", async () => {
  const { relay, github, token, run, project, ticket, open, turns } = await setup();
  const asked = github.requests.length;
  for (const status of ["inbox", "next", "blocked", "released", "dropped"]) await ticket({ status });
  await open();

  await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://gitlab.com/acme/docs" });
  await ticket({ project: "docs" });
  await open("repos/docs");
  run("UPDATE projects SET repo_url = NULL WHERE slug = 'docs'");
  await open("repos/docs");
  assert.equal(github.requests.length, asked);
  assert.deepEqual(turns(), []);

  await ticket();
  await open();
  assert.ok(project().merges_checked_at);
});

test("another member's GitHub access is used", async () => {
  const { relay, github, row, member, ticket, merge, open, tried } = await setup();
  const id = await ticket();
  merge();
  relay.setUser({ github_access_token: null });
  member("ann");
  github.readers = new Set(["gho_ann"]);
  await open();
  assert.equal(row(id).status, "built");
  assert.deepEqual(tried(), ["gho_ann"]);
});

test("without access nothing moves and the project says so, until access works", async () => {
  const { github, row, project, ticket, merge, open, openLater } = await setup();
  const id = await ticket();
  merge();
  github.readers = new Set();
  await open();
  assert.equal(row(id).status, "active");
  assert.equal(row(id).merge_checked_at, null);
  assert.equal(project().merges_problem, "no_access");
  const asked = github.requests.length;
  assert.equal((await open()).repo.mergesProblem, "no_access");
  assert.equal(github.requests.length, asked);
  github.readers = null;
  await openLater();
  assert.equal(row(id).status, "built");
  assert.equal(project().merges_problem, null);
});

test("the viewer is asked first, then two others, then nobody's token", async () => {
  const { github, member, ticket, open, tried } = await setup();
  await ticket();
  for (const name of ["ann", "bob", "cid"]) member(name);
  github.readers = new Set();
  await open();
  assert.deepEqual(tried(), ["gho_1", "gho_ann", "gho_bob", null]);
});

test("the server's own token is for self-hosting only", async () => {
  for (const [settings, expected] of [
    [{}, "gho_server"],
    [{ RELAY_HOSTED: "true" }, null],
    [{ PUBLIC_PADDLE_CLIENT_TOKEN: "t", PADDLE_PRICE_ID: "m", PADDLE_YEARLY_PRICE_ID: "y" }, null],
  ] as const) {
    const { relay, github, ticket, open, tried } = await setup();
    await ticket();
    relay.setUser({ github_access_token: null });
    Object.assign(relay.env, { GITHUB_TOKEN: "gho_server", ...settings });
    github.access.add("gho_server");
    await open();
    assert.deepEqual(tried(), [expected]);
    assert.ok(github.synced.every((token) => token === expected));
    // The project's GitHub tab still uses it.
    github.synced.length = 0;
    await relay.sync();
    assert.ok(github.synced.length && github.synced.every((token) => token === "gho_server"));
  }
});

test("the token of someone who left, or never joined, isn't used", async () => {
  const { github, run, member, ticket, open, tried } = await setup();
  await ticket();
  member("ann");
  run("DELETE FROM members WHERE user_id = 'ann'");
  member("eve", "ws_other");
  github.readers = new Set(["gho_ann", "gho_eve"]);
  await open();
  assert.deepEqual(tried(), ["gho_1", null]);
});

test("a viewer who has to sign in to GitHub again is passed over", async () => {
  const { relay, row, member, ticket, merge, open, tried } = await setup();
  const id = await ticket();
  merge();
  relay.setUser({ github_token_expires_at: ago(1), github_refresh_token: null });
  member("ann");
  await open();
  assert.equal(row(id).status, "built");
  assert.deepEqual(tried(), ["gho_ann"]);
});

test("when an access is refused partway, the next one is asked only about the rest", async () => {
  for (const status of [401, 403]) {
    const { relay, github, row, member, ticket, merge, open } = await setup();
    const one = await ticket({ branch: "one" });
    const two = await ticket({ branch: "two" });
    merge({ branch: "one" });
    merge({ number: 35, branch: "two" });
    member("ann");
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const viewer = new Headers(init?.headers).get("authorization") === "Bearer gho_1";
      github.failing = viewer ? { part: "acme%3Atwo", status } : null;
      return relay.github.fetch(input, init);
    }) as typeof fetch;
    await open();
    assert.deepEqual([row(one).status, row(two).status], ["built", "built"]);
    assert.equal(github.requests.filter((path) => path.includes("acme%3Aone")).length, 1);
  }
});

test("tickets answered before every access was refused are saved, and that isn't no access", async () => {
  const { github, row, project, ticket, merge, open } = await setup();
  const one = await ticket({ branch: "one" });
  const two = await ticket({ branch: "two" });
  merge({ branch: "one" });
  github.failing = { part: "acme%3Atwo", status: 403 };
  await open();
  assert.equal(row(one).status, "built");
  assert.equal(row(two).merge_checked_at, null);
  assert.equal(project().merges_problem, null);
  assert.ok(project().merges_checked_at);
});

test("Yes releases every built ticket whose merge still counts, in that project only", async () => {
  const { relay, token, github, row, project, handOff, ticket, merge, patch, open, openLater, moves } = await setup();
  await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://github.com/acme/docs" });
  const [one, two, stale] = [await ticket({ status: "built" }), await ticket({ status: "built", branch: "two", remaining: ["Deploy"] }), await ticket({ status: "built", branch: "three" })];
  const elsewhere = await ticket({ status: "built", project: "docs" });
  merge();
  merge({ number: 35, branch: "two" });
  merge({ number: 36, branch: "three" });
  await open();
  assert.equal(row(stale).merged_pr, 36);
  assert.deepEqual(moves(one), []);
  await handOff(stale, { branch: "three", commit: sha("d"), hours: 1 });

  // Within the 2 minutes: Yes doesn't wait for them, but asks GitHub nothing.
  const before = project().merges_checked_at;
  const asked = github.requests.length;
  const res = await relay.api("repos/app", { method: "PATCH", body: { mergeReleases: "yes" } });
  assert.deepEqual([res.status, row(one).status], [200, "built"]);
  await relay.settled();
  assert.deepEqual([one, two, stale, elsewhere].map((id) => row(id).status), ["released", "released", "built", "built"]);
  assert.deepEqual(moves(one), ["Merge of PR 34: Moved to released"]);
  assert.deepEqual([project().merges_checked_at, github.requests.length], [before, asked]);
  await openLater();
  assert.deepEqual([row(stale).status, row(stale).merged_pr], ["built", null]);
  assert.equal(project("docs").merges_checked_at, null);
  assert.ok(github.requests.every((path) => !path.includes("acme/docs")));
});

test("Yes asks GitHub when the 2 minutes are over", async () => {
  const { row, ticket, merge, open, passTurn, patch } = await setup();
  const id = await ticket({ status: "built" });
  await open();
  merge();
  passTurn();
  await patch({ mergeReleases: "yes" });
  assert.equal(row(id).status, "released");
});

test("No, or asking again later, moves nothing", async () => {
  const { github, row, project, ticket, merge, patch, openLater } = await setup();
  const id = await ticket({ status: "built" });
  merge();
  const asked = github.requests.length;
  assert.equal(await patch({ mergeReleases: "no" }), 200);
  assert.equal(project().merge_releases, "no");
  assert.equal(github.requests.length, asked);
  await openLater();
  assert.equal(row(id).status, "built");
  assert.equal(await patch({ mergeReleases: null }), 200);
  assert.equal(project().merge_releases, null);
});

test("mergeReleases takes only yes, no and null, and a change without it leaves it alone", async () => {
  const { relay, token, project, patch } = await setup();
  await patch({ mergeReleases: "no" });
  for (const value of ["maybe", "", true, 1, ["yes"]]) assert.equal(await patch({ mergeReleases: value, name: "Changed" }), 400);
  assert.equal(project().name, "App");
  assert.equal(await patch({ description: "New" }), 200);
  assert.equal(project().merge_releases, "no");
  const { error } = await relay.call(token, "update_project", { project: "app", description: "Newer", mergeReleases: "yes" });
  assert.equal(error, undefined);
  assert.equal(project().merge_releases, "no");
});

test("while GitHub is down or fails, the page loads, nothing moves and it is asked again after 2 minutes", async (t) => {
  const logged = hushErrors(t);
  for (const status of [500, 429, 0]) {
    const { github, row, project, member, ticket, merge, open, openLater, tried } = await setup();
    const id = await ticket();
    merge();
    member("ann");
    github.failing = { part: "", status };
    await open();
    assert.deepEqual([row(id).status, row(id).merged_pr, row(id).merge_checked_at], ["active", null, null]);
    assert.equal(project().merges_problem, null);
    github.failing = null;
    await open();
    assert.deepEqual(tried(), ["gho_1"]);
    await openLater();
    assert.equal(row(id).status, "built");
  }
  assert.equal(logged.length, 3);
});

const LIMITS = [
  { status: 429 },
  { status: 403, headers: { "x-ratelimit-remaining": "0" } },
  { status: 403, headers: { "retry-after": "60" } },
];

test("a rate limit ends the whole check and says nothing about access", async (t) => {
  hushErrors(t);
  for (const limit of LIMITS) {
    for (const problem of [null, "no_access"]) {
      const { relay, token, github, run, project, member, ticket, open, tried, turns } = await setup();
      await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://github.com/acme/docs" });
      await ticket();
      await ticket({ project: "docs" });
      member("ann");
      run("UPDATE projects SET merges_problem = ?, merges_checked_at = 1 WHERE slug = 'app'", problem);
      run("UPDATE projects SET merges_checked_at = 2 WHERE slug = 'docs'");
      run("DELETE FROM turns");
      github.failing = { part: "", ...limit };
      await open("home");
      assert.deepEqual(tried(), ["gho_1"]);
      assert.equal(github.synced.length, 1);
      assert.equal(project().merges_problem, problem);
      assert.deepEqual(turns(), ["app"]);
    }
  }
});

test("when every member was refused, a rate limit on the try without a token still says no access", async (t) => {
  hushErrors(t);
  // What each try gets, by token. "none" is the try without one.
  const cases: Array<[string, Record<string, object>, { linked?: boolean; server?: boolean }, string | null]> = [
    ["both refused", { gho_1: { status: 404 }, gho_ann: { status: 403 }, none: LIMITS[1] }, {}, "no_access"],
    ["both refused, 429", { gho_1: { status: 401 }, gho_ann: { status: 404 }, none: LIMITS[0] }, {}, "no_access"],
    ["a member is limited", { gho_1: { status: 404 }, gho_ann: LIMITS[1], none: LIMITS[1] }, {}, null],
    ["nobody linked GitHub", { none: LIMITS[1] }, { linked: false }, null],
    ["the server's own token is limited", { gho_1: { status: 404 }, gho_ann: { status: 404 }, gho_server: LIMITS[1] }, { server: true }, null],
  ];
  for (const [what, answers, { linked = true, server = false }, expected] of cases) {
    const { relay, github, project, member, ticket, open, turns } = await setup();
    await ticket();
    if (linked) member("ann");
    else relay.setUser({ github_access_token: null });
    if (server) relay.env.GITHUB_TOKEN = "gho_server";
    const asked: string[] = [];
    globalThis.fetch = (async (_input: string, init?: RequestInit) => {
      const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "none";
      asked.push(token);
      return new Response("{}", answers[token]);
    }) as typeof fetch;
    await open();
    assert.equal(project().merges_problem, expected, what);
    assert.deepEqual(asked, what === "a member is limited" ? ["gho_1", "gho_ann"] : Object.keys(answers), what);
    assert.deepEqual([turns(), Boolean(project().merges_checked_at)], [["app"], true], what);
  }
});

test("a rate limit partway keeps the answers so far", async (t) => {
  hushErrors(t);
  const { github, run, row, project, member, ticket, merge, open } = await setup();
  const one = await ticket({ branch: "one" });
  const two = await ticket({ branch: "two" });
  merge({ branch: "one" });
  member("ann");
  run("UPDATE projects SET merges_problem = 'no_access'");
  github.failing = { part: "acme%3Atwo", ...LIMITS[1] };
  await open();
  assert.deepEqual([row(one).status, row(two).merge_checked_at, project().merges_problem], ["built", null, "no_access"]);
  assert.equal(github.synced.length, 3);
});

test("a 403 with requests left is a refusal, not a rate limit", async () => {
  const { github, project, member, ticket, open, tried } = await setup();
  await ticket();
  member("ann");
  github.failing = { part: "", status: 403, headers: { "x-ratelimit-remaining": "12" } };
  await open();
  assert.deepEqual(tried(), ["gho_1", "gho_ann", null]);
  assert.equal(project().merges_problem, "no_access");
});

test("answering again and again doesn't ask a GitHub that is rate limiting", async (t) => {
  hushErrors(t);
  const { github, row, ticket, merge, open, openLater, patch } = await setup();
  const recorded = await ticket({ status: "built" });
  merge();
  await open();
  const unseen = await ticket({ status: "built", branch: "two" });
  merge({ number: 35, branch: "two" });
  github.failing = { part: "", status: 429 };
  await openLater();
  const asked = github.requests.length;
  for (const mergeReleases of ["yes", "no", "yes", null, "yes"]) await patch({ mergeReleases });
  assert.equal(github.requests.length, asked);
  assert.deepEqual([row(recorded).status, row(unseen).status], ["released", "built"]);
});

test("when GitHub fails partway, only the answered tickets are written", async (t) => {
  hushErrors(t);
  const { github, run, row, project, ticket, merge, open } = await setup();
  const one = await ticket({ branch: "one" });
  const two = await ticket({ branch: "two" });
  run("UPDATE work_items SET merged_at = 5, merged_pr = 9, merged_url = 'old', merge_checked_at = 7 WHERE id = ?", two);
  merge({ branch: "one" });
  github.failing = { part: "acme%3Atwo", status: 500 };
  await open();
  assert.equal(row(one).status, "built");
  const { status, merged_at, merged_pr, merged_url, merge_checked_at } = row(two);
  assert.deepEqual([status, merged_at, merged_pr, merged_url, merge_checked_at], ["active", 5, 9, "old", 7]);
  assert.ok(project().merges_checked_at);
});

test("a check writes how it ended only while the turn is its own", async () => {
  const { github, run, project, ticket, open } = await setup();
  await ticket();
  github.readers = new Set();
  github.onSync = () => run("UPDATE projects SET merges_checked_at = 123");
  await open();
  assert.deepEqual([project().merges_checked_at, project().merges_problem], [123, null]);
});

test("a check whose time ran out before its first request gives its turn back", async (t) => {
  const { relay, github, project, ticket, open, tried, turns } = await setup();
  await ticket();
  relay.setUser({ github_token_expires_at: ago(1) });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const res = await github.fetch(input, init);
    if (input.startsWith("https://github.com/login")) t.mock.timers.tick(15_000);
    return res;
  }) as typeof fetch;
  await open();
  assert.equal(github.renewals.length, 1);
  assert.deepEqual([tried(), turns(), project().merges_checked_at], [[], ["app"], null]);
});

test("a ticket that changed while GitHub was asked is left for the next check", async () => {
  const changes: Record<string, (kit: Awaited<ReturnType<typeof setup>>, id: string) => void> = {
    "a session claimed it": ({ session }, id) => session("ses_new", id),
    "its status": ({ run }, id) => run("UPDATE work_items SET status = 'blocked' WHERE id = ?", id),
    "a new handoff": ({ run }, id) =>
      run("INSERT INTO handoffs (id, work_item_id, summary, remaining, git_branch, created_at) VALUES ('hnd_new', ?, 'More', '[]', 'feature', ?)", id, ago(4)),
    "a new checkpoint": ({ run }) => run("UPDATE checkpoints SET git_commit = 'fffffff', updated_at = updated_at + 1"),
    "another check moved it": ({ run }, id) => run("UPDATE work_items SET merge_acted = 'built' WHERE id = ?", id),
    "another check recorded a merge": ({ run }, id) => run("UPDATE work_items SET merged_url = 'other' WHERE id = ?", id),
    "the project's repo": ({ run }) => run("UPDATE projects SET repo_url = 'https://github.com/acme/new'"),
    "whether merges release": ({ run }) => run("UPDATE projects SET merge_releases = 'no'"),
  };
  for (const [what, change] of Object.entries(changes)) {
    const kit = await setup();
    const { github, all, row, ticket, session, checkpoint, merge, open, moves } = kit;
    const id = await ticket();
    session("ses_old", id, "ended");
    checkpoint("ses_old", "feature", sha("a"), 6);
    merge();
    const wanted = () => ({ status: row(id).status, acted: row(id).merge_acted });
    let changed: unknown;
    github.onSync = () => {
      github.onSync = null;
      change(kit, id);
      changed = wanted();
    };
    await open();
    assert.ok(changed, what);
    assert.deepEqual(wanted(), changed, what);
    assert.deepEqual([row(id).merged_pr, row(id).merge_checked_at], [null, null], what);
    assert.deepEqual(moves(id), [], what);
    assert.equal(all("SELECT * FROM sessions WHERE status = 'active'").length, what === "a session claimed it" ? 1 : 0);
  }
});

test("two checks at once move a ticket once", async () => {
  const { row, ticket, merge, check, moves } = await setup();
  const id = await ticket();
  merge();
  await Promise.all([check("at once"), check("at once")]);
  assert.equal(row(id).status, "built");
  assert.equal(row(id).merge_acted, "built");
  assert.deepEqual(moves(id), ["Merge of PR 34: Moved to built"]);
});

test("commits after the handoff are newer work that an older merge doesn't cover", async () => {
  const { row, ticket, session, checkpoint, merge, open } = await setup();
  const id = await ticket({ commit: sha("a") });
  session("ses_1", id, "ended");
  checkpoint("ses_1", "feature", sha("d"), 1);
  merge();
  await open();
  assert.ok(row(id).merge_checked_at);
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
});

test("commits before the handoff don't replace what it says", async () => {
  const { row, ticket, session, checkpoint, merge, open } = await setup();
  const id = await ticket();
  session("ses_1", id, "ended");
  checkpoint("ses_1", "abandoned", sha("d"), 7);
  merge();
  await open();
  assert.equal(row(id).status, "built");
});

test("a ticket with commits and no handoff shows its merge and stays active", async () => {
  const { row, make, session, checkpoint, merge, open } = await setup();
  const id = await make();
  session("ses_1", id, "ended");
  checkpoint("ses_1", "feature", sha("a"), 6);
  merge();
  await open();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", 34]);
});

test("what remains comes from the latest handoff, even when a checkpoint is newer", async () => {
  const { row, handOff, ticket, session, checkpoint, merge, open, openLater } = await setup();
  const id = await ticket({ remaining: [], hours: 6 });
  await handOff(id, { branch: "feature", remaining: ["Deploy"], hours: 5 });
  session("ses_1", id, "ended");
  checkpoint("ses_1", "feature", sha("a"), 4);
  merge();
  await open();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", 34]);
  await handOff(id, { branch: "feature", remaining: [], hours: 3 });
  await openLater();
  assert.equal(row(id).status, "built");
});

test("a branch another ticket worked on, whatever its status, needs the ticket's own commit", async () => {
  for (const by of ["handoff", "checkpoint"]) {
    const { row, make, handOff, ticket, session, checkpoint, merge, open } = await setup();
    const id = await ticket({ commit: sha("d") });
    const released = await make("released");
    if (by === "handoff") await handOff(released, { branch: "feature", commit: sha("a"), hours: 6 });
    session("ses_1", released, "ended");
    if (by === "checkpoint") checkpoint("ses_1", "feature", sha("a"), 6);
    // Its last word is another branch.
    await handOff(released, { branch: "main", hours: 4 });
    merge();
    await open();
    assert.ok(row(id).merge_checked_at);
    assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null], by);
  }
});

test("the same branch name in another project isn't shared", async () => {
  const { relay, token, row, ticket, merge, open } = await setup();
  await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://github.com/acme/docs" });
  await ticket({ project: "docs" });
  const id = await ticket();
  merge();
  await open("home");
  assert.equal(row(id).status, "built");
});

test("one page view makes 40 requests, and the tickets left out come first next time", async () => {
  const { github, run, row, ticket, open, openLater } = await setup();
  const ids: string[] = [];
  for (let n = 0; n < 45; n++) ids.push(await ticket({ branch: `b${n}` }));
  const requests = () => github.requests.filter((path) => path.startsWith("/repos/")).length;
  await open();
  assert.equal(requests(), 40);
  const left = ids.filter((id) => row(id).merge_checked_at === null);
  assert.equal(left.length, 6);
  run("UPDATE work_items SET merge_checked_at = 1 WHERE merge_checked_at IS NOT NULL AND id = ?", ids[20]);
  await openLater();
  assert.equal(requests(), 80);
  assert.ok(left.every((id) => row(id).merge_checked_at));
  const second = github.requests.slice(-39).map((path) => new URLSearchParams(path.split("?")[1]).get("head"));
  assert.deepEqual(second.slice(0, 7).sort(), [...left, ids[20]].map((id) => `acme:b${ids.indexOf(id)}`).sort());
  assert.equal(second[6], "acme:b20");
});

test("Home shares the 40 requests between projects, least recently checked first", async () => {
  const { relay, token, github, run, project, ticket, open, turns } = await setup();
  for (const name of ["Second", "Third"]) await relay.call(token, "create_project", { name, repoUrl: `https://github.com/acme/${name}` });
  // Every repo here answers as acme/app does.
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    github.fetch(input.replace(/repos\/acme\/(Second|Third)/, "repos/acme/app"), init)) as typeof fetch;
  for (let n = 0; n < 39; n++) await ticket({ branch: `b${n}`, project: "second" });
  await ticket();
  await ticket({ project: "third" });
  run("UPDATE projects SET merges_checked_at = 1000 WHERE slug = 'app'");
  run("UPDATE projects SET merges_checked_at = 900 WHERE slug = 'third'");
  run("DELETE FROM turns");
  await open("home");
  assert.equal(github.requests.filter((path) => path.startsWith("/repos/")).length, 40);
  assert.deepEqual(turns(), ["second"]);
  await open("home");
  assert.ok(project("third").merges_checked_at > 1000 && project().merges_checked_at > 1000);
});

test("a project isn't started when the requests left may not give an answer", async () => {
  const { relay, token, github, run, project, ticket, open } = await setup();
  await relay.call(token, "create_project", { name: "Second", repoUrl: "https://github.com/acme/second" });
  globalThis.fetch = ((input: string, init?: RequestInit) => github.fetch(input.replace("repos/acme/second", "repos/acme/app"), init)) as typeof fetch;
  for (let n = 0; n < 38; n++) await ticket({ branch: `b${n}`, project: "second" });
  await ticket();
  run("UPDATE projects SET merges_checked_at = 1000 WHERE slug = 'app'");
  await open("home");
  assert.ok(project("second").merges_checked_at);
  assert.equal(github.requests.filter((path) => path === "/repos/acme/app").length, 1);
  assert.equal(project().merges_checked_at, 1000);
  // So it comes first the next time, instead of getting one request each time and never an answer.
  await open("home");
  assert.ok(project().merges_checked_at > 1000);
});

test("after 15 seconds nothing more is asked, and the answers so far are saved", async (t) => {
  const { relay, token, github, row, project, ticket, merge, open, turns } = await setup();
  await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://github.com/acme/docs" });
  const [one, two, three] = [await ticket({ branch: "one" }), await ticket({ branch: "two" }), await ticket({ branch: "three" })];
  await ticket({ project: "docs" });
  merge({ branch: "one" });
  merge({ number: 35, branch: "two" });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  github.onSync = () => {
    if (github.requests.at(-1)!.includes("acme%3Atwo")) t.mock.timers.tick(15_000);
  };
  await open("home");
  assert.deepEqual([one, two, three].map((id) => row(id).status), ["built", "built", "active"]);
  assert.equal(row(three).merge_checked_at, null);
  assert.ok(project().merges_checked_at);
  assert.deepEqual(turns(), ["app"]);
});

test("after 15 seconds no other access is tried, and that isn't no access", async (t) => {
  const { github, run, project, member, ticket, open, tried } = await setup();
  await ticket();
  member("ann");
  run("UPDATE users SET github_token_expires_at = 1, github_refresh_token = 'ghr_ann' WHERE id = 'ann'");
  github.readers = new Set();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  github.onSync = () => t.mock.timers.tick(15_000);
  await open();
  assert.deepEqual(tried(), ["gho_1"]);
  assert.equal(github.renewals.length, 0);
  assert.ok(project().merges_checked_at);
  assert.equal(project().merges_problem, null);
});

test("a GitHub that never answers is given up on after 10 seconds", async (t) => {
  const logged = hushErrors(t);
  const { row, project, ticket, open } = await setup();
  const id = await ticket();
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (limit: number) => {
    limits.push(limit);
    return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
  });
  globalThis.fetch = (async (_input: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return new Promise(() => {});
  }) as typeof fetch;
  // Without the limit this would wait forever, so it only gets a moment.
  await Promise.race([open(), new Promise((_, stop) => setTimeout(() => stop(new Error("Still waiting for GitHub")), 2000).unref())]);
  assert.deepEqual(limits, [10_000]);
  assert.deepEqual([row(id).merge_checked_at, project().merges_problem], [null, null]);
  assert.ok(project().merges_checked_at);
  assert.match(logged.join("\n"), /GitHub request failed \(0\)/);
});

test("one project's failure doesn't stop the others", async (t) => {
  const logged = hushErrors(t);
  const { relay, token, github, row, project, ticket, merge, open } = await setup();
  await relay.call(token, "create_project", { name: "Docs", repoUrl: "https://github.com/acme/docs" });
  const docs = await ticket({ project: "docs" });
  const id = await ticket();
  merge();
  relay.sqlite.exec(`UPDATE projects SET created_at = 0 WHERE slug = 'docs';
    CREATE TRIGGER broken BEFORE UPDATE OF merges_checked_at ON projects WHEN NEW.slug = 'docs' BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`);
  await open("home");
  assert.equal(row(docs).status, "active");
  assert.equal(row(id).status, "built");
  assert.match(logged.join("\n"), new RegExp(`${project("docs").id}.*disk trouble`));
  assert.ok(github.requests.every((path) => !path.includes("acme/docs")));
});

test("no log line contains a GitHub token", async (t) => {
  const logged = hushErrors(t);
  const { relay, project, ticket, open } = await setup();
  await ticket();
  relay.setUser({ github_token_expires_at: ago(1) });
  // The query that fails is the one saving the renewed token.
  relay.sqlite.exec("CREATE TRIGGER broken BEFORE UPDATE OF github_access_token ON users BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");
  await open();
  assert.match(logged.join("\n"), /disk trouble/);
  assert.doesNotMatch(logged.join("\n"), /gh[or]_/);
  assert.ok(project().merges_checked_at);
});

test("another repo starts over, also by restoring an older version", async () => {
  const { relay, run, project, patch } = await setup();
  const checked = () => run("UPDATE projects SET merges_checked_at = 5, merges_problem = 'no_access'");
  const state = () => [project().merges_checked_at, project().merges_problem];
  checked();
  await patch({ name: "Renamed", repoUrl: "https://github.com/acme/app" });
  assert.deepEqual(state(), [5, "no_access"]);
  await patch({ repoUrl: "https://github.com/acme/new" });
  assert.deepEqual(state(), [null, null]);

  await patch({ mergeReleases: "no" });
  const versions = (await (await relay.api(`revisions?entityType=project&entityId=${project().id}`)).json()) as any[];
  const restore = (version: any) => relay.api(`revisions/${version.id}/restore`, { method: "POST" });
  checked();
  await restore(versions[0]); // Before mergeReleases was set, on the same repo.
  assert.deepEqual(state(), [5, "no_access"]);
  await restore(versions[1]); // Before the repo changed.
  assert.equal(project().repo_url, "https://github.com/acme/app");
  assert.deepEqual(state(), [null, null]);
  assert.equal(project().merge_releases, null);
});

test("restoring a version brings its release answer back, with what a person's answer does", async () => {
  const { relay, github, run, row, project, ticket, merge, patch, open } = await setup();
  const id = await ticket({ status: "built" });
  await patch({ mergeReleases: "yes" });
  await patch({ mergeReleases: "no" });
  run("UPDATE projects SET merges_checked_at = NULL");
  merge();
  await open();
  assert.equal(row(id).status, "built");
  const versions = async () => (await (await relay.api(`revisions?entityType=project&entityId=${project().id}`)).json()) as any[];
  const restore = async (version: any) => {
    const res = await relay.api(`revisions/${version.id}/restore`, { method: "POST" });
    await relay.settled();
    return [res.status, await res.json()];
  };
  const [fromYes, fromNull] = await versions();
  const asked = github.requests.length;
  assert.deepEqual(await restore(fromYes), [200, { ok: true, entityType: "project", entityId: project().id }]);
  assert.deepEqual([project().merge_releases, row(id).status, github.requests.length], ["yes", "released", asked]);
  await restore(fromNull);
  assert.equal(project().merge_releases, null);
  await restore((await versions())[1]); // What the first restore replaced.
  assert.equal(project().merge_releases, "no");
  // Versions from before the question existed don't say.
  run("UPDATE revisions SET snapshot = json_remove(snapshot, '$.mergeReleases')");
  await restore(fromYes);
  assert.equal(project().merge_releases, "no");
});

test("replies carry the merge and leave out when it was checked", async () => {
  const { relay, token, project, ticket, merge, open, patch } = await setup();
  const id = await ticket({ remaining: ["Deploy"] });
  merge();
  await open();
  const pages = { home: "home", project: "repos/app", work: "work", ticket: `work/${id}`, resume: `work/${id}/resume`, search: "search?q=ticket" };
  const replies: Record<string, any> = {};
  for (const [name, path] of Object.entries(pages)) replies[name] = await open(path);
  for (const [name, item] of Object.entries({
    home: replies.home.active[0], project: replies.project.items[0], work: replies.work[0],
    ticket: replies.ticket.item, resume: replies.resume.item, search: replies.search[0],
  })) {
    assert.equal(item.mergedPr, 34, name);
    assert.equal(item.mergedUrl, "https://github.com/acme/app/pull/34", name);
    assert.ok(item.mergedAt, name);
  }
  replies.me = await open("me");
  replies.projects = await open("repos");
  for (const one of [replies.project.repo, replies.projects[0], replies.me.repos[0]]) {
    assert.deepEqual([one.mergeReleases, one.mergesProblem], [null, null]);
  }
  replies.newTicket = await (await relay.api("work", { method: "POST", body: { repoId: project().id, type: "task", title: "New" } })).json();
  replies.newProject = await (await relay.api("repos", { method: "POST", body: { name: "New" } })).json();
  await patch({ description: "New" });
  replies.revisions = await open(`revisions?entityType=project&entityId=${project().id}`);
  assert.doesNotMatch(JSON.stringify(replies), /mergesCheckedAt|mergeCheckedAt|mergeActed|mergeBasis/);

  const agent = [];
  for (const [name, args] of Object.entries({
    open_project: { project: "app" }, list_projects: {}, get_now: {}, list_work: {}, get_work: { id }, get_workspace_brief: { project: "app" },
    update_project: { project: "app", name: "App" }, update_work: { id, priority: "high" }, claim_work: { id },
  })) {
    const { data, error } = await relay.call(token, name, args);
    assert.equal(error, undefined, name);
    agent.push(data);
  }
  assert.doesNotMatch(JSON.stringify(agent), /merge/i);
});

test("a workspace with over 100 tickets and projects is checked", async () => {
  const { relay, run, row, project, workspaceId, ticket, merge, open } = await setup();
  const id = await ticket();
  merge();
  for (let n = 0; n < 101; n++) {
    run("INSERT INTO projects (id, workspace_id, name, slug, repo_url, created_at) VALUES (?, ?, 'P', ?, 'https://github.com/acme/other', 1)", `prj_${n}`, workspaceId, `p${n}`);
    for (const repoId of [`prj_${n}`, project().id]) {
      run("INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at) VALUES (?, ?, ?, 'task', 'T', 'active', 1, 1)", `wrk_${n}_${repoId}`, workspaceId, repoId);
    }
  }
  await open("home");
  assert.equal(row(id).status, "built");
  assert.equal(relay.github.requests.filter((path) => path === "/repos/acme/app").length, 1);
});

test("what an open page repeats every 15 seconds never reads a whole table", async () => {
  const { relay, run, ticket, merge, open, all } = await setup();
  await ticket();
  const id = await ticket({ status: "built", branch: "two" });
  merge();
  run("UPDATE projects SET merge_releases = 'yes'");
  const db = relay.env.DB as { prepare: (sql: string) => unknown };
  const { prepare } = db;
  const statements = new Set<string>();
  db.prepare = (sql) => {
    statements.add(sql);
    return prepare(sql);
  };
  for (const path of ["home", "repos/app", `work/${id}`]) {
    run("UPDATE projects SET merges_checked_at = 1");
    await open(path);
  }
  const plans = [...statements].map((sql) => {
    const values = Array.from(sql.matchAll(/\?/g), () => "x");
    return { sql, plan: all(`EXPLAIN QUERY PLAN ${sql}`, ...values).map((step) => step.detail as string) };
  });
  for (const table of ["sessions", "comments", "handoffs", "checkpoints", "work_items", "projects", "activity", "agent_runs", "run_checks"]) {
    assert.ok(plans.some(({ plan }) => plan.some((step) => step.startsWith(`SEARCH ${table}`))), table);
  }
  // A JSON column's entries and a subquery's rows aren't tables.
  assert.deepEqual(plans.filter(({ plan }) => plan.some((step) => /^SCAN (?!CONSTANT|\(subquery)(?!.*VIRTUAL TABLE)/.test(step))), []);
  // Runs pile up faster than tasks, so every run of a workspace is too many as well.
  assert.deepEqual(plans.filter(({ plan }) => plan.some((step) => /^SEARCH .*idx_agent_runs_\w+ \(workspace_id=\?\)/.test(step))), []);
});
