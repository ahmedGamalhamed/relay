// What someone types over the details of a ticket, from the first letter until it is saved. It is kept outside the box, as a
// save can end after the person went to another ticket, or came back. Only text that was typed since the last try is sent by
// itself, and never over a text that the person hasn't seen. Only in memory, as in `drafts.ts`.

/** Why a text isn't saved, besides that saving failed. */
export const CHANGED = "The saved details have changed since.";
export const REACHED = "An earlier change of yours was saved after all.";

export type Edit = {
  text: string;
  /** What was saved when the text was begun, or saved last. */
  base: string;
  /** What the server has, as far as this page knows. */
  server: string;
  /** What was sent and isn't known to be saved. After a lost answer the server can have it. */
  sent: string | null;
  isSending: boolean;
  isFocused: boolean;
  /** Typed since the last try to save. */
  isTyped: boolean;
  isSaved: boolean;
  /** Why the last try didn't work. `whyNot` has it in full. */
  problem: string | null;
  /** The person heard of the problem after leaving. */
  isTold: boolean;
};

type Page = {
  save: (text: string) => Promise<unknown>;
  onSaved: () => void;
  /** The box is gone, so the problem has to be said somewhere else. */
  onFailed: (problem: string) => void;
  /** The box is gone, and nothing in it is unsaved. */
  onFine: () => void;
};

const edits = new Map<string, Edit>();
const boxes = new Map<string, number>(); // How many boxes show the ticket.
const listeners = new Set<() => void>();

export function onEdit(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}

export function forgetEdits() {
  edits.clear();
  listeners.forEach((hear) => hear());
}

/** Typed, or on its way. */
const isUnsaved = ({ text, base, isSending }: Edit) => text !== base || isSending;
export const hasUnsaved = () => [...edits.values()].some(isUnsaved);

/** Has the browser ask before the tab goes, only while something would be lost with it. */
export function warnOfUnsaved(tab: EventTarget) {
  const stay = (event: Event) => event.preventDefault();
  const look = () => (hasUnsaved() ? tab.addEventListener("beforeunload", stay) : tab.removeEventListener("beforeunload", stay));
  look();
  const stop = onEdit(look);
  return () => {
    stop();
    tab.removeEventListener("beforeunload", stay);
  };
}

/** Whether the person has to see what is saved now, to choose between that and their own. */
export const showsSaved = ({ problem, server, base }: Edit) => problem !== null && (server !== base || problem === REACHED);

/** Why the text isn't saved, for the person. Null when nothing went wrong, and empty when nothing is in the way any more. */
export function whyNot(edit: Edit | null): string | null {
  if (!edit || edit.problem === null) return null;
  return [edit.problem !== CHANGED && edit.problem, edit.server !== edit.base && CHANGED].filter(Boolean).join(" ");
}

const begin = (saved: string): Edit => ({ text: saved, base: saved, server: saved, sent: null, isSending: false, isFocused: false, isTyped: false, isSaved: false, problem: null, isTold: false });

export function editOf(ticketId: string) {
  const get = () => edits.get(ticketId) ?? null;
  function put(edit: Edit | null) {
    if (edit) edits.set(ticketId, edit);
    else edits.delete(ticketId);
    listeners.forEach((hear) => hear());
  }
  const change = (what: Partial<Edit>) => put({ ...get()!, ...what });
  const isShown = () => (boxes.get(ticketId) ?? 0) > 0;

  /** Once nobody looks: says a problem that is new, or that there is none any more, and keeps only what isn't saved. */
  function settle(page: Page) {
    if (isShown()) return;
    const edit = get();
    if (edit?.problem && !edit.isTold) {
      change({ isTold: true });
      page.onFailed(whyNot(edit)!);
    } else if (!edit || !isUnsaved(edit)) {
      if (edit?.sent === null) put(null);
      page.onFine();
    }
  }

  async function send(page: Page) {
    const { text, server: before } = get()!;
    change({ sent: text, isSending: true, isTyped: false, isSaved: false, problem: null, isTold: false });
    let problem: string | null = null;
    try {
      await page.save(text);
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : "Something went wrong. Try again.";
    }
    const now = get();
    if (!now) return; // Signed out meanwhile.
    if (problem !== null && now.server !== text) change({ isSending: false, problem });
    else {
      // What came from the server during the save can be older or newer than it. Loading again tells.
      const isKnown = now.server === before || now.server === text;
      change({ isSending: false, sent: null, base: text, server: isKnown ? text : now.server, isSaved: now.text === text, problem: null });
      if (!isKnown && now.text === text && !now.isFocused) put(null);
      page.onSaved();
    }
    if (get()?.isTyped && !get()!.isFocused) leave(page); // It was left while this one was on its way.
    settle(page);
  }

  function leave(page: Page) {
    const edit = get();
    if (!edit) return;
    change({ isFocused: false });
    if (edit.isSending) {
      if (edit.text === edit.sent) change({ isTyped: false });
    } else if (edit.text === edit.base) {
      // Nothing typed, or taken back. Sending it would put it over an edit that arrived meanwhile.
      if (edit.server === edit.base) change({ isTyped: false, problem: null });
      else put(null);
    } else if (!edit.isTyped) return;
    else if (edit.server !== edit.base) change({ isTyped: false, problem: CHANGED, isTold: false });
    else void send(page);
  }

  return {
    get,
    /** A box shows the ticket, whose details are `saved`. */
    open(saved: string) {
      boxes.set(ticketId, (boxes.get(ticketId) ?? 0) + 1);
      this.arrived(saved);
    },
    close(page: Page) {
      boxes.set(ticketId, boxes.get(ticketId)! - 1);
      leave(page);
      settle(page);
    },
    focus: (saved: string) => put({ ...(get() ?? begin(saved)), isFocused: true }),
    type: (text: string, saved: string) => put({ ...(get() ?? begin(saved)), text, isTyped: true, isSaved: false }),
    /** The page has loaded this. */
    arrived(server: string) {
      const edit = get();
      if (!edit || edit.server === server) return;
      const { text, base, sent, isSending, isTyped, isFocused, problem } = edit;
      if (server === text) change({ base: server, server, problem: null, ...(!isSending && { sent: null, isTyped: false, isSaved: sent === text }) });
      else if (server === sent) change({ base: server, server, ...(!isSending && { sent: null, ...(!isTyped && { problem: REACHED, isTold: false }) }) });
      else if (text === base && !isSending && !isFocused) put(null);
      else change({ server, ...(problem !== null && server !== base && { isTold: false }) });
    },
    /** The person left the box. */
    leave,
    /** Also over what somebody else saved: the person has seen that. */
    tryAgain(page: Page) {
      if (get() && !get()!.isSending) void send(page);
    },
    /** Lets go of the text. */
    useSaved: () => put({ ...begin(get()!.server), isFocused: get()!.isFocused }),
  };
}
