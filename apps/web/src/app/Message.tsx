// The one place for small messages: what was just done, with Undo, and what didn't work. It is above every screen, and stays
// when the person goes to another one.
import { X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type Dispatch, type FocusEvent, type ReactNode, type SetStateAction } from "react";
import { Button } from "../components/ui/Button";
import { isUndo, keysAreTaken } from "./board/keys";
import { inPlace, isUnread, type Message } from "./messages";

const STAYS = 10_000;

const Say = createContext<Dispatch<SetStateAction<Message | null>>>(() => undefined);
/** Shows a message in place of the one before it. Always the same function. */
export const useMessage = () => useContext(Say);

const Room = createContext<(height: number) => void>(() => undefined);
/** For something that is at the bottom of the screen: how high it is, so that messages show above it. Always the same function. */
export const useRoomBelow = () => useContext(Room);
/** The space around it. */
const AROUND = 20;

export function MessagePlace({ children }: { children: ReactNode }) {
  const [message, say] = useState<Message | null>(null);
  const [below, setBelow] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<Element | null>(null);

  useEffect(() => {
    if (!message || message.isSaving || isUnread(message)) return;
    let timer = setTimeout(function end() {
      if (box.current?.matches(":hover, :focus-within")) timer = setTimeout(end, 1000);
      else say(null);
    }, STAYS);
    return () => clearTimeout(timer);
  }, [message]);

  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onKey.current = (event) => {
    if (!message?.undo || event.defaultPrevented || !isUndo(event) || keysAreTaken(event.target)) return;
    event.preventDefault();
    close(message.undo);
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  function onFocus({ relatedTarget, currentTarget }: FocusEvent) {
    if (!currentTarget.contains(relatedTarget)) cameFrom.current = relatedTarget;
  }
  /** Focus goes back to where it was, unless what was pressed puts it somewhere. */
  function close(then?: () => void, isRead = false) {
    say(isRead ? null : inPlace(null));
    then?.();
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      const from = cameFrom.current;
      (from instanceof HTMLElement && from.isConnected ? from : document.querySelector("main"))?.focus({ preventScroll: true });
    });
  }

  return (
    <Say.Provider value={say}>
      <Room.Provider value={setBelow}>{children}</Room.Provider>
      {/* At the top on a phone, over the header, as a column of cards goes down to the bottom of the screen. */}
      <div role="status" style={{ "--below": `${below && below + AROUND}px` } as CSSProperties} className="pointer-events-none fixed inset-x-2 top-1 z-70 flex justify-center md:inset-x-5 md:top-auto md:bottom-[calc(1.25rem+var(--below))] lg:left-[252px]">
        {message && (
          <div ref={box} onFocus={onFocus} className={`pointer-events-auto flex max-w-[560px] items-center gap-1 rounded-xl border bg-raised py-0.5 pl-4 shadow-lift max-md:w-full ${isUnread(message) ? "border-bad/40" : "border-line"}`}>
            <div className="mr-auto grid min-w-0 gap-1 py-2.5 text-sm wrap-anywhere">
              {message.text && <p>{message.text}</p>}
              {message.note && <p>{message.note}</p>}
              {message.problem && <p className="text-bad">{message.problem}</p>}
              {message.unsaved?.map(({ about, text }) => <p key={about} className="text-bad">{text}</p>)}
            </div>
            {message.undo && <Button kind="quiet" aria-keyshortcuts="Control+Z Meta+Z" className="ml-3 max-md:min-h-11" onClick={() => close(message.undo)}>Undo</Button>}
            <button type="button" aria-label="Dismiss" onClick={() => close(message.onDismiss, true)} className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:text-fg"><X aria-hidden className="size-4" /></button>
          </div>
        )}
      </div>
    </Say.Provider>
  );
}
