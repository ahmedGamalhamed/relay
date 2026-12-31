import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { queryOf } from "../apps/web/src/app/board/filters.ts";
import { keepFilter } from "../apps/web/src/app/board/keep-filter.ts";
import { closeTicket, openedOn, withTicket } from "../apps/web/src/app/board/open-ticket.ts";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

type Entry = { pathname: string; search: string; state: unknown };

/** The browser's history, with a page on the board. `isLate`: the page doesn't hear of it by itself, as the router can be behind. */
function browser(search = "", state: unknown = null, before: Entry[] = [{ pathname: "/app", search: "", state: null }]) {
  const entries: Entry[] = [...before, { pathname: "/app/team/ENG", search, state }];
  let at = entries.length - 1;
  let writes = 0;
  const here = () => ({ ...entries[at], at });
  const its = {
    here,
    replace(search: string, state: unknown) {
      entries[at] = { ...entries[at], search, state };
      writes += 1;
      if (!one.isLate) kept.moved();
    },
    back: () => one.go(-1),
  };
  let kept = keepFilter(its, false, () => {});
  const one = {
    isLate: false,
    go(steps: number) {
      at += steps;
      if (!one.isLate) kept.moved();
    },
    push(search: string, state: unknown = null) {
      entries.splice(at + 1, Infinity, { ...entries[at], search, state });
      one.go(1);
    },
    open(ticket: string) {
      const { search, state } = here();
      if (new URLSearchParams(search).has("ticket")) its.replace(withTicket(search, ticket), state);
      else one.push(withTicket(search, ticket), openedOn(search));
    },
    /** With the × or Escape. */
    close: () => closeTicket(its),
    reload() {
      kept.leave();
      kept = keepFilter(its, false, () => {});
    },
    page: () => kept,
    choose: (type: string) => kept.change({ ...kept.filter(), type: [type] }),
    at: () => `${here().pathname}${here().search}`,
    filter: () => queryOf(kept.filter()),
    steps: () => entries.length,
    writes: () => writes,
  };
  return one;
}

for (const [how, leave] of [["Back", "back"], ["× or Escape", "close"]] as const) {
  const shut = (one: ReturnType<typeof browser>) => (leave === "back" ? one.go(-1) : one.close());

  test(`${how} closes the ticket and keeps a filter that was changed since`, () => {
    const one = browser("?type=issue");
    one.open("ENG-1");
    one.choose("task");
    one.choose("idea");
    assert.equal(one.at(), "/app/team/ENG?ticket=ENG-1&type=idea");
    shut(one);
    assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?type=idea", "type=idea"]);
    one.go(-1);
    assert.equal(one.at(), "/app", "the next Back leaves the board");
  });

  test(`${how} keeps a filter that was taken off`, () => {
    const one = browser("?type=issue&foo=1");
    one.open("ENG-1");
    one.page().clear();
    one.open("ENG-2");
    shut(one);
    assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?foo=1", ""]);
  });

  test(`${how} keeps what was typed in Find just before`, () => {
    const one = browser();
    one.open("ENG-1");
    one.page().find("export");
    shut(one);
    assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?find=export", "find=export"]);
    mock.timers.tick(1000);
    assert.equal(one.at(), "/app/team/ENG?find=export");
  });

  test(`${how} after a reload with the ticket open`, () => {
    const one = browser("?type=issue");
    one.open("ENG-1");
    one.choose("task");
    one.reload();
    one.choose("idea");
    shut(one);
    assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?type=idea", "type=idea"]);
  });

  test(`${how} with no filter changed`, () => {
    const one = browser("?type=issue");
    one.open("ENG-1");
    shut(one);
    assert.deepEqual([one.at(), one.filter(), one.writes()], ["/app/team/ENG?type=issue", "type=issue", 0]);
  });
}

test("Forward opens the ticket again, with the filter as it is by now", () => {
  const one = browser("?type=issue");
  one.open("ENG-1");
  one.choose("task");
  one.go(-1);
  one.choose("idea");
  one.go(1);
  assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?ticket=ENG-1&type=idea", "type=idea"]);
  one.choose("feature");
  one.close();
  assert.equal(one.at(), "/app/team/ENG?type=feature");
  one.go(-1);
  assert.equal(one.at(), "/app");
});

test("Back before the page has heard that the ticket opened, or that it closed", () => {
  const one = browser("?type=issue");
  one.open("ENG-1");
  one.isLate = true;
  one.choose("task");
  one.page().find("a");
  one.go(-1);
  mock.timers.tick(600);
  assert.equal(one.at(), "/app/team/ENG?find=a&type=task");
  one.page().moved();
  assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?find=a&type=task", "find=a&type=task"]);
  one.go(-1);
  one.page().find("ab");
  mock.timers.tick(600);
  assert.equal(one.at(), "/app", "another page's address isn't written to");
});

test("a ticket from a shared address has nothing under it: closing it stays there, and Back leaves", () => {
  const one = browser("?ticket=ENG-1&type=issue");
  one.choose("task");
  one.close();
  assert.deepEqual([one.at(), one.filter(), one.steps()], ["/app/team/ENG?type=task", "type=task", 2]);
  const other = browser("?ticket=ENG-1&type=issue");
  other.choose("task");
  other.go(-1);
  assert.equal(other.at(), "/app");
});

test("any other step has its own filter", () => {
  const one = browser("?type=issue");
  one.open("ENG-1");
  one.choose("task");
  one.push(""); // The link to the board, in the sidebar.
  assert.equal(one.filter(), "");
  one.go(-1);
  assert.equal(one.filter(), "type=task");
  one.go(1);
  assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG", ""]);
  one.push("?type=idea&tab=list");
  one.go(-1);
  assert.equal(one.filter(), "");
  one.go(-2);
  assert.equal(one.filter(), "type=issue", "from further than the ticket");
});

test("a jump over the board under the ticket takes the filter of where it lands", () => {
  const one = browser("?type=issue");
  one.push("");
  one.open("ENG-1");
  one.choose("task");
  one.go(-2);
  assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG?type=issue", "type=issue"]);
});

test("Find goes to the address once typing stops, or when the field is left", () => {
  const one = browser();
  for (const text of ["e", "ex", "exp"]) {
    one.page().find(text);
    mock.timers.tick(400);
  }
  assert.deepEqual([one.at(), one.filter()], ["/app/team/ENG", "find=exp"]);
  mock.timers.tick(100);
  assert.deepEqual([one.at(), one.writes()], ["/app/team/ENG?find=exp", 1]);
  one.page().find("expo");
  one.page().keep();
  assert.equal(one.at(), "/app/team/ENG?find=expo");
  mock.timers.tick(1000);
  assert.equal(one.writes(), 2);
  one.page().find("export");
  one.page().leave();
  mock.timers.tick(1000);
  assert.equal(one.writes(), 2);
});
