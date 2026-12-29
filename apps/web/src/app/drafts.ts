// Comments that were typed and aren't sent yet, for as long as the tab is open. Only in memory: nobody who uses this browser
// later should find them.
import type { Message } from "./Message";

const texts = new Map<string, string>();
const sending = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((hear) => hear());

/** An empty text is no draft. */
export function draftOf(ticketId: string) {
  const get = () => texts.get(ticketId) ?? "";
  function set(text: string) {
    if (text) texts.set(ticketId, text);
    else texts.delete(ticketId);
    changed();
  }
  return {
    get,
    set,
    isSending: () => sending.has(ticketId),
    /** Resolves to whether there was something to send. It is known here that it is on its way, as the person can leave and come back. */
    async send(post: (text: string) => Promise<unknown>) {
      const text = get();
      if (!text.trim() || sending.has(ticketId)) return false;
      sending.add(ticketId);
      changed();
      try {
        await post(text);
        if (get() === text) set(""); // Not what was typed since.
        return true;
      } finally {
        sending.delete(ticketId);
        changed();
      }
    },
  };
}

/** Adds a problem to the message on screen, if that has an Undo or a problem which must not go. */
export const withProblem = (problem: string) => (old: Message | null): Message =>
  old?.undo || old?.problem ? { ...old, problem: old.problem ? `${old.problem}\n${problem}` : problem } : { problem };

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
