import assert from "node:assert/strict";
import { test } from "node:test";
import { dropNames, forgetNames, openNames, renameOf } from "../apps/web/src/app/board/renames.ts";
import { hasUnsaved, warnOfUnsaved } from "../apps/web/src/app/unsaved.ts";

const TAKEN = "This team already has a column with that name.";
const DELETED = Object.assign(new Error("Column not found"), { status: 404 });
const soon = () => new Promise((done) => setTimeout(done));
let made = 0;

/** A column's head, and a server that answers when the test says so. */
function column(name: string, id = `col_${++made}`) {
  const rename = renameOf(id);
  const sent: string[] = [];
  const answers: { ok: () => void; no: (why?: Error) => void }[] = [];
  let said: string | null = null; // The message about it, while it is on screen.
  const page = {
    save: (wanted: string) => {
      sent.push(wanted);
      return new Promise<void>((ok, no) => answers.push({ ok, no: (why = new Error(TAKEN)) => no(why) }));
    },
    onFailed: (text: string) => void (said = text),
    onFine: () => void (said = null),
  };
  return {
    id, rename, sent,
    said: () => said,
    isOpen: () => openNames().split(" ").includes(id),
    typed: () => rename.get()?.name,
    why: () => rename.get()?.why ?? null,
    /** Chooses Rename, and its field comes on screen. */
    open() {
      rename.open(name, "t1");
      page.onFine();
      rename.shown();
    },
    type: (text: string) => rename.type(text),
    blur: () => rename.leave(page),
    enter: () => rename.enter(page),
    escape: () => rename.cancel(page),
    /** The field goes from the screen by itself. */
    async goes() {
      rename.gone(page);
      await soon();
    },
    /** It goes, and in the same moment comes back in another layout. */
    async isMoved() {
      rename.gone(page);
      rename.shown();
      await soon();
    },
    arrive(next: string) {
      name = next;
      rename.arrived(next, page);
    },
    async saves() {
      answers.shift()!.ok();
      await soon();
    },
    async refuses(why?: Error) {
      answers.shift()!.no(why);
      await soon();
    },
    /** The team has only these columns now. */
    columnsAre: (...ids: string[]) => dropNames("t1", ids, () => page),
  };
}

test("a name is saved by Enter or by leaving its field, once", async () => {
  for (const how of ["enter", "blur"] as const) {
    const next = column("Next");
    next.open();
    assert.deepEqual([next.isOpen(), next.typed()], [true, "Next"]);
    next.type(" Up next ");
    next[how]();
    next.enter();
    next.blur();
    assert.deepEqual([next.sent, next.isOpen()], [["Up next"], true], "it stays until the board has the name");
    next.escape();
    assert.equal(next.isOpen(), true, "too late to take back");
    await next.saves();
    assert.deepEqual([next.isOpen(), next.rename.get(), next.said()], [false, null, null]);
  }
});

test("the old name stays after Escape, and with nothing or the same typed", () => {
  for (const [text, how] of [["Later", "escape"], ["  ", "enter"], ["", "blur"], ["Next ", "enter"], ["Next", "blur"]] as const) {
    const next = column("Next");
    next.open();
    next.type(text);
    next[how]();
    assert.deepEqual([next.sent, next.isOpen(), next.rename.get()], [[], false, null], `${how} after "${text}"`);
  }
});

test("a rename that ends closes its own field, not the one that is being typed in", async () => {
  const [a, b, c] = [column("A"), column("B"), column("C")];
  a.open();
  a.type("A2");
  a.blur();
  b.open();
  b.type("B2");
  b.blur();
  c.open();
  c.type("C");
  await b.saves();
  assert.deepEqual([a, b, c].map((one) => one.isOpen()), [true, false, true]);
  c.type("C2");
  await a.saves();
  assert.deepEqual([[a, b, c].map((one) => one.isOpen()), c.typed()], [[false, false, true], "C2"]);
  c.enter();
  await c.saves();
  assert.deepEqual([a.sent, b.sent, c.sent, c.isOpen()], [["A2"], ["B2"], ["C2"], false]);
});

test("a refused name stays in its field with the reason, also while another column is renamed", async () => {
  const [a, b] = [column("A"), column("B")];
  a.open();
  a.type("B");
  a.blur();
  b.open();
  await a.refuses();
  assert.deepEqual([a.isOpen(), a.typed(), a.why(), a.said()], [true, "B", TAKEN, null], "the field says it");
  assert.equal(b.isOpen(), true);
  a.blur();
  assert.equal(a.sent.length, 1, "leaving it doesn't send the same again");
  a.enter();
  assert.deepEqual([a.sent.length, a.why()], [2, null], "Enter does");
  await a.refuses();
  a.type("A2");
  a.blur();
  await a.saves();
  assert.deepEqual([a.sent, a.isOpen()], [["B", "B", "A2"], false]);
});

test("a name that is typed when its field goes is saved", async () => {
  const next = column("Next");
  next.open();
  next.type("Later");
  await next.goes();
  assert.deepEqual([next.sent, next.isOpen()], [["Later"], false]);
  await next.saves();
  assert.deepEqual([next.said(), next.rename.get()], [null, null]);

  const seen = column("Next");
  seen.open();
  await seen.goes();
  assert.deepEqual([seen.sent, seen.rename.get()], [[], null], "nothing was typed");
});

test("a name that is refused after its field went is said, and is there again under Rename", async () => {
  const next = column("Next");
  next.open();
  next.type("Later");
  next.blur();
  await next.goes();
  assert.equal(next.sent.length, 1, "it is on its way already");
  await next.refuses();
  assert.equal(next.said(), `Next wasn't renamed to “Later”. ${TAKEN}`);
  next.open();
  assert.deepEqual([next.typed(), next.why(), next.said()], ["Later", TAKEN, null]);
  await next.goes();
  assert.equal(next.said(), `Next wasn't renamed to “Later”. ${TAKEN}`, "again, as nothing on the screen says it now");
  next.open();
  next.escape();
  await next.goes();
  assert.deepEqual([next.said(), next.rename.get()], [null, null], "the person let go of it");
});

test("a refused name is said when its field goes later", async () => {
  const next = column("Next");
  next.open();
  next.type("Later");
  next.enter();
  await next.refuses();
  assert.equal(next.said(), null);
  await next.goes();
  assert.deepEqual([next.said(), next.sent.length], [`Next wasn't renamed to “Later”. ${TAKEN}`, 1]);
});

test("another layout takes the field along, with what is typed", async () => {
  const next = column("Next");
  next.open();
  next.type("La");
  await next.isMoved();
  assert.deepEqual([next.sent, next.isOpen(), next.typed()], [[], true, "La"]);
  next.type("Later");
  next.enter();
  await next.isMoved();
  await next.refuses();
  await next.isMoved();
  assert.deepEqual([next.typed(), next.why(), next.said()], ["Later", TAKEN, null]);
});

test("the field knows whether it had the focus, so that it has it again in another layout", () => {
  const next = column("Next");
  next.open();
  assert.equal(next.rename.get()!.isFocused, true);
  next.type("Later");
  next.blur();
  assert.equal(next.rename.get()!.isFocused, false);
  next.rename.focus();
  assert.equal(next.rename.get()!.isFocused, true);
});

test("Rename while the name is still on its way shows it as that", async () => {
  const next = column("Next");
  next.open();
  next.type("Later");
  await next.goes();
  next.open();
  assert.deepEqual([next.isOpen(), next.typed(), next.rename.get()!.isSaving], [true, "Later", true]);
  next.type("Later on");
  assert.equal(next.typed(), "Later", "not while it is saved");
  await next.saves();
  assert.equal(next.isOpen(), false);
});

test("a name that somebody else gives doesn't get lost under an open field", async () => {
  const next = column("Next");
  next.open();
  next.arrive("Soon");
  assert.equal(next.typed(), "Soon");
  next.blur();
  assert.deepEqual([next.sent, next.isOpen()], [[], false], "the old name isn't sent over it");

  const typed = column("Next");
  typed.open();
  typed.type("Later");
  typed.arrive("Soon");
  assert.equal(typed.typed(), "Later");
});

test("a name that was saved after all isn't said to be missing", async () => {
  const next = column("Next");
  next.open();
  next.type("Later");
  next.enter();
  await next.goes();
  await next.refuses();
  assert.notEqual(next.said(), null);
  next.arrive("Later");
  assert.deepEqual([next.said(), next.rename.get()], [null, null]);
});

test("the browser asks before the tab goes with a name that isn't saved", async () => {
  forgetNames();
  const tab = new EventTarget();
  const asks = () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const stop = warnOfUnsaved(tab);
  const next = column("Next");
  next.open();
  assert.deepEqual([asks(), hasUnsaved()], [false, false], "only looked at");
  next.type("Later");
  assert.deepEqual([asks(), hasUnsaved()], [true, true]);
  next.type(" ");
  assert.equal(asks(), false, "an empty name is never saved");
  next.type("Later");
  next.enter();
  assert.equal(asks(), true, "on its way");
  await next.refuses();
  assert.equal(asks(), true, "refused");
  next.enter();
  await next.saves();
  assert.equal(asks(), false);
  next.open();
  next.type("Later on");
  next.enter();
  forgetNames();
  assert.equal(asks(), false, "signed out");
  await next.refuses();
  assert.deepEqual([next.said(), next.rename.get()], [null, null], "nobody is left to tell");
  stop();
});

test("a name for a column that was deleted is said to be lost, once, and nothing waits for it any more", async () => {
  forgetNames();
  const lost = (why: string) => `Next wasn't renamed to “Later”. ${why}`;
  const started = () => {
    const next = column("Next");
    next.open();
    next.type("Later");
    return next;
  };
  const over = (next: ReturnType<typeof column>, why: string) => assert.deepEqual([next.said(), next.rename.get(), hasUnsaved()], [lost(why), null, false]);

  // The board came without it while its name was typed: the field goes, and what was typed is sent.
  const sent = started();
  await sent.goes();
  sent.columnsAre("other");
  assert.equal(hasUnsaved(), true, "on its way");
  await sent.refuses(DELETED);
  over(sent, "Column not found");

  // The board says so before that.
  const told = started();
  const going = told.goes();
  told.columnsAre("other");
  await going;
  over(told, "The column was deleted.");
  assert.deepEqual(told.sent, []);

  // The server said so while the field was there.
  const shown = started();
  shown.enter();
  await shown.refuses(DELETED);
  assert.deepEqual([shown.why(), shown.said(), hasUnsaved()], ["Column not found", null, true], "the field says it");
  await shown.goes();
  over(shown, "Column not found");

  // It couldn't be saved for another reason, and the column was deleted later.
  const earlier = started();
  await earlier.goes();
  await earlier.refuses();
  earlier.columnsAre(earlier.id, "other");
  assert.equal(hasUnsaved(), true, "it can be tried again");
  earlier.columnsAre("other");
  over(earlier, TAKEN);

  // The answer was lost, and by then the column was gone.
  const late = started();
  await late.goes();
  late.columnsAre("other");
  await late.refuses(new Error("Couldn't reach the server."));
  over(late, "Couldn't reach the server.");
});

test("names of another team's columns stay when a board shows its own", async () => {
  forgetNames();
  const next = column("Next");
  next.open();
  next.type("Later");
  dropNames("t2", ["other"], () => assert.fail("nothing of theirs is gone"));
  assert.equal(next.typed(), "Later");
  forgetNames();
});
