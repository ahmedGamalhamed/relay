import assert from "node:assert/strict";
import { test } from "node:test";
import { newlyOpened } from "../apps/web/src/app/board/open-ticket.ts";
import { keepSpot, spotAt } from "../apps/web/src/app/board/spots.ts";
import { whenNoDialog } from "../apps/web/src/app/board/when-no-dialog.ts";
import { boxOf } from "../apps/web/src/app/board/new-tickets.ts";
import { renameOf } from "../apps/web/src/app/board/renames.ts";
import { forgetAll, forgetTyped, forgetWiped } from "../apps/web/src/app/forget.ts";
import { draftOf, forgetDrafts } from "../apps/web/src/app/drafts.ts";
import { CHANGED, editOf, forgetEdits, REACHED, showsSaved, whyNot } from "../apps/web/src/app/edits.ts";
import { dropFind, withoutFind } from "../apps/web/src/app/logic.ts";
import { beside, inPlace, isSavedNow, notSaved, stillNotSaved, withoutUnsaved } from "../apps/web/src/app/messages.ts";
import { watchPresses } from "../apps/web/src/app/presses.ts";
import { goesAway, goneWords, hasUnsaved, holdForm, onUnsaved, unsavedWords, warnOfUnsaved } from "../apps/web/src/app/unsaved.ts";

const OFFLINE = "Couldn't reach the server.";
const soon = () => new Promise((done) => setTimeout(done));
let made = 0;

/** A ticket's details box, and a server that answers when the test says so. `saved` is what the page has loaded. */
function details(saved: string, id = `wrk_${++made}`) {
  const edit = editOf(id);
  const sent: string[] = [];
  const told: string[] = [];
  const answers: { ok: () => void; no: () => void }[] = [];
  let loads = 0;
  let isSaid = false; // The message that it isn't saved is on screen.
  const page = {
    save: (text: string) => {
      sent.push(text);
      return new Promise<void>((ok, no) => answers.push({ ok, no: () => no(new Error(OFFLINE)) }));
    },
    onSaved: () => void loads++,
    onFailed: (problem: string) => {
      told.push(problem);
      isSaid = true;
    },
    onFine: () => void (isSaid = false),
  };
  const answer = async (how: "ok" | "no") => {
    answers.shift()![how]();
    await soon();
  };
  return {
    edit, sent, told,
    loads: () => loads,
    isSaid: () => isSaid,
    shows: () => edit.get()?.text ?? saved,
    problem: () => whyNot(edit.get()),
    /** Whether the box shows what is saved now beside the text. */
    isCompared: () => edit.get() !== null && showsSaved(edit.get()!),
    open: () => edit.open(saved),
    /** The page got this from the server. */
    arrive(text: string) {
      saved = text;
      edit.arrived(text);
    },
    type(text: string) {
      edit.focus(saved);
      edit.type(text, saved);
    },
    blur: () => edit.leave(page),
    close: () => edit.close(page),
    tryAgain: () => edit.tryAgain(page),
    saves: () => answer("ok"),
    fails: () => answer("no"),
  };
}

test("text that is saved goes out once, and what was only looked at doesn't", async () => {
  const box = details("old");
  box.open();
  box.edit.focus("old");
  box.blur();
  assert.deepEqual(box.sent, []);
  box.type("new");
  box.blur();
  box.close(); // Leaving the box and the ticket come together.
  assert.deepEqual(box.sent, ["new"]);
  await box.saves();
  assert.equal(box.edit.get(), null, "nothing is kept once it is saved");
  assert.deepEqual(box.told, []);
});

test("text that was taken back after a failed save is never sent", async () => {
  const box = details("original");
  box.open();
  box.type("a slip");
  box.blur();
  await box.fails();
  assert.equal(box.problem(), OFFLINE);
  box.type("original");
  box.blur();
  assert.equal(box.problem(), null, "there is nothing that isn't saved");
  box.close();
  box.open();
  box.close();
  assert.deepEqual(box.sent, ["a slip"]);
  assert.equal(box.shows(), "original");
});

test("text that was taken back while it was being saved is put back on the server", async () => {
  const box = details("original");
  box.open();
  box.type("a slip");
  box.blur();
  box.type("original");
  box.blur();
  await box.saves();
  assert.deepEqual(box.sent, ["a slip", "original"]);
  await box.saves();
  assert.equal(box.shows(), "original");
});

test("a save whose answer was lost doesn't go over what a teammate added", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.blur();
  await box.fails();
  box.arrive("mine, and theirs");
  box.close();
  box.open();
  box.close();
  assert.deepEqual(box.sent, ["mine"]);
});

test("a save whose answer was lost counts as saved once the server has it", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.blur();
  await box.fails();
  box.arrive("mine");
  assert.equal(box.problem(), null);
  box.close();
  assert.deepEqual(box.sent, ["mine"]);
  assert.equal(box.edit.get(), null);
});

test("text that was taken back, but whose save had arrived after all, says so", async () => {
  const box = details("original");
  box.open();
  box.type("a slip");
  box.blur();
  await box.fails();
  box.type("original");
  box.blur();
  box.arrive("a slip");
  assert.equal(box.shows(), "original");
  assert.equal(box.problem(), REACHED);
  assert.equal(showsSaved(box.edit.get()!), true);
  assert.deepEqual(box.sent, ["a slip"]);
});

test("coming back before a save fails shows the text, and that it isn't saved", async () => {
  const box = details("old");
  box.open();
  box.type("a long text");
  box.close();
  box.open();
  assert.equal(box.shows(), "a long text");
  await box.fails();
  assert.equal(box.shows(), "a long text");
  assert.equal(box.problem(), OFFLINE);
  assert.deepEqual(box.told, [], "the box itself says it");
  box.type("a long text, and more");
  box.close();
  assert.deepEqual(box.sent, ["a long text", "a long text, and more"]);
});

test("coming back during a slow save goes on from the new text", async () => {
  const box = details("old");
  box.open();
  box.type("old, first");
  box.close();
  box.open();
  box.arrive("old"); // Loaded before the save got there.
  assert.equal(box.shows(), "old, first");
  box.type("old, first, second");
  box.blur();
  assert.deepEqual(box.sent, ["old, first"], "one at a time, or the older one could arrive last");
  await box.saves();
  assert.deepEqual(box.sent, ["old, first", "old, first, second"]);
  await box.saves();
  assert.equal(box.shows(), "old, first, second");
});

test("details that were emptied and not saved stay empty", async () => {
  const box = details("old");
  box.open();
  box.type("");
  box.close();
  await box.fails();
  assert.deepEqual(box.told, [OFFLINE]);
  box.open();
  assert.equal(box.shows(), "");
  assert.equal(box.problem(), OFFLINE);
  box.tryAgain();
  assert.deepEqual(box.sent, ["", ""]);
});

test("a text from before waits for Try again or an edit", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.close();
  await box.fails();
  box.open();
  box.edit.focus("old");
  box.close();
  assert.deepEqual(box.sent, ["mine"], "looking at it doesn't send it");
  assert.deepEqual(box.told, [OFFLINE], "said once");
  box.open();
  box.tryAgain();
  await box.saves();
  assert.equal(box.problem(), null);
  assert.deepEqual(box.sent, ["mine", "mine"]);
});

test("two tickets each keep their own text that wasn't saved", async () => {
  const [one, two] = [details("one"), details("two")];
  one.open();
  one.type("one, changed");
  one.close();
  two.open();
  two.type("two, changed");
  two.close();
  await two.fails();
  await one.fails();
  assert.deepEqual([one.shows(), two.shows()], ["one, changed", "two, changed"]);
  assert.deepEqual([one.told, two.told], [[OFFLINE], [OFFLINE]]);
  one.open();
  one.tryAgain();
  await one.saves();
  assert.equal(two.shows(), "two, changed");
  assert.equal(two.problem(), OFFLINE);
});

test("a save that ends after more was typed leaves that alone", async () => {
  const box = details("old");
  box.open();
  box.type("first");
  box.blur();
  box.type("first and second");
  await box.saves();
  assert.equal(box.shows(), "first and second");
  assert.deepEqual(box.sent, ["first"], "still typing");
  box.arrive("first");
  assert.equal(box.shows(), "first and second");
  box.close();
  assert.deepEqual(box.sent, ["first", "first and second"]);
});

test("a teammate's edit under a text from before isn't overwritten without a word", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.close();
  await box.fails();
  box.open();
  box.arrive("theirs");
  assert.equal(box.shows(), "mine");
  assert.equal(box.problem(), `${OFFLINE} ${CHANGED}`);
  assert.equal(showsSaved(box.edit.get()!), true);
  assert.equal(box.edit.get()!.server, "theirs", "to show beside it");
  box.type("mine, longer");
  box.close();
  assert.deepEqual(box.sent, ["mine"], "typing on doesn't agree to it");
  assert.deepEqual(box.told, [OFFLINE, CHANGED]);
  box.open();
  assert.equal(box.shows(), "mine, longer");
  box.edit.useSaved();
  assert.equal(box.shows(), "theirs");
  box.close();
  assert.deepEqual(box.sent, ["mine"]);
});

test("a teammate's edit that came during a save which failed is shown before trying again", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.close();
  box.open();
  box.arrive("theirs");
  assert.equal(box.problem(), null, "it can still be saved");
  await box.fails();
  assert.equal(box.problem(), `${OFFLINE} ${CHANGED}`);
  assert.equal(box.isCompared(), true);
  assert.equal(box.edit.get()!.server, "theirs");
  box.tryAgain(); // Save mine.
  await box.fails();
  assert.equal(box.problem(), `${OFFLINE} ${CHANGED}`);
  assert.equal(box.isCompared(), true, "also after that failed");
  assert.deepEqual(box.sent, ["mine", "mine"]);
});

test("a saved text that goes back to what it was hasn't changed any more", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.blur();
  await box.fails();
  box.arrive("theirs");
  assert.equal(box.isCompared(), true);
  box.arrive("old");
  assert.equal(box.problem(), OFFLINE);
  assert.equal(box.isCompared(), false);
  box.arrive("theirs");
  box.type("mine, longer");
  box.blur();
  assert.equal(box.problem(), CHANGED);
  box.arrive("old");
  assert.equal(box.isCompared(), false);
  assert.equal(box.problem(), "", "still not saved, and nothing is in the way");
});

test("the person can still choose their own over a teammate's", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.arrive("theirs");
  box.blur();
  assert.deepEqual(box.sent, []);
  assert.equal(box.problem(), CHANGED);
  box.tryAgain();
  await box.saves();
  assert.deepEqual(box.sent, ["mine"]);
  assert.equal(box.shows(), "mine");
  assert.equal(box.problem(), null);
});

test("going back to the saved text gives what was saved last, before the page has loaded it", async () => {
  const box = details("old");
  box.open();
  box.type("first");
  box.blur();
  await box.saves();
  box.type("second");
  box.blur();
  await box.fails();
  box.edit.useSaved();
  assert.equal(box.shows(), "first");
  assert.equal(box.problem(), null);
  box.close();
  assert.deepEqual(box.sent, ["first", "second"]);
});

test("a teammate's edit shows in a box that nobody typed in, but not under the cursor", () => {
  const box = details("old");
  box.open();
  box.arrive("theirs");
  assert.equal(box.shows(), "theirs");
  box.edit.focus("theirs");
  box.arrive("theirs again");
  assert.equal(box.shows(), "theirs");
  box.blur();
  assert.equal(box.shows(), "theirs again");
  assert.deepEqual(box.sent, []);
});

test("a teammate's edit that came during a save shows after it", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.blur();
  box.arrive("mine, and theirs");
  await box.saves();
  assert.equal(box.shows(), "mine, and theirs");
  assert.equal(box.loads(), 1);
});

test("nothing comes back after signing out, also not from a save that fails later", async () => {
  const box = details("old");
  box.open();
  box.type("secret");
  box.close();
  forgetEdits();
  await box.fails();
  assert.equal(box.edit.get(), null);
  assert.deepEqual(box.told, []);
});

test("a comment is sent once, also when its ticket was left and opened again", async () => {
  const sent: string[] = [];
  let answer = { ok: () => {}, no: (_: Error) => {} };
  const post = (text: string) => {
    sent.push(text);
    return new Promise<void>((ok, no) => (answer = { ok, no }));
  };
  const comment = draftOf("wrk_comment");
  comment.set("Hello");
  const first = comment.send(post);
  assert.equal(draftOf("wrk_comment").isSending(), true);
  assert.equal(await draftOf("wrk_comment").send(post), false);
  answer.no(new Error(OFFLINE));
  await assert.rejects(first, { message: OFFLINE });
  assert.deepEqual([comment.get(), comment.isSending()], ["Hello", false]);
  const second = comment.send(post);
  answer.ok();
  assert.equal(await second, true);
  assert.deepEqual([sent, comment.get(), comment.isSending()], [["Hello", "Hello"], "", false]);
  comment.set("  ");
  assert.equal(await comment.send(post), false);
  forgetDrafts();
});

test("what isn't saved is said beside the rest, once for each ticket, until it is saved", () => {
  const undo = () => undefined;
  const one = [{ about: "wrk_1", text: "One isn't saved." }];
  assert.deepEqual(notSaved("wrk_1", "One isn't saved.")(null), { unsaved: one });
  assert.deepEqual(notSaved("wrk_1", "One isn't saved.")({ text: "Copied." }), { unsaved: one }, "a small thing that was done goes");
  const both = notSaved("wrk_1", "One isn't saved.")({ text: "Moved.", undo, problem: "Not moved." });
  assert.deepEqual(both, { text: "Moved.", undo, problem: "Not moved.", unsaved: one });
  const again = notSaved("wrk_1", "One failed again.")(notSaved("wrk_2", "Two isn't saved.")(both));
  assert.deepEqual(again.unsaved!.map(({ text }) => text), ["Two isn't saved.", "One failed again."]);
  assert.deepEqual(isSavedNow("wrk_2")(again)!.unsaved!.map(({ about }) => about), ["wrk_1"]);
  assert.deepEqual(isSavedNow("wrk_1")(both), { text: "Moved.", undo, problem: "Not moved." });
  assert.equal(isSavedNow("wrk_1")({ unsaved: one }), null);
  assert.equal(isSavedNow("wrk_3")(both), both);
  assert.equal(isSavedNow("wrk_3")(null), null);
});

test("a move of a card, or an Undo, doesn't take away what isn't saved", () => {
  const unsaved = [{ about: "wrk_1", text: "One isn't saved." }];
  assert.deepEqual(inPlace({ text: "Moved." })({ text: "Before.", problem: "Not moved.", unsaved }), { text: "Moved.", unsaved });
  assert.deepEqual(inPlace(null)({ text: "Before.", unsaved }), { unsaved });
  assert.equal(inPlace(null)({ text: "Before." }), null);
  assert.deepEqual(inPlace({ text: "Moved." })(null), { text: "Moved." });
  assert.deepEqual(beside({ text: "Copied." })({ unsaved }), { unsaved, note: "Copied." });
});

test("nothing moves away from under a press: what leaving does waits until it has ended", async () => {
  const page = new EventTarget();
  const did: string[] = [];
  const press = watchPresses(page);
  const happens = (...names: string[]) => names.forEach((name) => page.dispatchEvent(new Event(name)));
  press.after(() => did.push("by key"));
  assert.deepEqual(did, ["by key"], "at once when nothing is pressed");
  happens("pointerdown", "mousedown");
  press.after(() => did.push("by mouse"));
  happens("pointerup", "mouseup");
  assert.equal(did.length, 1, "the click comes right after this");
  await soon();
  assert.deepEqual(did, ["by key", "by mouse"]);
  // A finger: the mouse's events all come after it went up.
  happens("pointerdown", "pointerup");
  await soon();
  happens("mousedown");
  press.after(() => did.push("by touch"));
  await soon();
  assert.equal(did.length, 2);
  happens("mouseup");
  await soon();
  assert.equal(did.at(-1), "by touch");
  happens("pointerdown", "mousedown");
  press.after(() => did.push("dragged"));
  happens("pointercancel");
  await soon();
  assert.equal(did.at(-1), "dragged");
  happens("pointerdown");
  press.after(() => did.push("never"));
  press.stop();
  happens("pointerup");
  await soon();
  assert.equal(did.at(-1), "dragged", "the box is gone");
});

test("a press whose end never arrives holds nothing back for long", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  const press = watchPresses(page);
  const happens = (...names: string[]) => names.forEach((name) => page.dispatchEvent(new Event(name)));
  let left = 0;
  happens("pointerdown", "mousedown"); // On a Mac, nothing comes after this when it opens a menu.
  press.after(() => left++);
  t.mock.timers.tick(600);
  happens("pointerdown", "mousedown");
  press.after(() => left++);
  t.mock.timers.tick(400);
  assert.equal(left, 1, "another press doesn't make it wait longer");
  press.after(() => left++);
  assert.equal(left, 2, "that press isn't waited for again");
  t.mock.timers.tick(5000);
  assert.equal(left, 2);
  happens("mousedown");
  press.after(() => left++);
  press.stop();
  t.mock.timers.tick(5000);
  assert.equal(left, 2, "the box is gone");
});

test("the message that a text isn't saved goes once it was taken back, also when the ticket closes with it", async () => {
  const box = details("old");
  box.open();
  box.type("mine");
  box.close();
  await box.fails();
  box.open();
  box.edit.focus("old");
  box.close();
  assert.equal(box.isSaid(), true, "looking at it changes nothing");
  box.open();
  box.type("old");
  box.close();
  assert.equal(box.isSaid(), false);
  const other = details("old");
  other.open();
  other.type("mine");
  other.arrive("theirs");
  other.close();
  assert.deepEqual([other.told, other.isSaid()], [[CHANGED], true]);
  other.open();
  other.type("old");
  other.close();
  assert.deepEqual([other.edit.get(), other.isSaid()], [null, false], "also when nothing is kept");
});

test("the message gives the reason of now, and doesn't come back once it is closed", () => {
  const undo = () => undefined;
  const said = notSaved("wrk_1", `Not saved. ${CHANGED}`)(notSaved("wrk_2", "Two isn't saved.")({ text: "Moved.", undo }));
  assert.deepEqual(stillNotSaved("wrk_1", "Not saved.")(said), { text: "Moved.", undo, unsaved: [{ about: "wrk_2", text: "Two isn't saved." }, { about: "wrk_1", text: "Not saved." }] });
  assert.equal(stillNotSaved("wrk_2", "Two isn't saved.")(said), said, "nothing new to say");
  assert.equal(stillNotSaved("wrk_3", "Not saved.")(said), said);
  assert.equal(stillNotSaved("wrk_1", "Not saved.")(null), null);
});

test("closing the tab asks only while a text isn't saved, and never after signing out", async () => {
  forgetEdits();
  const heard = new Set<unknown>();
  const tab = new (class extends EventTarget {
    addEventListener(name: string, hear: EventListener) {
      heard.add(hear);
      super.addEventListener(name, hear);
    }
    removeEventListener(name: string, hear: EventListener) {
      heard.delete(hear);
      super.removeEventListener(name, hear);
    }
  })();
  const asks = () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const stop = warnOfUnsaved(tab);
  const box = details("old");
  box.open();
  box.edit.focus("old");
  assert.deepEqual([asks(), heard.size], [false, 0], "only looked at");
  box.type("mine");
  assert.deepEqual([asks(), heard.size], [true, 1]);
  box.close();
  assert.equal(asks(), true, "on its way");
  await box.fails();
  assert.equal(asks(), true, "not saved");
  box.open();
  box.type("old");
  assert.equal(asks(), false, "taken back");
  box.type("mine");
  box.blur();
  await box.saves();
  assert.deepEqual([asks(), heard.size, hasUnsaved()], [false, 0, false], "saved");
  const [one, two] = [details("old"), details("old")];
  for (const each of [one, two]) {
    each.open();
    each.type("mine");
  }
  assert.equal(heard.size, 1, "one for all of them");
  one.type("old");
  assert.equal(asks(), true, "the other one is left");
  forgetEdits(); // Signing out leaves the page right after this.
  assert.deepEqual([asks(), heard.size], [false, 0]);
  two.type("mine");
  stop();
  assert.equal(heard.size, 0);
  two.type("mine, longer");
  assert.equal(heard.size, 0, "it has stopped");
  forgetEdits();
});

/** A title on its way, and what the server answers. */
const adding = { address: "", column: "Next", given: {}, onSaved() {}, onFailed() {}, onFine() {} };

test("everything that was typed and isn't saved is named, whichever box it is in", async () => {
  forgetTyped();
  assert.deepEqual([hasUnsaved(), unsavedWords()], [false, ""]);
  draftOf("wrk_a").set("  ");
  assert.deepEqual([hasUnsaved(), unsavedWords()], [false, ""], "spaces aren't a comment");
  draftOf("wrk_a").set("A comment");
  assert.deepEqual([hasUnsaved(), unsavedWords()], [true, "Not saved yet: a comment."]);
  draftOf("wrk_b").set("Another");
  const box = details("old");
  box.open();
  box.type("mine");
  assert.equal(unsavedWords(), "Not saved yet: 2 comments and a ticket's details.");
  renameOf("col_words").open("Next", "t1");
  assert.equal(unsavedWords(), "Not saved yet: 2 comments and a ticket's details.", "a name that is only looked at");
  renameOf("col_words").type("Soon");
  boxOf("team/words next").type("A title");
  assert.equal(unsavedWords(), "Not saved yet: 2 comments, a ticket's details, a new ticket and a column's name.");
  const close = holdForm();
  assert.equal(unsavedWords(), "Not saved yet: 2 comments, a ticket's details, a new ticket, a column's name and an open form.");
  forgetTyped();
  assert.equal(unsavedWords(), "Not saved yet: an open form.", "the form is still there");
  close();
  assert.equal(hasUnsaved(), false);
});

test("what is on its way counts, and is said to be, as it can be saved in spite of leaving", async () => {
  forgetTyped();
  const answers: (() => void)[] = [];
  const box = boxOf("team/sent next");
  const page = { ...adding, post: (title: string, id: string) => new Promise<any>((done) => answers.push(() => done({ id, title }))) };
  const add = (title: string) => {
    box.type(title);
    box.add(page);
  };
  add("one");
  await soon();
  assert.equal(unsavedWords(), "Not saved yet: a new ticket. It is on its way now, so it may still be saved.");
  add("two");
  assert.equal(unsavedWords(), "Not saved yet: 2 new tickets. Some of this is on its way now, so it may still be saved.", "one after the other");
  let heard = 0;
  const stop = onUnsaved(() => heard++);
  answers.shift()!();
  await soon();
  answers.shift()!();
  await soon();
  assert.deepEqual([unsavedWords(), heard > 0], ["", true], "saved meanwhile");
  stop();
  const details1 = details("old");
  details1.open();
  details1.type("mine");
  details1.close();
  assert.equal(unsavedWords(), "Not saved yet: a ticket's details. It is on its way now, so it may still be saved.");
  forgetTyped();
  assert.equal(unsavedWords(), "");
});

test("discarding sends none of the titles that still wait", async () => {
  forgetTyped();
  const sent: string[] = [];
  const answers: (() => void)[] = [];
  const box = boxOf("team/queue next");
  for (const title of ["one", "two"]) {
    box.type(title);
    box.add({ ...adding, post: (title: string, id: string) => new Promise<any>((done) => (sent.push(title), answers.push(() => done({ id, title })))) });
  }
  await soon();
  forgetTyped();
  answers.shift()!();
  await soon();
  assert.deepEqual([sent, hasUnsaved()], [["one"], false]);
});

test("a page whose board or repo is gone stays while something typed isn't saved", () => {
  const now = (isGone: boolean, isShown: boolean, isUnsaved: boolean) => goesAway({ isGone, isShown, isUnsaved });
  assert.deepEqual([now(true, true, true), now(true, true, false)], [false, true]);
  assert.equal(now(true, false, true), true, "it had nothing on screen to keep");
  assert.deepEqual([now(false, true, true), now(false, false, false)], [false, false]);
});

test("a page that stays says why: it was deleted, or its workspace isn't the open one any more", () => {
  assert.deepEqual(goneWords("board", false), ["This board doesn't exist any more.", "It stays open so that what you typed isn't lost."]);
  assert.deepEqual(goneWords("repo", true), ["You changed the workspace in another tab.", "This repo stays open so that what you typed isn't lost."]);
});

test("details of a ticket that is gone hold no page once they are discarded, and nothing says any more that they aren't saved", async () => {
  forgetTyped();
  const box = details("old", "wrk_gone");
  box.open();
  box.type("mine");
  box.close();
  await box.fails();
  assert.equal(hasUnsaved(), true, "no box shows it any more");
  forgetTyped();
  assert.deepEqual([hasUnsaved(), box.edit.get()], [false, null]);
  const said = notSaved("details wrk_gone", "Not saved.")({ text: "Moved ENG-4 to Next.", isSaving: true });
  assert.deepEqual(withoutUnsaved(said), { text: "Moved ENG-4 to Next.", isSaving: true });
  assert.equal(withoutUnsaved(notSaved("details wrk_gone", "Not saved.")(null)), null);
  assert.equal(withoutUnsaved(null), null);
});

test("closing the tab asks for a comment that isn't sent and for an open form, and not after that", async () => {
  forgetTyped();
  const tab = new EventTarget();
  const asks = () => !tab.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const stop = warnOfUnsaved(tab);
  const draft = draftOf("wrk_tab");
  draft.set("A comment");
  assert.equal(asks(), true);
  let sent = () => {};
  const sending = draft.send(() => new Promise<void>((done) => (sent = done)));
  assert.equal(asks(), true, "on its way");
  sent();
  await sending;
  assert.equal(asks(), false, "sent");
  const close = holdForm();
  assert.equal(asks(), true);
  close();
  assert.equal(asks(), false);
  stop();
});

test("what is typed in any dialog is waited for", () => {
  const page = globalThis as unknown as Record<string, unknown>;
  let isOpen = true;
  let watched: unknown = null;
  let change = () => {};
  page.document = { body: "the body", querySelector: (what: string) => (what === "dialog[open]" && isOpen ? {} : null) };
  page.MutationObserver = class {
    constructor(hear: () => void) {
      change = hear;
    }
    observe(what: unknown) {
      watched = what;
    }
    disconnect() {
      watched = null;
    }
  };
  let went = 0;
  whenNoDialog(() => went++);
  change();
  assert.deepEqual([went, watched], [0, "the body"]);
  isOpen = false;
  change();
  assert.deepEqual([went, watched], [1, null]);
  whenNoDialog(() => went++);
  assert.equal(went, 2, "at once without a dialog");
  isOpen = true;
  whenNoDialog(() => went++)();
  assert.deepEqual([went, watched], [2, null], "stopped");
});

test("only a hidden column that was shown just now is scrolled to", () => {
  assert.equal(newlyOpened(["a", "b"], ["a", "b"]), null, "the board came back with them");
  assert.equal(newlyOpened(["a"], ["a", "b"]), "b");
  assert.equal(newlyOpened(["a", "b"], ["a"]), null);
  assert.equal(newlyOpened([], ["a"]), "a");
});

test("the address for a sign-in email leaves out what was typed in Find", () => {
  const login = (next: string) => `https://versolle.com/login?next=${encodeURIComponent(next)}`;
  assert.equal(withoutFind(login("/app/team/ENG?find=secret+plan&assignee=u1&ticket=ENG-4")), login("/app/team/ENG?assignee=u1&ticket=ENG-4"));
  assert.equal(withoutFind(login("/app/team/ENG?find=secret")), login("/app/team/ENG"));
  assert.equal(withoutFind(login("/app/connect")), login("/app/connect"));
  assert.equal(withoutFind("https://versolle.com/login"), "https://versolle.com/login");
});

test("the sign-in page's own address loses what was typed in Find, and keeps the rest of its step", () => {
  const at = (search: string) => {
    const calls: unknown[][] = [];
    dropFind({ location: { href: `https://versolle.com/login${search}` }, history: { state: { idx: 3 }, replaceState: (...call: unknown[]) => void calls.push(call) } });
    return calls;
  };
  const next = (path: string) => `?next=${encodeURIComponent(path)}`;
  assert.deepEqual(at(next("/app/team/ENG?find=secret&type=issue")), [[{ idx: 3 }, "", `https://versolle.com/login${next("/app/team/ENG?type=issue")}`]]);
  assert.deepEqual([at(next("/app/team/ENG?type=issue")), at("")], [[], []]);
});

const items = new Map<string, string>();
const spot = { left: 1, top: 0, opened: [], columns: {} };
function useStorage() {
  items.clear();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) },
  });
}

test("wiping the workspace lets go of what was typed for it, and the page goes on", async () => {
  useStorage();
  const box = details("old");
  box.open();
  box.type("mine");
  box.close(); // Its save is on its way.
  draftOf("wrk_wiped").set("A comment");
  boxOf("team/t1 next").type("A title");
  renameOf("col_1").open("Next", "t1");
  renameOf("col_1").type("Soon");
  keepSpot("/app/team/ENG?find=secret", spot);
  assert.equal(hasUnsaved(), true);
  forgetWiped();
  await box.fails();
  assert.deepEqual([hasUnsaved(), draftOf("wrk_wiped").get(), box.edit.get(), box.told, items.size], [false, "", null, [], 0]);
  keepSpot("/app/team/ENG", spot);
  assert.deepEqual(spotAt("/app/team/ENG"), spot, "places on the empty board are kept again");
});

// Last: the page is over after this.
test("signing out, switching and joining leave no board's place and no typed text, also when the page is left after it", () => {
  useStorage();
  keepSpot("/app/team/ENG?find=secret", spot);
  assert.deepEqual(spotAt("/app/team/ENG?find=secret"), spot);
  draftOf("wrk_left").set("A comment");
  forgetAll();
  keepSpot("/app/team/ENG?find=secret", spot);
  assert.deepEqual([items.size, draftOf("wrk_left").get()], [0, ""]);
});
