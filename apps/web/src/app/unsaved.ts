// Whether something that was typed isn't saved yet, whichever box it is in, and what to call it.
import { onNew, unsavedTitles } from "./board/new-tickets.ts";
import { onRename, unsavedNames } from "./board/renames.ts";
import { onDraft, unsentDrafts } from "./drafts.ts";
import { onEdit, unsavedEdits } from "./edits.ts";

const forms = new Set<object>(); // The open dialogs with something typed in them, which keep it themselves.
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((hear) => hear());

/** For a dialog, from the first letter typed in it. Gives what ends it. */
export function holdForm() {
  const form = {};
  forms.add(form);
  tell();
  return () => {
    forms.delete(form);
    tell();
  };
}

/** Each gives one answer for each text: whether it is on its way to the server. */
const kinds: { texts: () => boolean[]; one: string; many: string }[] = [
  { texts: unsentDrafts, one: "a comment", many: "comments" },
  { texts: unsavedEdits, one: "a ticket's details", many: "tickets' details" },
  { texts: unsavedTitles, one: "a new ticket", many: "new tickets" },
  { texts: unsavedNames, one: "a column's name", many: "column names" },
  { texts: () => [...forms].map(() => false), one: "an open form", many: "open forms" },
];

export const hasUnsaved = () => kinds.some(({ texts }) => texts().length > 0);

/** Hears of every change to any of it. Gives what ends that. */
export function onUnsaved(hear: () => void) {
  listeners.add(hear);
  const stops = [onEdit(hear), onRename(hear), onNew(hear), onDraft(hear), () => void listeners.delete(hear)];
  return () => stops.forEach((stop) => stop());
}

/** What would be lost, for the person. Empty when nothing would. */
export function unsavedWords(): string {
  const names = kinds.flatMap(({ texts, one, many }) => {
    const { length } = texts();
    return length > 1 ? `${length} ${many}` : length ? one : [];
  });
  if (!names.length) return "";
  const last = names.pop();
  const sending = kinds.flatMap(({ texts }) => texts());
  const saving = sending.some(Boolean) ? ` ${sending.every(Boolean) ? "It" : "Some of this"} is on its way now, so it may still be saved.` : "";
  return `Not saved yet: ${names.length ? `${names.join(", ")} and ` : ""}${last}.${saving}`;
}

/** Whether a page goes once what it shows was deleted. It stays while something that was typed would go with it. */
export const goesAway = ({ isGone, isShown, isUnsaved }: { isGone: boolean; isShown: boolean; isUnsaved: boolean }) => isGone && !(isShown && isUnsaved);

/** Why a page that stays isn't found. `isElsewhere`: its workspace isn't the one that is open now. */
export const goneWords = (what: "board" | "repo", isElsewhere: boolean): [why: string, stays: string] =>
  isElsewhere
    ? ["You changed the workspace in another tab.", `This ${what} stays open so that what you typed isn't lost.`]
    : [`This ${what} doesn't exist any more.`, "It stays open so that what you typed isn't lost."];

/** Has the browser ask before the tab goes, only while something would be lost with it. */
export function warnOfUnsaved(tab: EventTarget) {
  const stay = (event: Event) => event.preventDefault();
  const look = () => (hasUnsaved() ? tab.addEventListener("beforeunload", stay) : tab.removeEventListener("beforeunload", stay));
  look();
  const stop = onUnsaved(look);
  return () => {
    stop();
    tab.removeEventListener("beforeunload", stay);
  };
}
