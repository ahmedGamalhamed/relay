// Titles typed at the top of a column: when they are sent, in which order the tickets land, and what happens to a title that isn't saved.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addedWords, givenIn, givenWords, inQuotes, newTicket, oneLine, startIn, takesNew } from "../apps/web/src/app/board/adding.ts";
import { matches } from "../apps/web/src/app/board/filters.ts";
import { boardCame, boxOf, dropShown, forgetTitles, hasUnsavedTitles, moveBoxes, onNew, openBoxes } from "../apps/web/src/app/board/new-tickets.ts";
import { sortCards } from "../apps/web/src/app/board/order.ts";
import { columnOn } from "../apps/web/src/lib/board-columns.ts";
import { warnOfUnsaved } from "../apps/web/src/app/unsaved.ts";
import { samsTeams } from "./support/teams.mts";

const moment = () => new Promise((done) => setTimeout(done));
const LOST = Object.assign(new Error("Couldn't reach the server."), { status: 0 });
const REFUSED = Object.assign(new Error("Assignee not found"), { status: 404 });
const BOARD = "team=SAM";
const names = { people: new Map([["usr_sam", "Sam"], ["usr_kim", "Kim"]]), repos: new Map([["prj_app", "app"]]) };
const columns = ["inbox", "next", "released", "dropped"].map((status) => ({ id: `col_${status}`, name: status, status, hidden: false })) as any[];

let opened = 0;

beforeEach(() => forgetTitles());

/** The box of one column, and a server that answers when the test says so. */
function column(name = `team/t1 col_${++opened}`) {
  const box = boxOf(name);
  const sent: { title: string; ok: (over?: object) => Promise<unknown>; no: (why: unknown) => Promise<unknown> }[] = [];
  const said: string[] = [];
  const saved: string[] = [];
  let looks = 0;
  let there: any[] | Error = [];
  let made = 0;
  const page = {
    address: BOARD,
    column: "Next",
    post: (title: string) =>
      new Promise<any>((yes, no) =>
        sent.push({
          title,
          ok: (over = {}) => (yes({ id: `wrk_${++made}`, number: `SAM-${made}`, title, ...over }), moment()),
          no: (why) => (no(why), moment()),
        }),
      ),
    look: async () => {
      looks++;
      if (there instanceof Error) throw there;
      return there;
    },
    onSaved: ({ number }: any) => void saved.push(number),
    onFailed: (text: string) => void said.push(text),
    onFine: () => void said.push("fine"),
  };
  const add = async (title: string) => {
    box.type(title);
    box.add(page);
    await moment();
  };
  return {
    box, page, sent, said, saved, add,
    titles: () => sent.map(({ title }) => title),
    /** The tickets below the box, from the top. */
    below: () => (box.get()?.tickets ?? []).map(({ title, state, why }: any) => [title, state, ...(why ? [why] : [])]),
    looks: () => looks,
    has: (cards: any[] | Error) => (there = cards),
  };
}

test("Enter empties the box at once, and the titles are sent one after the other", async () => {
  const { box, sent, titles, add, below, saved } = column();
  box.open(null);
  await add("one");
  assert.equal(box.get().title, "", "the next can be typed without waiting");
  await add("two");
  await add("  three ");
  assert.deepEqual(titles(), ["one"], "the others wait, or they could land in another order");
  assert.deepEqual(below(), [["three", "waiting"], ["two", "waiting"], ["one", "waiting"]], "as they will be in the column: each goes to its top");
  await sent[0].ok();
  await sent[1].ok();
  await sent[2].ok();
  assert.deepEqual([titles(), saved], [["one", "two", "three"], ["SAM-1", "SAM-2", "SAM-3"]]);
  dropShown(new Set(["wrk_1", "wrk_2"]));
  assert.deepEqual(below(), [["three", "saved"]], "it stands for its card until the board has it");
});

test("a title without a word saves nothing", async () => {
  const { box, titles, add } = column();
  box.open(null);
  await add("");
  await add("   ");
  assert.deepEqual([titles(), box.get().isOpen, hasUnsavedTitles()], [[], true, false]);
});

test("a title that isn't saved comes back with the reason, and what is typed meanwhile stays", async () => {
  const { box, sent, add, below, saved, titles } = column();
  box.shown();
  box.open(null);
  await add("one");
  await add("two");
  box.type("thr");
  await sent[0].no(REFUSED);
  assert.deepEqual([box.get().title, below()], ["thr", [["two", "waiting"], ["one", "failed", "Assignee not found"]]]);
  await sent[1].ok();
  assert.deepEqual(saved, ["SAM-1"], "the next one is sent all the same");
  const { key } = box.get().tickets.at(-1);
  box.edit(key, "one more");
  box.again(key);
  await moment();
  assert.deepEqual(titles(), ["one", "two", "one more"]);
  await sent[2].ok();
  assert.deepEqual([box.get().title, saved], ["thr", ["SAM-1", "SAM-2"]]);
});

test("a title that lost its answer is looked for before it is sent again", async () => {
  const { box, sent, add, below, saved, looks, has, titles } = column();
  boardCame(BOARD, performance.now(), [{ id: "wrk_old", title: "one" }]);
  box.open(null);
  await add("one");
  await sent[0].no(LOST);
  assert.deepEqual(below(), [["one", "failed", "Couldn't reach the server."]]);
  const { key } = box.get().tickets[0];
  has(LOST);
  box.again(key);
  await moment();
  assert.deepEqual([titles(), below()], [["one"], [["one", "failed", "Couldn't reach the server."]]], "nobody knows yet, so nothing is sent");
  has([{ id: "wrk_old", title: "one", number: "SAM-1" }, { id: "wrk_new", title: "one", number: "SAM-2" }]);
  box.again(key);
  await moment();
  assert.deepEqual([titles(), saved, looks()], [["one"], ["SAM-2"], 2], "it was saved after all, and isn't sent twice");
});

test("a title that wasn't saved after a lost answer is sent again", async () => {
  const { box, sent, add, saved, has, titles } = column();
  boardCame(BOARD, performance.now(), [{ id: "wrk_old", title: "one" }]);
  box.open(null);
  await add("one");
  await sent[0].no(LOST);
  has([{ id: "wrk_old", title: "one", number: "SAM-1" }]);
  box.again(box.get().tickets[0].key);
  await moment();
  assert.deepEqual(titles(), ["one", "one"], "the older ticket with that title is another one");
  await sent[1].ok({ number: "SAM-2" });
  assert.deepEqual(saved, ["SAM-2"]);
});

test("the next board settles a lost answer by itself, and says so when the title was changed since", async () => {
  const { box, sent, add, saved, below, titles } = column();
  box.open(null);
  await add("one");
  await sent[0].no(LOST);
  boardCame("repo=other", performance.now() + 1, [{ id: "wrk_9", title: "one", number: "OPS-9" }]);
  boardCame(BOARD, 0, [{ id: "wrk_1", title: "one", number: "SAM-1" }]);
  assert.deepEqual(saved, [], "another board, and one that was asked for before");
  boardCame(BOARD, performance.now() + 1, [{ id: "wrk_1", title: "one", number: "SAM-1" }]);
  assert.deepEqual([saved, below()], [["SAM-1"], []]);

  await add("two");
  await sent[1].no(LOST);
  const { key } = box.get().tickets[0];
  box.edit(key, "two and a half");
  boardCame(BOARD, performance.now() + 1, [{ id: "wrk_2", title: "two", number: "SAM-2" }]);
  assert.deepEqual(below(), [["two and a half", "failed", "It was added as SAM-2 “two” after all. Try again to add this too."]]);
  box.again(key);
  await moment();
  assert.deepEqual(titles(), ["one", "two", "two and a half"]);
});

test("two tickets with the same title are two, also when one answer got lost", async () => {
  const { box, sent, add, saved, has, titles } = column();
  box.open(null);
  await add("same");
  await add("same");
  await sent[0].ok();
  await sent[1].no(LOST);
  has([{ id: "wrk_1", title: "same", number: "SAM-1" }]);
  box.again(box.get().tickets.find(({ state }: any) => state === "failed").key);
  await moment();
  assert.deepEqual([titles(), saved], [["same", "same", "same"], ["SAM-1"]]);
});

test("going elsewhere closes an empty box, and keeps one with a title", () => {
  const { box } = column();
  box.open(null);
  box.leave();
  assert.equal(box.get()?.isOpen ?? false, false);
  box.open(null);
  box.type("one");
  box.leave();
  assert.deepEqual([box.get().isOpen, box.get().title], [true, "one"]);
});

test("Escape ends it, and gives what was typed so that it can come back", async () => {
  const { box, page, below, sent } = column();
  box.open(null);
  assert.equal(box.close(), "");
  box.open(null);
  box.type("one");
  assert.deepEqual([box.close(), box.get()?.title ?? "", hasUnsavedTitles()], ["one", "", false]);
  box.restore("one", page);
  assert.deepEqual([box.get().isOpen, box.get().title], [true, "one"]);
  box.close();
  box.open(null);
  box.type("two");
  box.restore("one", page);
  assert.deepEqual([box.get().title, below()], ["two", [["one", "failed"]]], "neither takes the other's place");
  box.again(box.get().tickets[0].key);
  await moment();
  assert.equal(sent[0].title, "one");
});

test("a failure is said elsewhere while its box isn't on screen, and not any more once it is", async () => {
  const { box, page, sent, said, add } = column();
  box.shown();
  box.open(null);
  await add("one");
  box.gone(page);
  await moment();
  await sent[0].no(REFUSED);
  assert.deepEqual(said, ["“one” wasn't added to Next. Assignee not found"]);
  box.shown(page);
  assert.equal(said.at(-1), "fine");
  box.gone(page);
  await moment();
  assert.equal(said.at(-1), "“one” wasn't added to Next. Assignee not found");
});

test("the box that a typed title is in can go from the screen and come back", async () => {
  const { box, page } = column();
  box.shown(page);
  box.open({ by: "person", key: "usr_sam" });
  box.type("one");
  box.gone(page);
  box.shown(page); // Another layout: the new field comes as the old one goes.
  await moment();
  assert.deepEqual([box.get().title, box.get().row], ["one", { by: "person", key: "usr_sam" }]);
  assert.equal(box.get().isFocused, true);
  box.blur();
  box.gone(page);
  await moment();
  assert.deepEqual([box.get().title, box.get().isOpen, box.get().isFocused], ["one", true, false]);
  box.type("");
  box.shown(page);
  box.gone(page);
  await moment();
  assert.equal(box.get()?.isOpen ?? false, false, "an empty one is closed");
});

test("a title goes on to another column when its own is deleted", () => {
  const { box } = column("team/t1 col_gone");
  box.open(null);
  box.type("one");
  const other = boxOf("team/t2 col_gone");
  other.open(null);
  other.type("theirs");
  assert.equal(openBoxes("team/t1"), "col_gone:none:");
  moveBoxes("team/t1", ["col_next", "col_backlog"], "col_backlog");
  assert.deepEqual([box.get(), boxOf("team/t1 col_backlog").get().title, other.get().title], [null, "one", "theirs"]);
});

test("the tab asks before it closes while a title isn't saved, and nothing stays after signing out", async () => {
  const tab = new EventTarget();
  const stop = warnOfUnsaved(tab);
  const asks = () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  let heard = 0;
  const end = onNew(() => heard++);
  const { box, sent, add, titles } = column();
  box.open(null);
  assert.equal(asks(), false);
  box.type("one");
  assert.equal(asks(), true);
  await add("one");
  assert.deepEqual([asks(), heard > 0], [true, true], "it is still on its way");
  await sent[0].ok();
  assert.equal(asks(), false);
  await add("two");
  await add("three");
  forgetTitles();
  assert.deepEqual([asks(), box.get()], [false, null]);
  await sent[1].ok();
  assert.deepEqual(titles(), ["one", "two"], "nothing more is sent for whoever is next");
  assert.equal(box.get(), null);
  end();
  stop();
});

// What a ticket takes from where it is added

test("only columns that a person can put new work in have a plus", () => {
  assert.deepEqual(columns.filter(takesNew).map(({ status }) => status), ["inbox", "next"]);
  assert.equal(takesNew({ ...columns[0], off: true }), false, "Triage that is off");
});

test("a new ticket takes the row over the filter, and nothing that can't be given", () => {
  assert.deepEqual(givenIn({ priority: ["high"], person: ["usr_sam", "usr_kim"] }, { by: "person", key: "usr_sam" }, names), { priority: "high", assigneeId: "usr_sam" });
  assert.deepEqual(givenIn({ type: ["issue"], person: ["none"] }, null, names), { type: "issue", assigneeId: null });
  assert.deepEqual(givenIn({ person: ["usr_left"], repo: ["prj_gone"] }, null, names), {}, "someone who left, and a repo that was removed");
  assert.deepEqual(givenIn({ repo: ["prj_app"] }, { by: "repo", key: null }, names), { repoId: null });
});

test("a new ticket goes to the page's team and repo, and on a board of several teams to a status", () => {
  const teams = [{ id: "team_a" }, { id: "team_b" }] as any[];
  const me = { teams, repos: [{ id: "prj_app", teamId: "team_b" }, { id: "prj_web", teamId: "team_a" }] } as any;
  const next = columns.find(({ status }) => status === "next");
  assert.deepEqual(newTicket("one", next, { me, repoId: "prj_app", given: {} }), { type: "task", title: "one", team: "team_b", repoId: "prj_app", status: "next", columnId: "col_next" });
  assert.deepEqual(newTicket("one", { ...next, id: "next" }, { me, repoId: "prj_app", given: { type: "issue" } }), { type: "issue", title: "one", team: "team_b", repoId: "prj_app", status: "next" }, "columns that are a status");
  assert.equal(newTicket("one", next, { me, repoId: "prj_app", given: { repoId: "prj_web" } }).repoId, "prj_app", "the page's repo");
  assert.deepEqual([newTicket("one", next, { me, teamId: "team_a", given: {} }).repoId, newTicket("one", next, { me, teamId: "team_a", given: { repoId: "prj_web" } }).repoId], [null, "prj_web"]);
});

test("a message has no more than the start of a long title", () => {
  assert.equal(inQuotes(" Fix the menu "), "“Fix the menu”");
  assert.equal(inQuotes("word ".repeat(4000)), `“${"word ".repeat(12).trim()}…”`);
});

test("pasted lines are one title", () => {
  assert.equal(oneLine("Fix the menu\r\n\r\n  and the list\n"), "Fix the menu and the list ");
  assert.equal(oneLine("a  b"), "a  b");
});

test("the message has the ticket's number, its column, and whether the filters hide it", () => {
  const ticket = { id: "wrk_1", number: "SAM-7", title: "one", type: "task", priority: "medium", status: "next", columnId: "col_next", assigneeId: null, repoId: null };
  assert.equal(addedWords(ticket, columns, {}), "Added SAM-7 to next.");
  assert.equal(addedWords(ticket, columns, { find: "menu" }), "Added SAM-7 to next. Your filters hide it.");
  assert.equal(addedWords(ticket, columns, { person: ["usr_sam", "usr_kim"] }), "Added SAM-7 to next. Your filters hide it.");
  assert.equal(addedWords({ ...ticket, title: "The menu" }, columns, { find: "menu" }), "Added SAM-7 to next.");
});

// With the real server

test("a ticket added in Sam's row with High filtered is Sam's and high", async () => {
  const { relay, first, done, row } = await samsTeams();
  try {
    const me = await done("me");
    const board = await done("board?team=SAM");
    const next = board.columns.find(({ status }: any) => status === "next");
    const people = { people: new Map([[me.user.id, "Sam"]]), repos: new Map(me.repos.map(({ id, name }: any) => [id, name])) } as any;
    const given = givenIn({ priority: ["high"] }, { by: "person", key: me.user.id }, people);
    const made = await done("work", "POST", newTicket("Fix the menu", next, { me, teamId: first, given }));
    const { assignee_id, priority, type, column_id, status, team_id } = row(made.id);
    assert.deepEqual({ assignee_id, priority, type, column_id, status, team_id }, { assignee_id: me.user.id, priority: "high", type: "task", column_id: next.id, status: "next", team_id: first });
  } finally {
    relay.sqlite.close();
  }
});

test("each new ticket is at the top of its column, so the last of three is first, with and without a shared order", async () => {
  const { relay, first, done, ticket, app } = await samsTeams();
  try {
    await ticket("Old", { status: "next" });
    const me = await done("me");
    const { columns, cards } = await done("board?team=SAM");
    const next = columns.find(({ status }: any) => status === "next");
    boardCame(BOARD, performance.now(), cards);
    const box = boxOf(`team/${first} ${next.id}`);
    const made: any[] = [];
    const page = { address: BOARD, column: "Next", post: (title: string) => done("work", "POST", newTicket(title, next, { me, teamId: first, given: {} })), look: async () => [], onSaved: (one: any) => void made.push(one), onFailed: assert.fail, onFine: () => undefined };
    for (const title of ["A", "B", "C"]) {
      box.type(title);
      box.add(page);
    }
    for (let tries = 0; made.length < 3 && tries < 500; tries++) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(made.map(({ title, repoId }) => [title, repoId]), [["A", app], ["B", app], ["C", app]], "in the order typed, and in the only repo");
    const board = await done("board?team=SAM");
    const inNext = board.cards.filter((card: any) => columnOn(card, board.columns)?.id === next.id);
    const titles = (order: any) => sortCards(inNext, order).map(({ title }) => title).join(" ");
    assert.deepEqual(["shared", "updated", "newest"].map(titles), ["C B A Old", "C B A Old", "C B A Old"]);
  } finally {
    relay.sqlite.close();
  }
});

test("the server takes a new ticket from a person in every column with a plus", async () => {
  const { relay, first, done } = await samsTeams();
  try {
    await done(`teams/${first}`, "PATCH", { triage: true });
    const me = await done("me");
    const { columns } = await done("board?team=SAM");
    const open = columns.filter(takesNew);
    assert.deepEqual(open.map(({ status }: any) => status), ["inbox", "backlog", "next", "active", "blocked", "built"]);
    for (const column of open) {
      const made = await done("work", "POST", newTicket(column.name, column, { me, teamId: first, given: {} }));
      assert.deepEqual([made.columnId, made.status], [column.id, column.status]);
      assert.equal(matches({ ...made, state: null }, { type: ["task"] }), true);
    }
  } finally {
    relay.sqlite.close();
  }
});

test("the box says what its tickets get besides the column", () => {
  assert.equal(givenWords({}, names), "");
  assert.equal(givenWords({ type: "task", assigneeId: null, repoId: null }, names), "");
  assert.equal(givenWords({ type: "issue", priority: "high", assigneeId: "usr_sam", repoId: "prj_app" }, names), "Issue, High priority, for Sam, in app");
});

test("the form starts on the column in use, unless nobody adds new work there", () => {
  assert.deepEqual(startIn("col_next", columns)?.id, "col_next");
  assert.deepEqual(startIn("active", columns), { id: "active", status: "active" }, "on a board of several teams");
  assert.deepEqual([startIn("col_released", columns), startIn("dropped", columns), startIn("col_other", columns), startIn(null, columns)], [undefined, undefined, undefined, undefined]);
});
