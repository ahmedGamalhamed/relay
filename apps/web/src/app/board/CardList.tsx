// The board's cards as a plain list, for the List and Issues tabs of a repo.
import { Link } from "react-router";
import { capitalize, workPath } from "../logic";
import { Named, Status } from "../parts";
import type { Card } from "../types";
import { StateLine } from "./Card";

export function CardList({ cards, personOf, empty }: { cards: Card[]; personOf: (card: Card) => string | undefined; empty: string }) {
  if (!cards.length) return <p className="rounded-xl border border-dashed border-line px-4 py-5 text-sm text-faint">{empty}</p>;
  const now = Date.now();
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {cards.map((card) => (
        <li key={card.id}>
          <Link to={workPath(card)} className="flex gap-3 px-4 py-3 transition-colors hover:bg-raised focus-visible:-outline-offset-2">
            <span className="flex h-5 items-center"><Status status={card.status} hideLabel /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium wrap-anywhere"><Named item={card} /></span>
              <span className="mt-0.5 block text-[13px] text-faint">{[capitalize(card.type), card.priority].filter(Boolean).join(" · ")}</span>
              {card.state && <span className="mt-1 block"><StateLine state={card.state} now={now} /></span>}
            </span>
            <span className="hidden max-w-[150px] shrink-0 truncate text-[13px] text-faint sm:block">{personOf(card) ?? "Unassigned"}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
