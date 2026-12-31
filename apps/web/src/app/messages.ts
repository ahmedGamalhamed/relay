// What a small message has in it, and what a new one does to the one on screen. `Message.tsx` shows it.

export type Message = {
  /** What was done. */
  text?: string;
  /** A smaller thing that was done since. */
  note?: string;
  /** What didn't work, and why. This stays until it is read. */
  problem?: string;
  /** What was typed and isn't saved, by what it is about. This stays until it is read, or saved. */
  unsaved?: { about: string; text: string }[];
  undo?: () => void;
  /** It says what is going on, and stays until that has ended. */
  isSaving?: boolean;
  /** The person closed it, without Undo. */
  onDismiss?: () => void;
};
type Next = (old: Message | null) => Message | null;

export const isUnread = (message: Message | null) => Boolean(message?.problem || message?.unsaved);

/** For something small, such as a copy: it doesn't take away an Undo, or a problem that nobody has read yet. */
export const beside = (message: Message) => (old: Message | null): Message => (old?.undo || old?.isSaving || isUnread(old) ? { ...old, note: message.text ?? message.problem } : message);

/** For the latest change: it goes in place of all that was said, but for what isn't saved. */
export const inPlace = (message: Message | null): Next => (old) => (old?.unsaved ? { ...message, unsaved: old.unsaved } : message);

/** Something that was typed wasn't saved, and its box isn't on screen to say so. */
export const notSaved = (about: string, text: string) => (old: Message | null): Message => ({
  ...(old?.undo || old?.isSaving || isUnread(old) ? old : null),
  unsaved: [...(old?.unsaved ?? []).filter((one) => one.about !== about), { about, text }],
});

/** Says it in other words, if it is still said. */
export const stillNotSaved = (about: string, text: string): Next => (old) => {
  const said = old?.unsaved?.find((one) => one.about === about);
  if (!said || said.text === text) return old;
  return { ...old, unsaved: old!.unsaved!.map((one) => (one === said ? { about, text } : one)) };
};

/** Takes that away again. */
export const isSavedNow = (about: string): Next => (old) => {
  const left = old?.unsaved?.filter((one) => one.about !== about) ?? [];
  if (left.length === (old?.unsaved?.length ?? 0)) return old;
  return left.length ? { ...old, unsaved: left } : withoutUnsaved(old);
};

/** The person discarded all that wasn't saved. */
export const withoutUnsaved: Next = (old) => {
  if (!old?.unsaved) return old;
  const { unsaved: _, ...rest } = old;
  return Object.keys(rest).length ? rest : null;
};
