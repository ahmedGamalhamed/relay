// The board's rules that need no screen: the order of cards, where a drop lands, and changes that are on their way.
import assert from "node:assert/strict";
import { test } from "node:test";
import { totalOf, withClosed, withList } from "../apps/web/src/app/board/closed.ts";
import { dropAt, scrollSpeed } from "../apps/web/src/app/board/drop.ts";
import { neighbours, sortCards, staysPut } from "../apps/web/src/app/board/order.ts";
import { notMoved, settled, withPending, type Pending } from "../apps/web/src/app/board/pending.ts";
import { agoInWords, boardError, cardName, initials, stateWords } from "../apps/web/src/app/logic.ts";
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
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again." }, { number: "ENG-9", why: "Try again." }]), "ENG-4 and ENG-9 weren't moved. Try again.");
  assert.equal(notMoved([{ number: "ENG-4", why: "Try again." }, { number: "ENG-9", why: "Column not found" }]), "ENG-4 wasn't moved. Try again. ENG-9 wasn't moved. Column not found");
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

test("without a shared order dropAt gives a column and no index", () => {
  assert.deepEqual(dropAt({ x: 50, y: 95 }, columns, cardsIn, false), { columnId: "next", index: null });
});

test("a closed column takes a drop without a place on any board", () => {
  assert.deepEqual(dropAt({ x: 250, y: 95 }, columns, cardsIn, true), { columnId: "released", index: null });
});

test("scrolling is faster near the edge, and there is none away from it", () => {
  assert.equal(scrollSpeed(300, 0, 600), 0);
  assert.ok(scrollSpeed(30, 0, 600) < 0 && scrollSpeed(570, 0, 600) > 0);
  assert.ok(scrollSpeed(5, 0, 600) < scrollSpeed(30, 0, 600));
  assert.equal(scrollSpeed(-50, 0, 600), scrollSpeed(0, 0, 600), "past the edge it's no faster");
  assert.equal(scrollSpeed(30, 0, 600), -scrollSpeed(570, 0, 600));
  assert.equal(scrollSpeed(50, 0, 100), 0, "a small one still has a calm middle");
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
