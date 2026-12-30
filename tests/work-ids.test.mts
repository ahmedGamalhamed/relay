// A new ticket whose id the app made: sent again after a lost answer it is still one ticket, and nobody gets at another one with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams } from "./support/teams.mts";

const newId = () => `wrk_${crypto.randomUUID()}`;
const INVALID = [400, "Invalid id: a new ticket needs a new one"];

async function start() {
  const all = await samsTeams();
  const post = (id: unknown, over: object = {}) => all.send("work", "POST", { type: "task", title: "one", status: "next", id, ...over });
  const count = (sql: string) => all.all(sql)[0].n;
  /** How many tickets there are, how many numbers the teams have given, and how many lines the history has. */
  const state = () => [count("SELECT count(*) AS n FROM work_items"), count("SELECT sum(last_number) AS n FROM teams"), count("SELECT count(*) AS n FROM activity")];
  return { ...all, post, state };
}

test("a ticket that is sent again with its id is the same one, whatever has changed since", async () => {
  const { relay, post, state, done, row, history } = await start();
  try {
    const board = await done("board?team=SAM");
    const column = board.columns.find(({ status }: any) => status === "next");
    const id = newId();
    const { status, data } = await post(id, { columnId: column.id });
    assert.deepEqual([status, data.id, data.title], [201, id, "one"]);
    const before = state();
    const again = await post(id, { columnId: column.id });
    assert.deepEqual([again.data.id, again.data.number, state()], [id, data.number, before], "the answer was lost, and nothing is saved twice");
    const later = await post(id, { title: "two", columnId: "col_gone", assigneeId: "usr_left" });
    assert.deepEqual([later.data.id, later.data.title, state()], [id, "one", before], "it says what was saved, also when that couldn't be saved any more");
    assert.equal(row(id).title, "one");
    assert.equal(history(id).length, 1);
  } finally {
    relay.sqlite.close();
  }
});

test("the same id twice at the same moment is one ticket with one number", async () => {
  const { relay, post, state, history } = await start();
  try {
    const [tickets, number, lines] = state();
    const id = newId();
    const made = await Promise.all([post(id), post(id), post(id)]);
    assert.deepEqual(made.map(({ status, data }) => [status, data.id, data.number]), made.map(() => [201, id, made[0].data.number]));
    assert.deepEqual(state(), [tickets + 1, number + 1, lines + 1]);
    assert.equal(history(id).length, 1);
  } finally {
    relay.sqlite.close();
  }
});

/** Has another request save a ticket with this id after ours looked for it, and before ours is saved. */
async function quicker({ relay, post, rightBefore, all }: Awaited<ReturnType<typeof start>>, id: string, over: Record<string, unknown> = {}) {
  const { data: like } = await post(newId(), { title: "quicker" });
  return rightBefore(/^update "teams" set "last_number"/i, () => {
    const [row] = all("SELECT * FROM work_items WHERE id = ?", like.id);
    const [{ last }] = all("SELECT last_number + 1 AS last FROM teams WHERE id = ?", row.team_id);
    const copy = { ...row, id, number: last, ...over };
    relay.sqlite.prepare(`INSERT INTO work_items (${Object.keys(copy).join()}) VALUES (${Object.keys(copy).map(() => "?").join()})`).run(...(Object.values(copy) as any[]));
    relay.sqlite.prepare("UPDATE teams SET last_number = ? WHERE id = ?").run(last, row.team_id);
  });
}

test("a request that comes second gets the ticket of the quicker one, and uses no number", async () => {
  const all = await start();
  try {
    const id = newId();
    const came = await quicker(all, id);
    const [tickets, number, lines] = all.state();
    const { status, data } = await all.post(id);
    came();
    assert.deepEqual([status, data.id, data.title, data.number], [201, id, "quicker", `SAM-${number + 1}`]);
    assert.deepEqual(all.state(), [tickets + 1, number + 1, lines], "only what the quicker one saved");

    const theirs = newId();
    const came2 = await quicker(all, theirs, { created_by: "usr_kim" });
    const refused = await all.post(theirs);
    came2();
    assert.deepEqual([refused.status, refused.data.error], INVALID, "also when it is someone else's");
  } finally {
    all.relay.sqlite.close();
  }
});

test("another person's ticket, or one of another workspace, is refused in the words of a malformed id", async () => {
  const { relay, post, state, workspace, all } = await start();
  try {
    const sams = newId();
    assert.equal((await post(sams, { title: "Secret" })).status, 201);
    const mine = newId();
    await relay.devSignIn("kim@example.com", "Kim");
    assert.equal((await post(mine)).status, 201, "in Kim's own workspace");
    const before = state();
    const fromOther = await post(sams);
    assert.deepEqual([fromOther.status, fromOther.data.error], INVALID, "from another workspace");
    await relay.joinWorkspace(workspace);
    const fromKim = await post(sams);
    assert.deepEqual([fromKim.status, fromKim.data.error], INVALID, "from another person in the workspace");
    const elsewhere = await post(mine); // They are in Sam's workspace now.
    assert.deepEqual([elsewhere.status, elsewhere.data.error], INVALID, "Kim's own, from their other workspace");
    assert.deepEqual(Object.keys(fromKim.data), ["error"]);
    for (const id of ["", "wrk_1", 7, null, {}, crypto.randomUUID(), `prj_${crypto.randomUUID()}`, newId().toUpperCase(), `${newId()}\n`, `${newId()}x`]) {
      const { status, data } = await post(id);
      assert.deepEqual([status, data.error], INVALID, JSON.stringify(id));
    }
    assert.deepEqual(state(), before, "nothing was saved, and no number was used");
    assert.equal(all("SELECT title FROM work_items WHERE id = ?", sams)[0].title, "Secret");
  } finally {
    relay.sqlite.close();
  }
});

test("a ticket that is refused can be sent again with its id", async () => {
  const { relay, post, state } = await start();
  try {
    const [tickets, number] = state();
    const id = newId();
    assert.deepEqual([(await post(id, { assigneeId: "usr_left" })).status, state().slice(0, 2)], [404, [tickets, number]]);
    assert.deepEqual([(await post(id)).data.id, state().slice(0, 2)], [id, [tickets + 1, number + 1]]);
  } finally {
    relay.sqlite.close();
  }
});

test("without an id the server makes one, and an agent can't choose it", async () => {
  const { relay, post, ok, app, all } = await start();
  try {
    const { data } = await post(undefined);
    assert.match(data.id, /^wrk_[0-9a-f-]{36}$/);
    const id = newId();
    await ok("create_work", { repo: app, type: "task", title: "By an agent", id }).catch(() => undefined);
    assert.deepEqual(all("SELECT id FROM work_items WHERE id = ?", id), []);
  } finally {
    relay.sqlite.close();
  }
});
