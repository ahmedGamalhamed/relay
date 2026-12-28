import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const { getDb } = await import("../apps/web/src/db/index.ts");
const { fileFollowUp, followUpsOf } = await import("../apps/web/src/lib/follow-ups.ts");

const FULL = "This ticket already has 10 follow-ups. Put the rest in the handoff's remaining list.";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const project = (await (await relay.addProject()).json()) as { slug: string };
  const create = (args: Record<string, unknown>) =>
    relay.call(token, "create_work", { project: project.slug, type: "task", ...args });
  const first = (await create({ title: "Add sign-in", status: "active" })).data.id as string;
  const follow = (title: string, args: Record<string, unknown> = {}) => create({ title, followsId: first, ...args });
  const row = (id: string) => relay.sqlite.prepare("SELECT * FROM work_items WHERE id = ?").get(id) as any;
  const count = () => (relay.sqlite.prepare("SELECT COUNT(*) AS n FROM work_items").get() as { n: number }).n;
  const drop = (id: string) => relay.call(token, "update_work", { id, status: "dropped" });
  return { relay, token, project, create, first, follow, row, count, drop };
}

test("a follow-up always starts in Inbox, linked to its ticket", async () => {
  const { relay, first, follow, row } = await setup();
  const res = await follow("Fix the typecheck", { status: "active" });
  assert.equal(res.error, undefined);
  assert.equal(res.data.status, "inbox");
  assert.equal(res.data.existing, undefined);
  assert.equal(row(res.data.id).follows_id, first);
  const db = await getDb(relay.env.DB as D1Database);
  assert.deepEqual(await followUpsOf(db, String(row(first).workspace_id), first), [{ id: res.data.id, number: "LOC-2", title: "Fix the typecheck", status: "inbox" }]);
});

test("the same title in the project returns the open ticket", async () => {
  const { follow, count, drop } = await setup();
  const made = (await follow("Fix the typecheck")).data.id;
  const again = await follow("fix the TYPECHECK ");
  assert.deepEqual(again.data, { id: made, number: "LOC-2", status: "inbox", team: "Local developer's workspace", repo: "app", existing: true });
  assert.equal(count(), 2);
  await drop(made);
  const next = await follow("Fix the typecheck");
  assert.notEqual(next.data.id, made);
  assert.equal(next.data.existing, undefined);
});

test("the same title in another project, or after release, makes a new ticket", async () => {
  const { relay, token, first, follow } = await setup();
  const made = (await follow("Fix the typecheck")).data.id;
  await relay.call(token, "create_project", { name: "Docs" });
  const other = await relay.call(token, "create_work", { project: "docs", type: "task", title: "Fix the typecheck", followsId: first });
  assert.notEqual(other.data.id, made);
  assert.equal(other.data.existing, undefined);
  await relay.call(token, "update_work", { id: made, status: "released" });
  const next = await follow("Fix the typecheck");
  assert.notEqual(next.data.id, made);
  assert.equal(next.data.existing, undefined);
});

test("of two open tickets with the title, the oldest is returned", async () => {
  const { relay, create, follow } = await setup();
  await create({ title: "Fix the typecheck" });
  const older = (await create({ title: "Fix the typecheck" })).data.id;
  relay.sqlite.prepare("UPDATE work_items SET created_at = 1 WHERE id = ?").run(older);
  assert.equal((await follow("Fix the typecheck")).data.id, older);
});

test("without followsId the same title makes a second ticket with the asked status", async () => {
  const { create, row, count } = await setup();
  const res = await create({ title: "Add sign-in", status: "next" });
  assert.equal(res.data.status, "next");
  assert.equal(row(res.data.id).follows_id, null);
  assert.equal(count(), 2);
});

test("an eleventh follow-up is refused", async () => {
  const { follow, count, drop } = await setup();
  const ids: string[] = [];
  for (let n = 0; n < 10; n++) ids.push((await follow(`Left over ${n}`)).data.id);
  // Dropped ones still count, or an agent could keep refilling Inbox.
  await drop(ids[0]);
  assert.equal((await follow("One more")).error, FULL);
  assert.equal(count(), 11);
  assert.deepEqual((await follow("Left over 1")).data, { id: ids[1], number: "LOC-3", status: "inbox", team: "Local developer's workspace", repo: "app", existing: true });
});

test("followsId from another workspace is refused", async () => {
  const { relay, first, count } = await setup();
  await relay.devSignIn("other@relay.local", "Other");
  const { token } = await relay.token();
  await relay.addProject("other/app");
  const res = await relay.call(token, "create_work", { project: "app", type: "task", title: "Peek", followsId: first });
  assert.equal(res.error, "Work item not found");
  assert.equal(count(), 1);
});

test("followsId can be a ticket in another project of the workspace", async () => {
  const { relay, token, first, row } = await setup();
  await relay.call(token, "create_project", { name: "Docs" });
  const res = await relay.call(token, "create_work", { project: "docs", type: "task", title: "Document sign-in", followsId: first });
  assert.equal(row(res.data.id).follows_id, first);
});

test("a link copied from the app works as followsId", async () => {
  const { create, first, row } = await setup();
  const res = await create({ title: "Fix the typecheck", followsId: `https://relay.test/app/work/${first}` });
  assert.equal(row(res.data.id).follows_id, first);
});

test("the app can't set follows_id on a new ticket", async () => {
  const { relay, first, row } = await setup();
  const { project_id } = row(first);
  const res = await relay.api("work", { method: "POST", body: { repoId: project_id, type: "task", title: "Typed", followsId: first } });
  assert.equal(row(((await res.json()) as { id: string }).id).follows_id, null);
});

test("open_project gives the number of Inbox tickets, not the tickets", async () => {
  const { relay, token, project, follow, drop } = await setup();
  const open = async () => (await relay.call(token, "open_project", { project: project.slug })).data;
  assert.equal("inbox" in (await open()), false);
  const made = (await follow("Fix the typecheck")).data.id;
  const data = await open();
  assert.equal(data.inbox, 1);
  assert.equal(data.work.some((item: any) => item.status === "inbox"), false);
  await drop(made);
  assert.equal("inbox" in (await open()), false);
});

const REMAINING = ["Fix the typecheck", "Check on a real phone"];

async function handedOff() {
  const ctx = await setup();
  const call = (name: string, args: Record<string, unknown> = {}) => ctx.relay.call(ctx.token, name, { id: ctx.first, ...args });
  const handoff = (args: Record<string, unknown> = {}) =>
    call("leave_handoff", { summary: "Built it", nextAction: "Ship", remaining: REMAINING, ...args });
  return { ...ctx, call, handoff };
}

test("mark_built asks for the leftovers to be filed", async () => {
  const { first, call, handoff } = await handedOff();
  await handoff();
  assert.deepEqual((await call("mark_built")).data.leftovers, {
    left: REMAINING,
    next: `Left undone. File each one that is real work with create_work and followsId=${first}. Leave steps only a person can do in the handoff.`,
  });
});

test("leftovers come only from the latest handoff", async () => {
  const { relay, call, handoff } = await handedOff();
  await handoff();
  // Both can land in the same millisecond, so age the first one.
  relay.sqlite.prepare("UPDATE handoffs SET created_at = 1").run();
  await handoff({ remaining: ["Write the docs"] });
  assert.deepEqual((await call("mark_built")).data.leftovers.left, ["Write the docs"]);
});

test("a leftover already filed isn't asked for again", async () => {
  const { follow, call, handoff } = await handedOff();
  await handoff();
  await follow(" fix the TYPECHECK");
  assert.deepEqual((await call("mark_built")).data.leftovers.left, ["Check on a real phone"]);
  await follow("Check on a real phone");
  assert.equal("leftovers" in (await call("mark_built")).data, false);
});

test("leave_handoff asks only when it finishes the ticket", async () => {
  const { handoff } = await handedOff();
  assert.equal("leftovers" in (await handoff()).data, false);
  assert.equal("leftovers" in (await handoff({ status: "blocked" })).data, false);
  assert.deepEqual((await handoff({ status: "built" })).data.leftovers.left, REMAINING);
  assert.deepEqual((await handoff({ status: "released", remaining: ["Write the docs"] })).data.leftovers.left, ["Write the docs"]);
});

test("a follow-up is in its ticket's team, and without a repo only that team's tickets can be the same one", async () => {
  const { relay, first } = await setup();
  const db = await getDb(relay.env.DB as any);
  const [{ workspace_id: workspace, id: userId }] = relay.sqlite.prepare("SELECT m.workspace_id, u.id FROM members m JOIN users u ON u.id = m.user_id").all() as any[];
  const by = { type: "agent" as const, name: "Codex", userId };
  const send = async (path: string, method: string, body: unknown) => {
    const res = await relay.api(path, { method, body });
    assert.ok(res.ok, `${path} ${res.status}`);
  };
  await send("teams", "POST", { name: "Design" });
  const design = (relay.sqlite.prepare("SELECT team_id FROM team_keys WHERE key = 'DES'").get() as any).team_id;
  const file = (from: string) => fileFollowUp(db, workspace, by, from, { type: "task", title: "Fix the typecheck" });
  const ours = await file(first);
  await send("work", "POST", { team: "LOC", type: "task", title: "Theirs" });
  const { id: theirs } = relay.sqlite.prepare("SELECT id FROM work_items WHERE title = 'Theirs'").get() as any;
  await send(`work/${theirs}`, "PATCH", { team: "DES" });

  const from = relay.sql().length;
  const made = await file(theirs);
  assert.deepEqual([made.existing, made.item.teamId, made.item.status], [false, design, "inbox"]);
  assert.deepEqual([(await file(theirs)).item.id, (await file(theirs)).existing], [made.item.id, true]);
  assert.deepEqual([(await file(first)).item.id, ours.item.teamId === design], [ours.item.id, false]);
  // Tickets without a repo are looked up in the team, not among every customer's.
  const asked = relay.sql().slice(from).filter((sql) => /"project_id" is null/i.test(sql));
  assert.ok(asked.length);
  for (const sql of asked) {
    const plan = relay.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((step) => String(step.detail));
    assert.ok(plan.some((step) => /idx_work_team \(team_id=\? AND status=\?/.test(step)), plan.join("\n"));
  }
});
