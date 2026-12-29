// A ticket on the board. Everything it shows comes in as plain values, so that it's only drawn again when one changes.
import { Ban, Bot, CircleDot, CircleQuestionMark, Ellipsis, Lightbulb, Minus, ShieldCheck, Sparkles, SquareCheck } from "lucide-react";
import { memo, type ReactNode } from "react";
import { Link } from "react-router";
import { capitalize, cardName, initials, stateWords, workPath } from "../logic";
import type { CardState, Card as Ticket } from "../types";
import type { Shown } from "./prefs";
import { onTicketClick, type OpenTicket } from "./useOpenTicket";

const types = { task: SquareCheck, issue: CircleDot, idea: Lightbulb, feature: Sparkles };

export function TypeIcon({ type }: { type: string }) {
  const Icon = types[type as keyof typeof types] ?? SquareCheck;
  return <span title={capitalize(type)}><Icon className="size-3.5" /></span>;
}

const bars = { low: 1, medium: 2, high: 3 };

/** One to three bars, or a filled square with a "!" for urgent. */
export function PriorityMark({ priority }: { priority: string }) {
  const many = bars[priority as keyof typeof bars];
  return (
    <span title={`${capitalize(priority)} priority`}>
      {many ? (
        <span className="flex size-3.5 items-end gap-[1.5px] px-px pb-0.5">
          {["h-1", "h-[7px]", "h-2.5"].map((height, bar) => <span key={height} className={`w-[2.5px] rounded-[1px] ${height} ${bar < many ? "bg-current" : "bg-current/30"}`} />)}
        </span>
      ) : (
        <svg viewBox="0 0 14 14" className="size-3.5 fill-fg">
          <path fillRule="evenodd" d="M3 1h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Zm3.1 2.5.25 4.2h1.3l.25-4.2ZM7 8.7a.95.95 0 1 0 0 1.9.95.95 0 0 0 0-1.9Z" />
        </svg>
      )}
    </span>
  );
}

export function Avatar({ name }: { name: string }) {
  return <span title={`Assigned to ${name}`} className="flex size-5 items-center justify-center rounded-full bg-fg/10 text-[10px] leading-none font-medium text-fg">{initials(name)}</span>;
}

function stateLook(state: CardState) {
  if (state.kind === "blocked") return { Icon: Ban, icon: "text-bad", text: "text-fg" };
  if (state.kind === "agent") return { Icon: Bot, icon: "text-muted", text: "text-muted" };
  if (state.verdict === "verified") return { Icon: ShieldCheck, icon: "text-ok", text: "text-ok" };
  return { Icon: state.verdict === "none" ? Minus : CircleQuestionMark, icon: "text-faint", text: "text-muted" };
}

export function StateLine({ state, now }: { state: CardState; now: number }) {
  const { Icon, icon, text } = stateLook(state);
  const words = stateWords(state, now);
  return (
    <span title={words} className={`flex min-w-0 items-center gap-1.5 text-xs ${text}`}>
      <Icon className={`size-3.5 shrink-0 ${icon}`} /><span className="truncate">{words}</span>
    </span>
  );
}

export type CardProps = {
  card: Ticket;
  /** The assignee's name, and the repo's, when they are shown. */
  person?: string;
  repo?: string;
  /** What the person wants to see on cards. Always the same list until they change it. */
  show: Shown[];
  /** For how long ago an agent claimed it. The same for every card that doesn't say so. */
  now: number;
  /** Its copy is under the pointer. */
  lifted: boolean;
  /** Tab goes to one card of the whole board, and arrows from there. */
  isStop: boolean;
  isMenuOpen: boolean;
  /** The ticket is open beside the board. */
  isOpen: boolean;
  onOpen: OpenTicket["open"];
  onMenu: (id: string, button: HTMLElement) => void;
};

// The browser works through everything that is clipped, or that has an opacity, for each frame in which a card is dragged.
// With an icon or two of that kind on each of hundreds of cards, a slow computer misses frames.
const unclipped = "[&_svg]:overflow-visible";

// Beside the marks, which make room for it. Its icon is only without a colour until then: an opacity or a clip would cost
// time in every frame of a drag, as above.
const beside = "group-hover:pr-6 group-focus-within:pr-6 max-md:pr-7 any-pointer-coarse:pr-7";
const onDemand = "text-transparent group-hover:text-muted group-focus-within:text-muted max-md:text-muted any-pointer-coarse:text-muted";

type ShellProps = CardProps & {
  /** For the link, and for the button of the menu. */
  className: string;
  menuClass: string;
  children: ReactNode;
};

/**
 * A link to the ticket, that can be dragged, and a button for its menu. The link's label has what the marks say, so nothing
 * inside is read out.
 */
export function TicketShell({ card, person, repo, show, now, isStop, isMenuOpen, isOpen, lifted, onOpen, onMenu, className, menuClass, children }: ShellProps) {
  const shown = { ...card, type: show.includes("type") ? card.type : "", priority: show.includes("priority") ? card.priority : null };
  return (
    <div className="group relative">
      <Link
        to={workPath(card)}
        draggable={false}
        tabIndex={isStop ? 0 : -1}
        data-card={card.id}
        aria-current={isOpen || undefined}
        onClick={(event) => onTicketClick(event, card, onOpen)}
        aria-label={cardName(shown, { person, repo }, now)}
        className={`${unclipped} min-w-0 cursor-pointer select-none [-webkit-touch-callout:none] [-webkit-user-drag:none] transition-colors focus-visible:-outline-offset-2 ${className} ${lifted ? "opacity-35" : ""}`}
      >
        {children}
      </Link>
      <button
        type="button"
        aria-label={`Actions for ${card.number ?? card.title}`}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        tabIndex={isStop ? 0 : -1}
        onClick={(event) => onMenu(card.id, event.currentTarget)}
        className={`${unclipped} absolute flex cursor-pointer items-center justify-center rounded-md transition-colors hover:text-fg focus-visible:-outline-offset-2 ${menuClass} ${isMenuOpen ? "text-fg" : onDemand}`}
      >
        <Ellipsis aria-hidden className="size-4" />
      </button>
    </div>
  );
}

export const Card = memo(function Card(props: CardProps) {
  const { card, person, repo, show, now, isMenuOpen, isOpen } = props;
  return (
    <TicketShell
      {...props}
      className={`grid gap-1.5 rounded-lg border bg-raised px-3 py-2.5 hover:border-faint ${isMenuOpen || isOpen ? "border-faint" : "border-line"}`}
      menuClass="top-1.5 right-1.5 size-7 max-md:top-0 max-md:right-0 max-md:size-11 any-pointer-coarse:top-0 any-pointer-coarse:right-0 any-pointer-coarse:size-11"
    >
      <span className={`flex min-h-5 items-center gap-1.5 text-xs text-faint ${isMenuOpen ? "pr-6" : beside}`}>
        {show.includes("type") && <TypeIcon type={card.type} />}
        <span className="mr-auto whitespace-nowrap">{card.number}</span>
        {card.priority && show.includes("priority") && <span className="text-muted"><PriorityMark priority={card.priority} /></span>}
        {person && <Avatar name={person} />}
      </span>
      <span className="line-clamp-3 text-sm leading-snug font-medium wrap-anywhere">{card.title}</span>
      {repo && <span className="truncate text-xs text-faint">{repo}</span>}
      {card.state && <StateLine state={card.state} now={now} />}
    </TicketShell>
  );
});
