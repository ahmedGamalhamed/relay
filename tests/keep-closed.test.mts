import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { keepClosed, NOTHING_ASKED, type Shown, type State } from "../apps/web/src/app/board/keep-closed.ts";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

const cards = (from: number, to: number): any[] => Array.from({ length: to - from }, (_, i) => ({ id: `t${from + i}` }));

/** A board whose requests are answered by hand. */
function board(first: Partial<Shown> = {}) {
  let state: State = NOTHING_ASKED;
  const counted: string[] = [];
  const asked: { what: string; answer: (total?: number, cards?: any[]) => Promise<void>; fail: () => Promise<void> }[] = [];
  const soon = () => new Promise<void>((resolve) => setImmediate(resolve));
  const kept = keepClosed({
    ask: (columnId, skip, query) =>
      new Promise((resolve, reject) => {
        asked.push({
          what: [columnId, skip || "", query].filter(Boolean).join(" "),
          answer: (total = 1, list = cards(skip, Math.min(skip + 50, total))) => (resolve({ cards: list, total }), soon()),
          fail: () => (reject(new Error("offline")), soon()),
        });
      }),
    draw: (next) => void (state = next),
    counted: (columnId) => void counted.push(columnId),
  });
  let shown: Shown = { query: "", closed: ["live", "off"], full: ["live"], saves: 0, ...first };
  const show = (next: Partial<Shown> = {}) => kept.shows((shown = { ...shown, ...next }));
  show();
  return {
    kept,
    show,
    counted,
    state: () => state,
    /** What was asked since the last time. */
    asked: () => asked.splice(0),
    whats: () => asked.splice(0).map(({ what }) => what),
  };
}

test("a board counts its full columns, and again only after this person saved something", async () => {
  const one = board();
  const [live] = one.asked();
  assert.equal(live.what, "live");
  await live.answer(60);
  assert.deepEqual([one.state().lists.live.total, one.counted], [60, ["live"]]);
  one.show();
  assert.deepEqual(one.whats(), [], "the board refreshed by itself");
  one.show({ saves: 1 });
  assert.deepEqual(one.whats(), ["live"]);
  one.kept.recount(["live", "off"]);
  assert.deepEqual(one.whats(), ["live"], "the board has all of the other one");
});

test("what others do to the columns asks for nothing again, only for what the board never had", async () => {
  const one = board({ query: "find=a" });
  for (const { answer } of one.asked()) await answer();
  one.show({ full: ["live", "off"] });
  assert.deepEqual(one.whats(), ["off"]);
  one.show({ full: ["live"] });
  one.show({ closed: ["live", "off", "new"] });
  assert.deepEqual(one.whats(), ["new find=a"]);
  one.show({ closed: ["new", "live"] });
  assert.deepEqual(one.whats(), []);
});

test("a filter searches the closed columns 300 ms after its last change, and again after a save", async () => {
  const one = board({ full: [] });
  one.show({ query: "find=a" });
  mock.timers.tick(200);
  one.show({ query: "find=ab" });
  mock.timers.tick(299);
  one.show({ saves: 1 });
  assert.deepEqual(one.whats(), []);
  mock.timers.tick(1);
  const asked = one.asked();
  assert.deepEqual(asked.map(({ what }) => what), ["live find=ab", "off find=ab"]);
  await asked[0].answer(14);
  assert.deepEqual([one.state().found.live.total, one.state().found.live.query], [14, "find=ab"]);
  one.show();
  assert.deepEqual(one.whats(), []);
  one.show({ saves: 2 });
  assert.deepEqual(one.whats(), ["live find=ab", "off find=ab"]);
  one.show({ query: "" });
  mock.timers.tick(300);
  assert.deepEqual([one.state().found, one.whats()], [{}, []]);
});

test("an address with a filter is searched at once", () => {
  const one = board({ query: "type=issue", full: [], closed: [] });
  one.show({ closed: ["live"] });
  assert.deepEqual(one.whats(), ["live type=issue"]);
});

test("a letter that is typed and taken back while an answer is on its way", async () => {
  const one = board({ query: "find=ab", full: [], closed: ["live"] });
  const [first] = one.asked();
  one.show({ query: "find=abc" });
  await first.answer(14);
  assert.deepEqual(one.state().found, {}, "the older filter's answer is dropped");
  one.show({ query: "find=ab" });
  mock.timers.tick(300);
  const [again] = one.asked();
  assert.equal(again.what, "live find=ab");
  await again.answer(14);
  assert.equal(one.state().found.live.total, 14);
});

test("an answer that comes while a change is drawn, but isn't on the page yet, is kept", async () => {
  const one = board({ query: "find=ab", full: [], closed: ["live"] });
  const [first] = one.asked();
  // "abc" was drawn and thrown away, so the board never showed it. It can show "ab" once more meanwhile.
  one.show();
  await first.answer(14);
  one.show();
  mock.timers.tick(300);
  assert.deepEqual([one.state().found.live.total, one.whats()], [14, []]);
});

test("a search that failed says so, and can be tried again, also in a column that is hidden", async () => {
  const one = board({ query: "find=a", full: [] });
  const [live, off] = one.asked();
  await live.answer(3);
  await off.fail();
  assert.deepEqual([Object.keys(one.state().found), one.state().failed], [["live"], { off: "find=a" }]);
  const trying = one.kept.again();
  const [again, ...others] = one.asked();
  assert.deepEqual([again.what, others], ["off find=a", []], "only what got no answer");
  await again.answer(2);
  await trying;
  assert.deepEqual([one.state().found.off.total, one.state().failed], [2, {}]);
  const failing = board({ query: "find=a", full: [], closed: ["live"] });
  await failing.asked()[0].fail();
  const second = failing.kept.again();
  void failing.asked()[0].fail();
  await assert.rejects(second, /offline/);
  assert.deepEqual(failing.state().failed, { live: "find=a" });
});

test("a failure of an older filter isn't this one's", async () => {
  const one = board({ query: "find=a", full: [], closed: ["live"] });
  const [first] = one.asked();
  one.show({ query: "find=b" });
  await first.fail();
  assert.deepEqual(one.state().failed, {});
});

test("the next tickets keep the filter, and a new answer has as many as are shown", async () => {
  const one = board({ query: "find=a", full: [], closed: ["live"] });
  await one.asked()[0].answer(120);
  void one.kept.search("live", 50);
  const [more] = one.asked();
  assert.equal(more.what, "live 50 find=a");
  await more.answer(120);
  assert.equal(one.state().found.live.cards.length, 100);
  one.kept.recount(["live"]);
  await one.asked()[0].answer(119);
  assert.equal(one.state().found.live.cards.length, 100, "until all of them are there");
  const [rest] = one.asked();
  assert.equal(rest.what, "live 50 find=a");
  await rest.answer(119);
  assert.deepEqual([one.state().found.live.cards.length, one.state().found.live.total], [100, 119]);
  void one.kept.search("live", 100).catch(() => undefined);
  const [late] = one.asked();
  one.show({ query: "" });
  mock.timers.tick(300);
  await late.answer(119);
  assert.deepEqual(one.state().found, {});
});

test("a column that the board has all of again lets go of what was loaded, which can be deleted", async () => {
  const one = board();
  await one.asked()[0].answer(60);
  assert.equal(one.state().lists.live.cards.length, 50);
  one.show({ full: [] });
  assert.deepEqual([one.state().lists, one.whats()], [{}, []]);
  one.show({ full: ["live"] });
  const [again] = one.asked();
  await again.answer(1, [{ id: "new" }]);
  assert.deepEqual(one.state().lists.live.cards, [{ id: "new" }], "none of the old ones come back");
});

test("with a filter, such a column is searched again", async () => {
  const one = board({ query: "find=a", closed: ["live"] });
  const [count, found] = one.asked();
  await count.answer(120);
  await found.answer(120);
  one.show({ full: [] });
  const [again, ...others] = one.asked();
  assert.deepEqual([again.what, others], ["live find=a", []]);
  await again.answer(0);
  assert.deepEqual([one.state().found.live.cards, one.state().found.live.total], [[], 0]);
});
