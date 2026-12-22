import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

/** The browser's own dialog, which holds focus and closes with Escape. */
export default function Dialog({ title, onClose, side, children }: { title: string; onClose: () => void; side?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // The browser starts on the first button, which is Close. Start on the first field instead.
    dialog.querySelector<HTMLElement>("form input, form textarea, input[type=search]")?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className={`border-line bg-surface text-fg shadow-lift backdrop:bg-black/60 ${side
        ? "m-0 h-dvh max-h-none w-[280px] max-w-[85vw] border-r"
        : "mx-auto mt-[12vh] mb-auto max-h-[76vh] w-[560px] max-w-[calc(100vw-32px)] rounded-xl border"}`}
    >
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id={id} className="min-w-0 text-base font-medium break-words">{title}</h2>
          <button type="button" aria-label="Close" onClick={() => ref.current?.close()} className="-m-2 flex size-10 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg"><X aria-hidden className="size-4" /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
