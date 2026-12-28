import assert from "node:assert/strict";
import { test } from "node:test";
import { COLUMN_NAMES, parseNumber, suggestKey, TEAM_KEY, WORK_STATUSES } from "../packages/shared/src/index.ts";
import { apply, beforeTeams, BOARD, columns, objects, REQUESTS, rows, TEAMS } from "./support/databases.mts";
import { startRelay } from "./support/relay.mts";

const { ensureSchema } = await import("../apps/web/src/db/migrate.ts");
const { createDb } = await import("../apps/web/src/db/index.ts");
const schema = await import("../apps/web/src/db/schema.ts");
const { slugify } = await import("../apps/web/src/lib/ids.ts");

// ws_sam has three tickets, and ws_quiet has none.
const PEOPLE = `
  INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_sam', 'Sam''s workspace', 'sam-workspace', 5), ('ws_quiet', 'Quiet', 'quiet-workspace', 6);
  INSERT INTO members (id, workspace_id, user_id, role, created_at) VALUES
    ('mem_1', 'ws_sam', 'usr_sam', 'owner', 5), ('mem_2', 'ws_sam', 'usr_ana', 'member', 7), ('mem_3', 'ws_quiet', 'usr_ana', 'owner', 6);
  INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('prj_app', 'ws_sam', 'App', 'app', 5);
`;
const TICKETS = `
  INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at) VALUES
    ('wrk_a', 'ws_sam', 'prj_app', 'task', 'A', 'released', 30, 31),
    ('wrk_b', 'ws_sam', 'prj_app', 'task', 'B', 'active', 10, 32),
    ('wrk_c', 'ws_sam', 'prj_app', 'task', 'C', 'inbox', 20, 33);
`;
const addTicket = (sqlite: any, id: string, workspace = "ws_sam", createdAt = 5) =>
  sqlite.exec(`INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at)
    VALUES ('${id}', '${workspace}', 'prj_app', 'task', 'Late', 'next', ${createdAt}, 40)`);

/** A database from before teams, and D1 on top of it. */
function database(seed = PEOPLE + TICKETS) {
  const relay = startRelay((sqlite) => (beforeTeams(sqlite), sqlite.exec(seed)));
  return { sqlite: relay.sqlite, db: relay.env.DB as any, trips: relay.trips };
}
async function upgraded(seed?: string) {
  const made = database(seed);
  await ensureSchema(made.db);
  return made;
}
/** Every row of every table, or only some of its columns. Rowids too, because they decide between tickets of one moment. */
const contents = (sqlite: any, kept = Object.fromEntries(objects(sqlite, "table").sort().map((table) => [table, columns(sqlite, table)]))) =>
  Object.fromEntries(Object.entries(kept).map(([table, names]) => [table, rows(sqlite, `SELECT rowid AS row, ${names.join(", ")} FROM ${table} ORDER BY rowid`)]));
const numbers = (sqlite: any) => rows(sqlite, "SELECT id, number FROM work_items ORDER BY number").map((row) => [row.id, row.number]);
/** D1, where something happens just before one of the times it is asked. */
function interrupted(db: any, trip: number, act: () => Promise<void> | void) {
  const state = { trips: 0 };
  const reach = async () => {
    if (++state.trips === trip) await act();
  };
  const prepare = (sql: string) => ({ ...db.prepare(sql), run: async () => (await reach(), db.prepare(sql).run()) });
  return { state, prepare, batch: async (statements: unknown[]) => (await reach(), db.batch(statements)) } as any;
}

test("every ticket gets a team, a number by age and a column of its status", async () => {
  const { sqlite } = await upgraded();
  assert.deepEqual(numbers(sqlite), [["wrk_b", 1], ["wrk_c", 2], ["wrk_a", 3]]);
  const teams = rows(sqlite, "SELECT * FROM teams WHERE workspace_id = 'ws_sam'");
  assert.deepEqual(teams, [
    { id: "team_ws_sam", workspace_id: "ws_sam", name: "Sam's workspace", position: 0, triage: 1, ships_code: 1, last_number: 3, created_at: 5 },
  ]);
  assert.deepEqual(rows(sqlite, "SELECT * FROM team_keys WHERE workspace_id = 'ws_sam'"), [
    { workspace_id: "ws_sam", team_id: "team_ws_sam", key: "SAM", current: 1 },
  ]);
  const made = rows(sqlite, "SELECT * FROM board_columns WHERE team_id = 'team_ws_sam' ORDER BY position");
  assert.deepEqual(made.map((column) => column.name), ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "Released", "Dropped"]);
  assert.deepEqual(made.map((column) => [column.id, column.workspace_id, column.status, column.name, column.hidden]), WORK_STATUSES.map((status) =>
    [`col_team_ws_sam_${status}`, "ws_sam", status, COLUMN_NAMES[status], 0]));
  const placed = rows(sqlite, "SELECT w.id, w.team_id, c.team_id AS column_team, w.status, c.status AS column_status FROM work_items w LEFT JOIN board_columns c ON c.id = w.column_id");
  assert.equal(placed.length, 3);
  for (const ticket of placed) {
    assert.deepEqual([ticket.team_id, ticket.column_team, ticket.column_status], ["team_ws_sam", "team_ws_sam", ticket.status], ticket.id);
  }
});

test("a workspace without tickets gets its team too, and each workspace counts for itself", async () => {
  const { sqlite } = await upgraded(`${PEOPLE}${TICKETS}
    INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_b', 'B', 'b-workspace', 7);
    INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at) VALUES ('wrk_other', 'ws_b', 'prj_b', 'task', 'Other', 'built', 15, 15);`);
  assert.deepEqual(rows(sqlite, "SELECT workspace_id, last_number FROM teams ORDER BY workspace_id"), [
    { workspace_id: "ws_b", last_number: 1 },
    { workspace_id: "ws_quiet", last_number: 0 },
    { workspace_id: "ws_sam", last_number: 3 },
  ]);
  assert.deepEqual(rows(sqlite, "SELECT team_id, number, column_id FROM work_items WHERE id = 'wrk_other'"), [
    { team_id: "team_ws_b", number: 1, column_id: "col_team_ws_b_built" },
  ]);
  assert.equal(rows(sqlite, "SELECT * FROM board_columns").length, 24);
});

test("tickets of the same moment are numbered in the order they were added", async () => {
  // Added in this order, so their ids say another one. The gap is a deleted ticket.
  const { sqlite } = await upgraded(PEOPLE + ["wrk_z", "wrk_gone", "wrk_y", "wrk_x"].map((id) =>
    `INSERT INTO work_items (id, workspace_id, project_id, type, title, created_at, updated_at) VALUES ('${id}', 'ws_sam', 'prj_app', 'task', 'T', 9, 9);`).join("") +
    "DELETE FROM work_items WHERE id = 'wrk_gone';");
  assert.deepEqual(numbers(sqlite), [["wrk_z", 1], ["wrk_y", 2], ["wrk_x", 3]]);
});

test("nothing else changes: the counts and every old column of every row are the same", async () => {
  const { sqlite, db } = database();
  // A row in every table with something of its own in every column, so a value that is lost or swapped shows.
  for (const table of objects(sqlite, "table")) {
    const all = rows(sqlite, `PRAGMA table_info(${table})`);
    const values = all.map(({ name, type }, i) => (type === "INTEGER" ? 100 + i : `'${table}.${name}'`));
    sqlite.exec(`INSERT INTO ${table} (rowid, ${all.map(({ name }) => name).join(", ")}) VALUES (50, ${values.join(", ")})`);
  }
  sqlite.exec("UPDATE work_items SET workspace_id = 'ws_sam', status = 'built' WHERE rowid = 50");
  const kept = Object.fromEntries(objects(sqlite, "table").map((table) => [table, columns(sqlite, table)]));
  const before = contents(sqlite, kept);
  assert.equal(before.work_items.length, 4);
  await ensureSchema(db);
  assert.deepEqual(contents(sqlite, kept), before);
  assert.deepEqual(numbers(sqlite).at(-1), ["work_items.id", 4]);
});

test("columns that someone added to their own copy by hand keep their values", async () => {
  // SQLite takes Number and number for one name.
  const { sqlite } = await upgraded(`${PEOPLE}${TICKETS}
    ALTER TABLE work_items ADD COLUMN "customer ""ref""" VARCHAR(20);
    ALTER TABLE work_items ADD COLUMN untyped;
    ALTER TABLE work_items ADD COLUMN Number INTEGER;
    UPDATE work_items SET "customer ""ref""" = 'C-7', untyped = 1.5 WHERE id = 'wrk_b';`);
  assert.deepEqual(rows(sqlite, `SELECT id, number, "customer ""ref""" AS ref, untyped FROM work_items ORDER BY number`), [
    { id: "wrk_b", number: 1, ref: "C-7", untyped: 1.5 },
    { id: "wrk_c", number: 2, ref: null, untyped: null },
    { id: "wrk_a", number: 3, ref: null, untyped: null },
  ]);
  const kept = rows(sqlite, "PRAGMA table_info(work_items)").filter((column) => ['customer "ref"', "untyped"].includes(column.name));
  assert.deepEqual(kept.map((column) => column.type), ["VARCHAR(20)", ""]);
  assert.equal(rows(sqlite, "PRAGMA table_info(work_items)").find((column) => column.name === "project_id").notnull, 0);
});

test("everyone in the workspace is in the team", async () => {
  const { sqlite } = await upgraded();
  assert.deepEqual(rows(sqlite, "SELECT workspace_id, team_id, user_id FROM team_members ORDER BY team_id, user_id"), [
    { workspace_id: "ws_quiet", team_id: "team_ws_quiet", user_id: "usr_ana" },
    { workspace_id: "ws_sam", team_id: "team_ws_sam", user_id: "usr_ana" },
    { workspace_id: "ws_sam", team_id: "team_ws_sam", user_id: "usr_sam" },
  ]);
});

test("running the upgrade again, or twice at once, changes nothing", async () => {
  const { sqlite, db } = await upgraded();
  const once = contents(sqlite);
  await ensureSchema(db);
  assert.deepEqual(contents(sqlite), once);

  const twice = database();
  await Promise.all([ensureSchema(twice.db), ensureSchema(twice.db)]);
  assert.deepEqual(contents(twice.sqlite), once);
});

test("an upgrade that stops at any point is completed by the next start", async () => {
  // Without tickets, no unplaced one is left to tell the next start that teams are missing.
  for (const [name, seed] of Object.entries({ "with tickets": PEOPLE + TICKETS, "without tickets": PEOPLE })) {
    const complete = contents((await upgraded(seed)).sqlite);
    let stops = 0;
    for (let trip = 1; ; trip++) {
      const half = database(seed);
      const stopping = interrupted(half.db, trip, () => {
        throw new Error("The Worker stopped");
      });
      const stopped = await ensureSchema(stopping).then(() => false, () => true);
      if (!stopped) break;
      stops++;
      await ensureSchema(half.db);
      assert.deepEqual(contents(half.sqlite), complete, `${name}, stopped before trip ${trip}`);
    }
    assert.ok(stops >= 4, `${stops} stops`);
  }
});

test("a request still upgrading loses nothing of what is done after another one finished", async () => {
  let overtaken = 0;
  for (let trip = 1; ; trip++) {
    const { sqlite, db } = database();
    let after: unknown;
    const slow = interrupted(db, trip, async () => {
      await ensureSchema(db);
      // What people and later versions do with an upgraded database.
      sqlite.exec(`
        INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at, team_id, number, column_id, repo_changed_at)
          VALUES ('wrk_new', 'ws_sam', NULL, 'task', 'No repo', 'next', 50, 50, 'team_ws_sam', 4, 'col_team_ws_sam_next', 51);
        UPDATE teams SET name = 'Engineering', last_number = 4 WHERE id = 'team_ws_sam';
        UPDATE board_columns SET name = 'In progress' WHERE id = 'col_team_ws_sam_active';
        DELETE FROM team_members WHERE user_id = 'usr_ana';
      `);
      after = contents(sqlite);
    });
    await ensureSchema(slow);
    if (slow.state.trips < trip) break;
    overtaken++;
    assert.deepEqual(contents(sqlite), after, `overtaken before trip ${trip}`);
  }
  assert.ok(overtaken >= 4, `${overtaken} times`);
});

test("a ticket an old Worker adds after the upgrade is placed on the next start, with the next number", async () => {
  const { sqlite, db } = await upgraded();
  // The team has changed since: someone left it, a column has another name, and its newest ticket is gone.
  sqlite.exec(`
    DELETE FROM team_members WHERE user_id = 'usr_ana';
    UPDATE board_columns SET name = 'To do' WHERE id = 'col_team_ws_sam_next';
    DELETE FROM work_items WHERE id = 'wrk_a';
  `);
  const before = contents(sqlite);
  addTicket(sqlite, "wrk_late");
  await ensureSchema(db);
  const [late] = rows(sqlite, "SELECT team_id, number, column_id FROM work_items WHERE id = 'wrk_late'");
  assert.deepEqual(late, { team_id: "team_ws_sam", number: 4, column_id: "col_team_ws_sam_next" });
  assert.deepEqual(rows(sqlite, "SELECT last_number FROM teams WHERE id = 'team_ws_sam'"), [{ last_number: 4 }]);
  const after = contents(sqlite);
  for (const table of ["team_keys", "team_members", "board_columns"]) assert.deepEqual(after[table], before[table], table);
  assert.deepEqual(after.work_items.filter((ticket) => ticket.id !== "wrk_late"), before.work_items);
});

test("a workspace an old Worker adds after the upgrade gets a team with its first ticket", async () => {
  const { sqlite, db } = await upgraded();
  sqlite.exec(`INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_new', 'New', 'new-workspace', 9);
    INSERT INTO members (id, workspace_id, user_id, created_at) VALUES ('mem_9', 'ws_new', 'usr_new', 9);`);
  addTicket(sqlite, "wrk_first", "ws_new");
  await ensureSchema(db);
  assert.deepEqual(rows(sqlite, "SELECT w.number, k.key, m.user_id FROM work_items w JOIN team_keys k ON k.team_id = w.team_id JOIN team_members m ON m.team_id = w.team_id WHERE w.id = 'wrk_first'"), [
    { number: 1, key: "NEW", user_id: "usr_new" },
  ]);
});

test("a normal start looks for tickets without a team once, through an index, and a ticket without a workspace isn't one", async () => {
  const { sqlite, db, trips } = await upgraded();
  const start = async () => {
    const asked: string[] = [];
    const before = trips();
    await ensureSchema({ prepare: (sql: string) => (asked.push(sql), db.prepare(sql)), batch: db.batch } as any);
    return { asked, trips: trips() - before };
  };
  const normal = await start();
  assert.equal(normal.trips, 2);
  const reads = normal.asked.filter((sql) => !/^(CREATE|PRAGMA)/.test(sql));
  assert.equal(reads.length, 1);
  const plan = rows(sqlite, `EXPLAIN QUERY PLAN ${reads[0]}`).map((step) => step.detail);
  assert.match(plan[0], /work_items USING .*INDEX idx_work_team /);

  addTicket(sqlite, "wrk_orphan", "ws_deleted");
  const before = contents(sqlite);
  assert.deepEqual(await start(), normal);
  assert.deepEqual(contents(sqlite), before);
});

test("a first team's key comes from the workspace's name, and is TEAM when that has no letters", async () => {
  const names = ["Engineering", "3D art", "A & B", "X", "Workspace", "2026", "موبايل", ""];
  const slugs = [...names.map((name) => slugify(`${name}-workspace`)), "2026", "acme"];
  const { sqlite } = await upgraded(slugs.map((slug, i) => `INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_${i}', 'W', '${slug}', 1);`).join(""));
  const keys = slugs.map((_, i) => rows(sqlite, `SELECT key FROM team_keys WHERE workspace_id = 'ws_${i}'`)[0].key);
  assert.deepEqual(keys, ["ENG", "DAR", "AB", "X", "WOR", "TEAM", "TEAM", "TEAM", "TEAM", "ACM"]);
  // A team someone adds later gets its key from suggestKey, by the same rule.
  assert.deepEqual(names.map((name) => suggestKey(name, [])), keys.slice(0, names.length));
  for (const key of keys) assert.match(key, TEAM_KEY);
});

test("the SQL file makes the same database, and changes nothing in one that is upgraded", async () => {
  const { sqlite, db } = await upgraded();
  const byApp = contents(sqlite);
  const file = database();
  apply(file.sqlite, [TEAMS, REQUESTS, BOARD]);
  assert.deepEqual(contents(file.sqlite), byApp);
  await ensureSchema(file.db);
  assert.deepEqual(contents(file.sqlite), byApp);

  assert.throws(() => apply(sqlite, [TEAMS]), /duplicate column name: team_id/);
  assert.deepEqual(contents(sqlite), byApp);
  await ensureSchema(db);
  assert.deepEqual(contents(sqlite), byApp);
});

test("the database refuses two of what must be one", async () => {
  const { sqlite } = await upgraded();
  for (const sql of [
    "UPDATE work_items SET number = 1 WHERE id = 'wrk_a'",
    "INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES ('ws_sam', 'team_2', 'SAM', 1)",
    "INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES ('ws_sam', 'team_ws_sam', 'NEW', 1)",
    "INSERT INTO team_members (workspace_id, team_id, user_id) VALUES ('ws_sam', 'team_ws_sam', 'usr_sam')",
    "INSERT INTO board_columns (id, workspace_id, team_id, name, status, position) VALUES ('col_x', 'ws_sam', 'team_ws_sam', 'Built', 'built', 9)",
    "INSERT INTO former_numbers (workspace_id, team_id, number, work_item_id) VALUES ('ws_sam', 'team_2', 1, 'wrk_a'), ('ws_sam', 'team_2', 1, 'wrk_b')",
  ]) assert.throws(() => sqlite.exec(sql), /UNIQUE/, sql);
  // A team can have several former keys, and another workspace the same key.
  sqlite.exec("INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES ('ws_sam', 'team_ws_sam', 'OLD', 0), ('ws_sam', 'team_ws_sam', 'OLDER', 0), ('ws_3', 'team_3', 'SAM', 1)");
});

test("the app reads the new tables and columns", async () => {
  const { db } = await upgraded();
  const app = createDb(db);
  const [team] = await app.select().from(schema.teams);
  assert.deepEqual([team.id, team.triage, team.shipsCode, team.lastNumber], ["team_ws_sam", true, true, 3]);
  assert.equal((await app.select().from(schema.teamKeys))[0].current, true);
  assert.equal((await app.select().from(schema.teamMembers)).length, 3);
  assert.equal((await app.select().from(schema.boardColumns))[0].hidden, false);
  assert.deepEqual(await app.select().from(schema.formerNumbers), []);
  assert.equal((await app.select().from(schema.repos))[0].teamId, null);
  const [ticket] = await app.select().from(schema.workItems);
  assert.deepEqual([ticket.teamId, ticket.number, ticket.columnId, ticket.repoChangedAt], ["team_ws_sam", 3, "col_team_ws_sam_released", null]);
});

test("suggestKey", () => {
  assert.equal(suggestKey("Engineering", []), "ENG");
  assert.equal(suggestKey("Engineering", ["ENG", "ENG2"]), "ENG3");
  assert.equal(suggestKey("3D art", []), "DAR");
  assert.equal(suggestKey("موبايل", []), "TEAM");
  assert.equal(suggestKey("موبايل", ["TEAM"]), "TEAM2");
});

test("parseNumber", () => {
  assert.deepEqual(parseNumber(" eng-42 "), { key: "ENG", number: 42 });
  assert.deepEqual(parseNumber("ENG-123456789"), { key: "ENG", number: 123456789 });
  for (const bad of ["ENG42", "wrk_1", "ENG-", "ENG-0", "TOOLONGKEY-1", "ENG-1234567890"]) assert.equal(parseNumber(bad), null);
});
