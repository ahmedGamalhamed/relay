// The board's rules that need no screen: the order of cards, where a drop lands, and changes that are on their way.
import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast, countLeft, foundTotal, leftBy, movedSince, totalOf, withClosed, withList, withMore } from "../apps/web/src/app/board/closed.ts";
import { AT_ONCE, mostAfter } from "../apps/web/src/app/board/drawn.ts";
import { dropAt, heldStill, scrollSpeed } from "../apps/web/src/app/board/drop.ts";
import { chips, filterAt, fromFilter, fromIssuesTab, fromListTab, matches, queryOf, readFilter, toggled, writeFilter } from "../apps/web/src/app/board/filters.ts";
import { boardAction, findTyped, heldFocus, isUndo, nextFocus, stillThere, type Action } from "../apps/web/src/app/board/keys.ts";
import { askedAbout, askWords, keyMove, meantByKey, movedByKey, runByKey, whereWords } from "../apps/web/src/app/board/moves.ts";
import { cardClick, hasRoom, isCalled, isUnderneath, isUnderneathAsIs, openedOn, withTicket } from "../apps/web/src/app/board/open-ticket.ts";
import { neighbours, sortCards, staysPut } from "../apps/web/src/app/board/order.ts";
import { notMoved, settled, withPending, type Pending } from "../apps/web/src/app/board/pending.ts";
import { firstPrefs, forgetPrefs, keepPrefs, orderNames, prefsPage, readPrefs, type Prefs } from "../apps/web/src/app/board/prefs.ts";
import { dropChange, inRows, landedWords, movedWords, rowChange, rowsOf, standIn } from "../apps/web/src/app/board/rows.ts";
import { actsOn, clickSelects, keepShown, putBack, without, MOST, NO_SELECTION, selectTo, toggle, type Selection } from "../apps/web/src/app/board/selection.ts";
import { keepSpot, spotAt, spotOf } from "../apps/web/src/app/board/spots.ts";
import { draftOf, forgetDrafts, onDraft } from "../apps/web/src/app/drafts.ts";
import { agoInWords, boardError, cardName, initials, opensCapture, repoWarning, stateWords } from "../apps/web/src/app/logic.ts";
import { firstColumn, startTab, tabAt } from "../apps/web/src/app/board/tabs.ts";
import { samsTeams } from "./support/teams.mts";

const MINUTE = 60_000;
const card = (id: string, over: Record<string, unknown> = {}): any => ({
  id, number: id.toUpperCase(), type: "task", title: id, priority: null, status: "next", columnId: "next", place: 0,
  assigneeId: null, repoId: null, createdAt: 0, updatedAt: 0, state: null, ...over,
});
const ids = (cards: { id: string }[]) => cards.map(({ id }) => id).join(" ");
const inColumn = (cards: any[], columnId: string) => ids(cards.filter((one) => one.columnId === columnId));

// Order

test("neighbours leave out the cards being moved", () => {
  const cards = ["a", "b", "c", "d"].map((id) => card(id));
  assert.deepEqual(neighbours(cards, 2, new Set()), { after: "b", before: "c" });
  assert.deepEqual(neighbours(cards, 2, new Set(["b"])), { after: "a", before: "c" });
  assert.deepEqual(neighbours(cards, 2, new Set(["b", "c"])), { after: "a", before: "d" });
  assert.deepEqual(neighbours(cards, 0, new Set(["a"])), { before: "b" });
  assert.deepEqual(neighbours(cards, 4, new Set(["d"])), { after: "c" });
  assert.deepEqual(neighbours([], 0, new Set(["a"])), {});
});

test("a card dropped where it is stays put, and so do several in a row", () => {
  const cards = ["a", "b", "c", "d"].map((id) => card(id));
  const stays = (moving: string[]) => [0, 1, 2, 3, 4].filter((index) => staysPut(cards, index, new Set(moving)));
  assert.deepEqual(stays(["b"]), [1, 2]);
  assert.deepEqual(stays(["b", "c"]), [1, 2, 3]);
  assert.deepEqual(stays(["a", "c"]), [], "they would come together");
  assert.deepEqual(stays(["x"]), [], "it comes from another column");
});

test("cards without priority come last by priority", () => {
  const cards = [card("none", { createdAt: 9 }), card("low", { priority: "low" }), card("old", { priority: "high", createdAt: 1 }), card("medium", { priority: "medium" }), card("new", { priority: "high", createdAt: 2 }), card("urgent", { priority: "urgent" })];
  assert.equal(ids(sortCards(cards, "priority")), "urgent new old medium low none");
});

test("newest and last updated, and the shared order as it came", () => {
  const cards = [card("b", { createdAt: 1, updatedAt: 3 }), card("a", { createdAt: 2, updatedAt: 3 }), card("c", { createdAt: 3, updatedAt: 1 })];
  assert.equal(ids(sortCards(cards, "newest")), "c a b");
  assert.equal(ids(sortCards(cards, "updated")), "a b c", "the id settles a tie, as on the server");
  assert.equal(ids(sortCards(cards, "shared")), "b a c");
  assert.equal(ids(cards), "b a c", "the list that was given is left alone");
});

// Changes on their way

const move = (id: string, columnId: string, at: Pending["at"], over: Partial<Pending> = {}): Pending => ({ key: 1, ids: [id], change: { columnId, status: columnId as any }, at, ...over });

test("a pending move shows the card at its new place, and a new answer from the server keeps it there", () => {
  const pending = [move("a", "active", { after: "x", before: "y" })];
  const before = [card("a"), card("b"), ...["x", "y"].map((id) => card(id, { columnId: "active", status: "active" }))];
  const shown = withPending(before, pending);
  assert.equal(inColumn(shown, "active"), "x a y");
  assert.equal(inColumn(shown, "next"), "b");
  assert.equal(shown.find(({ id }) => id === "a")!.status, "active");
  // Someone added z and moved x away. The card stays next to the neighbour that is left.
  const later = [card("a"), card("b"), card("x"), ...["z", "y"].map((id) => card(id, { columnId: "active", status: "active" }))];
  assert.equal(inColumn(withPending(later, pending), "active"), "z a y");
  // Both are gone: the top.
  assert.equal(inColumn(withPending([card("a"), card("z", { columnId: "active" })], pending), "active"), "a z");
});

test("the server's answer with the move in it looks the same as the move on its way", () => {
  const pending = [move("a", "next", { after: "c" })];
  const shown = withPending(["a", "b", "c", "d"].map((id) => card(id)), pending);
  assert.equal(ids(shown), "b c a d");
  assert.deepEqual(withPending(shown, pending), shown);
});

test("when one of two moves fails, only that card goes back", () => {
  const cards = ["a", "b", "c", "d"].map((id) => card(id));
  const [first, second] = [move("a", "next", { after: "d" }), move("b", "next", { after: "a" }, { key: 2 })];
  assert.equal(ids(withPending(cards, [first, second])), "c d a b");
  assert.equal(ids(withPending(cards, [first])), "b c d a");
  assert.equal(ids(withPending(cards, [second])), "a b c d");
});

test("several cards keep the order they are given in, and a card that is gone is left out", () => {
  const cards = ["a", "b", "c", "d"].map((id) => card(id));
  assert.equal(ids(withPending(cards, [{ key: 1, ids: ["d", "gone", "a"], change: {}, at: { after: "b" } }])), "b d a c");
});

test("a change that moves nothing leaves the card where it is, and one to another column goes to the top", () => {
  const cards = [card("a"), card("b"), card("x", { columnId: "active", status: "active" })];
  const assigned = withPending(cards, [{ key: 1, ids: ["b"], change: { assigneeId: "usr_1", columnId: "next" } }]);
  assert.equal(ids(assigned), "a b x");
  assert.equal(assigned[1].assigneeId, "usr_1");
  assert.equal(inColumn(withPending(cards, [move("b", "active", undefined)]), "active"), "b x");
});

test("a card that no change touches is the very same one, so it isn't drawn again", () => {
  const cards = ["a", "b"].map((id) => card(id));
  assert.equal(withPending(cards, [move("a", "active", {})]).find(({ id }) => id === "b"), cards[1]);
  assert.equal(withPending(cards, []), cards);
});

test("a change ends with an answer that was asked for after it was saved", () => {
  const onItsWay = { key: 1 };
  const [early, late] = [{ key: 2, savedAt: 100 }, { key: 3, savedAt: 200 }];
  const list: { key: number; savedAt?: number }[] = [onItsWay, early, late];
  assert.deepEqual(settled(list, 150), [onItsWay, late]);
  assert.equal(settled(list, 50), list, "an answer from before may be old");
});

test("what is said when changes aren't saved names each ticket once per reason", () => {
  assert.equal(notMoved([]), null);
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again." }]), "ENG-4 wasn't moved. Try again.");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again." }, { number: "ENG-9", why: "Try again." }]), "2 weren't moved: ENG-4, ENG-9. Try again.");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again." }, { number: "ENG-9", why: "Column not found" }]), "ENG-4 wasn't moved. Try again. ENG-9 wasn't moved. Column not found");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again.", isUnsure: true }]), "ENG-4 may not have been moved. Try again.");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again.", isUnsure: true }, { number: "ENG-9", why: "Try again.", isUnsure: true }]), "2 may not have been moved: ENG-4, ENG-9. Try again.");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again.", not: "changed" }, { number: "ENG-4", why: "Try again." }]), "ENG-4 wasn't changed. Try again. ENG-4 wasn't moved. Try again.");
});

test("a card on its way shows what the server says once it is saved", async () => {
  const { done, ticket, ok, first, all } = await samsTeams();
  const column = (status: string) => `col_${first}_${status}`;
  const made: string[] = [];
  for (const title of ["One", "Two", "Three", "Four"]) made.push((await ticket(title)).id);
  const [one, two, three, four] = made;
  await ok("claim_work", { id: one, agent: "Codex" }); // Now in Active, with the agent on its card.
  const board = async () => (await done("board?team=SAM")).cards;
  const look = (cards: any[]) => cards.map(({ id, status, columnId, state }) => ({ id, status, columnId, state }));
  const byColumn = (cards: any[]) => Object.groupBy(look(cards), ({ columnId }: any) => columnId);
  const steps = [
    { ids: [four], columnId: column("next"), at: { after: three } },
    { ids: [two], columnId: column("active"), at: { after: one } },
    { ids: [two], columnId: column("next") },
    { ids: [one], columnId: column("next"), at: { before: four } },
    { ids: [three], columnId: column("blocked"), at: {} },
    { ids: [three, two], columnId: column("active"), at: {} },
    { ids: [one], columnId: column("released") },
  ];
  for (const { ids: moving, columnId, at } of steps) {
    const before = await board();
    const [{ status }] = all("SELECT status FROM board_columns WHERE id = ?", columnId);
    const shown = withPending(before, [{ key: 1, ids: moving, change: { columnId, status }, at }]);
    const { done: moved } = await done("work/change", "POST", { ids: moving, columnId, at });
    assert.deepEqual(moved, moving);
    const after = await board();
    if (status === "released") {
      // The verdict is the server's to give.
      assert.deepEqual([shown.find(({ id }) => id === one)!.state, after.find(({ id }: any) => id === one).state], [null, { kind: "proof", verdict: "none", pr: null }]);
    } else assert.deepEqual(byColumn(shown), byColumn(after), `${moving} to ${status}`);
  }
});

test("what a card says of its state while a move is on its way", () => {
  const after = (state: unknown, from: string, to: string) => withPending([card("a", { state, status: from, columnId: from })], [move("a", to, {})])[0].state;
  const verified = { kind: "proof", verdict: "verified", pr: 34 };
  const agent = { kind: "agent", agent: "Codex", since: 1 };
  assert.deepEqual(after(verified, "built", "released"), verified);
  assert.deepEqual([after(verified, "released", "built"), after(verified, "built", "next")], [null, null], "the server judges it again");
  assert.deepEqual([after(agent, "active", "next"), after(agent, "active", "built"), after(agent, "active", "dropped")], [agent, agent, null]);
  assert.deepEqual(after(agent, "active", "blocked"), { kind: "blocked", reason: null, claimed: true });
  assert.deepEqual(after({ kind: "blocked", reason: "Which one?" }, "blocked", "next"), null);
});

// Closed columns

const released = (id: string, updatedAt: number, columnId = "released") => card(id, { status: "released", columnId, updatedAt });
const fifty = (from: number) => Array.from({ length: 50 }, (_, i) => released(`r${from - i}`, from - i));

test("a refresh doesn't shorten a closed column that has older tickets loaded", () => {
  const list = withList(withList(undefined, { cards: fifty(100), total: 120 }, 1), { cards: fifty(50), total: 120 }, 2);
  assert.equal(withClosed(fifty(100), [list]).length, 100);
  // Two were released since, so the board's latest 50 end at a newer one.
  const refreshed = withClosed(fifty(102), [list]);
  assert.equal(refreshed.length, 102);
  assert.equal(new Set(refreshed.map(({ id }) => id)).size, 102, "no ticket twice");
});

test("a second Released column that has none of the latest 50 keeps its own", () => {
  const list = withList(undefined, { cards: [released("s1", 9, "shipped"), released("s2", 8, "shipped")], total: 2 }, 1);
  assert.equal(inColumn(withClosed(fifty(100), [list]), "shipped"), "s1 s2");
});

test("a loaded ticket that left its closed column goes from it", () => {
  const list = withList(undefined, { cards: [...fifty(100), ...fifty(50)], total: 120 }, 1);
  const reopened = card("r30", { updatedAt: 200 });
  const cards = withClosed([reopened, ...fifty(100)], [list]);
  assert.deepEqual(cards.filter(({ id }) => id === "r30"), [reopened]);
  // r90 is newer than the last of the latest 50 and isn't one of them, so it isn't released any more, or is in another team.
  const without = withClosed([...fifty(101).filter(({ id }) => id !== "r90"), released("r51", 51)], [list]);
  assert.equal(without.some(({ id }) => id === "r90"), false);
  // With fewer than 50, the board has them all.
  assert.equal(withClosed([released("r100", 100)], [list]).length, 1);
});

test("asking a closed column again keeps the older ones that were loaded, and an old answer changes no total", () => {
  const two = withList(withList(undefined, { cards: fifty(100), total: 120 }, 1), { cards: fifty(50), total: 120 }, 2);
  const again = withList(two, { cards: fifty(101), total: 121 }, 3);
  assert.deepEqual([again.cards.length, again.total, again.askedAt], [101, 121, 3]);
  assert.deepEqual([withList(again, { cards: fifty(100), total: 120 }, 2).total, withList(again, { cards: [], total: 7 }, 2).askedAt], [121, 3]);
});

test("a closed column's total: known from the board, from the server, or not yet", () => {
  assert.equal(totalOf({ full: false, shown: 7, change: 0 }), 7);
  assert.equal(totalOf({ full: true, shown: 50, change: 0 }), null);
  assert.equal(totalOf({ full: true, shown: 50, total: 212, change: 0 }), 212);
  assert.equal(totalOf({ full: true, shown: 51, total: 212, change: 1 }), 213, "a card dropped here counts at once");
  assert.equal(totalOf({ full: true, shown: 53, total: 52, change: 0 }), 53, "a teammate released one since");
});

// Where a drop lands

const box = (id: string, left: number, top: number, right: number, bottom: number) => ({ id, left, top, right, bottom });
const columns = [box("next", 0, 0, 100, 500), box("active", 110, 0, 210, 500), { ...box("released", 220, 0, 320, 500), unordered: true }];
const cardsIn = (columnId: string) =>
  ({ next: [box("a", 0, 50, 100, 90), box("b", 0, 100, 100, 180)], released: [box("z", 220, 50, 320, 90)] })[columnId] ?? [];

test("dropAt: above, between, below, an empty column, and outside", () => {
  const at = (x: number, y: number) => dropAt({ x, y }, columns, cardsIn, true);
  assert.deepEqual(at(50, 10), { columnId: "next", index: 0 });
  assert.deepEqual(at(50, 69), { columnId: "next", index: 0 }, "the upper half of the first card");
  assert.deepEqual(at(50, 71), { columnId: "next", index: 1 });
  assert.deepEqual(at(50, 95), { columnId: "next", index: 1 }, "the gap");
  assert.deepEqual(at(50, 141), { columnId: "next", index: 2 });
  assert.deepEqual(at(50, 499), { columnId: "next", index: 2 });
  assert.deepEqual(at(150, 300), { columnId: "active", index: 0 });
  assert.equal(at(105, 50), null, "between two columns");
  assert.equal(at(50, 501), null);
  assert.equal(at(400, 50), null);
});

test("a drop on the heading of a scrolled column lands beside the first card that shows", () => {
  const scrolled = [{ ...box("next", 0, 0, 100, 500), list: { top: 40, bottom: 500 } }];
  const under = () => [box("a", 0, -60, 100, -10), box("b", 0, 0, 100, 38), box("c", 0, 50, 100, 90)];
  assert.deepEqual(dropAt({ x: 50, y: 10 }, scrolled, under, true), { columnId: "next", index: 2 });
  assert.deepEqual(dropAt({ x: 50, y: 95 }, scrolled, under, true), { columnId: "next", index: 3 });
});

test("without a shared order dropAt gives a column and no index", () => {
  assert.deepEqual(dropAt({ x: 50, y: 95 }, columns, cardsIn, false), { columnId: "next", index: null });
});

test("a closed column takes a drop without a place on any board", () => {
  assert.deepEqual(dropAt({ x: 250, y: 95 }, columns, cardsIn, true), { columnId: "released", index: null });
});

test("with rows on dropAt gives the row and the place in its cell", () => {
  const cell = (id: string, row: string | null, top: number, bottom: number, over = {}) => ({ ...box(id, 0, top, 100, bottom), row, ...over });
  const heading = { ...box("next", 0, 0, 100, 40), unordered: true };
  // The heading stays on top, and the first row is scrolled under it.
  const cells = [heading, cell("next", "sam", -100, 200, { list: { top: -60, bottom: 200 } }), cell("next", null, 200, 300), cell("next", "ana", 300, 330, { unordered: true })];
  const inCell = (_: string, row?: string | null) => (row === "sam" ? [box("a", 0, -50, 100, 30), box("b", 0, 50, 100, 90)] : []);
  const at = (y: number) => dropAt({ x: 50, y }, cells, inCell, true);
  assert.deepEqual(at(20), { columnId: "next", index: null }, "the heading: only the column");
  assert.deepEqual(at(60), { columnId: "next", row: "sam", index: 1 });
  assert.deepEqual(at(150), { columnId: "next", row: "sam", index: 2 });
  assert.deepEqual(at(250), { columnId: "next", row: null, index: 0 });
  assert.deepEqual(at(310), { columnId: "next", row: "ana", index: null }, "a collapsed row has no places");
  assert.deepEqual(dropAt({ x: 50, y: 60 }, cells, inCell, false), { columnId: "next", row: "sam", index: null });
});

test("scrolling is faster near the edge, and there is none away from it", () => {
  assert.equal(scrollSpeed(300, 0, 600), 0);
  assert.ok(scrollSpeed(30, 0, 600) < 0 && scrollSpeed(570, 0, 600) > 0);
  assert.ok(scrollSpeed(5, 0, 600) < scrollSpeed(30, 0, 600));
  assert.equal(scrollSpeed(-50, 0, 600), scrollSpeed(0, 0, 600), "past the edge it's no faster");
  assert.equal(scrollSpeed(30, 0, 600), -scrollSpeed(570, 0, 600));
  assert.equal(scrollSpeed(50, 0, 100), 0, "a small one still has a calm middle");
});

// Keys

const press = (over: Record<string, unknown>) => ({ key: "", code: "", altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...over });

test("letters work on an Arabic keyboard", () => {
  assert.equal(boardAction(press({ key: "س", code: "KeyS" })), "column");
  assert.equal(boardAction(press({ key: "ش", code: "KeyA" })), "assignee");
  assert.equal(boardAction(press({ key: "ء", code: "KeyX", shiftKey: true })), "selectTo");
  assert.equal(opensCapture(press({ key: "ؤ", code: "KeyC" }), false), true);
  assert.equal(boardAction(press({ key: "ظ", code: "Slash" })), "find");
  assert.equal(boardAction(press({ key: "؟", code: "Slash", shiftKey: true })), "help");
});

test("on a French keyboard the typed letter counts, not its place", () => {
  assert.equal(boardAction(press({ key: "a", code: "KeyQ" })), "assignee");
  assert.equal(boardAction(press({ key: "q", code: "KeyA" })), null);
  assert.equal(boardAction(press({ key: "?", code: "KeyM", shiftKey: true })), "help");
  assert.equal(boardAction(press({ key: "/", code: "Period", shiftKey: true })), "find");
  // Dvorak has a z where others have the slash.
  assert.equal(boardAction(press({ key: "z", code: "Slash" })), null);
});

test("every key in the spec's table", () => {
  const table: [string, Record<string, unknown>, Action][] = [
    ["Arrow up", { key: "ArrowUp" }, "up"],
    ["Arrow down", { key: "ArrowDown" }, "down"],
    ["Arrow left", { key: "ArrowLeft" }, "left"],
    ["Arrow right", { key: "ArrowRight" }, "right"],
    ["J", { key: "j", code: "KeyJ" }, "down"],
    ["K", { key: "k", code: "KeyK" }, "up"],
    ["Enter", { key: "Enter" }, "open"],
    ["S", { key: "s", code: "KeyS" }, "column"],
    ["S with Caps Lock", { key: "S", code: "KeyS" }, "column"],
    ["A", { key: "a", code: "KeyA" }, "assignee"],
    ["P", { key: "p", code: "KeyP" }, "priority"],
    ["Alt and up", { key: "ArrowUp", altKey: true }, "moveUp"],
    ["Alt and down", { key: "ArrowDown", altKey: true }, "moveDown"],
    ["Alt, Shift and up", { key: "ArrowUp", altKey: true, shiftKey: true }, "moveTop"],
    ["Alt, Shift and down", { key: "ArrowDown", altKey: true, shiftKey: true }, "moveBottom"],
    ["Shift and left", { key: "ArrowLeft", shiftKey: true }, "moveLeft"],
    ["Shift and right", { key: "ArrowRight", shiftKey: true }, "moveRight"],
    ["X", { key: "x", code: "KeyX" }, "select"],
    ["Shift and X", { key: "X", code: "KeyX", shiftKey: true }, "selectTo"],
    ["Escape", { key: "Escape" }, "close"],
    ["/", { key: "/", code: "Slash" }, "find"],
    ["?", { key: "?", code: "Slash", shiftKey: true }, "help"],
  ];
  for (const [name, keys, action] of table) assert.equal(boardAction(press(keys)), action, name);
});

test("Ctrl or Cmd with Z is Undo, by the letter that the keyboard types", () => {
  assert.equal(isUndo(press({ key: "z", code: "KeyZ", ctrlKey: true })), true);
  assert.equal(isUndo(press({ key: "Z", code: "KeyZ", metaKey: true })), true, "with Caps Lock");
  assert.equal(isUndo(press({ key: "ئ", code: "KeyZ", ctrlKey: true })), true, "Arabic");
  assert.equal(isUndo(press({ key: "z", code: "KeyW", ctrlKey: true })), true, "French");
  assert.equal(isUndo(press({ key: "w", code: "KeyZ", ctrlKey: true })), false, "French");
  for (const other of [{}, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }]) assert.equal(isUndo(press({ key: "z", code: "KeyZ", ...other })), false);
});

test("Ctrl, Alt or Cmd with a letter is left to the browser", () => {
  for (const held of ["ctrlKey", "altKey", "metaKey"]) {
    for (const letter of ["a", "s", "p", "x", "j", "k"]) assert.equal(boardAction(press({ key: letter, code: `Key${letter.toUpperCase()}`, [held]: true })), null, `${held} ${letter}`);
    assert.equal(boardAction(press({ key: "/", code: "Slash", [held]: true })), null, held);
  }
  assert.equal(boardAction(press({ key: "S", code: "KeyS", shiftKey: true })), null, "Shift isn't in the table for it");
  assert.equal(boardAction(press({ key: "ArrowLeft", altKey: true })), null, "Alt and left goes back a page");
  assert.equal(boardAction(press({ key: "ArrowUp", shiftKey: true })), null);
  assert.equal(boardAction(press({ key: "ArrowDown", ctrlKey: true, altKey: true })), null);
});

test("arrows skip empty columns and stop at the ends", () => {
  const rows = [["a", "b", "c"], [], ["x"], ["m", "n"], []];
  const from = (id: string, ...actions: Action[]) => actions.reduce((at, action) => nextFocus(rows, at, action), id);
  assert.deepEqual([from("a", "down"), from("b", "up"), from("a", "up"), from("c", "down")], ["b", "a", "a", "c"]);
  assert.equal(from("a", "right"), "x", "past the empty one");
  assert.equal(from("c", "right"), "x", "the last card of a shorter column");
  assert.equal(from("b", "right", "right"), "m");
  assert.deepEqual([from("n", "left"), from("n", "right"), from("a", "left")], ["x", "n", "a"]);
  assert.equal(from("a", "column"), "a");
  assert.equal(nextFocus(rows, "gone", "down"), "gone");
});

test("with rows on, arrows go down through the cells of a column, and sideways in the row", () => {
  const rows = [[["a", "b"], [], ["x"]], [["c"], ["m"], []], [[], [], ["y", "z"]]];
  const columns = [["a", "b", "c"], ["m"], ["x", "y", "z"]];
  const from = (id: string, ...actions: Action[]) => actions.reduce((at, action) => nextFocus(columns, at, action, rows), id);
  assert.deepEqual([from("b", "down"), from("c", "up"), from("c", "down"), from("x", "down")], ["c", "b", "c", "y"]);
  assert.deepEqual([from("b", "right"), from("x", "left"), from("c", "right")], ["x", "a", "m"], "past an empty cell, in the same row");
  assert.equal(from("m", "right"), "y", "nothing on that side in its row: the nearest row that has something, first below");
  assert.equal(from("y", "left"), "m");
  assert.equal(from("a", "left"), "a");
});

test("in the list, arrows go down past a heading, and sideways to another column", () => {
  const columns = [["a", "b"], [], ["x", "y"]];
  const from = (id: string, action: Action) => nextFocus([columns.flat()], id, action, [columns]);
  assert.deepEqual([from("b", "down"), from("x", "up"), from("y", "down")], ["x", "b", "y"]);
  assert.deepEqual([from("b", "right"), from("x", "left")], ["y", "a"]);
});

test("when the card that Tab goes to leaves the board, the one after it takes over", () => {
  const was = [["a", "b", "c"], ["x"]];
  assert.equal(stillThere(was, [["a", "c"], ["x", "b"]], "b"), "b", "it only moved");
  assert.equal(stillThere(was, [["a", "c"], ["x"]], "b"), "c");
  assert.equal(stillThere(was, [["a", "b"], ["x"]], "c"), "b", "it was the last");
  assert.equal(stillThere(was, [[], ["x"]], "b"), "x", "its column is empty now");
  assert.equal(stillThere(was, [[], []], "b"), null);
  assert.equal(stillThere([], was, null), "a", "nothing had focus yet");
});

test("typing in a menu goes to what starts with it", () => {
  const labels = ["Unassigned", "Sam", "Sara", "أحمد"];
  assert.equal(findTyped(labels, 0, "s"), 1);
  assert.deepEqual([findTyped(labels, 1, "s"), findTyped(labels, 2, "s")], [2, 1], "again: the next one, and around");
  assert.equal(findTyped(labels, 1, "sar"), 2);
  assert.equal(findTyped(labels, 1, "sam"), 1, "what fits stays");
  assert.equal(findTyped(labels, 0, "أ"), 3);
  assert.equal(findTyped(labels, 0, "z"), -1);
});

// Moves by key, and the words for them

const on = (id: string, cards: any[], over: Record<string, unknown> = {}) => ({ column: { id, name: id.toUpperCase(), status: "next", hidden: false, ...over } as any, cards });
const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => card(id));

test("a key moves a card past the one that people see", () => {
  const shown = [on("next", [a, c, d])]; // A filter hides b, which is between a and c.
  const go = (action: Action, id: string) => keyMove(action, id, { shown, whole: ["a", "b", "c", "d"], ordered: true });
  assert.deepEqual(go("moveDown", "a"), { columnId: "next", at: { after: "c", before: "d" } });
  assert.deepEqual(go("moveUp", "d"), { columnId: "next", at: { after: "a", before: "c" } });
  assert.deepEqual(go("moveUp", "c"), { columnId: "next", at: { before: "a" } });
  assert.deepEqual([go("moveUp", "a"), go("moveDown", "d")], [null, null]);
});

test("the top and the bottom are the whole column's, also when a filter hides some of it", () => {
  const go = (action: Action, id: string, whole: string[]) => keyMove(action, id, { shown: [on("next", [a, b])], whole, ordered: true });
  assert.deepEqual(go("moveTop", "b", ["a", "b"]), { columnId: "next", at: {} });
  assert.deepEqual(go("moveBottom", "a", ["a", "b", "z"]), { columnId: "next", at: { after: "z" } });
  assert.deepEqual(go("moveBottom", "b", ["a", "b", "z"]), { columnId: "next", at: { after: "z" } });
  assert.deepEqual(go("moveTop", "a", ["z", "a", "b"]), { columnId: "next", at: {} });
  assert.deepEqual([go("moveTop", "a", ["a", "b"]), go("moveBottom", "b", ["a", "b"])], [null, null]);
});

test("without an order a card only moves to another column", () => {
  const shown = [on("next", [a, b]), on("active", [])];
  const go = (action: Action) => keyMove(action, "b", { shown, whole: ["a", "b"], ordered: false });
  assert.deepEqual((["moveUp", "moveDown", "moveTop", "moveBottom"] as const).map(go), [null, null, null, null]);
  assert.deepEqual(go("moveRight"), { columnId: "active" });
});

test("to the next column: an empty one counts, and one that is turned off doesn't", () => {
  const shown = [on("inbox", [d], { off: true }), on("next", [a]), on("active", []), on("built", [b])];
  const go = (action: Action, id: string) => keyMove(action, id, { shown, whole: [], ordered: true });
  assert.deepEqual([go("moveRight", "a"), go("moveLeft", "b"), go("moveRight", "d")], [{ columnId: "active" }, { columnId: "active" }, { columnId: "next" }]);
  assert.deepEqual([go("moveLeft", "a"), go("moveRight", "b"), go("moveRight", "gone")], [null, null, null]);
});

test("where a card is, in words", () => {
  const next = on("Next", [a, b, c]);
  assert.equal(whereWords({ ...next, column: { ...next.column, name: "Active" } }, 1, new Set(["x"])), "Active, 2 of 4");
  assert.equal(whereWords(next, 3, new Set(["a"])), "NEXT, 3 of 3", "it is in the list itself");
  assert.equal(whereWords(next, null, new Set(["a"])), "NEXT", "no order there");
  assert.equal(whereWords(on("next", []), 0, new Set(["a"])), "NEXT, 1 of 1");
  assert.equal(whereWords(next, 1, new Set(["x"]), true), "NEXT", "with a filter on, that would be the place among only some of its cards");
});

test("the question before something is lost", () => {
  const ask = (verified: string[], repo: string[], many: number, from?: string) => askWords({ asks: { verified, repo }, many, from, hadRepo: true });
  assert.deepEqual(ask(["ENG-36"], [], 1, "Built"), { title: "Move ENG-36 out of Built?", text: "Its proof will be cleared.", yes: "Move it" });
  assert.deepEqual(ask(["A-1", "A-2", "A-3"], [], 12, "Built"), { title: "Move 12 tickets?", text: "3 of these have proof that will be cleared.", yes: "Move them" });
  assert.equal(ask(["A-1"], [], 12, "Built").text, "1 of these has proof that will be cleared.");
  assert.deepEqual(ask([], ["ENG-36"], 1, "Built"), { title: "Change the repo of ENG-36?", text: "Its proof and merge are from the old repo and won't count here.", yes: "Change repo" });
  assert.deepEqual(ask([], ["A-1", "A-2"], 3), { title: "Change the repo of 3 tickets?", text: "2 of these have proof or a merge that won't count in the new repo.", yes: "Change repo" });
  assert.deepEqual(ask(["A-1"], ["A-1", "A-2"], 3), { title: "Move 3 tickets?", text: "1 of these has proof that will be cleared. 2 of these have proof or a merge that won't count in the new repo.", yes: "Move them" });
});

test("a ticket that loses its proof and its repo is asked about once, for both", () => {
  assert.deepEqual(askWords({ asks: { verified: ["ENG-36"], repo: ["ENG-36"] }, many: 1, from: "Built", hadRepo: true }), {
    title: "Move ENG-36 out of Built?",
    text: "Its proof and merge are from the old repo and won't count here.",
    yes: "Move it",
  });
});

test("a ticket that had no repo isn't said to lose what is from an old one", () => {
  const ask = (verified: string[], repo: string[]) => askWords({ asks: { verified, repo }, many: 1, from: "Built", hadRepo: false });
  const text = repoWarning({ repoId: null, proof: '{"verdict":"verified"}' }, { requiredChecks: ["test"] });
  assert.equal(text, "Its proof was given without this repo's checks and won't count here.");
  assert.deepEqual(ask([], ["ENG-36"]), { title: "Change the repo of ENG-36?", text, yes: "Change repo" }, "the same as on the ticket");
  assert.deepEqual(ask(["ENG-36"], ["ENG-36"]), { title: "Move ENG-36 out of Built?", text: "Its proof will be cleared.", yes: "Move it" });
  assert.equal(ask(["ENG-36"], []).text, "Its proof will be cleared.");
});

// Rows

const known = { people: new Map([["u2", "Sam"], ["u1", "ana"], ["u3", "Zoe"]]), repos: new Map([["r1", "web"], ["r2", "app"]]) };
const brief = (rows: { key: string | null; name: string; cards: any[] }[]) => rows.map(({ key, name, cards }) => `${name} (${key}): ${ids(cards)}`);

test("rows: names, order, counts, and none that are empty", () => {
  const cards = [card("a", { assigneeId: "u2", priority: "low" }), card("b", { repoId: "r1", priority: "urgent" }), card("c", { assigneeId: "gone", repoId: "r9" }), card("d", { assigneeId: "u1", repoId: "r2", priority: "low" }), card("e", { assigneeId: "u2", repoId: "r2" })];
  assert.deepEqual(brief(rowsOf(cards, "person", known)), ["ana (u1): d", "Sam (u2): a e", "Unknown (gone): c", "Nobody (null): b"]);
  assert.deepEqual(brief(rowsOf(cards, "priority", known)), ["Urgent (urgent): b", "Low (low): a d", "No priority (null): c e"]);
  assert.deepEqual(brief(rowsOf(cards, "repo", known)), ["app (r2): d e", "web (r1): b", "Unknown (r9): c", "No repo (null): a"]);
  assert.deepEqual(rowsOf([], "person", known), []);
  assert.deepEqual(brief(rowsOf(cards, "none", known)), [" (null): a b c d e"]);
});

test("each row has a cell per column, in the column's order, also an empty one", () => {
  const [one, two, three] = [card("a", { assigneeId: "u2" }), card("b"), card("c", { assigneeId: "u2" })];
  const four = card("x", { assigneeId: "u1", columnId: "active", status: "active" });
  const rows = inRows([on("next", [one, two, three]), on("active", [four])], "person", known);
  assert.deepEqual(rows.map(({ name, cards, lists }) => [name, cards.length, ...lists.map(({ cards }) => ids(cards))]), [["ana", 1, "", "x"], ["Sam", 2, "a c", ""], ["Nobody", 1, "b", ""]]);
});

test("a drop in another row changes that too, and Nobody clears it", () => {
  assert.deepEqual([rowChange("person", "u1"), rowChange("person", null)], [{ assigneeId: "u1" }, { assigneeId: null }]);
  assert.deepEqual([rowChange("repo", "r1"), rowChange("repo", null), rowChange("priority", "high")], [{ repoId: "r1" }, { repoId: null }, { priority: "high" }]);
  assert.deepEqual(rowChange("none", null), {});
});

const boardOf = ["next", "active", "built"].map((id) => ({ id, name: id.toUpperCase(), status: id, hidden: false })) as any[];
const dropAll = (moving: any[], target: any, cell: any[], over = {}) => dropChange(moving.map(({ id }) => id), target, { board: [...moving, ...cell.filter((one) => !moving.includes(one))], columns: boardOf, cell, by: "person", names: known, shared: true, ...over });
const drop = (moving: any, target: any, cell: any[], over = {}) => dropAll([moving], target, cell, over)?.what ?? null;

test("what a drop changes with rows on: the column, the place in the cell, the row, or all of them", () => {
  const mine = ["s1", "s2"].map((id) => card(id, { assigneeId: "u2" }));
  const other = card("x", { assigneeId: "u1" });
  assert.deepEqual(drop(other, { columnId: "next", row: "u2", index: 1 }, mine), { columnId: "next", at: { after: "s1", before: "s2" }, assigneeId: "u2" });
  assert.deepEqual(drop(other, { columnId: "active", row: null, index: 0 }, []), { columnId: "active", assigneeId: null }, "an empty cell has no neighbours: the top of the column");
  assert.deepEqual(drop(other, { columnId: "next", row: null, index: 0 }, []), { assigneeId: null }, "and in its own column the place stays");
  assert.deepEqual(drop(other, { columnId: "next", row: "u2", index: null }, mine), { assigneeId: "u2" }, "a collapsed row");
  assert.deepEqual(drop(other, { columnId: "active", row: "u2", index: null }, []), { columnId: "active", assigneeId: "u2" });
  assert.deepEqual(drop(other, { columnId: "active", index: null }, []), { columnId: "active" }, "a heading, or a hidden column: the row stays");
  assert.deepEqual(drop(other, { columnId: "active", row: null, index: null }, [], { shared: false }), { status: "active", assigneeId: null });
  assert.deepEqual(drop(mine[0], { columnId: "next", row: "u2", index: 2 }, mine), { columnId: "next", at: { after: "s2" } });
});

test("a drop in the same cell and place changes nothing, and some rows take nothing", () => {
  const mine = ["s1", "s2"].map((id) => card(id, { assigneeId: "u2" }));
  assert.deepEqual([0, 1].map((index) => drop(mine[0], { columnId: "next", row: "u2", index }, mine)), [null, null]);
  assert.equal(drop(mine[0], { columnId: "next", row: "u2", index: null }, mine), null);
  assert.equal(drop(mine[0], { columnId: "next", index: null }, mine), null, "its own heading");
  assert.equal(drop(mine[0], { columnId: "active", row: "gone", index: 0 }, []), null, "someone who left");
  assert.equal(drop(mine[0], { columnId: "next", row: null, index: 0 }, [], { by: "priority" }), null, "it has no priority already");
  assert.equal(drop(card("p", { priority: "low" }), { columnId: "next", row: null, index: 0 }, [], { by: "priority" }), null, "a priority can't be taken away");
  // What is in such a row can still go to another column.
  const theirs = card("g", { assigneeId: "gone" });
  assert.deepEqual(drop(theirs, { columnId: "active", row: "gone", index: 0 }, []), { columnId: "active" });
});

test("without rows a drop is what it was", () => {
  const list = [a, b, c];
  const plain = (target: any, over = {}) => drop(b, target, list, { by: "none", ...over });
  assert.deepEqual(plain({ columnId: "next", index: 3 }), { columnId: "next", at: { after: "c" } });
  assert.deepEqual([plain({ columnId: "next", index: 1 }), plain({ columnId: "next", index: null })], [null, null]);
  assert.deepEqual(plain({ columnId: "active", index: null }, { shared: false }), { status: "active" });
});

test("the message says the column and the row that changed", () => {
  const says = (to: string | null, row?: [any, string | null]) => movedWords("ENG-4", to, row && { by: row[0], key: row[1], names: known });
  assert.equal(says("Active, 2 of 5"), "Moved ENG-4 to Active, 2 of 5.");
  assert.equal(says("Active", ["person", "u2"]), "Moved ENG-4 to Active and assigned it to Sam.");
  assert.equal(says("Active", ["person", null]), "Moved ENG-4 to Active and unassigned it.");
  assert.equal(says(null, ["person", "u2"]), "Assigned ENG-4 to Sam.");
  assert.equal(says(null, ["person", null]), "Unassigned ENG-4.");
  assert.equal(says("Active", ["priority", "high"]), "Moved ENG-4 to Active and set its priority to high.");
  assert.equal(says(null, ["priority", "high"]), "Set the priority of ENG-4 to high.");
  assert.equal(says(null, ["repo", "r2"]), "Changed the repo of ENG-4 to app.");
  assert.equal(says("Active", ["repo", null]), "Moved ENG-4 to Active and took it out of its repo.");
  assert.equal(says(null, ["repo", null]), "Took ENG-4 out of its repo.");
});

test("a drop in another row and column is saved as one change, seen where it was dropped, and undone as one", async () => {
  const { done, ticket, first } = await samsTeams();
  const { user } = await done("me");
  const people = { people: new Map([[user.id, "Sam"]]), repos: new Map<string, string>() };
  const [mine, theirs, second, moving] = [(await ticket("Mine", { status: "active", assigneeId: user.id })).id, (await ticket("Theirs", { status: "active" })).id, (await ticket("Second", { status: "active", assigneeId: user.id })).id, (await ticket("Moving")).id];
  const look = async () => {
    const board = await done("board?team=SAM");
    const lists = board.columns.map((column: any) => ({ column, cards: board.cards.filter((one: any) => one.columnId === column.id) }));
    return { ...board, sam: inRows(lists, "person", people).find(({ key }) => key === user.id)!.lists.find(({ column }) => column.status === "active")!.cards, lists };
  };
  const before = await look();
  assert.deepEqual(ids(before.sam), ids([{ id: second }, { id: mine }]), "with a ticket of nobody between them in the column");
  const active = `col_${first}_active`;
  const change = dropChange([moving], { columnId: active, row: user.id, index: 1 }, { board: before.cards, columns: before.columns, cell: before.sam, by: "person", names: people, shared: true })!.what;
  assert.deepEqual(change, { columnId: active, at: { after: second, before: mine }, assigneeId: user.id });
  const { undo, asks } = await done("work/change", "POST", { ids: [moving], ...change });
  assert.equal(asks, undefined);
  const after = await look();
  assert.equal(ids(after.sam), [second, moving, mine].join(" "));
  assert.equal(ids(after.cards.filter(({ columnId }: any) => columnId === active)), [second, moving, theirs, mine].join(" "));
  // An empty cell: the row changes, and the place in the column doesn't.
  const alone = dropChange([moving], { columnId: active, row: null, index: 0 }, { board: after.cards, columns: after.columns, cell: [], by: "person", names: people, shared: true })!.what;
  assert.deepEqual(alone, { assigneeId: null });
  await done("work/undo", "POST", { undo });
  const back = (await look()).cards.find(({ id }: any) => id === moving);
  assert.deepEqual([back.status, back.assigneeId], ["next", null]);
});

// Display

/** Puts this in place of the browser's storage. */
const withLocal = (storage: () => unknown) => Object.defineProperty(globalThis, "localStorage", { configurable: true, get: storage });
function localItems() {
  const items = new Map<string, string>();
  withLocal(() => ({ getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) }));
  return items;
}
const START: Prefs = { layout: "board", order: "shared", rows: "none", show: ["type", "priority", "person"], collapsed: [] };

test("prefs for one page don't change another's, and a broken one falls back", () => {
  const items = localItems();
  const [mine, other] = [prefsPage("usr_1", { team: "team_1" }), prefsPage("usr_1", { repo: "team_1" })];
  keepPrefs(mine, { layout: "list" });
  keepPrefs(mine, { rows: "person", collapsed: ["person:u2"] });
  assert.deepEqual(readPrefs(mine, START), { ...START, layout: "list", rows: "person", collapsed: ["person:u2"] });
  assert.deepEqual(readPrefs(other, START), START);
  assert.deepEqual(readPrefs(prefsPage("usr_2", { team: "team_1" }), START), START, "another account on this computer");
  const [key, text] = [...items][0];
  assert.equal(items.size, 1);
  // Only what was chosen is kept, so a later repo still shows by itself.
  assert.deepEqual(readPrefs(mine, { ...START, show: ["repo"] }).show, ["repo"]);
  for (const [name, broken] of Object.entries({ layout: "grid", rows: "project", order: 3, show: "type", collapsed: [1, {}] })) {
    items.set(key, text.replace(/\{.*\}/, JSON.stringify({ layout: "list", rows: "person", order: "newest", show: ["repo"], collapsed: [], [name]: broken })));
    assert.deepEqual(readPrefs(mine, START), { layout: "list", rows: "person", order: "newest", show: ["repo"], collapsed: [], ...(name !== "collapsed" && { [name]: START[name as keyof Prefs] }) }, name);
  }
  items.set(key, text.replace(/\{.*\}/, JSON.stringify({ show: ["project", "repo", "repo"] })));
  assert.deepEqual(readPrefs(mine, START).show, ["repo"]);
});

test("a broken list of closed rows doesn't stop the next choice", () => {
  const items = localItems();
  const mine = prefsPage("usr_1", { team: "team_1" });
  keepPrefs(mine, { layout: "list" });
  const [key, text] = [...items][0];
  for (const broken of [3, {}, true, "person:u2"]) {
    items.set(key, text.replace(/\{.*\}/, JSON.stringify({ layout: "list", collapsed: broken })));
    keepPrefs(mine, { rows: "person" });
    assert.deepEqual(readPrefs(mine, START), { ...START, layout: "list", rows: "person" }, JSON.stringify(broken));
    keepPrefs(mine, { collapsed: ["person:u2"] });
    assert.deepEqual(readPrefs(mine, START).collapsed, ["person:u2"]);
  }
});

test("the prefs of the last pages are kept", () => {
  const items = localItems();
  for (let i = 0; i < 80; i++) keepPrefs(prefsPage("usr_1", { repo: `r${i}` }), { layout: "list" });
  assert.equal(readPrefs(prefsPage("usr_1", { repo: "r79" }), START).layout, "list");
  assert.equal(readPrefs(prefsPage("usr_1", { repo: "r0" }), START).layout, "board");
  assert.ok([...items.values()][0].length < 5000);
  keepPrefs(prefsPage("usr_1", { repo: "r79" }), { collapsed: Array.from({ length: 500 }, (_, i) => `person:u${i}`) });
  assert.equal(readPrefs(prefsPage("usr_1", { repo: "r79" }), START).collapsed.length, 100);
});

test("signing out takes away the prefs of that account only", () => {
  const items = localItems();
  const pages = (user: string) => [prefsPage(user, { team: "team_1" }), prefsPage(user, { repo: "r1" })];
  const layouts = (user: string) => pages(user).map((page) => readPrefs(page, START).layout);
  const users = ["usr_1", "usr_2", "usr_10"];
  for (const page of users.flatMap(pages)) keepPrefs(page, { layout: "list" });
  forgetPrefs("usr_1");
  assert.deepEqual(users.map(layouts), [["board", "board"], ["list", "list"], ["list", "list"]]);
  assert.ok(![...items.values()].join().includes("usr_1/"));
  forgetPrefs("usr_10");
  forgetPrefs("usr_2");
  assert.equal(items.size, 0, "nothing is left of nobody");
});

test("a browser that refuses storage has the first settings", () => {
  withLocal(() => {
    throw new Error("The operation is insecure.");
  });
  const page = prefsPage("usr_1", { team: "team_1" });
  keepPrefs(page, { layout: "list" });
  assert.deepEqual(readPrefs(page, START), START);
  forgetPrefs("usr_1");
  for (const value of ["{", "null", "{}", '["x"]', '[["usr_1/team/team_1",null]]']) {
    withLocal(() => ({ getItem: () => value, setItem: () => assert.fail("full") }));
    assert.deepEqual(readPrefs(page, START), START, value);
    keepPrefs(page, { layout: "list" });
  }
});

test("without a shared order the board starts by last updated", () => {
  localItems();
  assert.deepEqual(firstPrefs({ shared: true, manyRepos: false }), START);
  const first = firstPrefs({ shared: false, manyRepos: true });
  assert.deepEqual([first.order, first.show], ["updated", ["type", "priority", "person", "repo"]]);
  // It was one team's board when this was chosen.
  const page = prefsPage("usr_1", { repo: "r1" });
  keepPrefs(page, { order: "shared" });
  assert.equal(readPrefs(page, first).order, "updated");
  assert.equal(readPrefs(page, START).order, "shared");
});

test("with one team the order is called Your order", () => {
  assert.deepEqual(orderNames({ shared: true, manyTeams: false }), [["shared", "Your order"], ["priority", "Priority"], ["newest", "Newest"], ["updated", "Last updated"]]);
  assert.deepEqual(orderNames({ shared: true, manyTeams: true })[0], ["shared", "Your team's order"]);
  assert.deepEqual(orderNames({ shared: false, manyTeams: true }).map(([order]) => order), ["priority", "newest", "updated"]);
});

test("a repo's old List tab is its page without a tab", () => {
  assert.equal(fromListTab("?tab=list&find=csv&ticket=ENG-1"), "?find=csv&ticket=ENG-1");
  assert.equal(fromListTab("?tab=list"), "");
  for (const other of ["", "?tab=github", "?find=list"]) assert.equal(fromListTab(other), null);
});

test("a card's name leaves out what isn't shown on it", () => {
  const one = card("eng-42", { title: "Password reset", priority: "high" });
  assert.equal(cardName({ ...one, type: "", priority: null }, {}), "ENG-42 Password reset");
});

// Filters and Find

const NONE = { find: "", type: [], priority: [], person: [], repo: [], agent: false };
const params = (query: string) => new URLSearchParams(query);
/** The address after a filter was put into it. */
const written = (query: string, filter: Record<string, unknown>, onRepo?: boolean) => writeFilter(params(query), filter, onRepo).toString();

test("a filter goes into the address and comes back the same", () => {
  const filter = { find: "100% a&b", type: ["issue", "task"], priority: ["high"], person: ["none", "usr_1"], repo: ["prj_1"], agent: true };
  const query = written("", filter);
  assert.equal(query, "find=100%25+a%26b&type=issue&type=task&priority=high&person=none&person=usr_1&repo=prj_1&agent=true");
  assert.deepEqual(readFilter(params(query)), filter);
  assert.equal(queryOf(filter), query, "the server is asked in the same words");
  assert.equal(queryOf(NONE), "");
  assert.equal(queryOf({ find: "  " }), "", "spaces find nothing");
  // The rest of the address stays, and the filter that was there goes.
  assert.equal(written("tab=list&type=idea&ticket=ENG-1&find=old&agent=true", { type: ["issue"] }), "tab=list&ticket=ENG-1&type=issue");
  assert.equal(written("ticket=ENG-1&person=u1", NONE), "ticket=ENG-1");
});

test("what an address can't mean is left out, and what isn't known is kept", () => {
  assert.deepEqual(readFilter(params("")), NONE);
  assert.deepEqual(readFilter(params("type=&agent=yes&find=+")), NONE);
  assert.deepEqual(readFilter(params("type=epic&type=epic&type=task&person=usr_left")), { ...NONE, type: ["epic", "task"], person: ["usr_left"] });
});

test("a repo's page leaves the repo in its address alone", () => {
  const onRepo = readFilter(params("repo=prj_1&type=issue"), true);
  assert.equal(onRepo.repo, undefined);
  assert.equal(matches(card("a", { type: "issue", repoId: "prj_2" }), onRepo), true);
  assert.equal(written("repo=prj_1&type=issue", { ...onRepo, type: ["task"] }, true), "repo=prj_1&type=task");
  assert.equal(queryOf({ type: ["task"], repo: ["prj_1"] }, true), "type=task", "or it would ask for another page");
});

test("an address with more than the server takes is cut to what it takes", async () => {
  const { done, refused } = await samsTeams();
  const many = (name: string, count: number) => Array.from({ length: count }, (_, n) => `${name}=x${n}`).join("&");
  const [board, words, long] = [await done("board?team=SAM"), Array.from({ length: 30 }, (_, n) => `w${n}`).join("+"), `${"é".repeat(150)}+${"b".repeat(150)}`];
  const { id } = board.columns.find((one: any) => one.status === "released");
  for (const query of [`${many("type", 150)}&${many("person", 101)}&${many("repo", 400)}`, `find=${words}`, `find=${long}`]) {
    assert.equal((await refused(`board/closed?team=SAM&column=${id}&${query}`, "GET"))[0], 400);
    const cut = queryOf(readFilter(params(query)));
    assert.equal((await refused(`board/closed?team=SAM&column=${id}&${cut}`, "GET"))[0], 200, cut.slice(0, 40));
    assert.equal(queryOf(readFilter(params(cut))), cut, "reading it again changes nothing");
  }
  assert.equal(matches(card("a", { title: Array.from({ length: 20 }, (_, n) => `w${n}`).join(" ") }), readFilter(params(`find=${words}`))), true, "the page looks for the same words");
});

test("several choices in one filter mean any, different filters mean all", () => {
  const cards = [card("a", { type: "issue", priority: "high" }), card("b", { type: "idea", priority: "low" }), card("c", { priority: "high" })];
  const left = (filter: object) => ids(cards.filter((one) => matches(one, filter)));
  assert.equal(left({}), "a b c");
  assert.equal(left({ type: ["issue", "idea"] }), "a b");
  assert.equal(left({ type: ["issue", "idea"], priority: ["low"] }), "b");
  assert.equal(left({ priority: ["high"], find: "C" }), "c");
  assert.equal(left({ type: ["epic"] }), "");
});

test("nobody, and no repo", () => {
  const cards = [card("a", { assigneeId: "sam" }), card("b", { repoId: "app" }), card("c", { assigneeId: "" })];
  const left = (filter: object) => ids(cards.filter((one) => matches(one, filter)));
  assert.equal(left({ person: ["none"] }), "b c");
  assert.equal(left({ person: ["none", "sam"] }), "a b c");
  assert.equal(left({ repo: ["none"] }), "a c");
  assert.equal(left({ repo: ["none"], person: ["none"] }), "c");
});

test("an agent is on it: also when it is blocked, and never once it is closed", () => {
  const agent = { kind: "agent", agent: "Codex", since: 1 };
  const cards = [
    card("a", { state: agent }), card("b", { status: "blocked", state: { kind: "blocked", reason: null, claimed: true } }), card("c", { status: "blocked", state: { kind: "blocked", reason: "Why?" } }),
    card("d"), card("e", { status: "built", state: { kind: "proof", verdict: "none", pr: null } }), card("f", { status: "released", state: agent }),
  ];
  assert.equal(ids(cards.filter((one) => matches(one, { agent: true }))), "a b");
  assert.equal(ids(cards.filter((one) => matches(one, { agent: false }))), "a b c d e f");
});

test("matches and readClosed agree on the same tickets", async () => {
  const { done, app, all, workspace } = await samsTeams();
  const [{ user_id: sam }] = all("SELECT user_id FROM members WHERE workspace_id = ?", workspace);
  const site = await done("repos", "POST", { name: "Site" });
  await done("teams/SAM", "PATCH", { key: "ENG" });
  const made: [title: string, over: Record<string, unknown>][] = [
    ["Export 100% of tickets", { type: "issue", priority: "high", assigneeId: sam, repoId: app }],
    ["snake_case in ENG-1", { type: "idea", priority: "low", repoId: site.id }],
    ["Sam's page, 2 of 3", { assigneeId: sam }],
    ["Événement MANQUÉ", { priority: "urgent", repoId: app }],
    ["ÉVÉNEMENT prévu 5", { type: "feature" }],
    ["Не работает вход", { type: "issue" }],
    ["C:\\temp \"quoted\"", { priority: "low", assigneeId: sam, repoId: site.id }],
  ];
  for (const [title, over] of made) await done("work", "POST", { type: "task", title, status: "released", ...over });
  const { cards, columns } = await done("board?team=ENG");
  const { id: released } = columns.find((one: any) => one.status === "released");
  assert.equal(cards.length, made.length);
  const cases: [query: string, many: number][] = [
    ["", 7], ["type=issue", 2], ["type=issue&type=idea", 3], ["type=issue&priority=high", 1], ["type=issue&priority=low", 0], ["priority=medium", 3],
    [`person=${sam}`, 3], ["person=none", 4], [`person=none&person=${sam}`, 7], [`person=${sam}&repo=none`, 1], ["repo=none", 3], [`repo=${site.id}`, 2], [`repo=${app}&repo=none&type=issue`, 2],
    ["type=epic", 0], ["priority=none", 0], ["person=usr_left", 0], ["person=usr_left&person=none", 4], ["repo=prj_gone", 0], ["agent=true", 0], ["agent=false", 7],
    ["find=100%25", 1], ["find=e_c", 1], ["find=sam%27s", 1], ["find=%22quoted%22", 1], ["find=c:%5Ct", 1], ["find=EXPORT+tickets", 1], ["find=tickets+export", 1], ["find=export+page", 0],
    ["find=1", 2], ["find=2", 2], ["find=5", 1], ["find=+3+", 1], ["find=99", 0], ["find=0", 1], ["find=eng-1", 2], ["find=ENG-2", 1], ["find=ENG-99", 0], ["find=ENG-02", 0], ["find=des-1", 0], ["find=2+page", 1],
    ["find=%C3%A9v%C3%A9nement", 2], ["find=%C3%89V%C3%89NEMENT+manqu%C3%A9", 1], ["find=%D0%BD%D0%B5+%D0%92%D0%A5%D0%9E%D0%94", 1], ["find=page&type=issue", 0], [`find=page&person=${sam}&priority=medium&repo=none`, 1],
  ];
  for (const [query, many] of cases) {
    const found = await done(`board/closed?team=ENG&column=${released}&${query}`);
    const left = cards.filter((one: any) => matches(one, readFilter(params(query))));
    assert.deepEqual(left.map((one: any) => one.title).sort(), found.cards.map((one: any) => one.title).sort(), query);
    assert.equal(found.total, many, query);
  }
});

const names = { people: new Map([["usr_1", "Sam"]]), repos: new Map([["prj_1", "app"]]) };

test("a chip says what each choice is", () => {
  const filter = { find: "reset", type: ["issue"], priority: ["high"], person: ["usr_1", "none"], repo: ["none", "prj_1"], agent: true };
  assert.deepEqual(chips(filter, names).map(({ label }) => label), ["Type: Issue", "Priority: High", "Person: Sam", "Person: Nobody", "Repo: No repo", "Repo: app", "An agent is on it"]);
  assert.deepEqual(chips(NONE, names), []);
});

test("a person who left shows as Unknown and can be removed", () => {
  const filter = readFilter(params("person=usr_left&person=usr_1&repo=prj_gone&type=epic&priority=none"));
  const all = chips(filter, names);
  assert.deepEqual(all.map(({ label }) => label), ["Type: Unknown", "Priority: Unknown", "Person: Unknown", "Person: Sam", "Repo: Unknown"]);
  const left = all.find(({ value }) => value === "usr_left")!;
  assert.deepEqual(toggled(filter, left.key, left.value).person, ["usr_1"]);
  assert.equal(queryOf(all.reduce((rest, { key, value }) => toggled(rest, key, value), filter)), "", "all of them can");
  assert.equal(queryOf(toggled(toggled(NONE, "agent", "true"), "type", "task")), "type=task&agent=true");
});

test("a new ticket takes a filter's only value, and nothing from two", () => {
  assert.deepEqual(fromFilter({ find: "reset", type: ["issue"], priority: ["high"], person: ["usr_1"], repo: ["prj_1"], agent: true }), { type: "issue", priority: "high", assigneeId: "usr_1", repoId: "prj_1" });
  assert.deepEqual(fromFilter({ type: ["issue", "task"], priority: ["high", "low"], person: ["usr_1", "none"], repo: ["prj_1", "none"] }), {});
  assert.deepEqual(fromFilter({ person: ["none"], repo: ["none"] }), { assigneeId: null, repoId: null });
  assert.deepEqual(fromFilter({ type: ["epic"], priority: ["none"] }), {}, "no ticket can have these");
  assert.deepEqual(fromFilter(NONE), {});
});

test("Capture takes a filter only from the board that it is opened over", () => {
  const given = (address: string) => fromFilter(filterAt(...(address.split("?") as [string, string])));
  assert.deepEqual(given("/app/team/ENG?type=issue&repo=prj_1"), { type: "issue", repoId: "prj_1" });
  assert.deepEqual(given("/app/repos/app?type=issue&repo=prj_1"), { type: "issue" });
  assert.deepEqual(given("/app/repos/app?tab=list&type=issue"), { type: "issue" });
  for (const other of ["/app/repos/app?tab=notes&type=issue", "/app/team/ENG/triage?type=issue", "/app/work/ENG-1?type=issue", "/app?type=issue"]) assert.deepEqual(given(other), {}, other);
});

test("a repo's old Issues tab is the board with only issues", () => {
  assert.equal(fromIssuesTab("?tab=issues"), "?type=issue");
  assert.equal(fromIssuesTab("?ticket=ENG-1&tab=issues&type=task&person=none"), "?ticket=ENG-1&type=issue&person=none");
  for (const other of ["", "?tab=list", "?tab=issue"]) assert.equal(fromIssuesTab(other), null);
});

test("a filter takes as many choices as its address can have", () => {
  const full = { ...NONE, person: Array.from({ length: 100 }, (_, i) => `u${i}`) };
  assert.equal(toggled(full, "person", "u100"), full);
  assert.equal(toggled(full, "person", "u5").person?.length, 99);
  assert.deepEqual(toggled(full, "type", "issue").type, ["issue"]);
});

// Closed columns while a filter is on

const closedColumns: any[] = [{ id: "next", name: "Next", status: "next", hidden: false }, { id: "live", name: "Live", status: "released", hidden: false }];
const live = (id: string, over: Record<string, unknown> = {}) => card(id, { status: "released", columnId: "live", ...over });
const foundIn = (cards: any[], total = cards.length) => ({ live: { cards, total, askedAt: 100, query: "q" } });

test("a searched column has what the server found, and the others what matches here", () => {
  const filter = { find: "x-1", priority: ["high"] };
  const high = { priority: "high" };
  const former = live("former", high); // The server knows a number that it had before.
  const left = leftBy(filter, closedColumns, foundIn([former]), []);
  assert.equal(left(former), true);
  assert.equal(left({ ...former, priority: "low" }), false, "it was changed since, and falls out");
  assert.equal(left(live("x-1", high)), false, "it came after the search, so it isn't in its total either");
  assert.equal(left(card("x-1", high)), true);
  assert.equal(left(card("x-2", high)), false);
  assert.equal(leftBy(filter, closedColumns, {}, [])(live("x-1", high)), true, "until the answer is there, what the page has");
});

test("a card that this person moves to a searched column shows there, if it matches", () => {
  const moved = (over: object) => [{ id: "x-1", columnId: "live", by: 1 as const, ...over }];
  const shows = (over: object, one = live("x-1")) => leftBy({ find: "x" }, closedColumns, foundIn([]), moved(over))(one);
  assert.equal(shows({}), true);
  assert.equal(shows({ savedAt: 150 }), true);
  assert.equal(shows({ savedAt: 50 }), false, "the server knew of it when it was asked");
  assert.equal(shows({ by: -1 }), false);
  assert.equal(shows({}, live("other", { id: "x-1" })), false);
});

test("a searched column's number goes with what came and went since", () => {
  const { live: list } = foundIn([live("a"), live("b")], 60);
  assert.deepEqual([2, 3, 1].map((shown) => foundTotal(list, shown)), [60, 61, 59]);
  assert.equal(foundTotal(foundIn([live("a")]).live, 0), 0);
  const more = withMore(list, { cards: [live("b"), live("c")], total: 61 });
  assert.equal(ids(more.cards), "a b c", "one that moved down a place comes once");
  assert.deepEqual([more.total, more.askedAt, more.query], [61, 100, "q"]);
});

test("a number that isn't known yet says so", () => {
  assert.deepEqual([atLeast(3, true), atLeast(0, true), atLeast(3, false), atLeast(0, false)], ["3", "0", "3+", "…"]);
});

test("what a filter leaves is counted over all tickets, and says when a column hasn't been counted", () => {
  const cards = [card("a"), card("b"), live("c")];
  const left = (count: object) => countLeft({ shared: true, columns: closedColumns, cards }, (one) => one.id !== "b", { live: { loaded: 1, all: 14, whole: 60, isLooking: false, isUnanswered: false, ...count } });
  assert.deepEqual(left({}), { many: 15, isAll: true, of: 62, isWhole: true, isUnanswered: false }, "with the closed tickets that aren't on the page");
  assert.deepEqual(left({ all: null }), { many: 2, isAll: false, of: 62, isWhole: true, isUnanswered: false });
  assert.equal(left({ all: null, isUnanswered: true }).isUnanswered, true, "it isn't on its way any more");
  assert.deepEqual(left({ whole: null }), { many: 15, isAll: true, of: 3, isWhole: false, isUnanswered: false });
});

test("only moves that an answer doesn't know of change its number", () => {
  const moves = [{ id: "a", columnId: "live" }, { id: "b", columnId: "live", savedAt: 50 }, { id: "c", columnId: "live", savedAt: 150 }, { id: "d", columnId: "next" }].map((one) => ({ ...one, by: 1 as const }));
  assert.equal(ids(movedSince(moves, "live", 100)), "a c");
  assert.equal(ids(movedSince(moves, "live")), "a b c", "nobody has asked yet");
});

// The ticket beside the board

const click = { detail: 1, button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };

test("cardClick", () => {
  assert.equal(cardClick(click, hasRoom(1024)), "panel");
  assert.equal(cardClick(click, hasRoom(1023)), "page");
  for (const held of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) assert.equal(cardClick({ ...click, [held]: true }, true), "browser", held);
  for (const button of [1, 2]) assert.equal(cardClick({ ...click, button }, true), "browser", `button ${button}`);
  assert.equal(cardClick({ ...click, ctrlKey: true }, false), "browser", "on a narrow screen too");
});

test("opening a ticket changes only the ticket in the address", () => {
  assert.equal(withTicket("", "ENG-42"), "?ticket=ENG-42");
  assert.equal(withTicket("?tab=board&person=u1&ticket=ENG-1&find=a%26b", "ENG-42"), "?tab=board&person=u1&ticket=ENG-42&find=a%26b");
  assert.equal(withTicket("?ticket=ENG-1&person=u1", null), "?person=u1");
  assert.equal(withTicket("?ticket=ENG-1", null), "", "no question mark is left");
});

test("a ticket is called by its number in the address, in any case, or by its id", () => {
  const one = { id: "wrk_1", number: "ENG-42" };
  assert.deepEqual(["ENG-42", "eng-42", "wrk_1", "ENG-4", null].map((name) => isCalled(one, name)), [true, true, true, false, false]);
  assert.equal(isCalled({ id: "wrk_2", number: null }, "wrk_2"), true);
});

test("closing goes back only to the board that the ticket was opened on", () => {
  const state = openedOn("?person=u1");
  assert.equal(isUnderneath(state, "?person=u1&ticket=ENG-42"), true);
  assert.equal(isUnderneath(state, "?ticket=ENG-42&find=a&type=issue&agent=true&repo=r1&priority=high"), true, "whatever is filtered by now");
  assert.equal(isUnderneath(openedOn("?tab=list"), "?ticket=ENG-42"), false);
  assert.deepEqual(["?person=u1&ticket=ENG-42", "?ticket=ENG-42"].map((search) => isUnderneathAsIs(state, search)), [true, false]);
  for (const other of [null, undefined, { samePage: true }]) assert.equal(isUnderneath(other, "?ticket=ENG-42"), false, "a shared address has nothing under it");
});

test("a comment that wasn't sent is there after another ticket, and gone once sent", () => {
  draftOf("wrk_1").set("Half a thought");
  assert.equal(draftOf("wrk_2").get(), "");
  draftOf("wrk_2").set("Another");
  assert.equal(draftOf("wrk_1").get(), "Half a thought");
  draftOf("wrk_1").set("");
  assert.deepEqual([draftOf("wrk_1").get(), draftOf("wrk_2").get()], ["", "Another"]);
});

test("a box that is open hears of its draft, and signing out leaves none", () => {
  let heard = 0;
  const stop = onDraft(() => heard++);
  draftOf("wrk_1").set("a");
  forgetDrafts();
  assert.equal(heard, 2);
  stop();
  draftOf("wrk_1").set("b");
  assert.equal(heard, 2);
  forgetDrafts();
  assert.equal(draftOf("wrk_1").get(), "");
});

/** Puts this in place of the tab's storage. */
const withStorage = (storage: () => unknown) => Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get: storage });

test("where a board was scrolled to is kept by address, for the last few", () => {
  const items = new Map<string, string>();
  withStorage(() => ({ getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }));
  const spot = { left: 300, top: 0, opened: ["blocked"], columns: { next: [900, 21] as [number, number] } };
  assert.equal(spotAt("/app/team/ENG"), null);
  keepSpot("/app/team/ENG", spot);
  keepSpot("/app/team/DES", { ...spot, left: 0 });
  assert.deepEqual(spotAt("/app/team/ENG"), spot);
  assert.equal(spotAt("/app/team/ENG?person=u1"), null);
  for (let i = 0; i < 30; i++) keepSpot(`/app/repos/r${i}`, spot);
  assert.equal(spotAt("/app/team/ENG"), null);
  assert.equal(JSON.parse([...items.values()][0]).length, 10);
});

test("a browser that refuses storage, or has something else in it, only forgets the place", () => {
  const spot = { left: 1, top: 0, opened: [], columns: {} };
  withStorage(() => {
    throw new Error("The operation is insecure.");
  });
  keepSpot("/app/team/ENG", spot);
  assert.equal(spotAt("/app/team/ENG"), null);
  for (const value of ["{", "null", "{}", '["x"]']) {
    withStorage(() => ({ getItem: () => value, setItem: () => assert.fail("full") }));
    assert.equal(spotAt("/app/team/ENG"), null, value);
    keepSpot("/app/team/ENG", spot);
  }
});

// What a card says

test("the state line's words", () => {
  const now = 100 * MINUTE;
  const words = (state: any) => stateWords(state, now);
  assert.equal(words({ kind: "agent", agent: "Claude", since: now - 12 * MINUTE }), "Claimed by Claude, 12 min ago");
  assert.equal(words({ kind: "blocked", reason: "Which columns?" }), "Which columns?");
  assert.equal(words({ kind: "blocked", reason: null }), "Blocked");
  assert.equal(words({ kind: "proof", verdict: "verified", pr: 34 }), "Verified · PR 34");
  assert.equal(words({ kind: "proof", verdict: "unverified", pr: null }), "Unverified");
  assert.equal(words({ kind: "proof", verdict: "none", pr: null }), "No proof");
  assert.equal(words({ kind: "proof", verdict: "none", pr: 3 }), "No proof · PR 3");
});

test("a card's name starts with its number and title, and says what its marks show", () => {
  const one = card("eng-42", { title: "Password reset", priority: "high", state: { kind: "blocked", reason: "Which columns?" } });
  assert.equal(cardName(one, { person: "Sam", repo: "app" }), "ENG-42 Password reset, Task, high priority, assigned to Sam, repo app, Blocked: Which columns?");
  assert.equal(cardName(card("a", { number: null, title: "Search" }), {}), "Search, Task");
  assert.equal(cardName(card("a", { state: { kind: "blocked", reason: null } }), {}), "A a, Task, Blocked");
});

test("a board that an old Worker doesn't know isn't a missing team", () => {
  assert.equal(boardError({ status: 404, message: "Not found" }), "The board couldn't be loaded. Try again in a moment.");
  assert.equal(boardError({ status: 500, message: "Something went wrong (error 500). Try again." }), "Something went wrong (error 500). Try again.");
});

test("how long ago, in words", () => {
  const ago = (minutes: number) => agoInWords(0, minutes * MINUTE);
  assert.deepEqual([0, 1, 59, 60, 119, 180, 24 * 60, 72 * 60].map(ago), ["just now", "1 min ago", "59 min ago", "1 hour ago", "1 hour ago", "3 hours ago", "1 day ago", "3 days ago"]);
  assert.equal(agoInWords(5 * MINUTE, 0), "just now", "a clock that is behind the server's");
});

test("initials", () => {
  assert.deepEqual(["Sam Lee", "sam", "Ana Maria de Souza", " ", "أحمد جمال", "👩‍🚀 Kim"].map(initials), ["SL", "S", "AS", "?", "أج", "👩‍🚀K"]);
});

// Several at once

const chosen = (...some: string[]): Selection => ({ ids: new Set(some), last: some.at(-1) ?? null });
const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `t${from + i}`);
const says = ({ ids: some, last }: Selection) => `${[...some].join(" ")} (${last})`;

test("toggle selects a ticket, and takes it out again", () => {
  const one = toggle(NO_SELECTION, "a");
  assert.equal(says(one), "a (a)");
  assert.equal(says(toggle(one, "b")), "a b (b)");
  assert.equal(says(toggle(chosen("a", "b"), "a")), "b (b)");
  assert.equal(says(toggle(chosen("a", "b"), "b")), "a (null)", "a range can't start from one that isn't selected");
  assert.equal(says(one), "a (a)", "the old one is as it was");
});

test("selectTo takes everything from the last one, both ways, and only this card from another column", () => {
  const column = ["a", "b", "c", "d", "e"];
  assert.equal(says(selectTo(chosen("b"), "d", column)), "b c d (d)");
  assert.equal(says(selectTo(chosen("d"), "b", column)), "d c b (b)");
  assert.equal(says(selectTo(chosen("x"), "d", column)), "x d (d)", "the last one is in another column");
  assert.equal(says(selectTo(NO_SELECTION, "c", column)), "c (c)");
  assert.equal(says(selectTo(chosen("a", "c"), "d", column)), "a c d (d)", "what was selected stays");
  assert.equal(says(selectTo(chosen("a", "b"), "b", column)), "a b (b)", "up to itself changes nothing");
});

test("no more than 100 are selected, as the server takes no more", async () => {
  const { readChange } = await import("../apps/web/src/lib/change-request.ts");
  const full = chosen(...many(1, MOST));
  assert.equal(toggle(full, "t101"), full);
  assert.equal(toggle(full, "t100").ids.size, 99, "one can still be taken out");
  const all = selectTo(chosen("t1"), "t150", many(1, 150));
  assert.deepEqual([[...all.ids], all.last], [many(1, 100), "t100"], "those nearest to where it began");
  assert.equal(readChange({ ids: [...all.ids], priority: "low" }).ids.length, 100);
  assert.throws(() => readChange({ ids: many(1, MOST + 1), priority: "low" }), /1 to 100/);
});

test("a card that a filter hides is no longer selected", () => {
  const some = chosen("a", "b", "c");
  assert.equal(keepShown(some, new Set(["a", "b", "c", "d"])), some, "the same one when all are there");
  assert.equal(says(keepShown(some, new Set(["a", "c"]))), "a c (c)");
  assert.equal(says(keepShown(some, new Set(["a"]))), "a (null)");
});

test("Shift and a click selects, Ctrl and a click is the browser's", () => {
  assert.equal(clickSelects({ ...click, shiftKey: true }), true);
  for (const held of ["ctrlKey", "metaKey", "altKey"]) assert.equal(clickSelects({ ...click, shiftKey: true, [held]: true }), false, held);
  assert.equal(clickSelects({ ...click, button: 1, shiftKey: true }), false, "a middle click");
  assert.equal(clickSelects(click), false);
  assert.equal(clickSelects({ ...click, shiftKey: true, detail: 0 }), false, "Shift and Enter is a click too, and opens a window");
  assert.equal(cardClick({ ...click, ctrlKey: true }, true), "browser");
});

test("dragging a card that isn't selected moves only that one", () => {
  assert.deepEqual(actsOn(["b", "d"], "a"), ["a"]);
  assert.deepEqual(actsOn(["b", "d"], "d"), ["b", "d"], "and a selected one takes the others along, in the order on screen");
  assert.deepEqual(actsOn([], "a"), ["a"]);
});

test("several are dropped together, and what is there already isn't sent", () => {
  const list = [a, b, c, d];
  const x = card("x", { status: "active", columnId: "active" });
  const plain = (moving: any[], index: number | null, over = {}) => dropAll(moving, { columnId: "next", index }, list, { by: "none", ...over });
  assert.deepEqual(plain([a, c], 4), { ids: ["a", "c"], what: { columnId: "next", at: { after: "d" } }, left: [] });
  assert.deepEqual(plain([a, c], 1), { ids: ["c"], what: { columnId: "next", at: { after: "a", before: "b" } }, left: [] }, "a stays where it is");
  assert.deepEqual(plain([a, c], 2), { ids: ["a"], what: { columnId: "next", at: { after: "b", before: "c" } }, left: [] });
  assert.deepEqual(plain([b, c], 2), null, "they are together there already");
  assert.deepEqual(plain([b, x], 2), { ids: ["x"], what: { columnId: "next", at: { after: "b", before: "c" } }, left: [] });
  assert.deepEqual(plain([a, b, d], 2), { ids: ["d"], what: { columnId: "next", at: { after: "b", before: "c" } }, left: [] });
  assert.deepEqual(plain([a, x], null, { shared: false }), { ids: ["x"], what: { status: "next" }, left: [] }, "without an order only those from elsewhere");
  assert.deepEqual(dropAll([a, x], { columnId: "next", index: 1 }, [a], { by: "none" }), { ids: ["x"], what: { columnId: "next" }, left: [] }, "with no other card there, the one that comes goes to the top");
  assert.equal(plain([a, b], null), null);
});

test("several are dropped in a row, and one that can't take its value doesn't stop the rest", () => {
  const mine = ["s1", "s2"].map((id) => card(id, { assigneeId: "u2" }));
  const other = card("x", { assigneeId: "u1", columnId: "active", status: "active" });
  const target = { columnId: "next", row: "u2", index: 2 };
  assert.deepEqual(dropAll([mine[0], other], target, mine), { ids: ["s1", "x"], what: { columnId: "next", at: { after: "s2" }, assigneeId: "u2" }, left: [] });
  assert.deepEqual(dropAll([mine[0], other], { ...target, index: 1 }, mine)!.ids, ["x"]);
  const [none, low] = [card("n", { columnId: "active", status: "active" }), card("l", { priority: "low" })];
  const dropped = dropAll([none, low], { columnId: "next", row: null, index: 0 }, [], { by: "priority" });
  assert.deepEqual(dropped, { ids: ["n"], what: { columnId: "next" }, left: [{ id: "l", number: low.number ?? low.title, why: "A priority can't be taken away." }] });
  assert.equal(dropAll([low], { columnId: "next", row: null, index: 0 }, [], { by: "priority" }), null);
});

test("several go by key to one place above the first of them, or below the last", () => {
  const five = [a, b, c, d, card("e")];
  const go = (action: Action, ids: string[], shown = [on("next", five)], whole = ["a", "b", "c", "d", "e"]) => keyMove(action, ids[0], { shown, whole, ordered: true, ids });
  assert.deepEqual(go("moveUp", ["b", "d"]), { columnId: "next", at: { before: "a" } });
  assert.deepEqual(go("moveUp", ["c", "d"]), { columnId: "next", at: { after: "a", before: "b" } });
  assert.deepEqual(go("moveDown", ["b", "d"]), { columnId: "next", at: { after: "e" } });
  assert.deepEqual(go("moveDown", ["a", "b"]), { columnId: "next", at: { after: "c", before: "d" } });
  assert.deepEqual([go("moveUp", ["a", "b"]), go("moveDown", ["d", "e"])], [null, null], "together at the end already");
  assert.deepEqual(go("moveUp", ["a", "c"]), { columnId: "next", at: { before: "b" } }, "at the top they still come together");
  assert.deepEqual([go("moveTop", ["a", "b"]), go("moveBottom", ["d", "e"])], [null, null]);
  assert.deepEqual([go("moveTop", ["a", "c"]), go("moveBottom", ["c", "e"])], [{ columnId: "next", at: {} }, { columnId: "next", at: { after: "d" } }]);
  // From several columns they come to that of the first one named.
  const two = [on("next", [a, b]), on("active", [c, d])];
  assert.deepEqual(go("moveUp", ["a", "c"], two, ["a", "b"]), { columnId: "next", at: { before: "b" } });
  assert.deepEqual(go("moveBottom", ["b", "c"], two, ["a", "b"]), { columnId: "next", at: { after: "a" } });
  assert.deepEqual(go("moveRight", ["a", "c"], two), { columnId: "active" });
});

test("where several are, in words", () => {
  const next = on("Next", [a, b, c]);
  assert.equal(whereWords(next, 1, new Set(["x", "y"])), "NEXT, 2 to 3 of 5");
  assert.equal(whereWords(next, 3, new Set(["a", "b"])), "NEXT, 2 to 3 of 3");
});

test("what was done with several, in words", () => {
  const said = (to: string | null, row?: [any, string | null]) => movedWords("12 tickets", to, row && { by: row[0], key: row[1], names: known }, true);
  assert.equal(said("Active"), "Moved 12 tickets to Active.");
  assert.equal(said("Active", ["person", "u2"]), "Moved 12 tickets to Active and assigned them to Sam.");
  assert.equal(said("Active", ["person", null]), "Moved 12 tickets to Active and unassigned them.");
  assert.equal(said("Active", ["priority", "high"]), "Moved 12 tickets to Active and set their priority to high.");
  assert.equal(said("Active", ["repo", "r2"]), "Moved 12 tickets to Active and changed their repo to app.");
  assert.equal(said(null, ["repo", null]), "Took 12 tickets out of their repo.");
});

test("tickets that were in the column already are counted apart from those that came to it", () => {
  const at = (id: string, over = {}) => card(id, { number: `ENG-${id}`, assigneeId: "u1", ...over });
  const [one, two, three, sams] = [at("1"), at("2"), at("3"), at("4", { assigneeId: "u2" })];
  const said = (done: any[], there: any[], row?: [any, string | null]) =>
    landedWords(done, new Set(there.map(({ id }) => id)), { column: "Next", place: "Next, 2 of 5", row: row && { by: row[0], key: row[1], names: known } });
  assert.equal(said([one], []), "Moved ENG-1 to Next, 2 of 5.");
  assert.equal(said([one], [one]), "Moved ENG-1 to Next, 2 of 5.", "to another place in it");
  assert.equal(said([one, two], [one, two]), "Moved 2 tickets within Next.");
  assert.equal(said([one, two, three], [three]), "Moved 2 tickets to Next and 1 within it.");
  assert.equal(said([one, two, three], [two, three]), "Moved ENG-1 to Next and 2 tickets within it.");
  assert.equal(said([one, two], [two]), "Moved ENG-1 to Next and 1 ticket within it.");
  const sam: [any, string] = ["person", "u2"];
  assert.equal(said([one, two], [one, two], sam), "Assigned 2 tickets to Sam.");
  assert.equal(said([one, two], [], sam), "Moved 2 tickets to Next, 2 of 5 and assigned them to Sam.");
  assert.equal(said([one, two], [two], sam), "Assigned 2 tickets to Sam and moved 1 to Next.");
  assert.equal(said([one, sams], [one], sam), "Assigned ENG-1 to Sam and moved ENG-4 to Next.", "it was in Sam's row already");
  assert.equal(said([one, sams], [sams], sam), "Moved ENG-1 to Next and assigned it to Sam.", "the one that came is the one that was assigned");
  assert.equal(said([one, two, sams], [sams], ["priority", "high"]), "Set the priority of 3 tickets to high and moved 2 to Next.");
  assert.equal(said([one, two, sams], [sams], sam), "Moved 2 tickets to Next and assigned them to Sam.");
  assert.equal(said([one, two], [two], ["person", null]), "Unassigned 2 tickets and moved 1 to Next.");
  assert.equal(said([one, two], [two], ["priority", "high"]), "Set the priority of 2 tickets to high and moved 1 to Next.");
});

test("tickets that weren't changed are named with the reason, and none is left out without a word", () => {
  const failed = (numbers: string[], why: string, over = {}) => numbers.map((number) => ({ number, why, ...over }));
  const [meanwhile, team] = ["Someone changed it at the same moment.", "That column belongs to another team."];
  assert.equal(notMoved(failed(["ENG-4", "ENG-9"], meanwhile)), "2 weren't moved: ENG-4, ENG-9. Someone changed them at the same moment.");
  assert.equal(notMoved(failed(["ENG-4", "ENG-9"], "It couldn't be saved. Try again.", { not: "changed" })), "2 weren't changed: ENG-4, ENG-9. They couldn't be saved. Try again.");
  assert.equal(notMoved([...failed(["A-1"], "Column not found"), ...failed(["B-1", "B-2"], team)]), "A-1 wasn't moved. Column not found. 2 weren't moved: B-1, B-2. That column belongs to another team.");
  assert.equal(notMoved(failed(many(1, 6), team)), "6 weren't moved: t1, t2, t3, t4, t5, t6. That column belongs to another team.");
  assert.equal(notMoved(failed(many(1, 100), team)), "100 weren't moved: t1, t2, t3, t4, t5 and 95 more. That column belongs to another team.");
  const five = ["One.", "Two.", "Three.", "Four.", "Five."].flatMap((why, i) => failed([`A-${i}`, `B-${i}`], why));
  assert.equal(notMoved(five), "2 weren't moved: A-0, B-0. One. 2 weren't moved: A-1, B-1. Two. 2 weren't moved: A-2, B-2. Three. 4 more had other problems.");
});

test("the question about several says how many lose what, also when they leave their repo", () => {
  const ask = (verified: string[], repo: string[], leavesRepo = false) => askWords({ asks: { verified, repo }, many: 12, from: "Built", hadRepo: true, leavesRepo });
  assert.equal(ask(["A-1", "A-2", "A-3"], []).text, "3 of these have proof that will be cleared.");
  assert.equal(ask([], ["A-1"], true).text, "1 of these has proof or a merge from its repo, which won't count any more.");
  assert.equal(ask([], ["A-1", "A-2"], true).text, "2 of these have proof or a merge from their repo, which won't count any more.");
  assert.equal(ask(["A-1"], ["A-2"], true).title, "Move 12 tickets?");
  assert.equal(askedAbout({ verified: ["A-1", "A-2"], repo: ["A-2", "A-3"] }), "A-1, A-2, A-3", "yes is said to what was shown, so each is named, once");
});

// What a selection really sends, from what is on screen to the ids of the request

/** A team's Next is s1, a1, s2, c1, a2, and Active x1. s is Sam's, a and x are Ana's, and c is nobody's. */
const whose = { s: "u2", a: "u1", x: "u1", c: null } as Record<string, string | null>;
const urgency = { s1: "low", a1: "high", s2: "medium", c1: "urgent", a2: "high", x1: "urgent" } as Record<string, string>;
const team = ["s1", "a1", "s2", "c1", "a2", "x1"].map((id) => card(id, { assigneeId: whose[id[0]], priority: urgency[id], ...(id === "x1" && { status: "active", columnId: "active" }) }));
const inNext = team.slice(0, 5);
const teamColumns = ["next", "active", "built"].map((id) => on(id, [], { status: id }).column);
const nextIds = inNext.map(({ id }) => id);
const cell = (key: string | null) => inNext.filter(({ assigneeId }) => assigneeId === key);
/** What is sent when one of the selected cards is dropped. `screen` has them as the screen does, by row or by a sort of one's own. */
const dropOf = (screen: string[], target: any, shownCards: any[], { by = "person", board = team, id = screen[0] }: { by?: any; board?: any[]; id?: string } = {}) =>
  dropChange(actsOn(screen, id), target, { board, columns: teamColumns, cell: shownCards, by, names: known, shared: true });
/** The move by key that begins with a card, with these selected. */
const runOf = (action: Action, screen: string[], shown: any[], focused = screen[0]) =>
  runByKey(action, meantByKey(null, focused, screen)!, { board: team, columns: teamColumns, shown, whole: nextIds, ordered: true });
/** What is sent once the key is up. */
const sentByKey = (run: any) => run && { ids: movedByKey(run, team, teamColumns), columnId: run.columnId, ...(run.at && { at: run.at }) };

test("dropped tickets go column by column, each in the team's order, whatever the screen shows", () => {
  const goes = (screen: string[], id?: string) => dropOf(screen, { columnId: "built", index: null }, [], { id })?.ids;
  assert.deepEqual(goes(["a1", "a2", "s1", "s2"]), ["s1", "a1", "s2", "a2"], "rows by person show Ana's first");
  assert.deepEqual(goes(["c1", "a1", "s1"]), ["s1", "a1", "c1"], "sorted by priority");
  assert.deepEqual(goes(["x1", "a2", "s1"]), ["s1", "a2", "x1"], "from two columns");
  assert.deepEqual(goes(["a1"], "s1"), ["s1"], "one that isn't selected goes alone");
  assert.deepEqual(goes(["gone", "s1"]), ["s1"], "one that left the board doesn't go");
});

test("rows or a sort of one's own don't change the order that several arrive in, by drop, key or menu", () => {
  const rows = ["a1", "a2", "s1", "s2"];
  const sent = { ids: ["s1", "a1", "s2", "a2"], what: { columnId: "active" }, left: [] };
  // On a heading or in a column sorted by priority, and with the menu.
  assert.deepEqual(dropOf(rows, { columnId: "active", index: null }, [team[5]]), sent);
  assert.deepEqual(dropOf(["a1", "a2", "s2", "s1"], { columnId: "active", index: null }, [team[5]], { by: "none" }), sent);
  const anas = [on("next", cell("u1")), on("active", [team[5]])];
  assert.deepEqual(runOf("moveRight", rows, anas), { id: "a1", ids: ["s1", "a1", "s2", "a2"], columnId: "active" });
  assert.deepEqual(sentByKey(runOf("moveRight", rows, anas)), { ids: ["s1", "a1", "s2", "a2"], columnId: "active" });
  assert.deepEqual(sentByKey(runOf("moveRight", ["a1", "x1"], anas)), { ids: ["a1"], columnId: "active" }, "x1 is there already and stays");
  assert.deepEqual(sentByKey(runOf("moveTop", ["x1", "a2"], anas, "a2")), { ids: ["a2", "x1"], columnId: "next", at: {} }, "to a place they all go");
  assert.equal(runOf("moveRight", ["gone"], anas), null);
});

test("a place up or down among only selected cards sends none of the column's own past hidden ones", () => {
  // Next is c0, s1, a1, s2, c1, a2, and a filter or a row leaves only s1 and s2 of it to see.
  const board = [card("c0"), ...team];
  const whole = ["c0", ...nextIds];
  const go = (action: Action, screen: string[], cards = [team[0], team[2]]) => {
    const run = runByKey(action, meantByKey(null, screen[0], screen)!, { board, columns: teamColumns, shown: [on("next", cards), on("active", [team[5]])], whole, ordered: true });
    return run && { ids: movedByKey(run, board, teamColumns), columnId: run.columnId, ...(run.at && { at: run.at }) };
  };
  for (const action of ["moveUp", "moveDown"] as const) {
    assert.deepEqual(go(action, ["s1", "s2", "x1"]), { ids: ["x1"], columnId: "next" }, "the one that comes goes to the top, as it does alone");
    assert.equal(go(action, ["s1", "s2"]), null);
  }
  assert.deepEqual(go("moveUp", ["s2", "x1"]), { ids: ["s2", "x1"], columnId: "next", at: { before: "s1" } }, "s1 isn't selected and shows the place");
});

test("focus stays with the card that a key moves, also after it was in a column that isn't drawn", () => {
  let held: string | null = null;
  const goes = (focused: string | null, isMoving = true) => (held = heldFocus(held, focused, isMoving));
  assert.equal(goes("a", false), null);
  assert.equal(goes("a"), "a");
  assert.equal(goes("b"), "a", "a went to another tab and its neighbour has the focus meanwhile");
  assert.equal(goes("b"), "a", "it is back");
  assert.equal(goes("a", false), null, "the key is up");
  assert.equal(goes("b"), "b", "the next move is of another card");
  held = null;
  assert.equal(goes(null), null, "the focus wasn't on a card");
});

test("several that are at the top already in the shared order aren't moved by the key for that", () => {
  const top = (screen: string[], cards: any[], action: Action) => sentByKey(runOf(action, screen, [on("next", cards)]));
  assert.equal(top(["a1", "s1"], cell("u1"), "moveTop"), null);
  assert.equal(top(["a1", "s1"], cell("u1"), "moveUp"), null);
  assert.equal(top(["a2", "c1"], cell("u1"), "moveBottom"), null);
  assert.deepEqual(top(["a2", "s1"], cell("u1"), "moveTop"), { ids: ["s1", "a2"], columnId: "next", at: {} });
});

test("a card of another row between two that are in the cell already isn't left out of a drop", () => {
  const sams = cell("u2"); // s1, s2, with a1 between them in the column
  const at = (screen: string[], index: number) => dropOf(screen, { columnId: "next", row: "u2", index }, sams);
  assert.deepEqual(at(["a1", "s1", "s2"], 1), { ids: ["a1"], what: { assigneeId: "u2" }, left: [] }, "its place is right, so only its person changes");
  const extra = card("s0", { assigneeId: "u2" });
  // With one from below as well, all of them go, or they wouldn't keep their order.
  const all = dropOf(["a1", "a2", "s1", "s2"], { columnId: "next", row: "u2", index: 1 }, [extra, ...sams], { board: [extra, ...team] });
  assert.deepEqual(all, { ids: ["s1", "a1", "s2", "a2"], what: { columnId: "next", at: { after: "s0" }, assigneeId: "u2" }, left: [] });
});

test("in a cell with no other cards, the tickets of its column keep their place and the others don't push them", () => {
  // Next is c0, s1, a1, s2, c1, a2, and c0 is the one to take first.
  const board = [card("c0"), ...team];
  const sams = cell("u2");
  const on2 = (screen: string[], row: string | null, shownCards: any[], index = 0) => dropOf(screen, { columnId: "next", row, index }, shownCards, { board });
  for (const index of [0, 1, 2]) assert.deepEqual(on2(["a1", "a2", "s1", "s2"], "u2", sams, index), { ids: ["a1", "a2"], what: { assigneeId: "u2" }, left: [] }, `at ${index}`);
  assert.deepEqual(on2(["s1", "s2", "c1"], "u2", sams), { ids: ["c1"], what: { assigneeId: "u2" }, left: [] }, "also when all to change are below them");
  assert.deepEqual(on2(["a2", "s1", "a1"], null, []), { ids: ["s1", "a1", "a2"], what: { assigneeId: null }, left: [] }, "an empty cell");
  // One from Active goes to the top, as it does alone.
  assert.deepEqual(on2(["a1", "x1", "s1", "s2"], "u2", sams), { ids: ["a1", "x1"], what: { columnId: "next", assigneeId: "u2" }, left: [] });
  assert.deepEqual(on2(["x1", "a1", "s1"], null, []), { ids: ["s1", "a1", "x1"], what: { columnId: "next", assigneeId: null }, left: [] });
  assert.deepEqual(on2(["x1", "s1"], "u2", [sams[0]]), { ids: ["x1"], what: { columnId: "next", assigneeId: "u2" }, left: [] });
});

test("a filter that hides what is next to them doesn't send them to the top", () => {
  const board = [card("c0"), ...team];
  const shownCards = [team[0], team[2]]; // s1 and s2. The filter hides the others, c0 at the top among them.
  const at = (screen: string[], index: number, over = {}) => dropOf(screen, { columnId: "next", index }, shownCards, { by: "none", board, ...over });
  assert.deepEqual([0, 1, 2].map((index) => at(["s2", "s1"], index)), [null, null, null], "they are where they were");
  assert.deepEqual(at(["x1", "s2", "s1"], 0), { ids: ["x1"], what: { columnId: "next" }, left: [] }, "and one that comes goes there");
  const inRow = dropOf(["a1", "a2", "s1", "s2"], { columnId: "next", row: "u2", index: 0 }, shownCards, { board: [card("s0", { assigneeId: "u2" }), ...board] });
  assert.deepEqual(inRow, { ids: ["a1", "a2"], what: { assigneeId: "u2" }, left: [] }, "with rows on too, and one of the cell hidden");
  assert.deepEqual(at(["x1", "s1"], 0), { ids: ["x1"], what: { columnId: "next", at: { after: "s1", before: "s2" } }, left: [] }, "beside one that shows they go there");
});

test("a change takes only its own tickets out of the selection, and those that failed come back to it", () => {
  const start = chosen("d", "e");
  const rest = without(start, ["d"]);
  assert.equal(says(rest), "e (e)", "e failed before, and stays selected");
  assert.equal(says(without(start, ["e"])), "d (null)");
  assert.equal(without(start, ["x"]), start);
  assert.equal(says(putBack(rest, ["d"], start.ids)), "e d (e)");
  assert.equal(says(putBack(NO_SELECTION, ["d", "e"], start.ids)), "d e (null)");
  const other = chosen("z");
  assert.equal(putBack(other, ["d"], start.ids), other, "the person has gone on to select others");
});

test("a ticket that wasn't changed and isn't on the board any more is always named", () => {
  const failed = (numbers: string[], why: string, over = {}) => numbers.map((number) => ({ number, why, ...over }));
  const gone = failed(["G-1", "G-2"], "No.", { isGone: true });
  assert.equal(notMoved([...failed(many(1, 8), "No."), ...gone]), "10 weren't moved: G-1, G-2, t1, t2, t3 and 5 more. No.");
  assert.equal(notMoved([...failed(many(1, 2), "No."), ...failed(many(3, 9).map((id) => `G-${id}`), "No.", { isGone: true })]), "9 weren't moved: G-t3, G-t4, G-t5, G-t6, G-t7, G-t8, G-t9 and 2 more. No.");
  const three = ["One.", "Two.", "Three."].flatMap((why) => failed([why], why));
  assert.equal(notMoved([...three, ...failed(["A-1"], "Four."), ...failed(["G-9"], "Five.", { isGone: true })])!.split("Three. ").at(-1), "2 more had other problems, among them G-9.");
});

// One column at a time, on phones

test("a phone starts on the column it remembers, else on Active, else on the first with tickets, else on the first", () => {
  const columns = ["backlog", "next", "active", "built"].map((status) => ({ id: `col_${status}`, name: status, status, hidden: false })) as any[];
  const cards = [card("a", { status: "next", columnId: "col_next" }), card("b", { status: "active", columnId: "col_active" })];
  assert.equal(firstColumn(columns, cards, "col_built"), "col_built", "also when it is empty");
  assert.equal(firstColumn(columns, cards, "col_gone"), "col_active");
  assert.equal(firstColumn(columns, cards), "col_active");
  assert.equal(firstColumn(columns, cards.slice(0, 1)), "col_next", "Active has none");
  assert.equal(firstColumn(columns, []), "col_backlog");
  assert.equal(firstColumn([], []), "");
  const two = [...columns, { id: "col_review", name: "In review", status: "active", hidden: false }] as any[];
  assert.equal(firstColumn(two, [card("c", { status: "active", columnId: "col_review" })]), "col_review", "the one of them that has some");
});

test("with a filter a phone starts on a column that shows something, and stays there once it does", () => {
  const list = (status: string, many: number, hidden = false) => ({ column: { id: `col_${status}`, name: status, status, hidden } as any, cards: Array.from({ length: many }, (_, i) => card(`${status}${i}`, { status, columnId: `col_${status}` })) });
  const tabs = [list("backlog", 0), list("next", 2), list("active", 0), list("released", 0), list("blocked", 0, true)];
  const start = (over: object) => startTab({ tabs, isFiltered: true, ...over });
  assert.deepEqual(start({}), { id: "col_next", isSettled: true });
  assert.deepEqual(start({ remembered: "col_active" }), { id: "col_next", isSettled: true }, "the filter leaves nothing of it");
  assert.deepEqual(start({ remembered: "col_active", isFiltered: false }), { id: "col_active", isSettled: true });
  assert.deepEqual(start({ kept: "col_backlog" }), { id: "col_next", isSettled: true });
  assert.deepEqual(start({ kept: "col_backlog", isFiltered: false }), { id: "col_backlog", isSettled: true }, "back from a ticket");
  assert.deepEqual(start({ kept: "col_released" }), { id: "col_released", isSettled: true }, "its tickets can still be on their way");
  assert.deepEqual(start({ inUse: "col_blocked", kept: "col_next" }), { id: "col_blocked", isSettled: true }, "what is done there goes on, whatever the filter leaves");
  assert.deepEqual(start({ inUse: "col_gone" }), { id: "col_next", isSettled: true });
  assert.deepEqual(start({ tabs: tabs.map(({ column }) => ({ column, cards: [] })) }), { id: "col_backlog", isSettled: false }, "until something comes");
});

test("a card that goes back holds nothing still, and one that lands holds its list, or a phone's page", () => {
  const [place, list, page] = [{}, {}, {}];
  assert.equal(heldStill(null, undefined, page), null, "let go in place, or cancelled, on a phone");
  assert.equal(heldStill(null, undefined, null), null);
  assert.equal(heldStill(place, undefined, page), page);
  assert.equal(heldStill(place, list, null), list);
  assert.equal(heldStill(place, undefined, null), null, "the name of a hidden column");
});

test("while tickets are on their way by key, the key is for them, whichever card has focus", () => {
  const run = { id: "a", ids: ["a"], lasts: true, columnId: "active" };
  assert.deepEqual(meantByKey(run, "b", []), { id: "a", ids: ["a"] }, "a phone doesn't show the column that it went to, so the next card has focus");
  assert.deepEqual(meantByKey(run, null, []), { id: "a", ids: ["a"] }, "or none has, when it was the last one");
  assert.deepEqual(meantByKey(null, "b", []), { id: "b", ids: ["b"] });
  assert.deepEqual(meantByKey(null, "b", ["c", "b"]), { id: "b", ids: ["c", "b"] });
  assert.deepEqual(meantByKey(null, "b", ["c", "d"]), { id: "c", ids: ["c", "d"] }, "the selected ones, also from another card");
  assert.equal(meantByKey(null, null, ["c"]), null);
});

test("what stands for a card that isn't drawn: its row, its hidden column, and on a phone nothing", () => {
  const columns = [{ id: "col_next", name: "Next", status: "next", hidden: false }, { id: "col_blocked", name: "Blocked", status: "blocked", hidden: true }] as any[];
  const next = card("a", { status: "next", columnId: "col_next", assigneeId: "u1" });
  const on = { columns, shown: ["col_next"], by: "person" as const, isAlone: false };
  assert.deepEqual(standIn(next, on), { row: "person:u1" });
  assert.deepEqual(standIn({ ...next, status: "blocked", columnId: "col_blocked" }, on), { column: "col_blocked" });
  assert.equal(standIn(next, { ...on, isAlone: true }), null, "the person stays in their column");
  assert.equal(standIn(undefined, on), null);
});

test("a place has the column of a phone, and what was drawn also where the page scrolls", () => {
  const at = { left: 0, top: 0, down: 0, rows: 0, opened: [], lists: [["next", 0, 40], ["built", 0, 0]] as [string, number, number][] };
  assert.deepEqual(spotOf(at), { left: 0, top: 0, opened: [], columns: {} }, "nothing was scrolled");
  assert.deepEqual(spotOf({ ...at, top: 900.4, column: "next" }), { left: 0, top: 900, opened: [], column: "next", columns: { next: [0, 40] } });
  assert.deepEqual(spotOf({ ...at, lists: [["next", 300, 20], ["built", 0, 15]] }), { left: 0, top: 0, opened: [], columns: { next: [300, 20] } });
  assert.deepEqual(spotOf({ ...at, down: 500, rows: 3 }).rows, 3);
});

test("arrows go round the tabs, and Home and End to their ends", () => {
  assert.deepEqual([tabAt("ArrowRight", 0, 3), tabAt("ArrowRight", 2, 3), tabAt("ArrowLeft", 0, 3)], [1, 0, 2]);
  assert.deepEqual([tabAt("Home", 2, 3), tabAt("End", 0, 3), tabAt("ArrowDown", 0, 3), tabAt("a", 0, 3)], [0, 2, null, null]);
});

test("the column of a phone is kept for each account and page, and goes when that account signs out", async () => {
  const kept = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  try {
    const first = firstPrefs({ shared: true, manyRepos: false });
    const [mine, theirs] = ["usr_1", "usr_2"].map((user) => prefsPage(user, { team: "team_1" }));
    assert.equal(readPrefs(mine, first).column, undefined);
    keepPrefs(mine, { column: "col_next" });
    keepPrefs(theirs, { column: "col_built" });
    assert.deepEqual([readPrefs(mine, first).column, readPrefs(theirs, first).column, readPrefs(prefsPage("usr_1", { repo: "r" }), first).column], ["col_next", "col_built", undefined]);
    forgetPrefs("usr_1");
    assert.deepEqual([readPrefs(mine, first).column, readPrefs(theirs, first).column], [undefined, "col_built"]);
    kept.set("board-display", JSON.stringify([[mine, { column: 7 }]]));
    assert.equal(readPrefs(mine, first).column, undefined);
  } finally {
    delete (globalThis as any).localStorage;
  }
});

test("when many cards leave a list at once, few others are drawn in their place", () => {
  const list = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `t${from + i}` }));
  const all = list(0, 200);
  // The first hundred leave, of which a selection had 110 drawn: the ten that stay, and some after them.
  const left = list(100, 200);
  const most = mostAfter(all, left, 110, Infinity);
  assert.equal(most, 10 + AT_ONCE);
  // None of those that were drawn stays.
  assert.equal(mostAfter(all, left, 60, Infinity), AT_ONCE);
  // One that leaves takes nothing off what is drawn.
  assert.ok(mostAfter(all, list(1, 200), 110, Infinity) >= 110);
  // One that is drawn far down stays drawn.
  assert.ok(mostAfter(all, [...list(100, 110), ...list(150, 200)], 160, Infinity) >= 20);
  // The same number again, as after a refresh: as it was. With Undo they are back, and as many are drawn as before.
  assert.equal(mostAfter(left, [...left], 110, most), most);
  assert.equal(mostAfter(left, all, 110, most), Infinity);
  // What was drawn is counted by what showed, and not by what may.
  assert.equal(mostAfter(left, list(105, 200), 110, 25), 20 + AT_ONCE);
});
