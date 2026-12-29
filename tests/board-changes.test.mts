// The changes a person makes on a board: shown at once, sent one after the other, and what is asked and said about them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepChanges, type State } from "../apps/web/src/app/board/changes.ts";
import { withPending } from "../apps/web/src/app/board/pending.ts";
import { samsTeams } from "./support/teams.mts";

const column = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1), status: id, hidden: false, ...over });
const card = (id: string, over: Record<string, unknown> = {}): any => ({
  id, number: id.toUpperCase(), type: "task", title: id, priority: null, status: "next", columnId: "next", place: 0,
  assigneeId: null, repoId: null, createdAt: 0, updatedAt: 0, state: null, ...over,
});
const moment = () => new Promise((done) => setImmediate(done));

/** A board with a server that answers when the test says so. */
function board(cards = ["a", "b", "c"].map((id) => card(id)), shared = true) {
  const columns = ["next", "active", "blocked", "built", "released"].map((id) => column(id)) as any[];
  const sent: { path: string; body: any; answer: (reply: unknown) => Promise<unknown>; fail: (error: unknown) => Promise<unknown> }[] = [];
  const said: any[] = [];
  const answered: any[] = [];
  let state!: State;
  let dismiss: (() => void) | undefined;
  const changes = keepChanges({
    board: () => ({ columns, shared, cards: withPending(cards, state?.pending ?? []) }),
    statusOf: (id) => ({ col_next: "next", col_active: "active" })[id] as any,
    post: (path, body) => new Promise((resolve, reject) => sent.push({ path, body, answer: (reply) => (resolve(reply as any), moment()), fail: (error) => (reject(error), moment()) })),
    draw: (next) => (state = next),
    say: (message) => {
      const { onDismiss, ...words } = message ?? {};
      dismiss = onDismiss;
      said.push(message && words);
    },
    answered: (change) => answered.push(change),
  });
  const shows = (columnId: string) => withPending(cards, state.pending).filter((one) => one.columnId === columnId).map(({ id }) => id).join(" ");
  const move = (id: string, columnId: string, words: any = {}) => changes.change({ ids: [id], columnId }, { says: `Moved ${id} to ${columnId}.`, ...words });
  return { changes, sent, said, answered, shows, move, state: () => state, dismiss: () => dismiss?.() };
}
const done = (...ids: string[]) => ({ done: ids, failed: [], undo: ids.map((id) => ({ id, updatedAt: 2, place: 1, before: { columnId: "next", at: {}, assigneeId: null, priority: null } })) });
const refused = (id: string, why = "Column not found") => ({ done: [], failed: [{ id, number: id.toUpperCase(), why }] });
const NOTHING = { verified: [], repo: [] };

test("changes show at once and are sent one after the other, however slow the first answer is", async () => {
  const { sent, shows, move } = board();
  void move("a", "active");
  void move("a", "blocked");
  void move("b", "active");
  await moment();
  assert.deepEqual([shows("active"), shows("blocked")], ["b", "a"]);
  assert.deepEqual(sent.map(({ body }) => body), [{ ids: ["a"], columnId: "active", agreed: undefined }], "the others wait");
  await sent[0].answer(done("a"));
  assert.deepEqual(sent.slice(1).map(({ body }) => [body.ids[0], body.columnId]), [["a", "blocked"]]);
  await sent[1].answer(done("a"));
  assert.deepEqual([sent[2].body.ids, shows("blocked")], [["b"], "a"]);
  await sent[2].answer(done("b"));
  assert.equal(sent.length, 3);
});

test("a first change that fails takes only its own card back, and the second is sent", async () => {
  const { sent, said, shows, move } = board();
  const first = move("a", "active");
  const second = move("b", "active");
  await moment();
  await sent[0].fail(new Error("Couldn't reach the server."));
  assert.deepEqual((await first).done, []);
  assert.deepEqual([shows("active"), shows("next"), sent.length], ["b", "a c", 2]);
  assert.deepEqual(said.at(-1), { problem: "A wasn't moved. Couldn't reach the server." });
  await sent[1].answer(done("b"));
  assert.deepEqual((await second).done, ["b"]);
  const { undo, ...last } = said.at(-1);
  assert.deepEqual(last, { text: "Moved b to active.", problem: "A wasn't moved. Couldn't reach the server." }, "what failed is still said");
  assert.equal(typeof undo, "function");
});

test("a ticket that the server refuses goes back, and whoever asked can put focus on it", async () => {
  const { sent, said, shows, move } = board();
  const back: string[] = [];
  const saved = move("a", "active", { back: () => back.push("a") });
  await moment();
  await sent[0].answer(refused("a"));
  assert.deepEqual(await saved, refused("a"));
  assert.deepEqual([shows("next"), back], ["a b c", ["a"]]);
  assert.deepEqual(said.at(-1), { problem: "A wasn't moved. Column not found" });
});

test("an assignment that fails doesn't say that the ticket wasn't moved", async () => {
  const { changes, sent, said } = board();
  void changes.change({ ids: ["a"], assigneeId: "usr_1" }, { says: "Assigned A to Sam." });
  await moment();
  await sent[0].answer(refused("a", "Assignee not found"));
  assert.deepEqual(said.at(-1), { problem: "A wasn't changed. Assignee not found" });
});

test("a question holds up what is behind it, and the shown answer is what was agreed to", async () => {
  const { sent, shows, move, state } = board([card("a", { status: "built", columnId: "built" }), card("b")]);
  const first = move("a", "next");
  void move("b", "active");
  await moment();
  const asks = { ...NOTHING, verified: ["A"] };
  await sent[0].answer({ done: [], failed: [], asks });
  const { answer: _, key: __, ...question } = state().question!;
  assert.deepEqual(question, { asks, many: 1, from: "Built" });
  assert.deepEqual([shows("next"), sent.length], ["a", 1], "it stays at its new place meanwhile");
  state().question!.answer(true);
  await moment();
  assert.deepEqual([state().question, sent[1].body.agreed], [null, asks]);
  // Someone built another one since, so it asks again.
  const more = { ...NOTHING, verified: ["A"], repo: ["A"] };
  await sent[1].answer({ done: [], failed: [], asks: more });
  assert.deepEqual([state().question!.asks, sent.length], [more, 2]);
  state().question!.answer(true);
  await moment();
  assert.deepEqual(sent[2].body.agreed, more);
  await sent[2].answer(done("a"));
  assert.deepEqual((await first).done, ["a"]);
  assert.deepEqual(sent[3].body.ids, ["b"]);
});

test("Cancel drops only its own change", async () => {
  const { sent, said, shows, move, state } = board([card("a", { status: "built", columnId: "built" }), card("b")]);
  const back: string[] = [];
  const first = move("a", "next", { back: () => back.push("a") });
  void move("b", "active");
  await moment();
  await sent[0].answer({ done: [], failed: [], asks: { ...NOTHING, verified: ["A"] } });
  state().question!.answer(false);
  await moment();
  assert.deepEqual([await first, back], [{ done: [], failed: [] }, ["a"]]);
  assert.deepEqual([shows("built"), shows("active"), state().question], ["a", "b", null]);
  assert.deepEqual(said.filter(Boolean), [], "nothing to say about a no");
  await sent[1].answer(done("b"));
  assert.equal(said.at(-1).text, "Moved b to active.");
});

test("Undo puts the cards back at once, waits its turn, and sends the entries as they came", async () => {
  const cards = [card("a"), card("b"), card("c"), card("x", { status: "active", columnId: "active" })];
  const { changes, sent, said, shows, move } = board(cards);
  void changes.change({ ids: ["a", "b"], columnId: "active" }, { says: "Moved 2 tickets.", back: () => undefined });
  await moment();
  const entry = (id: string, at: object) => ({ id, updatedAt: 5, place: -5, before: { columnId: "next", at, assigneeId: "usr_1", priority: "high", blockedReason: null } });
  const undo = [entry("a", { before: "b" }), entry("b", { after: "a", before: "c" })];
  await sent[0].answer({ done: ["a", "b"], failed: [], undo });
  assert.deepEqual([shows("active"), shows("next")], ["a b x", "c"]);
  const { undo: takeBack } = said.at(-1);
  void move("x", "blocked");
  assert.equal(said.at(-1), null, "a new change takes the message and its Undo away");
  takeBack();
  assert.deepEqual([shows("next"), shows("active"), shows("blocked")], ["a b c", "", "x"]);
  await moment();
  assert.deepEqual(sent.slice(1).map(({ path }) => path), ["change"], "it is behind the other change");
  await sent[1].answer(done("x"));
  assert.deepEqual([sent[2].path, sent[2].body], ["undo", { undo }]);
  await sent[2].answer({ done: ["a"], failed: [{ id: "b", number: "B", why: "Someone changed it since." }] });
  assert.deepEqual([shows("next"), shows("active")], ["a c", "b"], "only the one that failed goes back");
  assert.deepEqual(said.at(-1), { text: "Undid the change to A.", problem: "B wasn't changed back. Someone changed it since." }, "with no Undo of its own");
});

test("on a board of statuses, Undo finds the status of a team's column", async () => {
  const { sent, said, shows, changes } = board([card("a")], false);
  void changes.change({ ids: ["a"], status: "active" }, { says: "Moved A to Active." });
  await moment();
  await sent[0].answer({ done: ["a"], failed: [], undo: [{ id: "a", updatedAt: 5, place: 1, before: { columnId: "col_next", at: {}, assigneeId: null, priority: null } }] });
  said.at(-1).undo();
  assert.deepEqual([shows("next"), shows("active")], ["a", ""]);
});

test("without anything to undo the message only says what was done", async () => {
  const { sent, said, move } = board();
  void move("a", "released");
  await moment();
  await sent[0].answer({ done: ["a"], failed: [] });
  assert.deepEqual(said.at(-1), { text: "Moved a to released." });
});

test("an older change that ends says nothing while a newer one is on its way", async () => {
  const { sent, said, move } = board();
  void move("a", "active");
  void move("b", "active");
  await moment();
  await sent[0].answer(done("a"));
  assert.deepEqual(said.filter(Boolean), []);
  await sent[1].answer(done("b"));
  assert.equal(said.at(-1).text, "Moved b to active.");
});

test("a failure that was dismissed isn't said again with the next change", async () => {
  const { sent, said, move, dismiss } = board();
  void move("a", "active");
  await moment();
  await sent[0].answer(refused("a"));
  assert.equal(said.at(-1).problem, "A wasn't moved. Column not found");
  dismiss();
  void move("b", "active");
  await moment();
  assert.equal(said.at(-1), null);
  await sent[1].answer(done("b"));
  assert.deepEqual([said.at(-1).text, said.at(-1).problem], ["Moved b to active.", undefined]);
});

test("a later change of the same ticket takes back what was said of it", async () => {
  const { sent, said, move } = board();
  void move("a", "active");
  await moment();
  await sent[0].answer(refused("a"));
  void move("b", "active");
  assert.deepEqual(said.at(-1), { problem: "A wasn't moved. Column not found" }, "another ticket's change leaves it");
  void move("a", "active");
  assert.equal(said.at(-1), null);
});

test("leaving the page: what waits is still sent, and an open question counts as a no", async () => {
  const { changes, sent, said, move, state } = board([card("a", { status: "built", columnId: "built" }), card("b"), card("c", { status: "built", columnId: "built" })]);
  void move("a", "next");
  void move("b", "active");
  void move("c", "next");
  await moment();
  const asks = (number: string) => ({ done: [], failed: [], asks: { ...NOTHING, verified: [number] } });
  await sent[0].answer(asks("A"));
  changes.leave();
  await moment();
  assert.equal(state().question, null);
  assert.deepEqual(sent[1].body.ids, ["b"]);
  await sent[1].answer(done("b"));
  await sent[2].answer(asks("C"));
  assert.deepEqual([state().question, sent.length], [null, 3], "nobody is there to ask");
  assert.deepEqual(said.at(-1), { problem: "A and C weren't moved. That would clear proof, and you left the board before saying yes to it." });
});

test("what goes into and out of a closed column counts until it is counted again", async () => {
  const { changes, sent, answered, move, state } = board([card("a"), card("r", { status: "released", columnId: "released" })]);
  const counts = () => state().crossings.map(({ id, columnId, by }) => [id, columnId, by]);
  void move("a", "released");
  void move("r", "next");
  assert.deepEqual(counts(), [["a", "released", 1], ["r", "released", -1]]);
  await moment();
  const before = performance.now();
  await sent[0].answer(done("a"));
  await sent[1].answer(refused("r"));
  assert.deepEqual(counts(), [["a", "released", 1]]);
  assert.deepEqual(answered, [{ triage: false, closed: ["released"] }, { triage: false, closed: ["released"] }]);
  changes.counted("released", before);
  assert.equal(counts().length, 1, "that answer may be from before the move");
  changes.counted("released", performance.now() + 1);
  assert.deepEqual(counts(), []);
});

test("against the real server, quick corrections all arrive in the order they were made", async () => {
  const { send, ticket, first, place } = await samsTeams();
  const { id } = await ticket("One");
  const said: any[] = [];
  let state: State | undefined;
  const base = (await send("board?team=SAM")).data;
  const changes = keepChanges({
    board: () => ({ ...base, cards: withPending(base.cards, state?.pending ?? []) }),
    statusOf: () => undefined,
    // The first answers come last.
    post: async (path, body) => {
      await new Promise((done) => setTimeout(done, said.length ? 0 : 40));
      return (await send(`work/${path}`, "POST", body)).data;
    },
    draw: (next) => (state = next),
    say: (message) => said.push(message),
    answered: () => undefined,
  });
  const go = (status: string) => changes.change({ ids: [id], columnId: `col_${first}_${status}` }, { says: status });
  const all = await Promise.all([go("active"), go("blocked"), go("backlog"), go("active")]);
  assert.deepEqual(all.map(({ done }) => done), [[id], [id], [id], [id]]);
  assert.equal(place(id)[0], "active");
  said.at(-1).undo();
  await changes.change({ ids: [id], priority: "high" }, { says: "Set." });
  assert.equal(place(id)[0], "backlog", "the undo went first");
});
