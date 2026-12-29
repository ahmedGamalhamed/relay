// What was typed about a ticket and isn't saved yet, for as long as the tab is open. Only in memory: nobody who uses this
// browser later should find it.

const texts = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((hear) => hear());

/** An empty text is no draft. */
export function draftOf(ticketId: string, what: "comment" | "details" = "comment") {
  const key = `${what} ${ticketId}`;
  return {
    get: () => texts.get(key) ?? "",
    set(text: string) {
      if (text) texts.set(key, text);
      else texts.delete(key);
      changed();
    },
  };
}

/** For a box that shows a draft. Gives what ends it. */
export function onDraft(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}

/** When someone signs out or changes the workspace. The browser can bring the page back as it was with Back. */
export function forgetDrafts() {
  texts.clear();
  changed();
}
