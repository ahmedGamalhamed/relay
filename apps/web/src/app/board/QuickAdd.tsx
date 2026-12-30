// The small card at the top of a column that new tickets are typed in, with those that aren't on the board yet below it.
import { useLayoutEffect, useRef, useSyncExternalStore, type ClipboardEvent, type FocusEvent, type FormEvent, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Button, dimmed } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { useMessage } from "../Message";
import { inPlace } from "../messages";
import { watchPresses } from "../presses";
import type { Card } from "../types";
import { inQuotes, oneLine } from "./adding";
import { boxOf, onNew, type AddPage, type Box, type NewTicket } from "./new-tickets";
import type { Adds } from "./useAdding";

type Props = {
  columnId: string;
  adds: Adds;
  /** The cards below it. A ticket that is among them needs nothing to stand for it. */
  cards: Card[];
  /** It is in the row that its tickets get, so it doesn't have to say so. */
  isInRow?: boolean;
  className?: string;
};

export function QuickAdd(props: Props) {
  const name = props.adds.nameOf(props.columnId);
  const now = useSyncExternalStore(onNew, boxOf(name).get);
  if (!now) return null;
  const tickets = now.tickets.filter(({ id, state }) => state === "failed" || !props.cards.some((card) => card.id === id));
  return now.isOpen || tickets.length ? <Adding key={name} {...props} name={name} now={now} tickets={tickets} /> : null;
}

const buttonSize = "min-h-8 max-md:min-h-11 any-pointer-coarse:min-h-11";

function Adding({ columnId, adds, isInRow = false, className = "", name, now, tickets }: Props & { name: string; now: Box; tickets: NewTicket[] }) {
  const { isOpen, title, row, turn } = now;
  const say = useMessage();
  const box = boxOf(name);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const presses = useRef<ReturnType<typeof watchPresses>>(undefined);
  const pageNow = () => adds.pageOf(columnId, row);
  const latest = useRef(pageNow);
  latest.current = pageNow;

  useLayoutEffect(() => {
    box.shown(latest.current());
    presses.current = watchPresses(window);
    return () => {
      presses.current!.stop();
      box.gone();
    };
  }, []);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input || !box.get()?.isFocused) return;
    const list = root.current!.nextElementSibling;
    if (list?.matches("[data-list][data-scrolls]")) list.scrollTop = 0; // Where the new ones will be.
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [turn]);

  /** What had focus is gone, and the next thing here takes it, or else the button that opens this. */
  function passFocus(opener: HTMLElement | null | undefined) {
    const next = field.current ?? root.current?.querySelector<HTMLElement>("input") ?? opener;
    next?.focus({ preventScroll: true });
  }
  /** The button of its cell, or the one in the column's head: above all rows, the box isn't in one place with that. */
  const opener = () =>
    (root.current!.closest("[data-drop]") ?? root.current!.closest("[data-column]"))?.querySelector<HTMLElement>("[data-add]") ??
    root.current!.closest("[data-scroller]")?.querySelector<HTMLElement>(`[data-add="${CSS.escape(columnId)}"]`);
  function end() {
    const [page, button] = [pageNow(), opener()];
    let typed = "";
    flushSync(() => (typed = box.close()));
    if (typed) say(inPlace({ text: `Discarded ${inQuotes(typed)}.`, undo: () => box.restore(typed, page) }));
    passFocus(button);
  }
  function discard(key: number) {
    const button = opener();
    let gone: NewTicket | undefined;
    flushSync(() => (gone = box.discard(key)));
    if (gone?.title.trim()) say(inPlace({ text: `Discarded ${inQuotes(gone.title)}.`, undo: () => box.putBack(gone!) }));
    passFocus(button);
  }
  function again(event: FormEvent, key: number, { given }: AddPage) {
    event.preventDefault();
    const button = opener();
    flushSync(() => box.again(key, adds.pageOf(columnId, row, given)));
    passFocus(button);
  }
  function add(event: FormEvent) {
    event.preventDefault();
    box.add(pageNow());
    field.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent, key?: number) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation(); // Or the ticket beside the board closes.
    if (key === undefined) end();
    else discard(key);
  }
  /** An empty box goes, but not under the press that left it: the cards below would move away from it. */
  function onBlur({ relatedTarget }: FocusEvent) {
    const isIn = (element: Element | null) => root.current?.contains(element) ?? false;
    if (isIn(relatedTarget as Element | null) || !document.hasFocus()) return;
    box.blur();
    presses.current!.after(() => root.current && !isIn(document.activeElement) && box.leave());
  }
  /** The browser would join pasted lines without a space between them. */
  function onPaste(event: ClipboardEvent<HTMLInputElement>, type: (title: string) => void) {
    const text = event.clipboardData.getData("text/plain");
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const input = event.currentTarget;
    input.setRangeText(oneLine(text.trim()), input.selectionStart!, input.selectionEnd!, "end");
    type(input.value);
  }

  const words = adds.wordsOf(isInRow ? null : row);
  return (
    <div ref={root} data-adding="" role="group" aria-label={`New tickets in ${adds.columnName(columnId)}`} onFocus={() => box.focus()} onBlur={onBlur} className={`grid shrink-0 gap-2 ${className}`}>
      {isOpen && (
        <form onSubmit={add} className="grid gap-2 rounded-lg border border-faint bg-raised p-2">
          <Input
            ref={field}
            aria-label={`Title of a new ticket in ${adds.columnName(columnId)}`}
            placeholder="What needs to happen?"
            autoComplete="off"
            enterKeyHint="done"
            value={title}
            onChange={(event) => box.type(event.target.value)}
            onPaste={(event) => onPaste(event, box.type)}
            onKeyDown={(event) => onKeyDown(event)}
            className="scroll-mt-32 px-2.5 max-md:min-h-11 md:min-h-9"
          />
          <div className="flex items-center gap-1">
            <p className="mr-auto min-w-0 truncate px-1 text-xs text-muted" title={words}>{words}</p>
            <Button kind="quiet" className={`border-transparent text-muted ${buttonSize}`} onClick={end}>Cancel</Button>
            <Button type="submit" aria-disabled={!title.trim()} className={`${buttonSize} ${dimmed}`}>Add</Button>
          </div>
        </form>
      )}
      {tickets.map(({ key, title, state, why, made, page }) => state === "failed" ? (
        <form key={key} onSubmit={(event) => again(event, key, page)} className="grid gap-2 rounded-lg border border-bad/40 bg-raised p-2">
          <Input
            aria-label="Title of a ticket that wasn't added"
            autoComplete="off"
            enterKeyHint="done"
            aria-invalid={why !== null}
            value={title}
            onChange={(event) => box.edit(key, event.target.value)}
            onPaste={(event) => onPaste(event, (title) => box.edit(key, title))}
            onKeyDown={(event) => onKeyDown(event, key)}
            className="px-2.5 max-md:min-h-11 md:min-h-9"
          />
          {why && <p role="alert" className="px-1 text-[13px] wrap-anywhere text-bad">{why}</p>}
          <div className="flex items-center gap-1">
            <p className="mr-auto min-w-0 truncate px-1 text-xs text-muted" title={adds.wordsFor(page.given)}>{adds.wordsFor(page.given)}</p>
            <Button kind="quiet" className={`border-transparent text-muted ${buttonSize}`} onClick={() => discard(key)}>Discard</Button>
            <Button kind="quiet" type="submit" aria-disabled={!title.trim()} className={`${buttonSize} ${dimmed}`}>Try again</Button>
          </div>
        </form>
      ) : (
        <div key={key} className="grid gap-1.5 rounded-lg border border-line bg-raised px-3 py-2.5">
          <span className="flex min-h-5 items-center text-xs text-faint">{made ? made.number : "Saving…"}</span>
          <span className="line-clamp-3 text-sm leading-snug font-medium wrap-anywhere text-muted">{title}</span>
        </div>
      ))}
    </div>
  );
}
