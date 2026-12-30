// Changing several tickets in one call, what it asks first, and taking it back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams, scans } from "./support/teams.mts";

const { inArray } = await import("../apps/web/node_modules/drizzle-orm/index.js");
const { workItems } = await import("../apps/web/src/db/schema.ts");
const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { changeWork, undoWork } = await import("../apps/web/src/lib/change-work.ts");
const { columnOf, columnsOf } = await import("../apps/web/src/lib/columns.ts");
const { byPlace, neighboursOf } = await import("../apps/web/src/lib/place.ts");

// Every look at the clock is a millisecond later, so that tickets made in a row never get the same moment.
let clock = Date.now();
Date.now = () => ++clock;

const VERIFIED = JSON.stringify({ verdict: "verified", reason: "Checks passed on the current code.", rerun: null, checks: [] });
const UNVERIFIED = JSON.stringify({ verdict: "unverified", reason: "No test ran.", rerun: null, checks: [] });

async function setup() {
  const sams = await samsTeams();
  const { relay, db, workspace, first, all, send, done, ticket, row } = sams;
  const [{ user_id: sam }] = all("SELECT user_id FROM members WHERE workspace_id = ?", workspace);
  const by = { type: "human", name: "Sam", userId: sam as string } as const;
  const column = (status: string, team = first) => `col_${team}_${status}`;
  /** The titles in a column from the top, as the app would show them. */
  const order = async (id: string) => {
    const columns = await columnsOf(db, workspace);
    const items = await db.select().from(workItems).orderBy(byPlace);
    return items.filter((item) => columnOf(item, columns)?.id === id).map((item) => item.title);
  };
  /** Tickets with these titles in a column, the first one at the top. Gives their ids. */
  const fill = async (titles: string[], over: Record<string, unknown> = {}) => {
    const ids: Record<string, string> = {};
    for (const title of [...titles].reverse()) ids[title] = (await ticket(title, over)).id;
    return ids;
  };
  const addColumn = (id: string, name: string, status: string, position = 9, team = first) =>
    all("INSERT INTO board_columns (id, workspace_id, team_id, name, status, position) VALUES (?, ?, ?, ?, ?, ?)", id, workspace, team, name, status, position);
  /** A teammate in Sam's workspace. */
  const teammate = (id: string, name: string) => {
    all("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, 1)", id, `${id}@example.com`, name);
    all("INSERT INTO members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', 1)", `mem_${id}`, workspace, id);
    return id;
  };
  /** Catches the emails instead of sending them. */
  const emails = (send?: () => never) => {
    const sent: any[] = [];
    Object.assign(relay.env, { EMAIL: { send: async (message: any) => (send?.(), sent.push(message)) }, EMAIL_FROM: "support@versolle.com" });
    return sent;
  };
  const change = (body: Record<string, unknown>) => done("work/change", "POST", body);
  const undo = (entries: unknown) => done("work/undo", "POST", { undo: entries });
  const number = (id: string) => `SAM-${row(id).number}`;
  const setProof = (id: string, proof: string) => all("UPDATE work_items SET proof = ? WHERE id = ?", proof, id);
  const notices = () => all("SELECT user_id, title, body, href FROM notifications ORDER BY rowid");
  const without = (id: string, ...names: string[]) => Object.fromEntries(Object.entries(row(id)).filter(([name]) => !names.includes(name)));
  return { ...sams, by, sam: sam as string, column, order, fill, addColumn, teammate, emails, change, undo, number, setProof, notices, without };
}

test("a drop between two tickets sets column and place, and get_now shows it", async () => {
  const { ok, column, order, place, history, fill, change } = await setup();
  const { A, B } = await fill(["A", "B", "C"]);
  const { X } = await fill(["X"], { status: "backlog" });
  const { done, failed, asks, undo } = await change({ ids: [X], columnId: column("next"), at: { after: A, before: B } });
  assert.deepEqual([done, failed, asks, undo.length], [[X], [], undefined, 1]);
  assert.deepEqual(await order(column("next")), ["A", "X", "B", "C"]);
  assert.deepEqual(place(X), ["next", "Next"]);
  assert.deepEqual((await ok("get_now", {})).next.work.map((item: any) => item.title), ["A", "X", "B", "C"]);
  assert.deepEqual(history(X), ["Sam: Created task", "Sam: Moved to next"]);
});

test("reordering alone changes no updated_at and adds no activity", async () => {
  const { column, order, history, fill, change, without } = await setup();
  const { A, B, C } = await fill(["A", "B", "C"]);
  const seen = () => [A, B, C].map((id) => [without(id, "place"), history(id)]);
  const before = seen();
  await change({ ids: [C], columnId: column("next"), at: { after: A } });
  assert.deepEqual(await order(column("next")), ["A", "C", "B"]);
  // Without the column, it stays in the one it is in.
  await change({ ids: [B], at: { before: A } });
  assert.deepEqual(await order(column("next")), ["B", "A", "C"]);
  await change({ ids: [C], at: {} });
  assert.deepEqual(await order(column("next")), ["C", "B", "A"]);
  // The column it is in, and no place, is no change.
  assert.deepEqual((await change({ ids: [A], columnId: column("next") })).done, [A]);
  assert.deepEqual((await change({ ids: [A], status: "next" })).done, [A]);
  assert.deepEqual(await order(column("next")), ["C", "B", "A"]);
  assert.deepEqual(seen(), before);
});

test("several tickets keep their order among themselves", async () => {
  const { all, column, order, row, history, fill, change, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next");
  const { A, B, C, D } = await fill(["A", "B", "C", "D"]);
  const { X, Y, Z } = await fill(["X", "Y", "Z"], { status: "backlog" });
  assert.deepEqual((await change({ ids: [X, Y, Z], columnId: column("next"), at: { after: A } })).done, [X, Y, Z]);
  assert.deepEqual(await order(column("next")), ["A", "X", "Y", "Z", "B", "C", "D"]);
  // Next to one that moves as well, and in an order that isn't the one they had.
  await change({ ids: [D, X, B], columnId: column("next"), at: { after: A } });
  assert.deepEqual(await order(column("next")), ["A", "D", "X", "B", "Y", "Z", "C"]);
  await change({ ids: [Y, D], columnId: column("next"), at: { before: D } });
  assert.deepEqual(await order(column("next")), ["A", "Y", "D", "X", "B", "Z", "C"]);
  // Another column of the same status, from a menu: the top.
  await fill(["S"], { columnId: "col_soon", status: undefined });
  await change({ ids: [B, A], columnId: "col_soon" });
  assert.deepEqual(await order("col_soon"), ["B", "A", "S"]);
  assert.equal(history(B).at(-1), "Sam: Moved to Soon");
  // One apart, so a drop between two of them has room.
  assert.equal(row(A).place - row(B).place, 1);
  const places = () => all("SELECT id, place FROM work_items WHERE id IN (?, ?) ORDER BY id", A, B);
  const before = places();
  await change({ ids: [C], columnId: "col_soon", at: { after: B } });
  assert.deepEqual(await order("col_soon"), ["B", "C", "A", "S"]);
  assert.deepEqual(places(), before);
  // What goes to the top next is above all of them.
  await change({ ids: [Z], columnId: "col_soon" });
  assert.equal((await order("col_soon"))[0], "Z");
});

test("one bad ticket fails alone, by number, and the rest change", async () => {
  const { relay, done, fill, change, column, row, number } = await setup();
  const { A, B } = await fill(["A", "B"]);
  await done("teams", "POST", { name: "Design" });
  const { D } = await fill(["D"], { team: "DES", repoId: undefined });
  await relay.devSignIn("ana@example.com", "Ana");
  const theirs = await done("work", "POST", { type: "task", title: "Theirs", status: "next" });
  await relay.devSignIn("sam@example.com", "Sam");

  const reply = await change({ ids: [A, theirs.id, D, "SAM-99", "wrk_none", number(B), B, A], columnId: column("active") });
  assert.deepEqual(reply.done, [A, B]);
  assert.deepEqual(reply.failed, [
    { id: theirs.id, number: theirs.id, why: "Ticket not found" },
    { id: D, number: "DES-1", why: "That column belongs to another team." },
    { id: "SAM-99", number: "SAM-99", why: "Ticket not found" },
    { id: "wrk_none", number: "wrk_none", why: "Ticket not found" },
  ]);
  assert.deepEqual([A, B, D, theirs.id].map((id) => row(id).status), ["active", "active", "next", "next"]);
});

test("with a status, each ticket goes to its own team's first column for it", async () => {
  const { done, all, fill, change, order, column, place, addColumn } = await setup();
  const design = await done("teams", "POST", { name: "Design" });
  await done("teams/DES", "PATCH", { triage: false });
  addColumn("col_first", "Doing", "active", -1, design.id);
  addColumn("col_review", "Review", "active", 9);
  const { A, B } = await fill(["A", "B"]);
  const { D } = await fill(["D"], { team: "DES", repoId: undefined });
  const { R } = await fill(["R"], { columnId: "col_review", status: undefined });
  await fill(["old"], { status: "active" });
  assert.deepEqual((await change({ ids: [B, D, A, R], status: "active" })).done, [B, D, A, R]);
  assert.deepEqual(await order(column("active")), ["B", "A", "old"]);
  assert.deepEqual([place(D), place(R)], [["active", "Doing"], ["active", "Review"]]);
  // A team without Triage has it go to Backlog.
  await change({ ids: [A, D], status: "inbox" });
  assert.deepEqual([place(A)[0], place(D)[0]], ["inbox", "backlog"]);
  assert.equal(all("SELECT count(*) AS many FROM work_items WHERE place IS NULL")[0].many, 0);
});

test("a Verified ticket isn't moved out of Built until the person agrees", async () => {
  const { fill, change, column, row, number, setProof, without } = await setup();
  const { A } = await fill(["A"], { status: "built" });
  const { B } = await fill(["B"]);
  // After the board was loaded, so only the server knows.
  setProof(A, VERIFIED);
  const before = [without(A), without(B)];
  const first = await change({ ids: [A, B], columnId: column("active") });
  assert.deepEqual(first, { done: [], failed: [], asks: { verified: [number(A)], repo: [] } });
  assert.deepEqual([without(A), without(B)], before);
  const second = await change({ ids: [A], columnId: column("active"), agreed: first.asks });
  assert.equal(second.done.length, 1);
  assert.equal(second.undo?.length ?? 0, 0);
  assert.deepEqual([row(A).status, row(A).proof], ["active", null]);
});

test("a ticket that becomes Verified while the change is on its way isn't moved", async () => {
  const { all, fill, change, column, row, rightBefore, setProof } = await setup();
  const { A, B } = await fill(["A", "B"], { status: "built" });
  setProof(A, UNVERIFIED);
  const ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET proof = ?, updated_at = updated_at + 1 WHERE id = ?", VERIFIED, A));
  const { done, failed } = await change({ ids: [A, B], columnId: column("active") });
  ran();
  assert.deepEqual([done, failed.map((one: any) => [one.id, one.why])], [[B], [[A, "Someone changed it at the same moment."]]]);
  assert.deepEqual([row(A).status, row(A).proof, row(B).status], ["built", VERIFIED, "active"]);
});

test("what the person agreed to covers only the tickets the question named, and only what it said of them", async () => {
  const { all, done, fill, change, column, row, number, setProof } = await setup();
  const site = await done("repos", "POST", { name: "Site" });
  const { A, B } = await fill(["A", "B"], { status: "built" });
  setProof(A, VERIFIED);
  const move = { ids: [A, B], columnId: column("active") };
  const { asks } = await change(move);
  assert.deepEqual(asks, { verified: [number(A)], repo: [] });
  setProof(B, VERIFIED);
  const again = await change({ ...move, agreed: asks });
  assert.deepEqual(again, { done: [], failed: [], asks: { verified: [A, B].map(number), repo: [] } });
  assert.deepEqual([row(A).status, row(B).status], ["built", "built"]);

  // Yes to one loss is no yes to the other.
  const both = { ...move, repoId: site.id };
  const named = [A, B].map(number);
  for (const agreed of [{ verified: named, repo: [] }, { verified: [], repo: named }]) {
    assert.deepEqual(await change({ ...both, agreed }), { done: [], failed: [], asks: { verified: named, repo: named } });
  }
  assert.deepEqual((await change({ ...both, agreed: { verified: named, repo: named } })).done, [A, B]);
  assert.equal(all("SELECT count(*) AS many FROM work_items WHERE project_id = ?", site.id)[0].many, 2);
});

test("a merge or a repo recorded while a change is on its way is asked about, though updated_at stays", async () => {
  const { all, app, done, fill, change, row, rightBefore, setProof, column } = await setup();
  const site = await done("repos", "POST", { name: "Site" });
  const { M } = await fill(["M"]);
  const { bare, free } = await fill(["bare", "free"], { status: "built", repoId: undefined, team: "SAM" });
  setProof(bare, VERIFIED);
  const merge = (id: string) => all("UPDATE work_items SET merged_at = 5, merged_pr = 34 WHERE id = ?", id);
  const failure = async (id: string, statement: RegExp, meanwhile: () => void, body: object) => {
    const ran = rightBefore(statement, meanwhile);
    const reply = await change({ ids: [id], ...body });
    ran();
    assert.deepEqual([reply.done, reply.failed.map((one: any) => one.why)], [[], ["Someone changed it at the same moment."]]);
  };
  // Before the change reads the ticket for itself, and after.
  for (const statement of [/"as_read"/, /^update "work_items"/]) {
    all("UPDATE work_items SET merged_at = NULL, merged_pr = NULL WHERE id = ?", M);
    await failure(M, statement, () => merge(M), { repoId: site.id });
    assert.deepEqual([row(M).merged_at, row(M).project_id], [5, app]);

    all("UPDATE work_items SET project_id = NULL WHERE id = ?", bare);
    await failure(bare, statement, () => all("UPDATE work_items SET project_id = ? WHERE id = ?", app, bare), { repoId: site.id });
    assert.deepEqual([JSON.parse(row(bare).proof).verdict, row(bare).project_id], ["verified", app]);
  }
  // The same for a verdict.
  const { late } = await fill(["late"], { status: "built" });
  await failure(late, /"as_read"/, () => setProof(late, VERIFIED), { columnId: column("next") });
  assert.deepEqual([row(late).status, row(late).proof], ["built", VERIFIED]);
  // Where nothing is lost it goes on, with what was recorded.
  const ran = rightBefore(/^update "work_items"/, () => merge(free));
  assert.deepEqual((await change({ ids: [free], columnId: column("released") })).done, [free]);
  ran();
  assert.deepEqual([row(free).status, row(free).merged_at], ["released", 5]);
});

test("Released to Built asks, Built to Released and Built to In QA don't", async () => {
  const { fill, change, column, place, row, setProof, addColumn } = await setup();
  addColumn("col_qa", "In QA", "built");
  const { A } = await fill(["A"], { status: "built" });
  setProof(A, VERIFIED);
  const asksFor = async (columnId: string) => (await change({ ids: [A], columnId })).asks?.verified.length ?? 0;
  assert.equal(await asksFor("col_qa"), 0);
  assert.deepEqual(place(A), ["built", "In QA"]);
  assert.equal(await asksFor(column("released")), 0);
  assert.equal(JSON.parse(row(A).proof).verdict, "verified");
  assert.equal(await asksFor("col_qa"), 1);
  // Dropped clears the proof as well.
  assert.equal(await asksFor(column("dropped")), 1);
  assert.deepEqual(place(A), ["released", "Released"]);
  // What isn't Verified is no loss.
  setProof(A, UNVERIFIED);
  assert.equal(await asksFor(column("next")), 0);
});

test("a change of repo asks when it would clear a verdict or a merge", async () => {
  const { all, app, done, fill, change, row, number, setProof, history } = await setup();
  const site = await done("repos", "POST", { name: "Site" });
  const strict = await done("repos", "POST", { name: "Strict" });
  all("UPDATE projects SET required_checks = '[\"pnpm test\"]' WHERE id = ?", strict.id);
  const { proven, plain } = await fill(["proven", "plain"], { status: "built" });
  const { merged, open } = await fill(["merged", "open"]);
  const { bare } = await fill(["bare"], { status: "built", repoId: undefined, team: "SAM" });
  setProof(proven, UNVERIFIED);
  setProof(bare, VERIFIED);
  all("UPDATE work_items SET merged_at = 5, merged_pr = 34 WHERE id = ?", merged);
  const ids = [proven, plain, merged, open, bare];
  // A ticket without a repo keeps its verdict in one that lists no checks.
  assert.deepEqual(await change({ ids, repoId: site.id }), { done: [], failed: [], asks: { verified: [], repo: [number(proven), number(merged)] } });
  assert.deepEqual((await change({ ids, repoId: strict.id })).asks.repo, [proven, merged, bare].map(number));
  assert.deepEqual((await change({ ids: [proven, merged], repoId: app })).done, [proven, merged]);
  assert.deepEqual(ids.map((id) => row(id).project_id), [app, app, app, app, null]);

  const { asks } = await change({ ids, repoId: site.id });
  const { done: changed, undo } = await change({ ids, repoId: site.id, agreed: asks });
  assert.deepEqual([changed, undo], [ids, undefined]);
  assert.ok(ids.every((id) => row(id).project_id === site.id));
  assert.deepEqual([row(merged).merged_at, JSON.parse(row(proven).proof).verdict, JSON.parse(row(bare).proof).verdict], [null, "none", "verified"]);
  assert.equal(history(open).at(-1), "Sam: Repo changed to Site");
  await change({ ids: [open], repoId: null });
  assert.equal(row(open).project_id, null);
});

test("undo puts back column, place, assignee and priority", async () => {
  const { sam, done, column, order, row, fill, change, undo, teammate, notices, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next");
  teammate("usr_ana", "Ana");
  const { A, B, C, D, E } = await fill(["A", "B", "C", "D", "E"]);
  await done(`work/${C}`, "PATCH", { assigneeId: "usr_ana", priority: "low" });
  const about = (id: string) => [row(id).status, row(id).column_id, row(id).assignee_id, row(id).priority];
  const before = [B, C, D].map(about);
  const sent = notices().length;

  const moved = await change({ ids: [D, B, C], columnId: column("active"), assigneeId: sam, priority: "urgent" });
  assert.deepEqual(await order(column("active")), ["D", "B", "C"]);
  assert.deepEqual(moved.undo.map((one: any) => [one.id, one.before.at]), [
    [B, { after: A, before: C }],
    [C, { after: B, before: D }],
    [D, { after: C, before: E }],
  ]);
  const told = notices().length;
  assert.ok(told > sent);
  assert.deepEqual(await undo(moved.undo), { done: [B, C, D], failed: [] });
  assert.deepEqual(await order(column("next")), ["A", "B", "C", "D", "E"]);
  assert.deepEqual([B, C, D].map(about), before);
  assert.equal(notices().length, told);

  // From another column of the same status, and from one that has no shared order.
  for (const to of ["col_soon", column("dropped")]) {
    const { undo: entries } = await change({ ids: [E, A], columnId: to });
    await undo(entries);
    assert.deepEqual(await order(column("next")), ["A", "B", "C", "D", "E"], to);
  }
});

test("undo of an order puts back every ticket, wherever the others are by then", async () => {
  const { column, order, row, history, fill, change, undo, without } = await setup();
  const { A, B, C, D } = await fill(["A", "B", "C", "D"]);
  const ids = [A, B, C, D];
  const seen = () => ids.map((id) => [without(id, "place"), history(id)]);
  const before = seen();
  // The first two to the end: A's only neighbour was B, which isn't back yet when A is.
  for (const { move, at } of [
    { move: [A, B], at: { after: D } },
    { move: [C, D], at: { before: A } },
    { move: [D, B], at: { after: A } },
    { move: [D, C, B, A], at: {} },
  ]) {
    const { undo: entries } = await change({ ids: move, columnId: column("next"), at });
    assert.notDeepEqual(await order(column("next")), ["A", "B", "C", "D"]);
    assert.deepEqual((await undo(entries)).failed, []);
    assert.deepEqual(await order(column("next")), ["A", "B", "C", "D"]);
  }
  assert.deepEqual(seen(), before);

  // Still beside its old neighbours after the column was numbered again, and beside the one that is left.
  const { undo: entries } = await change({ ids: [B], columnId: column("active") });
  await change({ ids: [A], columnId: column("active") });
  await change({ ids: [D], at: {} });
  await undo(entries);
  assert.deepEqual(await order(column("next")), ["D", "B", "C"]);
  assert.equal(row(B).status, "next");
});

test("an undo that has to make room for one ticket still puts back the next", async () => {
  const { all, column, order, fill, change, undo } = await setup();
  const { A, B, C, D } = await fill(["A", "B", "C", "D"]);
  const { undo: entries } = await change({ ids: [B, C], at: { after: D } });
  // No room between A and D, so the column is numbered again, C with it.
  all("UPDATE work_items SET place = (SELECT place FROM work_items WHERE id = ?) + 0.0005 WHERE id = ?", A, D);
  assert.deepEqual((await undo(entries)).failed, []);
  assert.deepEqual(await order(column("next")), ["A", "B", "C", "D"]);
});

test("undo of a block brings back why it was blocked", async () => {
  const { ok, column, row, fill, change, undo } = await setup();
  const { A } = await fill(["A"]);
  await ok("block_work", { id: A, reason: "Needs the API key" });
  const { undo: entries } = await change({ ids: [A], columnId: column("next") });
  assert.equal(row(A).blocked_reason, null);
  await undo(entries);
  assert.deepEqual([row(A).status, row(A).blocked_reason], ["blocked", "Needs the API key"]);
});

test("undo is not given for a move out of Built, between Built and Released, or into Built with a merge", async () => {
  const { all, column, fill, change, addColumn, undo, row } = await setup();
  addColumn("col_qa", "In QA", "built");
  const { A, B, C } = await fill(["A", "B", "C"], { status: "built" });
  const { M, P } = await fill(["M", "P"]);
  all("UPDATE work_items SET merged_at = 5, merged_pr = 34 WHERE id = ?", M);
  const undoOf = async (ids: string[], to: string) => ((await change({ ids, columnId: to })).undo ?? []).map((one: any) => one.id);
  assert.deepEqual(await undoOf([A], column("active")), []);
  assert.deepEqual(await undoOf([B], column("released")), []);
  assert.deepEqual(await undoOf([B], column("built")), []);
  // Only the one it is allowed for.
  assert.deepEqual(await undoOf([M, P], column("built")), [P]);
  // Between two columns of one status nothing is judged again.
  const { undo: entries } = await change({ ids: [C], columnId: "col_qa" });
  await undo(entries);
  assert.equal(row(C).column_id, column("built"));
});

test("an undo made up by a client for one of those is refused", async () => {
  const { all, column, fill, undo, row, number, setProof, without } = await setup();
  const { A } = await fill(["A"], { status: "active" });
  const { B, M } = await fill(["B", "M"], { status: "built" });
  setProof(B, VERIFIED);
  all("UPDATE work_items SET merged_at = 5, merged_pr = 34 WHERE id = ?", M);
  const madeUp = (id: string, columnId: string) => {
    const { updated_at: updatedAt, place, assignee_id: assigneeId, priority } = row(id);
    return { id, updatedAt, place, before: { columnId, at: {}, assigneeId, priority } };
  };
  const ids = [A, B, M];
  const before = ids.map((id) => without(id));
  // Said to come from Built, from Released, and from Next before a merge was recorded.
  const { done, failed } = await undo([madeUp(A, column("built")), madeUp(B, column("released")), madeUp(M, column("next"))]);
  assert.deepEqual([done, failed], [[], ids.map((id) => ({ id, number: number(id), why: "This change can't be undone." }))]);
  assert.deepEqual(ids.map((id) => without(id)), before);
  assert.deepEqual((await undo([{ ...madeUp(A, "col_none") }])).failed[0].why, "Column not found");
});

test("undo of a move to Built that was judged Verified puts it back", async () => {
  const { column, fill, change, undo, row, setProof } = await setup();
  const { A, B } = await fill(["A", "B"]);
  for (const to of ["built", "released"]) {
    const { undo: entries } = await change({ ids: [A, B], columnId: column(to) });
    // As it is judged when an agent's checks passed.
    setProof(A, VERIFIED);
    assert.deepEqual(await undo(entries), { done: [A, B], failed: [] });
    assert.deepEqual([row(A).status, row(A).proof, row(A).built_by], ["next", null, null]);
  }
});

test("an undo that would clear a Verified verdict is refused unless the person's last change gave it", async () => {
  const { all, relay, workspace, column, fill, change, undo, row, number, setProof, teammate, without } = await setup();
  teammate("usr_ana", "Ana");
  const { A } = await fill(["A"], { status: "built" });
  setProof(A, VERIFIED);
  const refusedToNext = async (entry?: any) => {
    const { updated_at: updatedAt, place, assignee_id: assigneeId, priority } = row(A);
    const before = without(A);
    const madeUp = entry ?? { id: A, updatedAt, place, before: { assigneeId, priority } };
    const reply = await undo([{ ...madeUp, before: { ...madeUp.before, at: {}, columnId: column("next") } }]);
    assert.deepEqual(reply, { done: [], failed: [{ id: A, number: number(A), why: "This change can't be undone." }] });
    assert.deepEqual(without(A), before);
  };
  await refusedToNext();
  // The real undo of an assignment, with another column written in it.
  await refusedToNext((await change({ ids: [A], assigneeId: "usr_ana" })).undo[0]);
  // The person's own move, but the verdict is from before it: an agent's, then one from the move to Built, then the other way.
  all("UPDATE work_items SET built_by = NULL WHERE id = ?", A);
  await change({ ids: [A], columnId: column("released") });
  await refusedToNext();
  const yes = { verified: [number(A)], repo: [] };
  await change({ ids: [A], columnId: column("next"), agreed: yes });
  await change({ ids: [A], columnId: column("built") });
  setProof(A, VERIFIED);
  await change({ ids: [A], columnId: column("released") });
  await refusedToNext();
  await change({ ids: [A], columnId: column("built"), agreed: yes });
  setProof(A, VERIFIED);
  await refusedToNext();
  // The person's own move to Built, and then another change.
  await change({ ids: [A], columnId: column("next"), agreed: yes });
  await change({ ids: [A], columnId: column("built") });
  setProof(A, VERIFIED);
  await change({ ids: [A], priority: "low" });
  await refusedToNext();
  // A teammate's move.
  await change({ ids: [A], columnId: column("next"), agreed: yes });
  await relay.devSignIn("usr_ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  await change({ ids: [A], columnId: column("built") });
  setProof(A, VERIFIED);
  await relay.devSignIn("sam@example.com", "Sam");
  await refusedToNext();
});

test("a merge or a repo recorded while an undo is on its way counts, though updated_at stays", async () => {
  const { all, app, column, fill, change, undo, row, rightBefore } = await setup();
  const { M } = await fill(["M"]);
  const { bare } = await fill(["bare"], { repoId: undefined, team: "SAM" });
  for (const statement of [/"as_read"/, /^update "work_items"/]) {
    all("UPDATE work_items SET merged_at = NULL, status = 'next', column_id = ? WHERE id = ?", column("next"), M);
    const { undo: entries } = await change({ ids: [M], columnId: column("built") });
    const ran = rightBefore(statement, () => all("UPDATE work_items SET merged_at = 5, merged_pr = 34 WHERE id = ?", M));
    assert.equal((await undo(entries)).failed[0]?.why, "This change can't be undone.");
    ran();
    assert.deepEqual([row(M).status, row(M).merged_at, row(M).merge_basis], ["built", 5, null]);

    all("UPDATE work_items SET project_id = NULL WHERE id = ?", bare);
    const { undo: others } = await change({ ids: [bare], columnId: column("active") });
    const filled = rightBefore(statement, () => all("UPDATE work_items SET project_id = ? WHERE id = ?", app, bare));
    assert.deepEqual((await undo(others)).done, [bare]);
    filled();
    assert.deepEqual([row(bare).status, row(bare).project_id], ["next", app]);
  }
});

test("undo reads the column once for tickets that go back next to each other", async () => {
  const { all, relay, column, order, fill, change, undo, rightBefore } = await setup();
  const titles = Array.from({ length: 12 }, (_, i) => `t${i}`);
  const made = await fill(titles);
  const pick = (...which: number[]) => which.map((i) => made[`t${i}`]);
  // Two runs, 1 to 4 and 7 to 9.
  const { undo: entries } = await change({ ids: pick(9, 2, 1, 8, 3, 7, 4), columnId: column("active") });
  const from = relay.sql().length;
  assert.equal((await undo(entries)).done.length, 7);
  assert.equal(relay.sql().slice(from).filter((sql) => /above_id/.test(sql)).length, 2);
  assert.deepEqual(await order(column("next")), titles);

  // The one above them leaves when the first is back.
  const { undo: again } = await change({ ids: pick(1, 2, 3), columnId: column("active") });
  let ran = () => {};
  rightBefore(/^update "work_items"/, () => {
    ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET place = 5 WHERE id = ?", made.t0));
  });
  assert.equal((await undo(again)).done.length, 3);
  ran();
  assert.deepEqual(await order(column("next")), [...titles.slice(1), "t0"]);
});

test("undo leaves a ticket that changed since, and says so", async () => {
  const { all, done, column, order, fill, change, undo, number, row, rightBefore } = await setup();
  const { A, B, C, D } = await fill(["A", "B", "C", "D"]);
  const { undo: entries } = await change({ ids: [A, B, C], columnId: column("active") });
  await done(`work/${A}`, "PATCH", { title: "A2" });
  await change({ ids: [C], at: {} });
  const seen = [row(A), row(C)];
  assert.deepEqual(await undo(entries), {
    done: [B],
    failed: [A, C].map((id) => ({ id, number: number(id), why: "Someone changed it since." })),
  });
  assert.deepEqual([row(A), row(C)], seen);
  assert.deepEqual(await order(column("next")), ["B", "D"]);
  // The same undo again finds what the first one changed.
  assert.deepEqual((await undo(entries)).done, []);

  // Someone who drags it while the undo is on its way.
  const { undo: late } = await change({ ids: [B], columnId: column("next"), at: { after: D } });
  const ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET place = place + 5 WHERE id = ?", B));
  const { failed } = await undo(late);
  ran();
  assert.equal(failed[0].why, "Someone changed it since.");
  assert.deepEqual(await order(column("next")), ["D", "B"]);
});

test("assigning 100 tickets makes one notification and one email", async () => {
  const { relay, fill, change, teammate, notices, emails, number, history } = await setup();
  teammate("usr_ana", "Ana");
  const ids = Object.values(await fill(Array.from({ length: 100 }, (_, i) => `t${i}`)));
  const sent = emails();
  assert.equal((await change({ ids, assigneeId: "usr_ana" })).done.length, 100);
  assert.deepEqual(notices(), [{ user_id: "usr_ana", title: "100 tickets assigned to you", body: ids.map(number).join(", "), href: "/app/team/SAM" }]);
  assert.deepEqual(sent.map(({ to, subject }) => [to, subject]), [["usr_ana@example.com", "100 tickets assigned to you"]]);
  assert.ok(sent[0].text.endsWith("https://relay.test/app/team/SAM"));
  assert.equal(history(ids[0]).at(-1), "Sam: Assigned to Ana");
  // They are Ana's already.
  await change({ ids, assigneeId: "usr_ana" });
  assert.equal(notices().length, 1);
  await relay.settled();
});

test("each person gets one notice, and a single ticket sends what it sends today", async () => {
  const { sam, done, column, fill, change, teammate, notices, emails, number } = await setup();
  teammate("usr_ana", "Ana");
  await done("teams", "POST", { name: "Design" });
  const { A, B, C } = await fill(["A", "B", "C"]);
  const { D } = await fill(["D"], { team: "DES", repoId: undefined });
  await done(`work/${A}`, "PATCH", { assigneeId: "usr_ana" });
  const sent = emails();
  const since = notices().length;
  const fresh = () => notices().slice(since).map((one) => Object.values(one));

  // Ana's own ticket is told to her, those of nobody to who blocks them.
  await change({ ids: [A, B, D], status: "blocked" });
  assert.deepEqual(fresh(), [
    ["usr_ana", "Work blocked", "A", `/app/work/${A}`],
    [sam, "2 tickets blocked", `${number(B)}, DES-1`, "/app"],
  ]);
  // A person who has them assigned and blocked at once.
  await change({ ids: [A, B], columnId: column("next") });
  await change({ ids: [A, B, C], columnId: column("blocked"), assigneeId: sam });
  assert.deepEqual(fresh().slice(2), [
    [sam, "3 tickets assigned to you", `${[A, B, C].map(number).join(", ")}\nBlocked: ${[B, C].map(number).join(", ")}`, "/app/team/SAM"],
    ["usr_ana", "Work blocked", "A", `/app/work/${A}`],
  ]);
  await change({ ids: [C], columnId: column("next"), assigneeId: "usr_ana" });
  await change({ ids: [C], columnId: column("blocked"), assigneeId: sam });
  assert.deepEqual(fresh().slice(4), [
    ["usr_ana", "Assigned to you", "C", `/app/work/${C}`],
    [sam, "Assigned to you", "C", `/app/work/${C}`],
    ["usr_ana", "Work blocked", "C", `/app/work/${C}`],
  ]);
  assert.equal(sent.length, 7);
});

test("an email that fails doesn't fail the change", async () => {
  const { all, fill, change, teammate, emails, row } = await setup();
  teammate("usr_ana", "Ana");
  const { A, B } = await fill(["A", "B"]);
  emails(() => {
    throw new Error("Email Service is down");
  });
  assert.deepEqual((await change({ ids: [A, B], assigneeId: "usr_ana" })).failed, []);
  // Nor does a notice that can't be saved.
  all("DROP TABLE notifications");
  assert.deepEqual((await change({ ids: [A, B], assigneeId: null })).done, [A, B]);
  assert.deepEqual((await change({ ids: [A, B], assigneeId: "usr_ana" })).done, [A, B]);
  assert.equal(row(A).assignee_id, "usr_ana");
});

test("101 tickets, or none, are refused", async () => {
  const { relay, token, first, column, fill, refused, row, app } = await setup();
  const { A } = await fill(["A"]);
  const many = (length: number) => Array.from({ length }, (_, i) => `wrk_${i}`);
  const columnId = column("active");
  for (const body of [
    { ids: many(101), columnId },
    { ids: [], columnId },
    { columnId },
    { ids: A, columnId },
    { ids: [A, 5], columnId },
    { ids: [A], columnId, status: "active" },
    { ids: [A], columnId, at: A },
    { ids: [A], columnId, at: null },
    { ids: [A], columnId, at: { after: 5 } },
    { ids: [A], status: "active", at: {} },
    { ids: [A], status: "doing" },
    { ids: [A], columnId: 5 },
    { ids: [A], priority: "huge" },
    { ids: [A], assigneeId: 5 },
    { ids: [A], repoId: 5 },
    { ids: [A] },
    { ids: [A], columnId, agreed: true },
    { ids: [A], columnId, agreed: { verified: [5], repo: [] } },
    { ids: [A], columnId, agreed: { verified: [] } },
    [A],
  ]) {
    const [status, error] = await refused("work/change", "POST", body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.match(error, /^Invalid /);
  }
  assert.deepEqual(await refused("work/change", "POST", { ids: [A], columnId: "col_none" }), [404, "Column not found"]);
  assert.deepEqual(await refused("work/change", "POST", { ids: [A], assigneeId: "usr_none" }), [404, "Assignee not found"]);
  assert.deepEqual(await refused("work/change", "POST", { ids: [A], repoId: "prj_none" }), [404, "Repo not found"]);
  const entry = { id: A, updatedAt: 1, place: 1, before: { columnId, at: {}, assigneeId: null, priority: null } };
  for (const undo of [undefined, [], [A], Array(101).fill(0).map((_, i) => ({ ...entry, id: `wrk_${i}` })), [{ ...entry, before: undefined }], [{ ...entry, before: { ...entry.before, at: 5 } }], [{ ...entry, updatedAt: "1" }]]) {
    const [status, error] = await refused("work/undo", "POST", { undo });
    assert.equal(status, 400, JSON.stringify(undo)?.slice(0, 80));
    assert.match(error, /^Invalid /);
  }
  assert.deepEqual([row(A).status, row(A).team_id, row(A).project_id], ["next", first, app]);
  // Only for people signed in to the app, and in their own workspace.
  const asAgent = { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ ids: [A], status: "active" }) };
  assert.equal((await handleApi(new Request("https://relay.test/api/work/change", asAgent), "work/change")).status, 401);
  assert.equal((await handleApi(new Request("https://relay.test/api/work/undo", asAgent), "work/undo")).status, 401);
  await relay.devSignIn("ana@example.com", "Ana");
  assert.deepEqual((await relay.api("work/change", { method: "POST", body: { ids: [A], status: "active" } }).then((res) => res.json()) as any).done, []);
  assert.equal(row(A).status, "next");
});

test("moving 100 tickets runs at most 900 statements", async () => {
  const { relay, sam, fill, change, undo, column, order, number } = await setup();
  const { top } = await fill(["top", "end"]);
  const titles = Array.from({ length: 100 }, (_, i) => `t${i}`);
  const made = await fill(titles, { status: "backlog" });
  const ids = titles.map((title) => made[title]);
  const count = async (run: () => Promise<unknown>) => {
    const from = relay.sql().length;
    await run();
    const many = relay.sql().length - from;
    assert.ok(many <= 900, `${many} statements`);
  };
  let entries: unknown;
  // By number, and with all that can be undone.
  const move = { ids: ids.map(number), columnId: column("next"), at: { after: top }, assigneeId: sam, priority: "high" };
  await count(async () => ({ undo: entries } = await change(move)));
  assert.deepEqual(await order(column("next")), ["top", ...titles, "end"]);
  await count(() => undo(entries));
  assert.deepEqual([await order(column("backlog")), await order(column("next"))], [titles, ["top", "end"]]);
  // Where each is written next to the one that goes after it.
  await change(move);
  await count(() => change({ ...move, priority: "low" }));
  assert.deepEqual(await order(column("next")), ["top", ...titles, "end"]);
});

test("a request with 100 tickets asks the database far less than the 1,000 times that D1 allows", async () => {
  const { relay, app, done, fill, change, undo, column, setProof, teammate, emails } = await setup();
  const site = await done("repos", "POST", { name: "Site" });
  teammate("usr_ana", "Ana");
  emails();
  const titles = (letter: string) => Array.from({ length: 100 }, (_, i) => `${letter}${i}`);
  const proven = async (letter: string) => {
    const ids = Object.values(await fill(titles(letter), { status: "built" }));
    for (const id of ids) setProof(id, VERIFIED);
    return ids;
  };
  /** A batch counts once, as D1 counts it. The first answer of what asks is a request of its own. */
  const trips = async (body: Record<string, unknown>) => {
    const { asks } = await change(body);
    const from = relay.trips();
    const reply = asks ? await change({ ...body, agreed: asks }) : null;
    assert.equal(reply?.done.length, 100);
    return { many: relay.trips() - from, reply };
  };
  const many: Record<string, number> = {};
  const { top } = await fill(["top", "end"]);
  many["move with proof"] = (await trips({ ids: await proven("p"), columnId: column("next"), at: { after: top }, assigneeId: "usr_ana", priority: "low" })).many;
  const inRepo = await proven("r");
  many["repo"] = (await trips({ ids: inRepo, repoId: site.id })).many;
  for (const id of inRepo) setProof(id, VERIFIED);
  many["move and repo"] = (await trips({ ids: inRepo, columnId: column("next"), at: { after: top }, repoId: app })).many;

  // Every other ticket of a column: each goes back to a place of its own.
  const mixed = await fill(Array.from({ length: 200 }, (_, i) => `m${i}`), { status: "backlog" });
  const apart = Array.from({ length: 100 }, (_, i) => mixed[`m${i * 2}`]);
  let from = relay.trips();
  const moved = await change({ ids: apart, columnId: column("active"), assigneeId: "usr_ana" });
  many["move"] = relay.trips() - from;
  from = relay.trips();
  assert.equal((await undo(moved.undo)).done.length, 100);
  many["undo"] = relay.trips() - from;

  // 100 to save or read them one by one, twice for a repo or a place of its own, and a few for all of them.
  for (const [what, times] of Object.entries(many)) assert.ok(times <= 220, `${what}: ${times}`);
});

test("100 tickets that keep changing while they are saved don't bring a request near D1's limit", async () => {
  const { relay, all, fill, change, undo, column, row } = await setup();
  const mixed = await fill(Array.from({ length: 200 }, (_, i) => `m${i}`), { status: "backlog" });
  const apart = Array.from({ length: 100 }, (_, i) => mixed[`m${i * 2}`]);
  const { top } = await fill(["top", "end"], { status: "active" });
  const shift = (name: string) => all("UPDATE work_items SET place = coalesce(place, -created_at) + 0.5 WHERE column_id = ?", column(name));
  const d1 = relay.env.DB as any;
  const { batch } = d1;
  /** Those that failed, all for this reason, in this column as it was, and those that were saved in the other. */
  const check = ({ done, failed }: any, stays: string, goes: string) => {
    assert.deepEqual([...new Set(failed.map(({ why }: any) => why))], ["Someone changed it at the same moment."]);
    const ids = failed.map(({ id }: any) => id);
    for (const [name, some] of [[stays, ids], [goes, done]] as const) for (const id of some) assert.deepEqual([row(id).column_id, row(id).status, row(id).assignee_id], [column(name), name, null]);
    assert.deepEqual([...ids, ...done].sort(), [...apart].sort());
    return ids;
  };
  /** How often the database is asked when `meanwhile` happens right before each of the app's batches. */
  const trips = async (meanwhile: () => void, run: () => Promise<any>) => {
    d1.batch = async (statements: unknown[]) => (meanwhile(), batch(statements));
    const from = relay.trips();
    const reply = await run().finally(() => (d1.batch = batch));
    return { many: relay.trips() - from, reply };
  };
  const each = await trips(
    () => (all("UPDATE work_items SET updated_at = updated_at + 1"), shift("active")),
    () => change({ ids: apart, columnId: column("active"), at: { after: top } }),
  );
  assert.deepEqual(check(each.reply, "backlog", "active"), apart);
  assert.ok(each.many <= 700, `move: ${each.many}`);

  // Once it is quiet again, the others are saved, also when no ticket may be tried again.
  let times = 0;
  const some = await trips(
    () => void (++times <= 130 && shift("active")),
    () => change({ ids: apart, columnId: column("active"), at: { after: top } }),
  );
  const failed = check(some.reply, "backlog", "active");
  assert.ok(failed.length > 0 && failed.length < 90, `${failed.length} failed`);
  assert.deepEqual([...failed, ...some.reply.done], apart, "the first ones");
  await undo(some.reply.undo);
  const moved = await change({ ids: apart, columnId: column("active") });
  assert.equal(moved.done.length, 100);
  // The tickets that they go back between move each time.
  const back = await trips(
    () => shift("backlog"),
    () => undo(moved.undo),
  );
  assert.deepEqual(check(back.reply, "active", "backlog"), apart.slice(1), "the first has only the top above it");
  assert.ok(back.many <= 700, `undo: ${back.many}`);
});

test("a drop whose neighbour moves on the way, or whose column is numbered again, still lands beside it", async () => {
  const { relay, db, all, by, workspace, column, order, fill, rightBefore } = await setup();
  const { A, B, C } = await fill(["A", "B", "C"]);
  const { X, Y } = await fill(["X", "Y"], { status: "backlog" });
  const drop = (ids: string[], at: object) => changeWork(db, workspace, by, { ids, columnId: column("next"), at });
  // Right before the first one is written, A goes under C.
  let ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET place = (SELECT place FROM work_items WHERE id = ?) + 5 WHERE id = ?", C, A));
  assert.deepEqual((await drop([X, Y], { after: A })).done, [X, Y]);
  ran();
  assert.deepEqual(await order(column("next")), ["B", "C", "A", "X", "Y"]);

  // Between the two writes, the whole column gets other numbers.
  let updates = 0;
  const d1 = relay.env.DB as any;
  const { batch } = d1;
  d1.batch = async (statements: unknown[]) => {
    const result = await batch(statements);
    const from = relay.sql().at(-1)!;
    if (/^update "agent_runs"/.test(from) && ++updates === 1) all("UPDATE work_items SET place = place / 2 WHERE status = 'next'");
    return result;
  };
  const { P, Q, R } = await fill(["P", "Q", "R"], { status: "backlog" });
  assert.deepEqual((await drop([P, Q, R], { after: B })).done, [P, Q, R]);
  d1.batch = batch;
  assert.ok(updates >= 3);
  assert.deepEqual(await order(column("next")), ["B", "P", "Q", "R", "C", "A", "X", "Y"]);
});

test("two people who drop in one gap at once both keep their tickets, in the order they gave", async () => {
  const { db, by, workspace, column, order, fill } = await setup();
  const { A } = await fill(["A", "B"]);
  const { X, Y, P, Q } = await fill(["X", "Y", "P", "Q"], { status: "backlog" });
  const drop = (ids: string[]) => changeWork(db, workspace, by, { ids, columnId: column("next"), at: { after: A } });
  const replies = await Promise.all([drop([X, Y]), drop([P, Q])]);
  assert.deepEqual(replies.map((reply) => reply.done), [[X, Y], [P, Q]]);
  const seen = await order(column("next"));
  assert.deepEqual([seen[0], seen.at(-1), seen.length], ["A", "B", 6]);
  assert.ok(seen.indexOf("X") < seen.indexOf("Y") && seen.indexOf("P") < seen.indexOf("Q"), seen.join());
});

test("a drop on a ticket that was claimed meanwhile isn't reported as done", async () => {
  const { all, column, order, row, fill, change, rightBefore } = await setup();
  const { A, C } = await fill(["A", "B", "C"]);
  const ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET status = 'active', column_id = ?, updated_at = updated_at + 1 WHERE id = ?", column("active"), C));
  const { done, failed, undo } = await change({ ids: [C], columnId: column("next"), at: { after: A } });
  ran();
  assert.deepEqual([done, failed[0].why, undo], [[], "Someone changed it at the same moment.", undefined]);
  assert.equal(row(C).status, "active");
  assert.deepEqual(await order(column("next")), ["A", "B"]);
});

test("a drop on a column that is deleted meanwhile isn't reported as done", async () => {
  const { all, column, place, fill, change, addColumn, rightBefore } = await setup();
  addColumn("col_soon", "Soon", "next");
  const { A, B } = await fill(["A", "B"]);
  const { X } = await fill(["X"], { status: "backlog" });
  for (const [id, before] of [[A, ["next", "Next"]], [X, ["backlog", "Backlog"]]] as const) {
    const ran = rightBefore(/^update "work_items"/, () => all("DELETE FROM board_columns WHERE id = 'col_soon'"));
    const { done, failed } = await change({ ids: [id], columnId: "col_soon", at: {} });
    ran();
    assert.deepEqual([done, failed.length, place(id)], [[], 1, before]);
    addColumn("col_soon", "Soon", "next");
  }
  assert.deepEqual((await change({ ids: [B], columnId: column("active") })).done, [B]);
});

test("someone else's edit of another field meanwhile stays, and undo keeps it", async () => {
  const { all, column, row, fill, change, undo, rightBefore } = await setup();
  const { A } = await fill(["A"]);
  const ran = rightBefore(/^update "work_items"/, () => all("UPDATE work_items SET priority = 'urgent', updated_at = updated_at + 1 WHERE id = ?", A));
  const { done, undo: entries } = await change({ ids: [A], columnId: column("active") });
  ran();
  assert.deepEqual([done, entries[0].before.priority], [[A], "urgent"]);
  await undo(entries);
  assert.deepEqual([row(A).status, row(A).priority], ["next", "urgent"]);
});

test("the finished columns have no shared order, so none of their tickets are read", async () => {
  const { all, db, by, workspace, column, fill, plansOf, change } = await setup();
  const { A } = await fill(["A"]);
  const { R, S } = await fill(["R", "S"], { status: "released" });
  const before = all("SELECT id, place, updated_at FROM work_items WHERE id IN (?, ?)", R, S);
  const steps = await plansOf(() => changeWork(db, workspace, by, { ids: [A], columnId: column("released"), at: { after: R } }));
  assert.ok(!steps.some(({ sql }) => /above_id|column_id" IS NOT/i.test(sql)));
  // One that is there stays as it is.
  assert.deepEqual((await change({ ids: [S], at: { before: R } })).done, [S]);
  assert.deepEqual(all("SELECT id, place, updated_at FROM work_items WHERE id IN (?, ?)", R, S), before);
});

test("the neighbours before a change are found by the index, also beside tickets without a place", async () => {
  const { db, all, column, fill, plansOf, first } = await setup();
  const ids = await fill(["A", "B", "C", "D"]);
  const { A, B, C, D } = ids;
  // A Worker from before places left B without one. C and D share theirs.
  all("UPDATE work_items SET place = NULL WHERE id = ?", B);
  all("UPDATE work_items SET place = (SELECT place FROM work_items WHERE id = ?) WHERE id = ?", C, D);
  const seen = await db.select().from(workItems).where(inArray(workItems.id, [A, B, C, D])).orderBy(byPlace);
  const found: unknown[] = [];
  const steps = await plansOf(async () => {
    for (const item of seen) found.push((await neighboursOf(db, item, column("next")))[0]);
  });
  assert.deepEqual(found, seen.map((_, i) => ({ after: seen[i - 1]?.id ?? null, before: seen[i + 1]?.id ?? null })));
  for (const { sql, plan } of steps) {
    assert.deepEqual(scans(plan), [], sql);
    assert.equal(plan.filter((step) => /idx_work_place \(column_id=\? AND place/.test(step)).length, 4, plan.join("\n"));
    assert.ok(!plan.some((step) => /idx_work_(team|status)/.test(step)), first);
  }
});

test("an undo in which each ticket has a place of its own reads the column once", async () => {
  const { db, by, workspace, relay, column, order, fill, plansOf } = await setup();
  const titles = Array.from({ length: 24 }, (_, i) => `T${i}`);
  const ids = await fill(titles);
  const every = titles.filter((_, i) => i % 2).map((title) => ids[title]);
  const { undo } = await changeWork(db, workspace, by, { ids: every, columnId: column("active") });
  const from = relay.trips();
  const steps = await plansOf(async () => assert.deepEqual((await undoWork(db, workspace, by, undo!)).done, every));
  assert.ok(relay.trips() - from <= 2 * every.length + 10, `${relay.trips() - from} calls`);
  assert.deepEqual(await order(column("next")), titles);
  // By its status all of a column is read, and by its place only what is next to a ticket.
  const whole = steps.filter(({ plan }) => plan.some((step) => /work_items|near/.test(step) && /idx_work_(team|status)|^SCAN (work_items|near)/.test(step)));
  assert.equal(whole.length, 1, whole.map(({ sql }) => sql).join("\n"));
});

test("every ticket of a change is looked up by an index", async () => {
  const { db, by, workspace, column, fill, plansOf } = await setup();
  const { A, B, C } = await fill(["A", "B", "C"]);
  const steps = await plansOf(async () => {
    const { undo } = await changeWork(db, workspace, by, { ids: [C, A], columnId: column("built"), at: {}, assigneeId: by.userId });
    await undoWork(db, workspace, by, undo!);
    await changeWork(db, workspace, by, { ids: [C], at: { after: A, before: B } });
  });
  assert.ok(steps.length > 20);
  for (const { sql, plan } of steps) assert.deepEqual(scans(plan), [], sql);
});

test("undoWork leaves out what it wasn't sent, and takes a ticket once", async () => {
  const { db, by, workspace, fill, change, column, order } = await setup();
  const { A, B } = await fill(["A", "B"]);
  const { undo } = await change({ ids: [A, B], columnId: column("active") });
  const reply = await undoWork(db, workspace, by, [undo[1], undo[1]]);
  assert.deepEqual(reply, { done: [B], failed: [] });
  assert.deepEqual([await order(column("active")), await order(column("next"))], [["A"], ["B"]]);
});
