// Whether something that was typed isn't saved yet, whichever box it is in.
import { hasUnsavedTitles, onNew } from "./board/new-tickets.ts";
import { hasUnsavedNames, onRename } from "./board/renames.ts";
import { hasUnsavedEdits, onEdit } from "./edits.ts";

export const hasUnsaved = () => hasUnsavedEdits() || hasUnsavedNames() || hasUnsavedTitles();

/** Has the browser ask before the tab goes, only while something would be lost with it. */
export function warnOfUnsaved(tab: EventTarget) {
  const stay = (event: Event) => event.preventDefault();
  const look = () => (hasUnsaved() ? tab.addEventListener("beforeunload", stay) : tab.removeEventListener("beforeunload", stay));
  look();
  const stops = [onEdit(look), onRename(look), onNew(look)];
  return () => {
    stops.forEach((stop) => stop());
    tab.removeEventListener("beforeunload", stay);
  };
}
