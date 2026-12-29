// A ticket on the board. Everything it shows comes in as plain values, so that it's only drawn again when one changes.
import { Ban, Bot, CircleDot, CircleQuestionMark, Lightbulb, Minus, ShieldCheck, Sparkles, SquareCheck } from "lucide-react";
import { memo } from "react";
import { Link } from "react-router";
import { capitalize, cardName, initials, stateWords, workPath } from "../logic";
import type { CardState, Card as Ticket } from "../types";

const types = { task: SquareCheck, issue: CircleDot, idea: Lightbulb, feature: Sparkles };

function TypeIcon({ type }: { type: string }) {
  const Icon = types[type as keyof typeof types] ?? SquareCheck;
  return <span title={capitalize(type)}><Icon className="size-3.5" /></span>;
}

const bars = { low: 1, medium: 2, high: 3 };

/** One to three bars, or a filled square with a "!" for urgent. */
function PriorityMark({ priority }: { priority: string }) {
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

type Props = {
  card: Ticket;
  /** The assignee's name. */
  person?: string;
  repo?: string;
  /** For how long ago an agent claimed it. The same for every card that doesn't say so. */
  now: number;
  /** Its copy is under the pointer. */
  lifted: boolean;
};

// The browser works through everything that is clipped, or that has an opacity, for each frame in which a card is dragged.
// With an icon or two of that kind on each of hundreds of cards, a slow computer misses frames.
const unclipped = "[&_svg]:overflow-visible";

/** A link to the ticket, that can be dragged. Its label has what the marks say, so nothing inside is read out. */
export const Card = memo(function Card({ card, person, repo, now, lifted }: Props) {
  return (
    <Link
      to={workPath(card)}
      draggable={false}
      data-card={card.id}
      aria-label={cardName(card, { person, repo }, now)}
      className={`${unclipped} grid min-w-0 cursor-pointer gap-1.5 rounded-lg border border-line bg-raised px-3 py-2.5 select-none [-webkit-touch-callout:none] [-webkit-user-drag:none] transition-colors hover:border-faint focus-visible:-outline-offset-2 ${lifted ? "opacity-35" : ""}`}
    >
      <span className="flex min-h-5 items-center gap-1.5 text-xs text-faint">
        <TypeIcon type={card.type} />
        <span className="mr-auto whitespace-nowrap">{card.number}</span>
        {card.priority && <span className="text-muted"><PriorityMark priority={card.priority} /></span>}
        {person && <Avatar name={person} />}
      </span>
      <span className="line-clamp-3 text-sm leading-snug font-medium wrap-anywhere">{card.title}</span>
      {repo && <span className="truncate text-xs text-faint">{repo}</span>}
      {card.state && <StateLine state={card.state} now={now} />}
    </Link>
  );
});
