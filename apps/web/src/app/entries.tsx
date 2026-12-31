// Rules, context pages and notes: a card to read, and the popup that adds or edits one.
import { useState, type ReactNode } from "react";
import { Field, Input, Textarea } from "../components/ui/controls";
import FormDialog from "./FormDialog";
import { changedFields } from "./logic";

type Text = { title: string; body: string };

export function EntryCard({ entry, note, children }: { entry: Text; note?: ReactNode; children: ReactNode }) {
  return (
    <article className="min-w-0 rounded-xl border border-line bg-surface p-4">
      <h3 className="text-sm font-medium break-words">{entry.title}</h3>
      {entry.body
        ? <p className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-muted">{entry.body}</p>
        : <p className="mt-1.5 text-sm text-faint">Nothing written yet</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-faint">{note}</p>
        <div className="flex flex-wrap gap-2">{children}</div>
      </div>
    </article>
  );
}

type DialogProps = {
  title: string;
  /** What the text is for, over its box. */
  label: string;
  /** The one being edited. Without it, this adds one. */
  entry?: Text;
  /** Gets both fields for a new one, and only what changed for an edit. */
  save: (change: Record<string, string>, workspaceId: string) => Promise<unknown>;
  onClose: () => void;
};

export function EntryDialog({ title, label, entry, save, onClose }: DialogProps) {
  // As the popup opened. The list can load someone else's edit meanwhile.
  const [before] = useState<Text>({ title: entry?.title ?? "", body: entry?.body ?? "" });
  const [text, setText] = useState(before);
  return (
    <FormDialog
      title={title}
      onClose={onClose}
      save={async (workspaceId) => {
        const now = { title: text.title.trim(), body: text.body };
        if (!now.title) throw new Error("Give it a title.");
        const change = entry ? changedFields(before, now) : now;
        if (change) await save(change, workspaceId);
      }}
    >
      <Field label="Title"><Input required value={text.title} onChange={(event) => setText({ ...text, title: event.target.value })} /></Field>
      <Field label={label}><Textarea className="min-h-48!" value={text.body} onChange={(event) => setText({ ...text, body: event.target.value })} /></Field>
    </FormDialog>
  );
}
