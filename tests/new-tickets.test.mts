// Titles typed at the top of a column: when they are sent, in which order the tickets land, and what happens to a title that isn't saved.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addedWords, columnFor, givenIn, givenWords, idsForSame, inQuotes, newTicket, oneLine, startIn, stillGiven, takesNew } from "../apps/web/src/app/board/adding.ts";
import { matches } from "../apps/web/src/app/board/filters.ts";
import { boardCame, boxOf, dropShown, forgetTitles, holdsTitles, moveBoxes, onNew, openBoxes } from "../apps/web/src/app/board/new-tickets.ts";
import { sortCards } from "../apps/web/src/app/board/order.ts";
import { columnOn } from "../apps/web/src/lib/board-columns.ts";
import { hasUnsaved, warnOfUnsaved } from "../apps/web/src/app/unsaved.ts";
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
  const sent: { title: string; id: string; ok: (over?: object) => Promise<unknown>; no: (why: unknown) => Promise<unknown> }[] = [];
  const said: string[] = [];
  const saved: string[] = [];
  let made = 0;
  const page = {
    address: BOARD,
    column: "Next",
    given: {},
    post: (title: string, id: string) =>
      new Promise<any>((yes, no) =>
        sent.push({
          title,
          id,
          ok: (over = {}) => (yes({ id, number: `SAM-${++made}`, title, ...over }), moment()),
          no: (why) => (no(why), moment()),
        }),
      ),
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
  dropShown(new Set([sent[0].id, sent[1].id]));
  assert.deepEqual(below(), [["three", "saved"]], "it stands for its card until the board has it");
});

test("a title without a word saves nothing", async () => {
  const { box, titles, add } = column();
  box.open(null);
  await add("");
  await add("   ");
  assert.deepEqual([titles(), box.get().isOpen, hasUnsaved()], [[], true, false]);
});

test("a title that isn't saved comes back with the reason, and what is typed meanwhile stays", async () => {
  const { box, sent, add, below, saved, titles, page } = column();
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
  box.again(key, page);
  await moment();
  assert.deepEqual(titles(), ["one", "two", "one more"]);
  await sent[2].ok();
  assert.deepEqual([box.get().title, saved], ["thr", ["SAM-1", "SAM-2"]]);
});

test("a title keeps the id of its ticket through every try, so that a lost answer can't make two", async () => {
  const { box, sent, add, below, saved, page } = column();
  box.open(null);
  await add("one");
  await add("one");
  await sent[0].no(LOST);
  await sent[1].no(REFUSED);
  assert.deepEqual(below(), [["one", "failed", "Assignee not found"], ["one", "failed", "Couldn't reach the server."]]);
  for (const { key } of box.get().tickets.toReversed()) box.again(key, page);
  await moment();
  await sent[2].ok({ number: "SAM-1" });
  await sent[3].ok({ number: "SAM-2" });
  assert.deepEqual([sent[2].id, sent[3].id, saved], [sent[0].id, sent[1].id, ["SAM-1", "SAM-2"]]);
  assert.match(sent[0].id, /^wrk_[0-9a-f-]{36}$/);
  assert.notEqual(sent[0].id, sent[1].id, "two with the same title are two");
});

test("someone else's ticket with the same title is never taken for the person's own", async () => {
  const { box, sent, add, saved, below } = column();
  box.open(null);
  await add("one");
  await sent[0].no(LOST);
  boardCame(BOARD, performance.now() + 1, [{ id: "wrk_kims", title: "one", number: "SAM-50" }]);
  assert.deepEqual([saved, below()], [[], [["one", "failed", "Couldn't reach the server."]]]);
  boardCame(BOARD, performance.now() + 1, [{ id: sent[0].id, title: "one", number: "SAM-51" }]);
  assert.deepEqual([saved, below()], [["SAM-51"], []], "it was saved after all");
});

test("a title that was changed after its first try was saved can be added as another ticket", async () => {
  const { box, sent, add, saved, below, page } = column();
  box.open(null);
  await add("two");
  await sent[0].no(LOST);
  const { key } = box.get().tickets[0];
  box.edit(key, "two and a half");
  box.again(key, page);
  await moment();
  await sent[1].ok({ title: "two", number: "SAM-2" });
  assert.deepEqual([below(), saved], [[["two and a half", "failed", "It was added as SAM-2 “two” after all. Try again to add this too."]], []]);
  boardCame(BOARD, performance.now() + 1, [{ id: sent[0].id, title: "two", number: "SAM-2" }]);
  assert.equal(below().length, 1);
  box.again(key, page);
  await moment();
  assert.notEqual(sent[2].id, sent[0].id);
  await sent[2].ok({ number: "SAM-3" });
  assert.deepEqual(saved, ["SAM-3"]);
});

/** Pages of a board whose column was deleted, as `moveBoxes` asks for them. */
function renewed(sent: any[] = [], said: string[] = []) {
  return (row: any, given = row ? { assigneeId: row.key } : {}) => ({
    address: BOARD,
    column: "Backlog",
    given,
    post: (title: string, id: string) => new Promise<any>((yes) => sent.push({ title, id, given, ok: () => (yes({ id, number: "SAM-9", title }), moment()) })),
    onSaved: () => undefined,
    onFailed: (text: string) => void said.push(text),
    onFine: () => void said.push("fine in Backlog"),
  });
}

test("Try again sends a title to where it is now, with what it was given", async () => {
  const { box, sent, add, below } = column("team/t1 col_soon");
  box.open(null);
  await add("one");
  await sent[0].no(REFUSED);
  const again: any[] = [];
  box.again(box.get().tickets[0].key, renewed(again)(null, { priority: "high" }));
  await moment();
  assert.deepEqual([sent.length, again.map(({ title, id, given }) => [title, id, given])], [1, [["one", sent[0].id, { priority: "high" }]]]);
  await again[0].ok();
  assert.deepEqual(below(), [["one", "saved"]]);
});

test("a title is sent for the workspace it was typed in, whatever the page shows by then", async () => {
  const boardOf = (letter: string) => ({
    workspaceId: `ws_${letter}`,
    me: { workspace: { id: `ws_${letter}` }, teams: [{ id: `team_${letter}` }], repos: [] } as any,
    columns: ["backlog", "next"].map((status) => ({ id: `col_${letter}_${status}`, name: status, status, hidden: false })) as any[],
  });
  let shown = boardOf("a");
  const sent: { body: any; no: () => Promise<unknown> }[] = [];
  const pageNow = () => ({
    address: BOARD,
    workspaceId: shown.workspaceId,
    column: "Next",
    given: {},
    post: (title: string, _: string, workspaceId: string) =>
      new Promise<any>((_, no) => sent.push({ body: newTicket(title, columnFor("col_a_next", shown.columns), { workspaceId, me: shown.me, teamId: "team_a", given: {} }), no: () => (no(LOST), moment()) })),
    onSaved: () => undefined,
    onFailed: () => undefined,
    onFine: () => undefined,
  });
  const box = boxOf("team/a col_a_next");
  box.open(null);
  for (const title of ["one", "two", "three"]) {
    box.type(title);
    box.add(pageNow());
  }
  await moment();
  shown = boardOf("b");
  await sent[0].no();
  await sent[1].no();
  box.again(box.get().tickets.find(({ title }: any) => title === "one").key, pageNow());
  await sent[2].no();
  moveBoxes("team/a", ["col_b_backlog"], "col_b_backlog", pageNow);
  const moved = boxOf("team/a col_b_backlog");
  moved.again(moved.get().tickets.find(({ title }: any) => title === "two").key, pageNow());
  await sent[3].no();
  await moment();
  assert.deepEqual(sent.map(({ body }) => [body.title, body.workspaceId]), [["one", "ws_a"], ["two", "ws_a"], ["three", "ws_a"], ["one", "ws_a"], ["two", "ws_a"]]);
  assert.equal(sent[1].body.columnId, "col_b_backlog", "by then the page only has the other workspace's columns");
});

test("titles that wait while another tab changes the workspace aren't saved in the other one, and are once it is back", async () => {
  const { relay, first, done, all, workspace } = await samsTeams();
  try {
    const here = { me: await done("me"), board: await done("board?team=SAM") };
    relay.sqlite.exec("INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws_other', 'Other', 'other', 1)");
    let shown = here;
    let answer: () => void;
    const held = new Promise<void>((done) => (answer = done));
    const page = {
      address: BOARD,
      workspaceId: here.board.workspaceId,
      column: "Next",
      given: {},
      post: async (title: string, id: string, workspaceId: string) => {
        const column = columnFor(here.board.columns.find(({ status }: any) => status === "next").id, shown.board.columns);
        const res = await relay.api("work", { method: "POST", body: { id, ...newTicket(title, column, { workspaceId, me: shown.me, teamId: first, given: {} }) } });
        const data = (await res.json()) as any;
        if (title === "one") await held;
        if (!res.ok) throw new Error(data.error);
        return data;
      },
      onSaved: () => undefined,
      onFailed: () => undefined,
      onFine: () => undefined,
    };
    const box = boxOf(`team/${first} next`);
    box.shown();
    box.open(null);
    for (const title of ["one", "two", "three"]) {
      box.type(title);
      box.add(page);
    }
    const until = async (is: () => boolean) => {
      for (let tries = 0; !is() && tries < 500; tries++) await new Promise((done) => setTimeout(done, 10));
    };
    await until(() => all("SELECT 1 FROM work_items").length === 1);
    await relay.joinWorkspace("ws_other");
    const me = await done("me");
    shown = { me, board: await done(`board?team=${me.teams[0].key}`) };
    answer!();
    const failed = () => box.get().tickets.filter(({ state }: any) => state === "failed");
    await until(() => failed().length === 2);
    assert.deepEqual(failed().map(({ title, why }: any) => [title, why]), ["three", "two"].map((title) => [title, "You changed the workspace in another tab, so this wasn't saved."]));
    assert.equal(all("SELECT 1 FROM work_items WHERE workspace_id = 'ws_other'").length, 0);
    await relay.joinWorkspace(workspace);
    shown = here;
    for (const { key } of failed().toReversed()) box.again(key, page);
    await until(() => failed().length === 0 && box.get().tickets.every(({ state }: any) => state === "saved"));
    assert.deepEqual(all("SELECT title, workspace_id FROM work_items ORDER BY place"), ["three", "two", "one"].map((title) => ({ title, workspace_id: workspace })));
  } finally {
    relay.sqlite.close();
  }
});

test("titles of a deleted column are sent to Backlog, the failed one and the ones that still wait", async () => {
  const { box, page, sent } = column("team/t1 col_soon");
  box.open(null);
  for (const [title, given] of [["one", { assigneeId: "usr_sam" }], ["two", { priority: "high" }], ["three", {}]] as const) {
    box.type(title);
    box.add({ ...page, given });
  }
  await moment();
  await sent[0].no(REFUSED);
  assert.equal(sent.length, 2, "the third waits for the second");
  const to: any[] = [];
  moveBoxes("team/t1", ["col_backlog"], "col_backlog", renewed(to));
  const moved = boxOf("team/t1 col_backlog");
  assert.deepEqual(moved.get().tickets.map(({ title, state, page }: any) => [title, state, page.column, page.given]), [
    ["three", "waiting", "Backlog", {}],
    ["two", "waiting", "Backlog", { priority: "high" }],
    ["one", "failed", "Backlog", { assigneeId: "usr_sam" }],
  ]);
  assert.deepEqual([moved.get().isOpen, moved.get().isFocused], [true, true], "the person was still in the field, to type the next one");
  await sent[1].no(Object.assign(new Error("Column not found"), { status: 404 }));
  assert.deepEqual(to.map(({ title }) => title), ["three"], "it wasn't sent yet, so it goes to Backlog at once");
  await to[0].ok();
  moved.again(moved.get().tickets.find(({ title }: any) => title === "two").key, renewed(to)(null, { priority: "high" }));
  await moment();
  assert.deepEqual(to.map(({ title, id }) => [title, id]).at(-1), ["two", sent[1].id]);
});

test("a title that moves keeps its row and the focus, and one that finds another there keeps what it was given", () => {
  const sams = { by: "person", key: "usr_sam" } as const;
  const soon = boxOf("team/t1 col_soon");
  const backlog = boxOf("team/t1 col_backlog");
  soon.open(sams);
  soon.type("one");
  moveBoxes("team/t1", ["col_backlog"], "col_backlog", renewed());
  assert.deepEqual([backlog.get().title, backlog.get().row, backlog.get().isFocused], ["one", sams, true]);
  soon.open({ by: "person", key: "usr_kim" });
  soon.type("two");
  moveBoxes("team/t1", ["col_backlog"], "col_backlog", renewed());
  assert.deepEqual(["col_backlog", "col_soon"].map((id) => holdsTitles(`team/t1 ${id}`)), [true, false], "a phone goes to the column that has them");
  const { title, row, tickets } = backlog.get();
  assert.deepEqual([title, row, tickets.map(({ title, page }: any) => [title, page.given])], ["one", sams, [["two", { assigneeId: "usr_kim" }]]]);
});

test("what was said of a deleted column is taken back, and said of Backlog where no box says it", async () => {
  const { box, sent, add, said } = column("team/t1 col_soon");
  box.open(null);
  await add("one");
  await sent[0].no(REFUSED);
  assert.deepEqual(said, ["“one” wasn't added to Next. Assignee not found"]);
  const saidThere: string[] = [];
  moveBoxes("team/t1", ["col_backlog"], "col_backlog", renewed([], saidThere));
  await moment();
  assert.deepEqual([said.at(-1), saidThere], ["fine", ["“one” wasn't added to Backlog. Assignee not found"]]);
  boxOf("team/t1 col_backlog").shown(renewed([], saidThere)(null));
  assert.equal(saidThere.at(-1), "fine in Backlog");
});

test("someone who left, a repo that was removed and a column that was deleted aren't sent", () => {
  const given = { type: "issue", priority: "high", assigneeId: "usr_lee", repoId: "prj_gone" } as any;
  assert.deepEqual(stillGiven(given, names), { type: "issue", priority: "high" });
  assert.deepEqual(stillGiven({ assigneeId: "usr_sam", repoId: "prj_app" }, names), { assigneeId: "usr_sam", repoId: "prj_app" });
  assert.deepEqual(stillGiven({ assigneeId: null, repoId: null }, names), { assigneeId: null, repoId: null });
  const backlog = { id: "col_backlog", name: "Later", status: "backlog", hidden: false } as any;
  assert.equal(columnFor("col_next", [...columns, backlog]).id, "col_next");
  assert.equal(columnFor("col_soon", [...columns, backlog]), backlog);
  assert.equal(columnFor("col_soon", []).status, "backlog");
});

test("the form sends the same id only for the same ticket", () => {
  const idFor = idsForSame();
  const first = idFor({ title: "one", type: "idea" });
  assert.equal(idFor({ title: "one", type: "idea" }), first);
  assert.notEqual(idFor({ title: "one", type: "task" }), first, "it was changed since, and that has to be saved");
  assert.equal(idFor({ title: "one", type: "idea" }), first);
  assert.notEqual(idsForSame()({ title: "one", type: "idea" }), first, "another form is another ticket");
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
  assert.deepEqual([box.close(), box.get()?.title ?? "", hasUnsaved()], ["one", "", false]);
  box.restore("one", page);
  assert.deepEqual([box.get().isOpen, box.get().title], [true, "one"]);
  box.close();
  box.open(null);
  box.type("two");
  box.restore("one", page);
  assert.deepEqual([box.get().title, below()], ["two", [["one", "failed"]]], "neither takes the other's place");
  box.again(box.get().tickets[0].key, page);
  await moment();
  assert.equal(sent[0].title, "one");
});

test("a failure is said elsewhere while its box isn't on screen, and not any more once it is", async () => {
  const { box, page, sent, said, add } = column();
  box.shown();
  box.open(null);
  await add("one");
  box.gone();
  await moment();
  await sent[0].no(REFUSED);
  assert.deepEqual(said, ["“one” wasn't added to Next. Assignee not found"]);
  box.shown(page);
  assert.equal(said.at(-1), "fine");
  box.gone();
  await moment();
  assert.equal(said.at(-1), "“one” wasn't added to Next. Assignee not found");
});

test("the box that a typed title is in can go from the screen and come back", async () => {
  const { box, page } = column();
  box.shown(page);
  box.open({ by: "person", key: "usr_sam" });
  box.type("one");
  box.gone();
  box.shown(page); // Another layout: the new field comes as the old one goes.
  await moment();
  assert.deepEqual([box.get().title, box.get().row], ["one", { by: "person", key: "usr_sam" }]);
  assert.equal(box.get().isFocused, true);
  box.blur();
  box.gone();
  await moment();
  assert.deepEqual([box.get().title, box.get().isOpen, box.get().isFocused], ["one", true, false]);
  box.type("");
  box.shown(page);
  box.gone();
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
  moveBoxes("team/t1", ["col_next", "col_backlog"], "col_backlog", renewed());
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
  assert.deepEqual(newTicket("one", next, { workspaceId: "ws_a", me, repoId: "prj_app", given: {} }), { workspaceId: "ws_a", type: "task", title: "one", team: "team_b", repoId: "prj_app", status: "next", columnId: "col_next" });
  assert.deepEqual(newTicket("one", { ...next, id: "next" }, { workspaceId: "ws_a", me, repoId: "prj_app", given: { type: "issue" } }), { workspaceId: "ws_a", type: "issue", title: "one", team: "team_b", repoId: "prj_app", status: "next" }, "columns that are a status");
  assert.equal(newTicket("one", next, { workspaceId: "ws_a", me, repoId: "prj_app", given: { repoId: "prj_web" } }).repoId, "prj_app", "the page's repo");
  assert.equal(newTicket("one", next, { workspaceId: "ws_a", me, teamId: "team_new", given: {} }).team, "team_new", "the board's own team, also while the sidebar doesn't have it yet");
  assert.deepEqual([newTicket("one", next, { workspaceId: "ws_a", me, teamId: "team_a", given: {} }).repoId, newTicket("one", next, { workspaceId: "ws_a", me, teamId: "team_a", given: { repoId: "prj_web" } }).repoId], [null, "prj_web"]);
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
    const made = await done("work", "POST", newTicket("Fix the menu", next, { workspaceId: me.workspace.id, me, teamId: first, given }));
    const { assignee_id, priority, type, column_id, status, team_id } = row(made.id);
    assert.deepEqual({ assignee_id, priority, type, column_id, status, team_id }, { assignee_id: me.user.id, priority: "high", type: "task", column_id: next.id, status: "next", team_id: first });
  } finally {
    relay.sqlite.close();
  }
});

test("a title for a deleted column and someone who left is saved in Backlog, without them", async () => {
  const { relay, first, done, send, row } = await samsTeams();
  try {
    const me = await done("me");
    const next = (await done("board?team=SAM")).columns.find(({ status }: any) => status === "next");
    const soon = await done(`teams/${first}/columns`, "POST", { name: "Soon", status: "next" });
    assert.equal((await send(`columns/${soon.id}`, "DELETE")).status, 200);
    const given = { priority: "high", assigneeId: "usr_left" } as const;
    const id = `wrk_${crypto.randomUUID()}`;
    const typed = await send("work", "POST", { id, ...newTicket("one", soon, { workspaceId: me.workspace.id, me, teamId: first, given }) });
    assert.equal(typed.status, 404, "as it was typed");
    const { columns } = await done("board?team=SAM");
    const now = { workspaceId: me.workspace.id, me, teamId: first, given: stillGiven(given, { people: new Map([[me.user.id, "Sam"]]), repos: new Map() } as any) };
    await done("work", "POST", { id, ...newTicket("one", columnFor(soon.id, columns), now) });
    const { status, priority, assignee_id, column_id } = row(id);
    assert.deepEqual([status, priority, assignee_id, column_id], ["backlog", "high", null, columns.find(({ status }: any) => status === "backlog").id]);
    assert.notEqual(column_id, next.id);
  } finally {
    relay.sqlite.close();
  }
});

test("each new ticket is at the top of its column, so the last of three is first, with and without a shared order", async () => {
  const { relay, first, done, ticket, app } = await samsTeams();
  try {
    await ticket("Old", { status: "next" });
    const me = await done("me");
    const { columns } = await done("board?team=SAM");
    const next = columns.find(({ status }: any) => status === "next");
    const box = boxOf(`team/${first} ${next.id}`);
    const made: any[] = [];
    const page = { address: BOARD, workspaceId: me.workspace.id, column: "Next", post: (title: string, id: string, workspaceId: string) => done("work", "POST", { ...newTicket(title, next, { workspaceId, me, teamId: first, given: {} }), id }), onSaved: (one: any) => void made.push(one), onFailed: assert.fail, onFine: () => undefined };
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
      const made = await done("work", "POST", newTicket(column.name, column, { workspaceId: me.workspace.id, me, teamId: first, given: {} }));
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
