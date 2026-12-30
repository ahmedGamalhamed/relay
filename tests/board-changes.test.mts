// The changes a person makes on a board: shown at once, sent one after the other, and what is asked and said about them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepChanges, type State } from "../apps/web/src/app/board/changes.ts";
import { withClosed } from "../apps/web/src/app/board/closed.ts";
import { withPending } from "../apps/web/src/app/board/pending.ts";
import { samsTeams } from "./support/teams.mts";

const column = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1), status: id, hidden: false, ...over });
const card = (id: string, over: Record<string, unknown> = {}): any => ({
  id, number: id.toUpperCase(), type: "task", title: id, priority: null, status: "next", columnId: "next", place: 0,
  assigneeId: null, repoId: null, createdAt: 0, updatedAt: 0, state: null, ...over,
});
const moment = () => new Promise((done) => setImmediate(done));

/** A board with a server that answers when the test says so. */
function board(cards = ["a", "b", "c"].map((id) => card(id)), shared = true, older: any[] = []) {
  const columns = ["next", "active", "blocked", "built", "released"].map((id) => column(id)) as any[];
  const sent: { path: string; body: any; answer: (reply: unknown) => Promise<unknown>; fail: (error: unknown) => Promise<unknown> }[] = [];
  const said: any[] = [];
  const answered: any[] = [];
  let state!: State;
  let dismiss: (() => void) | undefined;
  const changes = keepChanges({
    board: () => ({ columns, shared, cards: withPending(cards, state?.pending ?? []) }),
    sent: () => ({ columns, shared, cards }),
    withOlder: (cards) => withClosed(cards, [{ cards: older } as any]),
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
  return { changes, sent, said, answered, shows, move, state: () => state, dismiss: () => dismiss?.(),
    /** The board from the server, asked for after everything that happened so far. */
    load: (cards: any[]) => changes.shown(performance.now() + 1, { columns, shared, cards }) };
}
const done = (...ids: string[]) => ({ done: ids, failed: [], undo: ids.map((id) => ({ id, updatedAt: 2, place: 1, before: { columnId: "next", at: {}, assigneeId: null, priority: null } })) });
const refused = (id: string, why = "Column not found") => ({ done: [], failed: [{ id, number: id.toUpperCase(), why }] });
const NOTHING = { verified: [], repo: [] };
const failed = (message: string, status: number) => Object.assign(new Error(message), { status });
const LOST = failed("Couldn't reach the server.", 0);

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
  await sent[0].fail(failed("You've been signed out.", 401));
  assert.deepEqual((await first).done, []);
  assert.deepEqual([shows("active"), shows("next"), sent.length], ["b", "a c", 2]);
  assert.deepEqual(said.at(-1), { problem: "A wasn't moved. You've been signed out." });
  await sent[1].answer(done("b"));
  assert.deepEqual((await second).done, ["b"]);
  const { undo, ...last } = said.at(-1);
  assert.deepEqual(last, { text: "Moved b to active.", problem: "A wasn't moved. You've been signed out." }, "what failed is still said");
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
  assert.deepEqual(question, { asks, many: 1, from: "Built", hadRepo: false, leavesRepo: false });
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
  const { undo: _, ...last } = said.at(-1);
  assert.deepEqual(last, { text: "Moved b to active.", problem: "2 weren't moved: A, C. That would clear proof, and you left the board before saying yes to it." });
});

test("a move whose answer was lost: first it may not have been saved, and then the board says whether it was", async () => {
  const { sent, said, shows, move, load, answered } = board();
  const back: string[] = [];
  const saved = move("a", "active", { back: () => back.push("a") });
  await moment();
  await sent[0].fail(LOST);
  assert.deepEqual((await saved).done, []);
  assert.deepEqual([shows("active"), back], ["", ["a"]]);
  assert.deepEqual(said.at(-1), { problem: "A may not have been moved. Couldn't reach the server." });
  assert.equal(answered.length, 1, "the board is asked for again at once");
  load([card("a", { status: "active", columnId: "active" }), card("b"), card("c")]);
  assert.deepEqual(said.at(-1), { text: "Moved a to active." }, "the server gave nothing to undo it with");

  void move("b", "active");
  await moment();
  await sent[1].fail(LOST);
  load([card("a"), card("b"), card("c")]);
  assert.deepEqual(said.at(-1), { problem: "B wasn't moved. Couldn't reach the server." });
});

test("a board that was asked for before the answer was lost proves nothing", async () => {
  const { changes, sent, said, move, state } = board();
  const before = performance.now();
  void move("a", "active");
  await moment();
  await sent[0].fail(LOST);
  changes.shown(before, { columns: [column("next"), column("active")] as any[], shared: true, cards: [card("a")] });
  assert.match(said.at(-1).problem, /^A may not have been moved/);
  assert.equal(state().pending.length, 0);
});

test("a lost move into a closed column has it counted again once it turns out to be saved", async () => {
  const { sent, move, load, answered } = board();
  void move("a", "released");
  await moment();
  await sent[0].fail(LOST);
  load([card("a", { status: "released", columnId: "released" })]);
  assert.deepEqual(answered.at(-1), { triage: false, closed: ["released"] });
});

test("a lost change of repo is known to be saved when it took the ticket off the board", async () => {
  const { changes, sent, said, load } = board();
  void changes.change({ ids: ["a"], repoId: "other" }, { says: "Changed the repo." });
  await moment();
  await sent[0].fail(LOST);
  load([card("b"), card("c")]);
  assert.deepEqual(said.at(-1), { text: "Changed the repo." });
});

test("a lost move to another place in a column is known by what is next to it, and a lost edit by its value", async () => {
  const { changes, sent, said, load } = board();
  void changes.change({ ids: ["a"], columnId: "next", at: { after: "b", before: "c" } }, { says: "Moved." });
  await moment();
  await sent[0].fail(LOST);
  load(["a", "b", "c"].map((id) => card(id)));
  assert.match(said.at(-1).problem, /^A wasn't moved/);
  void changes.change({ ids: ["a"], columnId: "next", at: { after: "b", before: "c" } }, { says: "Moved." });
  await moment();
  await sent[1].fail(LOST);
  load(["b", "a", "c"].map((id) => card(id)));
  assert.deepEqual(said.at(-1), { text: "Moved." });
  void changes.change({ ids: ["c"], columnId: "next", at: {} }, { says: "To the top." });
  await moment();
  await sent[2].fail(LOST);
  load(["c", "a", "b"].map((id) => card(id)));
  assert.deepEqual(said.at(-1), { text: "To the top." });
  void changes.change({ ids: ["b"], assigneeId: "sam" }, { says: "Assigned." });
  await moment();
  await sent[3].fail(LOST);
  load([card("b", { assigneeId: "sam" })]);
  assert.deepEqual(said.at(-1), { text: "Assigned." });
});

test("an Undo whose answer was lost can be pressed again, for as long as it isn't known to be saved", async () => {
  const { sent, said, move, load } = board([card("a", { status: "active", columnId: "active" })]);
  void move("a", "blocked");
  await moment();
  await sent[0].answer(done("a"));
  said.at(-1).undo();
  await moment();
  await sent[1].fail(LOST);
  assert.equal(said.at(-1).problem, "A may not have been changed back. Couldn't reach the server.");
  said.at(-1).undo();
  await moment();
  assert.deepEqual([sent[2].path, sent[2].body], ["undo", sent[1].body]);
  // The first one had arrived, so to the server the ticket was changed since.
  await sent[2].answer(refused("a", "Someone changed it since."));
  load([card("a")]);
  assert.deepEqual(said.at(-1), { text: "Undid the change to A." });
});

test("an Undo that the server refuses isn't offered again", async () => {
  const { sent, said, move } = board();
  void move("a", "active");
  await moment();
  await sent[0].answer(done("a"));
  said.at(-1).undo();
  await moment();
  await sent[1].answer(refused("a", "Someone changed it since."));
  assert.deepEqual(said.at(-1), { problem: "A wasn't changed back. Someone changed it since." });
});

test("a question names the column that the ticket is in, not one that it hasn't come to yet", async () => {
  const { sent, move, state } = board([card("a", { status: "built", columnId: "built" })]);
  void move("a", "blocked");
  void move("a", "active");
  await moment();
  const asks = { ...NOTHING, verified: ["A"] };
  await sent[0].answer({ done: [], failed: [], asks });
  assert.equal(state().question!.from, "Built");
  state().question!.answer(false);
  await moment();
  await sent[1].answer({ done: [], failed: [], asks });
  assert.equal(state().question!.from, "Built", "the first move was cancelled");
});

test("a question knows whether the ticket had a repo before this change", async () => {
  const { changes, sent, state } = board([card("a", { status: "built", columnId: "built", repoId: null }), card("b", { status: "built", columnId: "built", repoId: "r1" })]);
  const asks = { ...NOTHING, repo: ["A"] };
  void changes.change({ ids: ["a"], repoId: "r1" }, { says: "" });
  void changes.change({ ids: ["a"], repoId: "r2" }, { says: "" });
  await moment();
  await sent[0].answer({ done: [], failed: [], asks });
  assert.equal(state().question!.hadRepo, false, "not the one that it shows already");
  state().question!.answer(true);
  await moment();
  await sent[1].answer(done("a"));
  await sent[2].answer({ done: [], failed: [], asks });
  assert.equal(state().question!.hadRepo, true, "the first change gave it one");
  state().question!.answer(false);
});

test("a saved change is said, with its Undo, when the newer one comes to nothing", async () => {
  const { sent, said, move, state } = board([card("a", { status: "built", columnId: "built" }), card("b")]);
  void move("b", "active");
  void move("a", "next");
  await moment();
  await sent[0].answer(done("b"));
  assert.equal(said.at(-1), null);
  await sent[1].answer({ done: [], failed: [], asks: { ...NOTHING, verified: ["A"] } });
  state().question!.answer(false);
  await moment();
  const { undo, ...words } = said.at(-1);
  assert.deepEqual([words, typeof undo], [{ text: "Moved b to active." }, "function"]);
  // It was said, so it isn't said again when the next one is cancelled.
  void move("a", "next");
  await moment();
  await sent[2].answer({ done: [], failed: [], asks: { ...NOTHING, verified: ["A"] } });
  state().question!.answer(false);
  await moment();
  assert.equal(said.at(-1), null);
});

test("a fault on the page doesn't stop the changes behind it", async () => {
  const { sent, move } = board();
  const first = move("a", "active", { back: () => { throw new Error("No such card"); } });
  void move("b", "active");
  void first.catch(() => undefined);
  await moment();
  await sent[0].answer(refused("a"));
  await assert.rejects(first, /No such card/);
  assert.equal(sent.length, 2);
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
  let posted = 0;
  const base = (await send("board?team=SAM")).data;
  const changes = keepChanges({
    board: () => ({ ...base, cards: withPending(base.cards, state?.pending ?? []) }),
    sent: () => base,
    withOlder: (cards) => cards,
    statusOf: () => undefined,
    // The first request takes the longest.
    post: async (path, body) => {
      await new Promise((done) => setTimeout(done, posted++ ? 0 : 40));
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

// Several at once

const saysMany = (ids: string[]) => `Moved ${ids.length} tickets.`;
/** Undo entries for these, as the server sends them. */
const undoFor = (...ids: string[]) => ids.map((id) => ({ id, updatedAt: 2, place: 1, before: { columnId: "next", at: {}, assigneeId: null, priority: null } }));

test("several are one change, and what came of it is said once, with those that failed", async () => {
  const { changes, sent, said, shows } = board();
  const left: string[][] = [];
  void changes.change({ ids: ["a", "b", "c"], columnId: "active" }, { says: saysMany, onLeft: (ids) => left.push(ids) });
  await moment();
  assert.deepEqual([sent.length, sent[0].body.ids, shows("active")], [1, ["a", "b", "c"], "a b c"]);
  const why = "Someone changed it at the same moment.";
  await sent[0].answer({ done: ["b"], failed: [{ id: "a", number: "A", why }, { id: "c", number: "C", why }], undo: undoFor("b") });
  const { undo, ...words } = said.at(-1);
  assert.deepEqual(words, { text: "Moved 1 tickets.", problem: "2 weren't moved: A, C. Someone changed them at the same moment." });
  assert.equal(typeof undo, "function");
  assert.deepEqual([shows("active"), shows("next"), left], ["b", "a c", [["a", "c"]]]);
});

test("the message says how many Undo leaves, before and after", async () => {
  const { changes, sent, said } = board();
  void changes.change({ ids: ["a", "b", "c"], columnId: "active" }, { says: saysMany });
  await moment();
  await sent[0].answer({ done: ["a", "b", "c"], failed: [], undo: undoFor("a") });
  assert.equal(said.at(-1).text, "Moved 3 tickets. Undo leaves 2 of them as they are.");
  said.at(-1).undo();
  await moment();
  await sent[1].answer({ done: ["a"], failed: [] });
  assert.equal(said.at(-1).text, "Undid the change to A. 2 stay as they are.");
  void changes.change({ ids: ["b", "c"], columnId: "active" }, { says: saysMany });
  await moment();
  await sent[2].answer({ done: ["b", "c"], failed: [] });
  assert.deepEqual(said.at(-1), { text: "Moved 2 tickets." }, "nothing of it when there is no Undo at all");
});

test("a ticket that can't take part is named with the others that failed", async () => {
  const { changes, sent, said } = board();
  const left: string[][] = [];
  const cannot = [{ id: "c", number: "C", why: "A priority can't be taken away." }];
  const saved = changes.change({ ids: ["a", "b"], columnId: "active" }, { says: saysMany, left: cannot, onLeft: (ids) => left.push(ids) });
  await moment();
  await sent[0].answer({ done: ["a", "b"], failed: [] });
  assert.deepEqual((await saved).failed, cannot);
  assert.deepEqual([said.at(-1).text, said.at(-1).problem, left], ["Moved 2 tickets.", "C wasn't moved. A priority can't be taken away.", [["c"]]]);
});

test("a ticket that can't take part is also named when the answer for the others is lost", async () => {
  const { changes, sent, said, load } = board();
  const left: string[][] = [];
  void changes.change({ ids: ["a", "b"], columnId: "active" }, { says: saysMany, left: [{ id: "c", number: "C", why: "No." }], onLeft: (ids) => left.push(ids) });
  await moment();
  await sent[0].fail(LOST);
  assert.equal(said.at(-1).problem, "2 may not have been moved: A, B. Couldn't reach the server. C wasn't moved. No.");
  load([card("a", { status: "active", columnId: "active" }), card("b", { status: "active", columnId: "active" }), card("c")]);
  assert.deepEqual([said.at(-1).text, said.at(-1).problem, left], ["Moved 2 tickets.", "C wasn't moved. No.", [["c"]]]);
});

test("of many that weren't changed, the ones that have left the board are named, as soon as that shows", async () => {
  const ids = Array.from({ length: 9 }, (_, i) => `t${i}`);
  const { changes, sent, said, load } = board(ids.map((id) => card(id)));
  void changes.change({ ids, columnId: "active" }, { says: saysMany });
  await moment();
  await sent[0].answer({ done: [], failed: ids.map((id) => ({ id, number: id.toUpperCase(), why: "No." })) });
  assert.equal(said.at(-1).problem, "9 weren't moved: T0, T1, T2, T3, T4 and 4 more. No.");
  load(ids.slice(0, 7).map((id) => card(id)));
  assert.equal(said.at(-1).problem, "9 weren't moved: T7, T8, T0, T1, T2 and 4 more. No.");
  const many = said.length;
  load(ids.slice(0, 7).map((id) => card(id)));
  assert.equal(said.length, many, "said again only when it is another text");
});

test("older closed tickets that were loaded are on the board, though the board request leaves them out", async () => {
  const closed = Array.from({ length: 110 }, (_, i) => card(`t${i}`, { status: "released", columnId: "released", updatedAt: 1000 - i }));
  const [latest, older] = [closed.slice(0, 50), closed.slice(50)];
  const { changes, sent, said, load } = board(closed, true, older);
  load(latest);
  const ids = older.map(({ id }) => id);
  void changes.change({ ids, priority: "low" }, { says: saysMany });
  await moment();
  await sent[0].answer({ done: [], failed: older.map(({ id, number }) => ({ id, number, why: "No." })) });
  assert.match(said.at(-1).problem, /^60 weren't changed: T50, T51, T52, T53, T54 and 55 more\. No\.$/);
  const many = said.length;
  load(latest);
  assert.equal(said.length, many);
});

test("a no to the question changes none of them, and says nothing", async () => {
  const { changes, sent, said, shows, state } = board([card("a", { status: "built", columnId: "built" }), card("b")]);
  const left: string[][] = [];
  const saved = changes.change({ ids: ["a", "b"], columnId: "active" }, { says: saysMany, left: [{ id: "c", number: "C", why: "No." }], onLeft: (ids) => left.push(ids) });
  await moment();
  await sent[0].answer({ done: [], failed: [], asks: { ...NOTHING, verified: ["A"] } });
  const { many, asks } = state().question!;
  assert.deepEqual([many, asks.verified], [2, ["A"]]);
  state().question!.answer(false);
  assert.deepEqual([await saved, shows("active"), left], [{ done: [], failed: [] }, "", []]);
  assert.deepEqual(said.filter(Boolean), []);
});

test("which of several weren't changed is known after a lost answer, once the board has come", async () => {
  const { changes, sent, said, load } = board();
  const left: string[][] = [];
  void changes.change({ ids: ["a", "b", "c"], columnId: "active" }, { says: saysMany, onLeft: (ids) => left.push(ids) });
  await moment();
  await sent[0].fail(LOST);
  assert.equal(said.at(-1).problem, "3 may not have been moved: A, B, C. Couldn't reach the server.");
  assert.deepEqual(left, [], "nobody knows yet");
  load([card("a", { status: "active", columnId: "active" }), card("b", { status: "active", columnId: "active" }), card("c")]);
  assert.deepEqual(left, [["c"]]);
  assert.deepEqual(said.at(-1), { text: "Moved 2 tickets.", problem: "C wasn't moved. Couldn't reach the server." });
});

test("a change of several that takes long says that it is being saved, but not while it asks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { changes, sent, said, state } = board([card("a", { status: "built", columnId: "built" }), card("b"), card("c")]);
  void changes.change({ ids: ["a", "b"], columnId: "active" }, { says: saysMany });
  void changes.change({ ids: ["b", "c"], priority: "high" }, { says: () => "Set." });
  void changes.change({ ids: ["c"], priority: "low" }, { says: "Set one." });
  await moment();
  assert.equal(said.at(-1), null);
  t.mock.timers.tick(1000);
  assert.deepEqual(said.at(-1), { text: "Saving 3 tickets…", isSaving: true }, "each ticket counts once");
  await sent[0].answer({ done: [], failed: [], asks: { ...NOTHING, verified: ["A"] } });
  assert.deepEqual(said.at(-1), { text: "Saving 2 tickets…", isSaving: true }, "the first waits for the person now");
  state().question!.answer(true);
  await moment();
  t.mock.timers.tick(1000);
  assert.equal(said.at(-1).text, "Saving 3 tickets…");
  await sent[1].answer({ done: ["a", "b"], failed: [] });
  assert.equal(said.at(-1).text, "Saving 2 tickets…");
  await sent[2].answer({ done: ["b", "c"], failed: [] });
  assert.equal(said.at(-1), null, "one alone shows on its card");
  await sent[3].answer(done("c"));
  assert.equal(said.at(-1).text, "Set one.");
  t.mock.timers.tick(10_000);
  assert.equal(said.at(-1).text, "Set one.");
});

test("against the real server, several from different columns keep their order, and Undo puts each back in its old place", async () => {
  const { done, ticket, first } = await samsTeams();
  const make = async (title: string, status: string) => (await ticket(title, { status })).id as string;
  // The newest is at the top.
  const names = new Map<string, string>();
  for (const [status, titles] of [["next", "n4 n3 n2 n1"], ["backlog", "b3 b2 b1"], ["active", "a3 a2 a1"]]) for (const title of titles.split(" ")) names.set(title, await make(title, status));
  const id = (title: string) => names.get(title)!;
  const look = async () => {
    const { cards } = await done("board?team=SAM");
    return Object.fromEntries(["backlog", "next", "active"].map((status) => [status, cards.filter((one: any) => one.status === status).map((one: any) => one.title).join(" ")]));
  };
  const before = { backlog: "b1 b2 b3", next: "n1 n2 n3 n4", active: "a1 a2 a3" };
  assert.deepEqual(await look(), before);
  const moving = ["b1", "b3", "n2", "n4", "a3"].map(id);
  const go = async (at: object | undefined, active: string) => {
    const { undo, failed } = await done("work/change", "POST", { ids: moving, columnId: `col_${first}_active`, at });
    assert.deepEqual([failed, undo.length], [[], 5]);
    assert.deepEqual(await look(), { backlog: "b2", next: "n1 n3", active });
    assert.deepEqual((await done("work/undo", "POST", { undo })).failed, []);
    assert.deepEqual(await look(), before);
  };
  await go({ after: id("a1"), before: id("a2") }, "a1 b1 b3 n2 n4 a3 a2");
  await go({}, "b1 b3 n2 n4 a3 a1 a2");
  await go({ after: id("a2") }, "a1 a2 b1 b3 n2 n4 a3");
  await go(undefined, "b1 b3 n2 n4 a1 a2 a3");
});

test("a ticket that is deleted is called by its number, also when Undo finds that out", async () => {
  const { sent, said, move, load } = board();
  const gone = (id: string) => ({ done: [], failed: [{ id, number: id, why: "Ticket not found" }] }); // The server doesn't know its number any more.
  void move("a", "active");
  await moment();
  await sent[0].answer(gone("a"));
  assert.deepEqual(said.at(-1), { problem: "A wasn't moved. Ticket not found" });
  void move("b", "active");
  await moment();
  await sent[1].answer(done("b"));
  load([]); // The workspace was wiped, and the board has nothing left.
  said.at(-1).undo();
  await moment();
  assert.equal(sent[2].path, "undo");
  await sent[2].answer(gone("b"));
  assert.equal(said.at(-1).problem, "A wasn't moved. Ticket not found. B wasn't changed back. Ticket not found");
});
