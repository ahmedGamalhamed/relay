import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const json = async (res: Response) => (await res.json()) as any;

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token("claude-code");
  return { relay, token };
}

test("an agent fills a new project's context and it is versioned", async () => {
  const { relay, token } = await setup();
  const opened = await relay.call(token, "open_project", { folder: "shop", create: true, agent: "claude-code" });
  assert.equal(opened.error, undefined);
  const page = opened.data.context.at(-1);
  assert.ok(page.id);
  const wrote = await relay.call(token, "write_context", {
    id: page.id, title: "Stack", body: "Astro on Workers", scope: "project", project: "shop", agent: "claude-code",
  });
  assert.equal(wrote.error, undefined);
  const project = (await relay.sqlite.prepare("SELECT id FROM projects WHERE slug = 'shop'").get()) as any;
  const pages = await json(await relay.api(`context?projectId=${project.id}`));
  assert.ok(pages.some((p: any) => p.id === page.id && p.body === "Astro on Workers"));
  const history = await json(await relay.api(`revisions?entityType=context&entityId=${page.id}`));
  assert.equal(history[0].action, "update");
  assert.equal(history[0].changedBy, "claude-code");
});

test("a project page needs a project", async () => {
  const { relay, token } = await setup();
  const out = await relay.call(token, "write_context", { title: "A", body: "b", scope: "project" });
  assert.equal(out.error, "project is required for a project page");
  const rule = await relay.call(token, "add_rule", { title: "A", body: "b", scope: "project" });
  assert.equal(rule.error, "project is required for a project rule");
});

test("create_work makes a feature under a parent", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const parent = await relay.call(token, "create_task", { project: "app", title: "Search" });
  const made = await relay.call(token, "create_work", { project: "app", type: "feature", title: "Filters", parentId: parent.data.id });
  assert.equal(made.error, undefined);
  const row = (await relay.sqlite.prepare("SELECT parent_id, type FROM work_items WHERE id = ?").get(made.data.id)) as any;
  assert.equal(row.parent_id, parent.data.id);
  assert.equal(row.type, "feature");
  const bad = await relay.call(token, "create_work", { project: "app", type: "task", title: "X", parentId: "wrk_nope" });
  assert.equal(bad.error, "Parent not found");
});

test("update_work moves and re-prioritises", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const made = await relay.call(token, "create_task", { project: "app", title: "Search" });
  const out = await relay.call(token, "update_work", { id: made.data.id, status: "next", priority: "high" });
  assert.equal(out.error, undefined);
  const got = await relay.call(token, "get_work", { id: made.data.id });
  assert.equal(got.data.work.status, "next");
  assert.equal(got.data.work.priority, "high");
});

test("bad values are refused with the allowed ones", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const made = await relay.call(token, "create_task", { project: "app", title: "Search" });
  const bad = await relay.call(token, "update_work", { id: made.data.id, status: "done" });
  assert.equal(bad.error, "Invalid status: done. Use one of inbox, backlog, next, active, blocked, built, released, dropped");
  const got = await relay.call(token, "get_work", { id: made.data.id });
  assert.equal(got.data.work.status, "inbox");
  const type = await relay.call(token, "create_work", { project: "app", type: "bug", title: "X" });
  assert.match(type.error!, /^Invalid type: bug\. Use one of /);
  assert.match(type.error!, /task/);
});

test("another workspace's ids are not found", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const made = await relay.call(token, "create_task", { project: "app", title: "Search" });
  const opened = await relay.call(token, "open_project", { project: "app" });
  const ctx = opened.data.context[0];
  const rule = await relay.call(token, "add_rule", { title: "Use pnpm", body: "Always", scope: "workspace" });
  assert.equal(rule.error, undefined);
  await relay.devSignIn("other@example.com", "Other");
  const other = (await relay.token("other")).token;
  const work = await relay.call(other, "update_work", { id: made.data.id, title: "Hacked" });
  assert.equal(work.error, "Work item not found");
  const page = await relay.call(other, "write_context", { id: ctx.id, title: "Hacked", body: "x", scope: "workspace" });
  assert.equal(page.error, "Context page not found");
  const rules = await relay.call(other, "update_rule", { id: rule.data.id, title: "Hacked" });
  assert.equal(rules.error, "Rule not found");
  const titles = (await relay.sqlite.prepare("SELECT title FROM work_items UNION ALL SELECT title FROM rules UNION ALL SELECT title FROM context_pages").all()) as any[];
  assert.ok(!titles.some((row) => row.title === "Hacked"));
});

test("a rule an agent adds shows in recent changes with its machine", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const project = (await relay.sqlite.prepare("SELECT id FROM projects").get()) as any;
  const added = await relay.call(token, "add_rule", {
    title: "Use pnpm", body: "Always", scope: "project", project: "app", agent: "codex", machine: "desktop",
  });
  assert.equal(added.error, undefined);
  const changes = await json(await relay.api(`changes?projectId=${project.id}`));
  assert.equal(changes[0].changedBy, "codex");
  assert.equal(changes[0].machine, "desktop");
});

test("a work item needs a type", async () => {
  const { relay, token } = await setup();
  const project = await json(await relay.addProject());
  const out = await relay.call(token, "create_work", { project: "app", title: "X" });
  assert.match(out.error!, /^Invalid type: \(none\)\. Use one of /);
  const res = await relay.api("work", { method: "POST", body: { projectId: project.id, title: "X" } });
  assert.equal(res.status, 400);
});

test("an assignee must belong to the workspace", async () => {
  const { relay, token } = await setup();
  const project = await json(await relay.addProject());
  const mine = (await relay.sqlite.prepare("SELECT id FROM users").get()) as any;
  const made = await json(await relay.api("work", { method: "POST", body: { projectId: project.id, type: "task", title: "X", assigneeId: mine.id } }));
  assert.equal(made.assigneeId, mine.id);
  await relay.devSignIn("other@example.com", "Other");
  const outsider = (await relay.sqlite.prepare("SELECT id FROM users WHERE email = 'other@example.com'").get()) as any;
  await relay.devSignIn();
  const bad = await relay.api(`work/${made.id}`, { method: "PATCH", body: { assigneeId: outsider.id } });
  assert.equal(bad.status, 404);
  const create = await relay.api("work", { method: "POST", body: { projectId: project.id, type: "task", title: "Y", assigneeId: outsider.id } });
  assert.equal(create.status, 404);
  const cleared = await relay.api(`work/${made.id}`, { method: "PATCH", body: { assigneeId: null } });
  assert.equal(cleared.status, 200);
  const row = (await relay.sqlite.prepare("SELECT assignee_id FROM work_items WHERE id = ?").get(made.id)) as any;
  assert.equal(row.assignee_id, null);
  void token;
});

test("a handoff with an unknown status is refused and leaves the session open", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const made = await relay.call(token, "create_task", { project: "app", title: "Search" });
  await relay.call(token, "claim_work", { id: made.data.id, agent: "codex" });
  const bad = await relay.call(token, "leave_handoff", { id: made.data.id, summary: "Did it", nextAction: "Ship", status: "done" });
  assert.equal(bad.error, "Invalid status: done. Use one of inbox, backlog, next, active, blocked, built, released, dropped");
  const got = await relay.call(token, "get_work", { id: made.data.id });
  assert.equal(got.data.work.status, "active");
  assert.equal(got.data.lastSession.status, "active");
  assert.equal(got.data.resume, undefined);
});

test("list_work refuses filters that don't exist instead of returning nothing", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  await relay.call(token, "create_task", { project: "app", title: "Search" });
  const status = await relay.call(token, "list_work", { status: "open" });
  assert.equal(status.error, "Invalid status: open. Use one of inbox, backlog, next, active, blocked, built, released, dropped");
  const type = await relay.call(token, "list_work", { type: "bug" });
  assert.equal(type.error, "Invalid type: bug. Use one of issue, task, idea, feature");
});

test("list_work reads on from where a long list was cut", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  for (let n = 0; n < 33; n++) await relay.call(token, "create_task", { project: "app", title: `Task ${n}` });
  const first = await relay.call(token, "list_work", {});
  assert.equal(first.data.work.length, 30);
  assert.equal(first.data.more, 3);
  const rest = await relay.call(token, "list_work", { offset: 30 });
  assert.equal(rest.data.work.length, 3);
  assert.equal(rest.data.more, undefined);
  const ids = [...first.data.work, ...rest.data.work].map((item: any) => item.id);
  assert.equal(new Set(ids).size, 33);
});

test("get_work reads older comments", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const { data } = await relay.call(token, "create_task", { project: "app", title: "Search" });
  for (let n = 0; n < 7; n++) await relay.call(token, "comment_work", { id: data.id, body: `c${n}` });
  const newest = await relay.call(token, "get_work", { id: data.id });
  assert.deepEqual(newest.data.comments.map((c: any) => c.body), ["c2", "c3", "c4", "c5", "c6"]);
  assert.equal(newest.data.olderComments, 2);
  const older = await relay.call(token, "get_work", { id: data.id, skipComments: 5 });
  assert.deepEqual(older.data.comments.map((c: any) => c.body), ["c0", "c1"]);
  assert.equal(older.data.olderComments, undefined);
});

test("list_work finds open work by words in its title or description", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const title = await relay.call(token, "create_task", { project: "app", title: "Retry failed webhooks" });
  const body = await relay.call(token, "create_task", { project: "app", title: "Billing", body: "Webhooks fail, so retry them" });
  const closed = await relay.call(token, "create_task", { project: "app", title: "Retry webhooks once" });
  await relay.call(token, "update_work", { id: closed.data.id, status: "released" });
  await relay.call(token, "create_task", { project: "app", title: "Retry uploads" });
  const found = await relay.call(token, "list_work", { query: "webhooks retry" });
  assert.deepEqual(found.data.work.map((item: any) => item.id).sort(), [title.data.id, body.data.id].sort());
  const released = await relay.call(token, "list_work", { query: "webhooks retry", status: "released" });
  assert.deepEqual(released.data.work.map((item: any) => item.id), [closed.data.id]);
});

test("a link copied from the app works wherever an id does", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  const project = "https://relay.test/app/projects/app";
  const made = await relay.call(token, "create_work", { project, type: "task", title: "Search" });
  assert.equal(made.error, undefined);
  const link = `https://relay.test/app/work/${made.data.id}`;
  const got = await relay.call(token, "get_work", { id: `${link}?from=inbox#comments` });
  assert.equal(got.data?.work.id, made.data.id);
  const child = await relay.call(token, "create_work", { project: "app", type: "task", title: "Filters", parentId: link });
  assert.equal(child.error, undefined);
  const opened = await relay.call(token, "open_project", { project });
  assert.equal(opened.data?.project.slug, "app");
});

const UNLISTED = ["create_issue", "create_task", "capture_idea", "resume_work", "update_progress"];

test("tools that repeat another tool are not listed", async () => {
  const { relay, token } = await setup();
  const { body } = await relay.mcp(token, "tools/list");
  const names = body.result.tools.map((tool: any) => tool.name);
  assert.deepEqual(names.filter((name: string) => UNLISTED.includes(name)), []);
  for (const name of ["create_work", "claim_work", "comment_work"]) assert.ok(names.includes(name), name);
});

test("a client that still calls an unlisted tool gets the same result as before", async () => {
  const { relay, token } = await setup();
  await relay.addProject();
  for (const [name, type] of [["create_issue", "issue"], ["create_task", "task"], ["capture_idea", "idea"]]) {
    const made = await relay.call(token, name, { project: "app", title: name });
    const got = await relay.call(token, "get_work", { id: made.data.id });
    assert.equal(got.data.work.type, type);
  }
  const { data } = await relay.call(token, "create_task", { project: "app", title: "Search" });
  assert.deepEqual((await relay.call(token, "update_progress", { id: data.id, body: "Use FTS" })).data, { ok: true });
  await relay.call(token, "claim_work", { id: data.id });
  await relay.call(token, "leave_handoff", { id: data.id, summary: "Half done", nextAction: "Finish" });
  const resumed = await relay.call(token, "resume_work", { id: data.id });
  assert.equal(resumed.data.resume.summary, "Half done");
});
