// Sam's workspace for the tests on teams and columns: the repo "app", a token, and calls as a person and as an agent.
import assert from "node:assert/strict";
import { rows } from "./databases.mts";
import { startRelay } from "./relay.mts";

const { createDb } = await import("../../apps/web/src/db/index.ts");

export async function samsTeams() {
  const relay = startRelay();
  await relay.devSignIn("sam@example.com", "Sam");
  await relay.addProject();
  const { token } = await relay.token();
  const [app] = rows(relay.sqlite, "SELECT id, workspace_id FROM projects");
  const workspace = app.workspace_id as string;
  const all = (sql: string, ...values: any[]) => relay.sqlite.prepare(sql).all(...values).map((row) => ({ ...row })) as any[];

  /** A request by whoever is signed in. */
  const send = async (path: string, method = "GET", body?: unknown) => {
    const res = await relay.api(path, { method, body });
    await relay.settled();
    return { status: res.status, data: (await res.json()) as any };
  };
  const done = async (path: string, method = "GET", body?: unknown) => {
    const { status, data } = await send(path, method, body);
    assert.ok(status < 300, `${method} ${path}: ${status} ${JSON.stringify(data)}`);
    return data;
  };
  /** What a request that has to fail says. */
  const refused = async (path: string, method: string, body?: unknown) => {
    const { status, data } = await send(path, method, body);
    return [status, data.error];
  };
  const call = (name: string, args: Record<string, unknown>) => relay.call(token, name, args);
  const ok = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await call(name, args);
    assert.equal(error, undefined, `${name} ${JSON.stringify(args)}`);
    return data;
  };
  const ticket = async (title = "Search", over: Record<string, unknown> = {}) =>
    done("work", "POST", { repoId: app.id, type: "task", title, status: "next", ...over });
  const row = (id: string) => all("SELECT * FROM work_items WHERE id = ?", id)[0];
  /** The ticket's status and the name of its column, which has to be one of its team and have its status. */
  const place = (id: string) => {
    const [found] = all("SELECT w.status, w.team_id, c.name, c.status AS column_status, c.team_id AS column_team FROM work_items w LEFT JOIN board_columns c ON c.id = w.column_id WHERE w.id = ?", id);
    assert.deepEqual([found.column_status, found.column_team], [found.status, found.team_id], `${found.status} is in ${found.name}`);
    return [found.status, found.name];
  };
  const history = (id: string) => all("SELECT actor_name, body FROM activity WHERE work_item_id = ? ORDER BY rowid", id).map((line) => `${line.actor_name}: ${line.body}`);
  /** Runs `change` right before the app's next statement that matches. */
  const rightBefore = (statement: RegExp, change: () => void) => {
    const d1 = relay.env.DB as { prepare: (sql: string) => unknown };
    const { prepare } = d1;
    let ran = false;
    d1.prepare = (sql) => {
      if (statement.test(sql)) {
        d1.prepare = prepare;
        ran = true;
        change();
      }
      return prepare(sql);
    };
    return () => assert.ok(ran, `nothing matched ${statement}`);
  };
  /** The statements that `ask` sends, each with how SQLite looks its rows up. */
  const plansOf = async (ask: () => Promise<unknown>) => {
    const from = relay.sql().length;
    await ask();
    return relay.sql().slice(from).map((sql) => ({ sql, plan: all(`EXPLAIN QUERY PLAN ${sql}`).map((step) => String(step.detail)) }));
  };
  return { relay, token, app: app.id as string, workspace, first: `team_${workspace}`, db: createDb(relay.env.DB as any), all, send, done, refused, call, ok, ticket, row, place, history, rightBefore, plansOf };
}

/** Steps that go through a whole table. A subquery's rows, a row of constants and a list of ids are none. */
export const scans = (plan: string[]) => plan.filter((step) => /^SCAN (?!CONSTANT|json_each|\(subquery|\d+ CONSTANT|(placed|moving|shown)$)/.test(step));
