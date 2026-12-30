// Wiping a workspace: what goes, what stays, and who may do it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { columns, objects, rows } from "./support/databases.mts";
import { samsTeams } from "./support/teams.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");

const NAME = "Sam's workspace";
const wipe = (name: unknown = NAME) => ["workspace/wipe", "POST", { name }] as const;

// A new table that holds a workspace's data belongs here or in WIPED in lib/wipe.ts.
const KEPT = [
  "workspaces", "members", "invites", "api_tokens", "oauth_codes", "paddle_subscriptions",
  "requests", "request_reports", "request_answers", "request_board",
];
// Emptied too, and then given the starter team's rows.
const STARTER = ["teams", "team_keys", "team_members", "board_columns"];

/** One row in every table that holds a workspace's data, made from the tables' own columns. */
function fill(sqlite: any, workspace: string, ticket: string) {
  const owned = objects(sqlite, "table").filter((table) => columns(sqlite, table).some((name) => ["workspace_id", "work_item_id"].includes(name)));
  for (const table of owned) {
    const needed = rows(sqlite, `PRAGMA table_info(${table})`).filter(
      ({ name, notnull, dflt_value, pk }) => (notnull && dflt_value === null) || pk || ["workspace_id", "work_item_id"].includes(name),
    );
    const value = ({ name, type }: any) =>
      name === "workspace_id" ? workspace : table === "work_items" && name === "id" ? ticket : name === "work_item_id" ? ticket : type === "INTEGER" ? 1 : `${table}_${name}_${workspace}`;
    sqlite
      .prepare(`INSERT OR IGNORE INTO ${table} (${needed.map(({ name }) => name).join(", ")}) VALUES (${needed.map(() => "?").join(", ")})`)
      .run(...needed.map(value));
  }
  return owned;
}

const heldBy = (sqlite: any, table: string, workspace: string, ticket: string) => {
  if (table === "workspaces") return sqlite.prepare("SELECT * FROM workspaces WHERE id = ?").all(workspace);
  const own = columns(sqlite, table).includes("workspace_id");
  return sqlite.prepare(`SELECT * FROM ${table} WHERE ${own ? "workspace_id" : "work_item_id"} = ?`).all(own ? workspace : ticket);
};

test("a wipe empties every table of the workspace but the ones it keeps, and leaves other workspaces alone", async () => {
  const { relay, workspace, done } = await samsTeams();
  const { sqlite } = relay;
  const owned = fill(sqlite, workspace, "wrk_mine");
  fill(sqlite, "ws_other", "wrk_other");
  const tables = [...owned, "workspaces"];
  const read = (which: string, ticket: string) => Object.fromEntries(tables.map((table) => [table, heldBy(sqlite, table, which, ticket)]));
  const mine = read(workspace, "wrk_mine");
  const other = read("ws_other", "wrk_other");
  for (const table of owned) assert.ok(mine[table].length && other[table].length, `${table} has rows to lose`);

  await done(...wipe());

  const after = read(workspace, "wrk_mine");
  for (const table of tables) {
    if (KEPT.includes(table)) assert.deepEqual(after[table], mine[table], `${table} is kept`);
    else if (!STARTER.includes(table)) assert.deepEqual(after[table], [], `${table} is emptied`);
  }
  assert.deepEqual(read("ws_other", "wrk_other"), other);
});

test("a wiped workspace has one starter team with everyone in it, and works", async () => {
  const { relay, workspace, first, all, done, ticket, ok, call } = await samsTeams();
  relay.sqlite.prepare("INSERT INTO members (id, workspace_id, user_id, role, created_at) VALUES ('mem_ana', ?, 'usr_ana', 'member', 1)").run(workspace);
  await done("teams", "POST", { name: "Design" });
  await done("teams/SAM", "PATCH", { name: "Engineering", key: "ENG", triage: false });
  await done("teams/ENG/columns", "POST", { name: "In review", status: "built" });
  const old = await ticket();
  await ok("claim_work", { id: old.id });

  await done(...wipe());

  const me = await done("me");
  assert.deepEqual(me.teams.map(({ id, name, key, triage, mine }: any) => [id, name, key, triage, mine]), [[first, NAME, "SAM", true, true]]);
  assert.deepEqual([me.repos, me.columns.length, me.members.length], [[], 8, 2]);
  assert.equal(all("SELECT * FROM team_members WHERE team_id = ?", first).length, 2);

  // Its token still works, the old ticket is gone, and the repo can be added again.
  assert.match((await call("get_work", { id: old.id })).error!, /not found/i);
  await relay.addProject();
  const made = await ok("create_work", { project: "app", type: "task", title: "Fresh" });
  assert.equal((await done(`work/${made.id}`)).item.title, "Fresh");
});

test("numbers go on after a wipe, so an old one never opens a new ticket", async () => {
  const { relay, done, ticket, send } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  await ticket();
  for (const title of ["One", "Two", "Three"]) await ticket(title, { team: "DES" });
  await done(...wipe());
  await relay.addProject();
  const [app] = (await done("me")).repos;
  assert.equal((await done("work", "POST", { repoId: app.id, type: "task", title: "Fresh", status: "next" })).number, "SAM-4");
  assert.equal((await send("work/SAM-1")).status, 404);
  assert.equal((await send("work/DES-1")).status, 404);
});

test("only an owner who gives the workspace's name can wipe it", async () => {
  const { relay, workspace, refused, all, ticket } = await samsTeams();
  await ticket();
  const count = () => all("SELECT count(*) AS n FROM work_items")[0].n;
  for (const name of [undefined, "", "sam's workspace", "Other", 5, null]) {
    assert.deepEqual(await refused("workspace/wipe", "POST", { name }), [400, "Invalid name: type the workspace's name exactly as shown"], String(name));
  }
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  assert.deepEqual(await refused(...wipe()), [403, "Only owners can wipe a workspace"]);
  assert.equal(count(), 1);
});

test("a wipe that fails part-way deletes nothing", async () => {
  const { relay, ticket, all, send } = await samsTeams();
  await ticket();
  const count = () => ["work_items", "projects", "activity", "teams", "board_columns"].map((table) => all(`SELECT count(*) AS n FROM ${table}`)[0].n);
  const before = count();
  relay.sqlite.exec("CREATE TRIGGER stop BEFORE INSERT ON board_columns BEGIN SELECT RAISE(ABORT, 'stopped'); END");
  await assert.rejects(send(...wipe()), /stopped/);
  assert.deepEqual(count(), before);
});

test("an agent that was working during the wipe can report and call tools without bringing anything back", async () => {
  const { relay, token, all, done, ticket, ok, call } = await samsTeams();
  const { id } = await ticket();
  const { session } = await ok("claim_work", { id, agent: "Claude Code" });
  const state = { repo: "https://github.com/acme/app", branch: "main", commit: "a".repeat(40), commits: [], files: [], uncommitted: [], unpushed: 0, contentId: "c1" };
  const report = async (over: Record<string, unknown>) => {
    const body = JSON.stringify({ v: "0.2.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: Date.now(), ...over });
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }), "agent/report");
    assert.equal(res.status, 200);
    await relay.settled();
  };
  await report({ claimed: { work: id, session }, state });
  assert.equal(all("SELECT * FROM agent_runs WHERE work_item_id = ?", id).length, 1);

  await done(...wipe());

  await report({ state });
  await report({ claimed: { work: id, session }, state });
  await report({ before: id, state });
  await report({ stopped: "ended", state });
  for (const [name, args] of [["leave_handoff", { id, summary: "x", nextAction: "y" }], ["comment_work", { id, body: "x" }], ["claim_work", { id: "SAM-1" }]] as const) {
    assert.match((await call(name, args)).error!, /not found/i, name);
  }
  for (const table of ["work_items", "projects", "sessions", "handoffs", "comments", "activity"]) assert.deepEqual(all(`SELECT * FROM ${table}`), [], table);
  assert.deepEqual(all("SELECT * FROM agent_runs WHERE work_item_id IS NOT NULL"), []);
});

/** Sam's board with three tickets in Next, and a move of the first one that can be undone. */
async function movedOnBoard() {
  const all = await samsTeams();
  const { done, ticket } = all;
  const tickets = [];
  for (const title of ["One", "Two", "Three"]) tickets.push(await ticket(title));
  const { columns } = await done("board?team=SAM");
  const columnOf = (status: string) => columns.find((column: any) => column.status === status).id as string;
  const moved = await done("work/change", "POST", { ids: [tickets[0].id], columnId: columnOf("blocked") });
  assert.equal(moved.undo.length, 1);
  return { ...all, tickets, columnOf, undo: moved.undo };
}
const EMPTIED = ["work_items", "activity", "notifications", "former_numbers"];

test("a move, an undo and an edit from a board that is older than the wipe change nothing", async () => {
  const { all, done, refused, tickets, columnOf, undo } = await movedOnBoard();
  const ids = tickets.map(({ id }) => id);
  await done(...wipe());
  const gone = (some: string[]) => some.map((id) => ({ id, number: id, why: "Ticket not found" }));
  const answers = [
    await done("work/change", "POST", { ids, columnId: columnOf("active"), at: { after: ids[1] } }),
    await done("work/change", "POST", { ids, priority: "high" }),
    await done("work/undo", "POST", { undo }),
  ];
  assert.deepEqual(answers, [{ done: [], failed: gone(ids) }, { done: [], failed: gone(ids) }, { done: [], failed: gone([ids[0]]) }]);
  assert.deepEqual(await refused(`work/${ids[0]}`, "PATCH", { body: "Typed before the wipe" }), [404, "Work item not found"]);
  for (const table of EMPTIED) assert.deepEqual(all(`SELECT * FROM ${table}`), [], table);
  assert.deepEqual((await done("board?team=SAM")).cards, []);
});

test("tickets that are wiped in the middle of a move aren't said to be moved, and leave nothing", async () => {
  const { relay, all, done, tickets, columnOf, rightBefore } = await movedOnBoard();
  const ids = tickets.map(({ id }) => id);
  const came = rightBefore(/^update "work_items"/i, () => relay.sqlite.exec(EMPTIED.map((table) => `DELETE FROM ${table};`).join("")));
  const answer = await done("work/change", "POST", { ids, columnId: columnOf("active") });
  came();
  assert.deepEqual([answer.done, answer.undo, answer.failed.map(({ why }: any) => why)], [[], undefined, ids.map(() => "Ticket not found")]);
  for (const table of EMPTIED) assert.deepEqual(all(`SELECT * FROM ${table}`), [], table);
});

test("a new ticket that is sent again after a wipe is one new ticket, beside others that are new", async () => {
  const { relay, all, done, tickets, columnOf, history } = await movedOnBoard();
  const id = `wrk_${crypto.randomUUID()}`;
  const send = () => done("work", "POST", { id, type: "task", title: "Typed before", status: "next", columnId: columnOf("next") });
  const before = await send(); // The answer got lost.
  await done(...wipe());
  const [again, twice] = [await send(), await send()];
  assert.deepEqual([before.number, again.number, twice.number, again.id], ["SAM-4", "SAM-5", "SAM-5", id]);
  assert.deepEqual(history(id), ["Sam: Created task"]);
  // A drop next to a ticket that is gone goes to the top.
  const other = await done("work", "POST", { type: "task", title: "Fresh", status: "backlog" });
  assert.deepEqual((await done("work/change", "POST", { ids: [other.id], columnId: columnOf("next"), at: { after: tickets[1].id } })).done, [other.id]);
  const { cards } = await done("board?team=SAM");
  assert.deepEqual(cards.map(({ number, columnId }: any) => [number, columnId]), [["SAM-6", columnOf("next")], ["SAM-5", columnOf("next")]]);
  assert.equal(all("SELECT * FROM work_items WHERE place IS NULL").length, 0);
  relay.sqlite.close();
});
