// New names for columns, from "Rename" until they are saved. They are kept outside their fields, as a field can go from the
// screen in the middle: with another layout, a narrower window, a hidden column that is closed again, or another page. What
// was typed by then is saved, and when that doesn't work the person hears of it. Only in memory, as in `edits.ts`.
import { isMissing } from "../logic.ts";

export type Rename = {
  /** The team whose column it is. */
  teamId: string;
  /** The column's name now, as far as this page knows. */
  old: string;
  /** As typed. */
  name: string;
  isSaving: boolean;
  /** Why the last try didn't work. */
  why: string | null;
  /** What was typed then. Leaving the field doesn't send that again. */
  refused: string | null;
  isOpen: boolean;
  isFocused: boolean;
  /** The person heard of `why` after the field went. */
  isTold: boolean;
  /** The column was deleted, so this can't be saved any more. */
  isLost: boolean;
};

export type RenamePage = {
  save: (name: string) => Promise<unknown>;
  /** The field is gone, so this has to be said somewhere else. */
  onFailed: (text: string) => void;
  /** What was said isn't true any more, or the field says it. */
  onFine: () => void;
};

const renames = new Map<string, Rename>();
const fields = new Map<string, number>(); // How many fields a column has on screen. In another layout, the new one comes as the old one goes.
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((hear) => hear());

export function onRename(hear: () => void) {
  listeners.add(hear);
  return () => void listeners.delete(hear);
}

/** The columns with a field, by their ids. A text, so that it is the same while they are. */
export const openNames = () => [...renames].flatMap(([id, { isOpen }]) => (isOpen ? [id] : [])).join(" ");

export function forgetNames() {
  renames.clear();
  tell();
}

/** An empty name is never saved, so it is the same as none. */
const isTyped = ({ name, old }: Rename) => name.trim() !== "" && name.trim() !== old;
/** Of each name that isn't saved, whether it is on its way. */
export const unsavedNames = () => [...renames.values()].filter((one) => one.isSaving || isTyped(one)).map(({ isSaving }) => isSaving);

export function renameOf(columnId: string) {
  const get = () => renames.get(columnId) ?? null;
  const change = (what: Partial<Rename>) => {
    renames.set(columnId, { ...get()!, ...what });
    tell();
  };
  const isShown = () => (fields.get(columnId) ?? 0) > 0;

  function end(page: RenamePage) {
    renames.delete(columnId);
    tell();
    page.onFine();
  }

  /** Says a problem that no field says. A name that can't be saved any more is let go of with it. */
  function sayWhy(page: RenamePage) {
    const { old, name, why, isTold, isLost } = get()!;
    if (why === null || isShown()) return;
    if (!isTold) {
      change({ isTold: true });
      page.onFailed(`${old} wasn't renamed to “${name.trim()}”. ${why}`);
    }
    if (!isLost) return;
    renames.delete(columnId);
    tell();
  }

  async function send(page: RenamePage) {
    const mine = get()!.name;
    change({ isSaving: true, why: null, refused: null, isTold: false });
    try {
      await page.save(mine.trim());
      if (get()) end(page);
    } catch (cause) {
      if (!get()) return; // Signed out meanwhile.
      change({ isSaving: false, isLost: get()!.isLost || isMissing(cause as { status: number; message: string }), refused: mine, why: cause instanceof Error ? cause.message : "Something went wrong. Try again." });
      sayWhy(page);
    }
  }

  function enter(page: RenamePage) {
    const now = get();
    if (!now || now.isSaving) return;
    if (isTyped(now)) void send(page);
    else end(page);
  }

  function leave(page: RenamePage) {
    const now = get();
    if (!now) return;
    if (now.isFocused) change({ isFocused: false });
    if (now.refused === null || now.name !== now.refused) enter(page);
  }

  return {
    get,
    /** The person chose "Rename". A name that wasn't saved is there again, with the reason. */
    open(name: string, teamId: string) {
      const first: Rename = { teamId, old: name, name, isSaving: false, why: null, refused: null, isOpen: true, isFocused: true, isTold: false, isLost: false };
      renames.set(columnId, { ...first, ...get(), isOpen: true, isFocused: true, isTold: false });
      tell();
    },
    focus: () => get() && !get()!.isFocused && change({ isFocused: true }),
    type: (name: string) => get() && !get()!.isSaving && change({ name }),
    /** Enter: saves, also what was refused before. */
    enter,
    /** The person went on to something else. */
    leave,
    /** Escape: keeps the old name. Too late once the new one is on its way. */
    cancel: (page: RenamePage) => get()?.isSaving || end(page),
    /** Its field is on screen. */
    shown: () => void fields.set(columnId, (fields.get(columnId) ?? 0) + 1),
    /** Its field goes. */
    gone(page: RenamePage) {
      fields.set(columnId, fields.get(columnId)! - 1);
      queueMicrotask(() => {
        if (isShown() || !get()) return;
        change({ isOpen: false });
        leave(page);
        if (get()) sayWhy(page);
      });
    },
    /** The column was deleted. An answer that is still to come settles it. */
    lost(page: RenamePage) {
      const now = get()!;
      if (!now.isSaving && !isTyped(now)) return end(page);
      change({ isLost: true, ...(!now.isSaving && { why: now.why ?? "The column was deleted." }) });
      sayWhy(page);
    },
    /** The page has loaded this name. */
    arrived(old: string, page: RenamePage) {
      const now = get();
      if (!now || now.old === old) return;
      change({ old, ...(now.name === now.old && { name: old }) });
      if (now.why !== null && now.name.trim() === old) end(page); // After a lost answer it was saved after all.
    },
  };
}

/** A team has only these columns now. */
export function dropNames(teamId: string, columnIds: string[], pageOf: (columnId: string) => RenamePage) {
  for (const [id, rename] of [...renames]) if (rename.teamId === teamId && !columnIds.includes(id)) renameOf(id).lost(pageOf(id));
}
