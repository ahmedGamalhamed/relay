import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

type Props = {
  title: string;
  onClose: () => void;
  side?: boolean;
  /** Clicking outside doesn't close it, because that would lose something. */
  keep?: boolean;
  /** Nothing closes it. */
  busy?: boolean;
  children: ReactNode;
};

/** The browser's own dialog, which holds focus and closes with Escape. */
export default function Dialog({ title, onClose, side, keep, busy, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    const opener = document.activeElement;
    dialog.showModal();
    // The browser starts on the first button, which is Close. Start on the first field instead.
    dialog.querySelector<HTMLElement>("form input, form textarea, form select, input[type=search], [data-first] button")?.focus();
    // The browser gives focus back only when the dialog closes, and saving takes it off the page without closing it.
    return () => {
      if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      // For Escape. The browser sends this a moment after closing, and a click made in between would be lost, so
      // everything else calls onClose itself.
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        // A press on the dialog's own scrollbar also has the dialog as its target, so check where it was.
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) return;
        event.preventDefault(); // Or the press moves focus, away from the field or from the button it goes back to.
        if (!keep && !busy) onClose();
      }}
      className={`border-line bg-surface text-fg shadow-lift backdrop:bg-black/60 ${side
        ? "m-0 h-dvh max-h-none w-[280px] max-w-[85vw] border-r"
        : "mx-auto mt-[12vh] mb-auto max-h-[76vh] w-[560px] max-w-[calc(100vw-32px)] rounded-xl border"}`}
    >
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id={id} className="min-w-0 text-base font-medium break-words">{title}</h2>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="-m-2.5 flex size-11 cursor-pointer md:-m-2 md:size-10 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg"><X aria-hidden className="size-4" /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
