// Tickets without a repo, and what a change of a ticket's repo does to its proof, its merges and the work done on it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { backlogOf, backlogWithoutRepo } from "../apps/web/src/app/logic.ts";
import { startRelay } from "./support/relay.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { getDb } = await import("../apps/web/src/db/index.ts");
const { workItems } = await import("../apps/web/src/db/schema.ts");
const { changeTicket } = await import("../apps/web/src/lib/ticket-change.ts");
const { repoOf } = await import("../apps/web/src/lib/ticket-repo.ts");
const { createWorkItem, updateWorkItem } = await import("../apps/web/src/lib/work.ts");
const { fileFollowUp } = await import("../apps/web/src/lib/follow-ups.ts");

/** Gives a ticket another repo, or none, and nothing else. Returns the ticket as it is after that. */
async function setTicketRepo(db: any, { id, workspaceId }: { id: string; workspaceId: string }, repoId: string | null, by: any) {
  await changeTicket(db, { id }, { repo: await repoOf(db, workspaceId, repoId) }, by);
  return ((await db.select().from(workItems)) as Array<typeof workItems.$inferSelect>).find((one) => one.id === id)!;
}

const HEAD = "a".repeat(40);
const ONLY_A_PERSON = "Nothing was saved: only a person can change or remove a ticket's repo, in the app.";
const NO_REPO =
  "Nothing was saved: a repo in this workspace requires proof, and this ticket has no repo. Claim it with claim_work and its repo, or ask a person to mark it built.";

// A computer's times never repeat or go back.
let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));
let made = 0;
const check = (over: Record<string, unknown> = {}) => ({
  toolUseId: `t${++made}`, checkId: "pnpm test", shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test",
  full: true, whole: true, result: "passed", why: null, contentId: "content-1", listed: null, ranAt: tick(), ...over,
});
const state = (over: Record<string, unknown> = {}) => ({
  repo: null, branch: "feature", commit: HEAD, commits: [], files: [], uncommitted: [], unpushed: 0, contentId: "content-1", ...over,
});

/** Sam's workspace with the repos App (acme/app, the only one GitHub knows here) and Old. */
async function setup() {
  last = 0;
  const relay = startRelay();
  await relay.signIn();
  const { token } = await relay.token();
  await relay.addProject();
  await relay.api("repos", { method: "POST", body: { name: "Old", repoUrl: "https://github.com/acme/old" } });
  const all = (sql: string, ...values: any[]) => relay.sqlite.prepare(sql).all(...values).map((row) => ({ ...row })) as any[];
  const row = (id: string) => all("SELECT * FROM work_items WHERE id = ?", id)[0];
  const verdict = (id: string) => JSON.parse(row(id).proof ?? "null")?.verdict ?? null;
  const [app, old] = ["app", "old"].map((slug) => all("SELECT id FROM projects WHERE slug = ?", slug)[0].id as string);
  const workspaceId = all("SELECT workspace_id FROM projects")[0].workspace_id as string;
  const db = await getDb(relay.env.DB as D1Database);
  const human = { type: "human" as const, name: "Sam", userId: relay.user().id as string };
  const agent = { type: "agent" as const, name: "Codex", userId: human.userId };
  const item = async (id: string) => (await db.select().from(workItems)).find((one) => one.id === id)!;

  const api = async (path: string, method = "GET", body?: unknown) => {
    const res = await relay.api(path, { method, body });
    await relay.settled();
    return { status: res.status, data: (await res.json()) as any };
  };
  const make = async (repoId: string | null = null, over: Record<string, unknown> = {}) => {
    const { status, data } = await api("work", "POST", { repoId, type: "task", title: "Ticket", status: "next", ...over });
    assert.equal(status, 201);
    return data.id as string;
  };
  const patch = async (id: string, body: unknown) => {
    const { status, data } = await api(`work/${id}`, "PATCH", body);
    assert.equal(status, 200, JSON.stringify(data));
  };
  const settings = (slug: string, body: unknown) => api(`repos/${slug}`, "PATCH", body);
  const call = (name: string, args: Record<string, unknown>) => relay.call(token, name, args);
  /** What the plugin reports. */
  const send = async (over: Record<string, unknown> = {}) => {
    const body = { v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over };
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers, body: JSON.stringify(body) }), "agent/report");
    assert.equal(res.status, 200);
  };
  /** Claims a ticket in a session with the plugin. */
  const claim = async (id: string, args: Record<string, unknown> = {}) => {
    const reply = await call("claim_work", { id, agent: "Claude Code", ...args });
    assert.equal(reply.error, undefined);
    await send({ claimed: { work: id, session: reply.data.session }, state: state() });
    return reply.data.session as string;
  };
  const handOff = (id: string, args: Record<string, unknown> = {}) =>
    call("leave_handoff", { id, summary: "Done", nextAction: "Ship", remaining: [], gitBranch: "feature", ...args });
  /** Claimed, tested and handed off with nothing left to do. */
  const worked = async (id: string, args: Record<string, unknown> = {}) => {
    await claim(id);
    await send({ checks: [check()], state: state() });
    await handOff(id, args);
  };
  const markBuilt = async (id: string) => {
    await send({ before: id, state: state() });
    return call("mark_built", { id });
  };
  const merge = () =>
    void relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: new Date(Date.now() + 5000).toISOString(), commits: [HEAD] });
  /** Someone opens a repo, which looks for merges. */
  const look = async (slug = "app") => {
    relay.sqlite.exec("UPDATE projects SET merges_checked_at = NULL");
    assert.equal((await api(`repos/${slug}`)).status, 200);
  };
  /** Runs `change` right before the app's next statement that matches. */
  const rightBefore = (statement: RegExp, change: () => void) => {
    const d1 = relay.env.DB as { prepare: (sql: string) => unknown };
    const { prepare } = d1;
    d1.prepare = (sql) => {
      if (statement.test(sql)) {
        d1.prepare = prepare;
        change();
      }
      return prepare(sql);
    };
  };
  return { relay, db, all, row, verdict, app, old, workspaceId, human, agent, item, api, make, patch, settings, call, send, claim, handOff, worked, markBuilt, merge, look, rightBefore };
}
/** What a call that has to fail says. */
const error = async (run: Promise<unknown>) => run.then(() => assert.fail("it was saved"), (reason: Error) => reason.message);

test("a ticket without a repo goes from Backlog to Released, by a person and by an agent", async () => {
  const { make, patch, row, call, claim, handOff, all, verdict } = await setup();
  const byPerson = await make(null, { status: undefined });
  assert.deepEqual([row(byPerson).status, row(byPerson).project_id], ["backlog", null]);
  for (const status of ["next", "active", "built", "released"]) {
    await patch(byPerson, { status });
    assert.equal(row(byPerson).status, status);
  }

  const byAgent = await make(null, { status: "backlog" });
  await claim(byAgent);
  assert.equal(all("SELECT project_id FROM sessions WHERE work_item_id = ?", byAgent)[0].project_id, null);
  assert.equal((await handOff(byAgent)).data.status, "active");
  assert.equal((await call("mark_built", { id: byAgent })).data.status, "built");
  assert.equal((await call("update_work", { id: byAgent, status: "released" })).data.status, "released");
  assert.equal(verdict(byAgent), "unverified");
});

test("work in a ticket without a repo is judged as any other", async () => {
  const { make, worked, markBuilt, verdict } = await setup();
  const id = await make();
  await worked(id);
  assert.equal((await markBuilt(id)).data.proof, "Verified. Checks passed on the current code.");
  assert.equal(verdict(id), "verified");
});

test("where any repo requires proof, an agent can't build or release a ticket without one", async () => {
  const { relay, db, make, row, all, settings, worked, markBuilt, call, handOff, claim, patch, agent, human, app, workspaceId } = await setup();
  await settings("old", { requireProof: true });
  const id = await make();
  // Not with checks that passed either.
  await worked(id);
  assert.equal((await markBuilt(id)).error, NO_REPO);
  for (const status of ["built", "released"]) assert.equal((await call("update_work", { id, status })).error, NO_REPO);
  await claim(id);
  const handoffs = all("SELECT * FROM handoffs").length;
  assert.equal((await handOff(id, { status: "built" })).error, `${NO_REPO} To save the handoff now, leave out the status.`);
  assert.equal(all("SELECT * FROM handoffs").length, handoffs);
  assert.deepEqual([row(id).status, row(id).proof], ["active", null]);

  const tickets = all("SELECT * FROM work_items").length;
  for (const status of ["built", "released"]) {
    assert.equal(await error(createWorkItem(db, workspaceId, agent, { type: "task", title: "New", status })), NO_REPO);
  }
  assert.equal(all("SELECT * FROM work_items").length, tickets);

  await patch(id, { status: "built" });
  assert.equal(row(id).status, "built");
  assert.equal((await call("update_work", { id, status: "released" })).error, NO_REPO);
  await patch(id, { status: "released" });
  assert.equal(row(id).status, "released");
  assert.equal((await createWorkItem(db, workspaceId, human, { type: "task", title: "New", status: "built" })).status, "built");

  // It is only about tickets without a repo, and about this workspace.
  const inApp = await make(app);
  await handOff(inApp);
  assert.equal((await call("mark_built", { id: inApp })).data.status, "built");
  await settings("old", { requireProof: false });
  relay.sqlite.exec("INSERT INTO projects (id, workspace_id, name, slug, created_at, require_proof) VALUES ('prj_x', 'ws_x', 'X', 'x', 1, 1)");
  const free = await make();
  await handOff(free);
  assert.equal((await call("mark_built", { id: free })).data.status, "built");
});

test("an agent sets a missing repo, and can't change or clear one", async () => {
  const { db, make, row, all, item, agent, human, app, old, workspaceId, patch } = await setup();
  const id = await make();
  const set = await setTicketRepo(db, await item(id), app, agent);
  assert.deepEqual([set.repoId, set.repoChangedAt], [app, null]);
  assert.deepEqual(set, await item(id));
  // The one it has already is no change.
  const before = row(id);
  await setTicketRepo(db, await item(id), app, agent);
  for (const repoId of [old, null]) {
    assert.equal(await error(setTicketRepo(db, await item(id), repoId, agent)), ONLY_A_PERSON);
    assert.equal(await error(updateWorkItem(db, workspaceId, id, agent, { repoId, title: "Other" })), ONLY_A_PERSON);
    assert.equal(await error(updateWorkItem(db, workspaceId, id, agent, { repoId, status: "built" })), ONLY_A_PERSON);
  }
  assert.deepEqual(row(id), before);
  assert.match(await error(setTicketRepo(db, await item(id), "prj_none", human)), /not found$/);

  await patch(id, { repoId: old });
  assert.equal(row(id).project_id, old);
  await patch(id, { repoId: null });
  assert.equal(row(id).project_id, null);
  assert.deepEqual(all("SELECT actor_name, body FROM activity WHERE work_item_id = ? AND kind = 'repo' ORDER BY rowid", id), [
    { actor_name: "Codex", body: "Repo set to App" },
    { actor_name: "Sam", body: "Repo changed to Old" },
    { actor_name: "Sam", body: "Repo removed" },
  ]);
  assert.equal(all("SELECT 1 FROM activity WHERE kind = 'create' AND work_item_id = ?", id).length, 1);
});

test("a repo of another workspace is no repo for this one", async () => {
  const { relay, api, make, row } = await setup();
  relay.sqlite.exec("INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('prj_x', 'ws_x', 'X', 'x', 1)");
  const id = await make();
  assert.equal((await api(`work/${id}`, "PATCH", { repoId: "prj_x" })).status, 404);
  assert.equal((await api("work", "POST", { repoId: "prj_x", type: "task", title: "T" })).status, 404);
  assert.equal(row(id).project_id, null);
});

test("a ticket meant for another workspace than the open one isn't saved, and one that names none is", async () => {
  const { relay, api, all, workspaceId } = await setup();
  const titles = () => all("SELECT title, workspace_id FROM work_items ORDER BY rowid").map(({ title, workspace_id }) => [title, workspace_id]);
  assert.equal((await api("work", "POST", { workspaceId, type: "task", title: "Here" })).status, 201);
  relay.sqlite.exec("INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_other', 'Other', 'other', 1)");
  await relay.joinWorkspace("ws_other"); // As in another tab: both have the one session.
  const refused = await api("work", "POST", { workspaceId, type: "task", title: "Secret" });
  assert.deepEqual([refused.status, refused.data], [409, { error: "You changed the workspace in another tab, so this wasn't saved." }]);
  assert.deepEqual(titles(), [["Here", workspaceId]]);
  assert.equal(all("SELECT 1 FROM activity WHERE workspace_id = 'ws_other'").length, 0);
  assert.equal((await api("work", "POST", { type: "task", title: "Older tab" })).status, 201);
  assert.deepEqual(titles().at(-1), ["Older tab", "ws_other"]);
});

test("a repo and a status given together are both saved or neither, and judged by the new repo", async () => {
  const { db, make, row, all, verdict, agent, human, app, old, workspaceId, settings, worked, send } = await setup();
  await settings("app", { requireProof: true });
  const id = await make();
  assert.match(await error(updateWorkItem(db, workspaceId, id, agent, { repoId: app, status: "built" })), /this repo requires proof/);
  assert.deepEqual([row(id).project_id, row(id).status], [null, "next"]);
  assert.equal(all("SELECT 1 FROM activity WHERE kind = 'repo'").length, 0);
  // What its sessions did before it had a repo counts.
  await worked(id);
  await send({ before: id, state: state() });
  await updateWorkItem(db, workspaceId, id, agent, { repoId: app, status: "built" });
  assert.deepEqual([row(id).project_id, row(id).status, verdict(id)], [app, "built", "verified"]);
  assert.deepEqual(all("SELECT project_id FROM sessions"), [{ project_id: app }]);
  // The verdict was about the repo it leaves.
  await updateWorkItem(db, workspaceId, id, human, { repoId: old, status: "released" });
  assert.deepEqual([row(id).project_id, row(id).status, verdict(id)], [old, "released", "none"]);
  assert.ok(row(id).repo_changed_at);
});

test("a verdict and a merge from the old repo don't count in the new one", async () => {
  const { make, patch, row, verdict, app, old, settings, worked, markBuilt, call, merge, look, api, handOff } = await setup();
  const id = await make(app);
  await worked(id);
  await markBuilt(id);
  merge();
  await look();
  assert.deepEqual([row(id).status, verdict(id), row(id).merged_pr], ["built", "verified", 34]);
  await settings("old", { requireProof: true, mergeReleases: "yes" });

  await patch(id, { repoId: old });
  const { status, merged_at, merged_pr, merged_url, merge_acted, merge_basis, merge_checked_at, proof, repo_changed_at } = row(id);
  assert.deepEqual([status, merged_at, merged_pr, merged_url, merge_acted, merge_basis, merge_checked_at], ["built", null, null, null, null, null, null]);
  assert.equal(JSON.parse(proof).verdict, "none");
  assert.ok(repo_changed_at);
  assert.match((await call("update_work", { id, status: "released" })).error!, /requires proof/);
  // Nor when the old checks could be judged again.
  assert.match((await markBuilt(id)).error!, /requires proof.*The task's repo has changed since/);
  assert.equal(row(id).status, "built");

  // The page of an open one shows none of the old checks, and all of its handoffs.
  await patch(id, { status: "active" });
  const { data } = await api(`work/${id}`);
  assert.deepEqual([data.checks, data.handoffs.length, data.repo.slug], [[], 1, "old"]);
  // An agent that corrects its handoff doesn't bring the old branch along.
  await handOff(id, { gitBranch: undefined });
  assert.deepEqual((await api(`work/${id}`)).data.latestHandoff.gitBranch, null);
});

test("a merged branch of the same name in the new repo doesn't move the ticket", async () => {
  for (const status of ["active", "built"]) {
    const { make, patch, row, app, old, settings, worked, claim, send, handOff, merge, look } = await setup();
    await settings("app", { mergeReleases: "yes" });
    const id = await make(old);
    await worked(id);
    // One without a session too.
    await handOff(id, { gitCommit: HEAD });
    await patch(id, { status });
    await patch(id, { repoId: app });
    merge();
    await look();
    assert.deepEqual([row(id).status, row(id).merged_pr], [status, null]);

    // Work done in the new one does.
    await claim(id);
    await send({ checks: [check()], state: state() });
    await handOff(id);
    await look();
    assert.deepEqual([row(id).status, row(id).merged_pr], ["released", 34]);
  }
});

test("a session from before the change doesn't move the ticket either, with its commits or its handoff", async () => {
  const { relay, make, patch, row, app, old, claim, handOff, merge, look } = await setup();
  const id = await make(old);
  const session = await claim(id);
  await patch(id, { repoId: app });
  relay.sqlite
    .prepare("INSERT INTO checkpoints (session_id, workspace_id, git_branch, git_commit, subject, updated_at) VALUES (?, ?, 'feature', ?, 'Work', ?)")
    .run(session, row(id).workspace_id, HEAD, Date.now());
  await handOff(id, { gitCommit: HEAD });
  merge();
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
  // Nor when its agent sends the handoff again, though that one is newer than the change and has no session.
  await handOff(id);
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
  // Nor once someone claimed the ticket in the new repo: that says nothing about the branch in the old one.
  await claim(id);
  await handOff(id, { gitBranch: undefined });
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
  // A handoff from after that claim counts, also when it is sent again.
  await handOff(id);
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["built", 34]);
});

test("a handoff on a ticket that nobody claimed is about the repo the ticket has then", async () => {
  const { make, patch, row, app, old, handOff, merge, look } = await setup();
  const id = await make(old, { status: "active" });
  await handOff(id);
  await patch(id, { repoId: app });
  merge();
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
  await handOff(id);
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["built", 34]);
});

test("a handoff corrected before the ticket had a repo counts once it has one", async () => {
  const { make, patch, row, app, claim, handOff, merge, look } = await setup();
  const id = await make();
  await claim(id);
  await handOff(id, { gitBranch: undefined });
  await handOff(id);
  await patch(id, { repoId: app });
  merge();
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["built", 34]);
});

test("a verdict from before the ticket had a repo doesn't count in one that lists checks", async () => {
  /** Built and Verified by `pnpm test`, without a repo. */
  const built = async (settings: Record<string, unknown>) => {
    const kit = await setup();
    const id = await kit.make();
    await kit.worked(id);
    await kit.markBuilt(id);
    assert.equal(kit.verdict(id), "verified");
    await kit.settings("app", settings);
    return { ...kit, id };
  };
  const strict = { requireProof: true, requiredChecks: ["pnpm lint"] };
  {
    const { db, item, id, app, agent, call, row, verdict } = await built(strict);
    const set = await setTicketRepo(db, await item(id), app, agent);
    assert.deepEqual([set.status, JSON.parse(set.proof!).verdict, set.builtBy], ["built", "none", null]);
    assert.match((await call("update_work", { id, status: "released" })).error!, /requires proof/);
    assert.deepEqual([row(id).status, verdict(id)], ["built", "none"]);
  }
  {
    const { db, id, app, agent, human, workspaceId, row, verdict } = await built(strict);
    assert.match(await error(updateWorkItem(db, workspaceId, id, agent, { repoId: app, status: "released" })), /requires proof/);
    assert.deepEqual([row(id).project_id, row(id).status, verdict(id)], [null, "built", "verified"]);
    // A person releases it, and it isn't called Verified.
    await updateWorkItem(db, workspaceId, id, human, { repoId: app, status: "released" });
    assert.deepEqual([row(id).project_id, row(id).status, verdict(id)], [app, "released", "none"]);
  }
  {
    const { id, app, patch, merge, look, row, verdict } = await built({ ...strict, mergeReleases: "yes" });
    await patch(id, { repoId: app });
    merge();
    await look();
    assert.deepEqual([row(id).status, row(id).merged_pr, verdict(id)], ["released", 34, "none"]);
  }
  {
    // One that lists none asks for nothing that the verdict wasn't given on.
    const { db, item, id, app, agent, call, row, verdict } = await built({ requireProof: true });
    await setTicketRepo(db, await item(id), app, agent);
    assert.equal(verdict(id), "verified");
    assert.equal((await call("update_work", { id, status: "released" })).error, undefined);
    assert.deepEqual([row(id).status, verdict(id)], ["released", "verified"]);
  }
});

test("a refused change of repo uses up the status check that came with it", async () => {
  const { db, make, row, all, agent, app, old, workspaceId, settings, worked, send, call, markBuilt } = await setup();
  await settings("app", { requireProof: true });
  const id = await make(app);
  await worked(id);
  await send({ before: id, state: state() });
  assert.ok(all("SELECT status_check_at FROM agent_runs")[0].status_check_at);
  assert.equal(await error(updateWorkItem(db, workspaceId, id, agent, { repoId: old, status: "built" })), ONLY_A_PERSON);
  assert.equal(all("SELECT status_check_at FROM agent_runs")[0].status_check_at, null);
  assert.match((await call("mark_built", { id })).error!, /requires proof/);
  assert.deepEqual([row(id).project_id, row(id).status], [app, "active"]);
  // With one of its own it goes through.
  assert.equal((await markBuilt(id)).error, undefined);
});

test("a refused repo uses up the check too when a column says the status", async () => {
  const { db, make, row, all, agent, app, old, workspaceId, settings, worked, send } = await setup();
  await settings("app", { requireProof: true });
  const id = await make(app);
  await worked(id);
  await send({ before: id, state: state() });
  assert.ok(all("SELECT status_check_at FROM agent_runs")[0].status_check_at);
  const columnId = `col_team_${workspaceId}_built`;
  assert.equal(await error(updateWorkItem(db, workspaceId, id, agent, { repoId: old, columnId })), ONLY_A_PERSON);
  assert.equal(all("SELECT status_check_at FROM agent_runs")[0].status_check_at, null);
  assert.deepEqual([row(id).project_id, row(id).status], [app, "active"]);
});

test("one session that claimed the ticket in both repos proves it only with the checks of the second", async () => {
  const { make, patch, verdict, app, old, settings, claim, send, handOff, markBuilt } = await setup();
  await settings("app", { requireProof: true });
  const id = await make(old);
  await claim(id);
  await send({ checks: [check()], state: state() });
  await handOff(id);
  await patch(id, { repoId: app });
  await claim(id);
  await handOff(id);
  assert.match((await markBuilt(id)).error!, /No test ran\./);
  await send({ checks: [check()], state: state() });
  assert.equal((await markBuilt(id)).error, undefined);
  assert.equal(verdict(id), "verified");
});

test("work done before the repo was set counts once it is", async () => {
  const { relay, db, make, item, agent, row, verdict, all, app, claim, send, handOff, markBuilt, merge, look, settings } = await setup();
  await settings("app", { mergeReleases: "no" });
  const id = await make();
  const session = await claim(id);
  const at = tick();
  await send({ checks: [check()], state: state({ commits: [{ id: HEAD, subject: "Add search", made: { at, branch: "feature", wrote: at } }] }) });
  assert.equal(all("SELECT git_branch FROM checkpoints WHERE session_id = ?", session)[0].git_branch, "feature");
  // The branch comes from the commits.
  await handOff(id, { gitBranch: undefined });
  merge();
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);

  await setTicketRepo(db, await item(id), app, agent);
  assert.deepEqual([all("SELECT project_id FROM sessions")[0].project_id, row(id).repo_changed_at], [app, null]);
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr, verdict(id)], ["built", 34, "verified"]);

  // And for an agent's own call.
  const other = await make();
  await claim(other);
  await send({ checks: [check()], state: state() });
  await handOff(other, { gitBranch: "other" });
  relay.sqlite.exec("UPDATE projects SET require_proof = 1 WHERE slug = 'app'");
  assert.equal((await markBuilt(other)).error, NO_REPO);
  await setTicketRepo(db, await item(other), app, agent);
  assert.equal((await markBuilt(other)).error, undefined);
  assert.equal(verdict(other), "verified");
});

test("moving it back to the first repo makes that repo's work count again", async () => {
  for (const away of ["old", null]) {
    const { make, patch, row, all, verdict, app, old, worked, markBuilt, merge, look } = await setup();
    const id = await make(app);
    await worked(id);
    await patch(id, { repoId: away && old });
    merge();
    await look();
    assert.deepEqual([row(id).status, row(id).merged_pr], ["active", null]);
    await patch(id, { repoId: app });
    assert.equal(all("SELECT project_id FROM sessions")[0].project_id, app);
    await look();
    assert.deepEqual([row(id).status, row(id).merged_pr], ["built", 34]);
    await patch(id, { status: "active" });
    await markBuilt(id);
    assert.equal(verdict(id), "verified");
  }
});

test("a session on a ticket whose repo was cleared goes to the repo it gets next, and an older one stays where it was", async () => {
  const { make, patch, all, app, old, claim, handOff } = await setup();
  const id = await make(app);
  const first = await claim(id);
  await handOff(id);
  await patch(id, { repoId: null });
  const second = await claim(id);
  await handOff(id);
  await patch(id, { repoId: old });
  assert.deepEqual(all("SELECT id, project_id FROM sessions ORDER BY rowid"), [{ id: first, project_id: app }, { id: second, project_id: old }]);
});

test("a change of repo that lands while a ticket is judged or claimed counts first", async () => {
  const { relay, db, make, row, item, all, app, old, human, agent, settings, worked, send, call, claim, handOff, rightBefore } = await setup();
  const change = (id: string, repoId: string) =>
    relay.sqlite.prepare("UPDATE work_items SET project_id = ?, repo_changed_at = CASE WHEN project_id IS NULL THEN NULL ELSE ? END WHERE id = ?").run(repoId, Date.now() + 1, id);
  await settings("old", { requireProof: true });
  const id = await make(app);
  await worked(id);
  await send({ before: id, state: state() });
  rightBefore(/^update "work_items"/i, () => change(id, old));
  assert.match((await call("mark_built", { id })).error!, /requires proof/);
  assert.equal(row(id).status, "active");

  // An agent that saw no repo doesn't replace the one a person just set.
  const free = await make();
  const seen = await item(free);
  rightBefore(/^update "work_items"/i, () => change(free, old));
  assert.equal(await error(setTicketRepo(db, seen, app, agent)), ONLY_A_PERSON);
  assert.equal(row(free).project_id, old);
  // A person does, whatever it was read as.
  assert.equal((await setTicketRepo(db, seen, app, human)).repoId, app);

  // A session belongs to the repo that the ticket has when it starts.
  const claimed = await make();
  rightBefore(/^insert into "sessions"/i, () => change(claimed, old));
  const session = await claim(claimed);
  assert.equal(all("SELECT project_id FROM sessions WHERE id = ?", session)[0].project_id, old);
  await handOff(claimed);
});

test("a merge that was being looked for doesn't move a ticket whose repo changed meanwhile", async () => {
  // Also when it is back by then: what a person cleared stays cleared until the next look.
  for (const back of [false, true]) {
    const { relay, make, row, app, old, worked, merge, look } = await setup();
    const id = await make(app);
    await worked(id);
    merge();
    relay.github.onSync = () => {
      relay.github.onSync = null;
      relay.sqlite.prepare("UPDATE work_items SET project_id = ?, repo_changed_at = ? WHERE id = ?").run(back ? app : old, Date.now(), id);
    };
    await look();
    assert.equal(relay.github.onSync, null);
    assert.deepEqual([row(id).project_id, row(id).status, row(id).merged_pr, row(id).merge_checked_at], [back ? app : old, "active", null, null]);
  }
});

test("a session that went on in the other repo doesn't prove the ticket when it is back in the first", async () => {
  const { make, patch, row, verdict, app, old, settings, claim, send, handOff, markBuilt, merge, look } = await setup();
  await settings("app", { requireProof: true });
  const id = await make(app);
  await claim(id);
  await send({ checks: [check()], state: state() });
  await handOff(id);
  await patch(id, { repoId: old });
  await claim(id);
  await handOff(id);
  await patch(id, { repoId: app });
  // The folder is now about its claim in the other one.
  assert.match((await markBuilt(id)).error!, /requires proof/);
  // A merge moves it by the first repo's branch, and says no more than is known.
  merge();
  await look();
  assert.deepEqual([row(id).status, row(id).merged_pr, verdict(id)], ["built", 34, "unverified"]);
  await patch(id, { status: "active" });
  await claim(id);
  await handOff(id);
  assert.equal((await markBuilt(id)).error, undefined);
  assert.equal(verdict(id), "verified");
});

test("a handoff corrected after the change doesn't take the old repo's branch", async () => {
  const { api, make, patch, app, old, claim, send, handOff } = await setup();
  const branch = async (id: string) => (await api(`work/${id}`)).data.latestHandoff.gitBranch;
  const id = await make(app);
  await claim(id);
  const at = tick();
  await send({ state: state({ commits: [{ id: HEAD, subject: "Add search", made: { at, branch: "feature", wrote: at } }] }) });
  await handOff(id, { gitBranch: undefined });
  await handOff(id, { gitBranch: undefined });
  assert.equal(await branch(id), "feature");
  await patch(id, { repoId: old });
  await handOff(id, { gitBranch: undefined });
  assert.equal(await branch(id), null);
});

test("handoffs from before and after a change are told apart within a millisecond", async () => {
  const { relay, make, patch, row, all, app, old, handOff } = await setup();
  const id = await make(app);
  await handOff(id);
  const later = Date.now() + 60_000;
  relay.sqlite.prepare("UPDATE handoffs SET created_at = ?").run(later);
  await patch(id, { repoId: old });
  assert.ok(row(id).repo_changed_at >= later);
  relay.sqlite.prepare("UPDATE work_items SET repo_changed_at = ?").run(later + 60_000);
  await handOff(id);
  assert.ok(all("SELECT max(created_at) AS at FROM handoffs")[0].at > row(id).repo_changed_at);
});

test("a ticket that is moved while a session holds it is in progress in its new repo", async () => {
  const { make, patch, call, app, old, claim } = await setup();
  const id = await make(app);
  await claim(id);
  const holding = async (project: string) => (await call("open_project", { project })).data.inFlight?.map((entry: any) => entry.workItemId) ?? [];
  assert.deepEqual([await holding("app"), await holding("old")], [[id], []]);
  await patch(id, { repoId: old });
  assert.deepEqual([await holding("app"), await holding("old")], [[], [id]]);
});

test("home, the ticket page, its brief and get_work load for a ticket without a repo", async () => {
  const { db, make, api, call, claim, handOff, agent, app, workspaceId, all, human } = await setup();
  const id = await make(null, { title: "Write the launch post", assigneeId: human.userId });
  for (const repoId of [null, app]) await make(repoId, { status: "backlog" });
  const home = (await api("home")).data;
  assert.deepEqual(home.next.map((entry: any) => [entry.id, entry.repoId]), [[id, null]]);
  assert.deepEqual([home.backlog, home.backlogByRepo], [2, { [app]: 1 }]);
  assert.deepEqual(backlogOf(home as any)?.map(({ many }) => many), [1]);
  assert.equal(backlogWithoutRepo(home), 1);

  await claim(id);
  assert.equal((await api("home")).data.inFlight[0].workItem.title, "Write the launch post");
  const { status, data } = await api(`work/${id}`);
  assert.deepEqual([status, data.repo, data.item.repoId, data.lastSession.repoId], [200, null, null, null]);
  assert.deepEqual([data.brief.repo, data.brief.rules.length], [undefined, 1]);
  assert.equal((await api(`work/${id}/resume`)).status, 200);
  assert.equal((await api(`work/${id}/handoff`, "POST", { summary: "Half done", status: "blocked" })).status, 201);
  assert.ok(all("SELECT href FROM notifications").every((entry) => entry.href === `/app/work/${id}`));

  assert.deepEqual((await api("work")).data.map((entry: any) => entry.id).sort(), all("SELECT id FROM work_items").map((entry) => entry.id).sort());
  assert.deepEqual((await api("search?q=launch")).data.map((entry: any) => entry.id), [id]);
  assert.deepEqual((await api("repos/app")).data.items.map((entry: any) => entry.repoId), [app]);

  assert.equal((await call("get_work", { id })).data.work.title, "Write the launch post");
  const now = (await call("get_now", {})).data;
  assert.deepEqual([now.needsYou.work[0].id, now.needsYou.work[0].repo], [id, undefined]);
  assert.equal((await call("list_work", { query: "launch" })).data.work[0].id, id);
  assert.deepEqual((await call("list_work", { project: "app" })).data.work.map((entry: any) => entry.repo), ["app"]);
  assert.equal((await call("block_work", { id, reason: "Waiting" })).data.status, "blocked");
  assert.equal((await call("comment_work", { id, body: "Hi" })).data.ok, true);
  assert.equal((await claim(id)).slice(0, 4), "ses_");
  await handOff(id);

  // The same title is the same follow-up when neither has a repo.
  const file = (repoId: string | null) => fileFollowUp(db, workspaceId, agent, id, { type: "task", title: "Share it", repoId });
  const { item, existing } = await file(null);
  assert.deepEqual([item.repoId, existing], [null, false]);
  assert.deepEqual([(await file(null)).existing, (await file(app)).existing], [true, false]);
  assert.equal((await api(`work/${id}`)).data.followUps.length, 2);
});

test("the plugin's start and reports cope with a task that has no repo", async () => {
  const { relay, make, claim, send, all, app, settings } = await setup();
  const { token } = await relay.token();
  await settings("app", { requiredChecks: ["pnpm lint"] });
  await send({ state: state({ repo: "https://github.com/acme/app" }) });
  assert.equal(all("SELECT project_id FROM agent_runs")[0].project_id, app);
  const id = await make();
  await claim(id);
  await send({ checks: [], state: state({ uncommitted: ["a.ts"] }) });
  // On code that came after the last reading of the folder.
  await send({ checks: [check({ contentId: "content-2" })] });
  for (const source of ["startup", "compact"]) {
    const body = { v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), source, repo: "https://github.com/acme/app" };
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const res = await handleApi(new Request("https://relay.test/api/agent/start", { method: "POST", headers, body: JSON.stringify(body) }), "agent/start");
    assert.equal(res.status, 200);
    const { text, project } = (await res.json()) as any;
    assert.equal(project, "app");
    assert.match(text, new RegExp(`${id}\\): active, claimed by this session`));
  }
  await send({ stopped: "ended" });
  const [handoff] = all("SELECT automatic, facts FROM handoffs WHERE work_item_id = ?", id);
  assert.equal(handoff.automatic, 1);
  // Judged without the checks that the folder's own repo asks for. With those it would say "current".
  assert.deepEqual(JSON.parse(handoff.facts).checks.map((entry: any) => [entry.result, entry.ranOn]), [["passed", "unknown"]]);
});

test("a tab from before the rename makes its ticket in the repo it names", async () => {
  const { api, row, app } = await setup();
  const { data } = await api("work", "POST", { projectId: app, type: "task", title: "T" });
  assert.equal(row(data.id).project_id, app);
});

test("only a change of status without a repo looks for a repo that requires proof, and only in the workspace", async () => {
  const { relay, db, make, app, all, agent, workspaceId } = await setup();
  const id = await make(app);
  const from = relay.sql().length;
  await updateWorkItem(db, workspaceId, id, agent, { status: "built" });
  const asked = relay.sql().slice(from).filter((sql) => sql.includes("require_proof = 1"));
  assert.equal(asked.length, 1);
  const plan = all(`EXPLAIN QUERY PLAN ${asked[0]}`, ...Array.from(asked[0].matchAll(/\?/g), () => "x")).map((step) => step.detail as string);
  assert.ok(plan.some((step) => /^SEARCH projects USING INDEX idx_projects_workspace \(workspace_id=\?\)/.test(step)), plan.join("\n"));
  assert.deepEqual(plan.filter((step) => /^SCAN (?!CONSTANT|json_each)/.test(step)), []);
  // SQLite only runs the branch of a CASE that it takes.
  assert.match(asked[0], /CASE WHEN .* IS NULL\s+THEN EXISTS/s);
});
