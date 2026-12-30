import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { keepLoaded, REFRESH_EVERY, REFRESH_LIMIT, withData } from "../apps/web/src/app/live.ts";

/** Lets everything that waits on an answer run. Timers are mocked, setImmediate isn't. */
const settle = () => new Promise((done) => setImmediate(done));

/** A screen whose answers the test gives by hand. */
async function open(t: TestContext, { live = true, loaded = true, isGone }: { live?: boolean; loaded?: boolean; isGone?: (error: unknown) => boolean } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked: Array<{ kind: string; answer: (data: string) => Promise<void>; fail: (message: string) => Promise<void> }> = [];
  const shown: string[] = [];
  let visible = true;
  const ask = (kind: string) => (signal?: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason)); // As fetch does.
      asked.push({
        kind,
        answer: (data) => (resolve(data), settle()),
        fail: (message) => (reject(new Error(message)), settle()),
      });
    });
  const screen = keepLoaded<string>({
    load: ask("load"),
    refresh: live ? ask("refresh") : undefined,
    show: (data) => void shown.push(data),
    fail: (error) => void shown.push(`error: ${(error as Error).message}`),
    visible: () => visible,
    isGone,
  });
  const wait = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const see = (now: boolean) => {
    visible = now;
    screen.seen();
  };
  void screen.load();
  if (loaded) await asked[0].answer("first");
  return { screen, asked, shown, wait, see, kinds: () => asked.map((one) => one.kind).join(" ") };
}

test("an open screen asks again every 15 seconds, one request at a time", async (t) => {
  assert.equal(REFRESH_EVERY, 15_000);
  const { asked, shown, wait, kinds } = await open(t);
  await wait(14_999);
  assert.equal(kinds(), "load");
  await wait(1);
  assert.equal(kinds(), "load refresh");
  await wait(29_000);
  assert.equal(kinds(), "load refresh");
  await asked[1].answer("second");
  assert.deepEqual(shown, ["first", "second"]);
  await wait(15_000);
  assert.equal(kinds(), "load refresh refresh");
});

test("a screen that isn't live only loads", async (t) => {
  const { wait, see, kinds } = await open(t, { live: false });
  see(true);
  await wait(60_000);
  assert.equal(kinds(), "load");
});

test("a hidden tab doesn't ask, and coming back asks at once", async (t) => {
  const { asked, shown, wait, see, kinds } = await open(t);
  see(false);
  await wait(60_000);
  assert.equal(kinds(), "load");
  see(true);
  assert.equal(kinds(), "load refresh");
  // Hidden again before the answer: it's shown, and starts no timer.
  see(false);
  await asked[1].answer("second");
  await wait(60_000);
  assert.deepEqual(shown, ["first", "second"]);
  assert.equal(kinds(), "load refresh");
});

test("a page restored by Back or Forward asks quietly", async (t) => {
  const { screen, asked, shown, kinds } = await open(t);
  screen.restored();
  assert.equal(kinds(), "load refresh");
  await asked[1].fail("Unauthorized");
  assert.deepEqual(shown, ["first"]);
});

test("a page restored in the middle of a load loads again, live or not", async (t) => {
  for (const live of [true, false]) {
    const { screen, asked, shown, kinds } = await open(t, { live, loaded: false });
    screen.restored();
    assert.equal(kinds(), "load load");
    await asked[1].answer("first");
    assert.deepEqual(shown, ["first"]);
    screen.restored();
    assert.equal(kinds(), live ? "load load refresh" : "load load");
    t.mock.timers.reset();
  }
});

test("coming back while paused doesn't ask", async (t) => {
  const { screen, wait, see, kinds } = await open(t);
  screen.pause(true);
  see(false);
  see(true);
  await wait(60_000);
  assert.equal(kinds(), "load");
});

test("a pause drops the refresh on its way, and the next one comes 15 seconds after it", async (t) => {
  for (const during of [true, false]) {
    const { screen, asked, shown, wait, kinds } = await open(t);
    await wait(15_000);
    screen.pause(true);
    if (during) await asked[1].answer("stale");
    await wait(20_000);
    screen.pause(false);
    if (!during) await asked[1].answer("stale");
    assert.deepEqual(shown, ["first"]);
    await wait(14_999);
    assert.equal(kinds(), "load refresh");
    await wait(1);
    assert.equal(kinds(), "load refresh refresh");
    t.mock.timers.reset();
  }
});

test("a dropped answer that is slow to come doesn't end the refreshing", async (t) => {
  const { screen, asked, shown, wait, kinds } = await open(t);
  await wait(15_000);
  screen.changed();
  await wait(20_000);
  await asked[1].answer("stale");
  assert.equal(kinds(), "load refresh");
  await wait(15_000);
  assert.equal(kinds(), "load refresh refresh");
  await asked[2].answer("second");
  assert.deepEqual(shown, ["first", "second"]);
});

test("a refresh that never gets an answer is given up after 30 seconds", async (t) => {
  assert.equal(REFRESH_LIMIT, 30_000);
  const { asked, shown, wait, kinds } = await open(t);
  await wait(15_000);
  await wait(29_999);
  assert.equal(kinds(), "load refresh");
  await wait(1);
  await wait(15_000);
  assert.equal(kinds(), "load refresh refresh");
  // The limit is each request's own.
  await wait(20_000);
  await asked[2].answer("second");
  assert.deepEqual(shown, ["first", "second"]);
});

test("a local change during a load drops it, and the refreshing goes on", async (t) => {
  const { screen, asked, shown, wait, kinds } = await open(t);
  void screen.load();
  screen.changed();
  await asked[1].answer("stale");
  assert.deepEqual(shown, ["first"]);
  await wait(15_000);
  assert.equal(kinds(), "load load refresh");
  await asked[2].answer("second");
  assert.deepEqual(shown, ["first", "second"]);
});

test("a local change and a new load drop the refresh on its way", async (t) => {
  for (const begin of ["changed", "load"] as const) {
    const { screen, asked, shown, wait } = await open(t);
    await wait(15_000);
    void screen[begin]();
    await asked[1].answer("stale");
    assert.deepEqual(shown, ["first"], begin);
    t.mock.timers.reset();
  }
});

test("only the newest load is shown, and nothing refreshes while it's on its way", async (t) => {
  const { screen, asked, shown, wait, see, kinds } = await open(t, { loaded: false });
  void screen.load();
  see(true);
  await wait(60_000);
  assert.equal(kinds(), "load load");
  await asked[1].answer("second");
  await asked[0].answer("first");
  assert.deepEqual(shown, ["second"]);
  await wait(15_000);
  assert.equal(kinds(), "load load refresh");
});

test("a load that meets a pause is made up for when the pause ends", async (t) => {
  // It began before the pause or during it, and is answered during the pause or after it.
  for (const before of [true, false]) {
    for (const during of [true, false]) {
      const { screen, asked, shown, kinds } = await open(t);
      if (before) void screen.load();
      screen.pause(true);
      if (!before) void screen.load();
      if (during) await asked[1].answer("stale");
      screen.pause(false);
      if (!during) await asked[1].answer("stale");
      assert.deepEqual(shown, ["first"]);
      assert.equal(kinds(), "load load load");
      await asked[2].answer("second");
      assert.deepEqual(shown, ["first", "second"]);
      t.mock.timers.reset();
    }
  }
});

test("a failed load is shown, and a failed refresh isn't", async (t) => {
  const { asked, shown, wait, kinds } = await open(t, { loaded: false });
  await asked[0].fail("No connection");
  assert.deepEqual(shown, ["error: No connection"]);
  await wait(15_000);
  await asked[1].fail("Unauthorized");
  assert.deepEqual(shown, ["error: No connection"]);
  await wait(15_000);
  await asked[2].answer("first");
  assert.deepEqual(shown, ["error: No connection", "first"]);
  assert.equal(kinds(), "load refresh refresh");
});

test("a refresh that finds the thing gone is shown, and a pause holds that back too", async (t) => {
  const { screen, asked, shown, wait } = await open(t, { isGone: (error) => (error as Error).message === "Team not found" });
  await wait(15_000);
  await asked[1].fail("No connection");
  assert.deepEqual(shown, ["first"]);
  await wait(15_000);
  screen.pause(true);
  await asked[2].fail("Team not found");
  assert.deepEqual(shown, ["first"], "in the middle of a drag");
  screen.pause(false);
  await wait(15_000);
  await asked[3].fail("Team not found");
  assert.deepEqual(shown, ["first", "error: Team not found"]);
  await wait(15_000);
  await asked[4].answer("back");
  assert.deepEqual(shown, ["first", "error: Team not found", "back"]);
});

test("leaving the screen ends the refreshing and drops what's on its way", async (t) => {
  const { screen, asked, shown, wait, kinds } = await open(t);
  await wait(15_000);
  screen.leave();
  await asked[1].answer("late");
  // A save that ends after the person left loads the screen again.
  screen.pause(true);
  screen.pause(false);
  await screen.load();
  await wait(60_000);
  assert.deepEqual(shown, ["first"]);
  assert.equal(kinds(), "load refresh");
});

test("data that didn't change stays the same object, and clears an old error", () => {
  const data = { items: [{ id: "a", status: "next" }] };
  const state = { path: "home", data, error: null };
  assert.equal(withData(state, "home", structuredClone(data)), state);

  const cleared = withData({ ...state, error: new Error("No connection") }, "home", structuredClone(data));
  assert.equal(cleared.error, null);
  assert.equal(cleared.data, data);

  const next = { items: [{ id: "a", status: "active" }] };
  assert.deepEqual(withData(state, "home", next), { path: "home", data: next, error: null });
  // Decide in lists.tsx counts on this: when anything changed, every row is a new object, also one that is the same.
  const more = { items: [...structuredClone(data.items), { id: "b", status: "next" }] };
  assert.notEqual(withData(state, "home", more).data!.items[0], data.items[0]);
  assert.deepEqual(withData(state, "work/1", data), { path: "work/1", data, error: null });
});
