// The rows of a board, and what a drop in one of them changes.
import { PRIORITIES } from "@relay/shared";
import type { Change } from "../../lib/change-request.ts";
import { capitalize, columnOn, type BoardColumn } from "../logic.ts";
import type { Card } from "../types.ts";
import type { Target } from "./drop.ts";
import { choiceName, type Names } from "./filters.ts";
import type { List } from "./moves.ts";
import { neighbours, staysPut } from "./order.ts";
import type { Prefs } from "./prefs.ts";

export type By = Prefs["rows"];
/** `key` is a person's or a repo's id, or a priority. Null is without one. */
export type Row = { key: string | null; name: string; cards: Card[] };
/** With its cells, one for each column. */
export type RowOfCells = Row & { lists: List[] };

/** The row that a card belongs to. */
export function rowKey({ assigneeId, priority, repoId }: Pick<Card, "assigneeId" | "priority" | "repoId">, by: By): string | null {
  return (by === "person" ? assigneeId : by === "priority" ? priority : by === "repo" ? repoId : null) || null;
}

/** What a row is called to remember it by. */
export const rowId = (by: By, key: string | null) => `${by}:${key ?? ""}`;

function rowName(by: By, key: string | null, names: Names): string {
  if (by === "none") return "";
  if (by === "priority") return key === null ? "No priority" : capitalize(key);
  return choiceName(by, key ?? "none", names);
}

const isKnown = (by: By, key: string, { people, repos }: Names) =>
  by === "person" ? people.has(key) : by === "repo" ? repos.has(key) : PRIORITIES.some((one) => one === key);

/**
 * The cards by person, priority or repo, each row's in the order they have here. Without rows it is one, with no name. People
 * and repos go by name, those that are gone after them, and priorities by weight.
 */
export function rowsOf(cards: Card[], by: By, names: Names): Row[] {
  const found = new Map<string | null, Card[]>();
  if (by === "none") found.set(null, cards);
  else for (const card of cards) {
    const key = rowKey(card, by);
    if (!found.has(key)) found.set(key, []);
    found.get(key)!.push(card);
  }
  const group = (key: string | null) => (key === null ? 2 : isKnown(by, key, names) ? 0 : 1);
  const weight = (key: string | null) => PRIORITIES.findIndex((one) => one === key);
  return [...found]
    .map(([key, its]) => ({ key, name: rowName(by, key, names), cards: its }))
    .sort((a, b) => group(a.key) - group(b.key) || (by === "priority" ? weight(a.key) - weight(b.key) : a.name.localeCompare(b.name)) || (String(a.key) < String(b.key) ? -1 : 1));
}

/** The same with a cell for each of these columns. */
export function inRows(lists: List[], by: By, names: Names): RowOfCells[] {
  return rowsOf(lists.flatMap(({ cards }) => cards), by, names).map((row) => ({
    ...row,
    lists: by === "none" ? lists : lists.map(({ column, cards }) => ({ column, row: row.name, cards: cards.filter((card) => rowKey(card, by) === row.key) })),
  }));
}

/** What makes a ticket belong to a row. */
export function rowChange(by: By, key: string | null): Partial<Change> {
  if (by === "person") return { assigneeId: key };
  if (by === "repo") return { repoId: key };
  return by === "priority" && key !== null ? { priority: key } : {};
}

/** Whether a ticket from another row can come here. Not to someone who left, or a repo that was removed, and a priority can't be taken away. */
const canTake = (by: By, key: string | null, names: Names) => (key === null ? by !== "priority" : isKnown(by, key, names));

type Around = {
  columns: BoardColumn[];
  /** The cards of the cell, or of the column, as they are shown. */
  cell: Card[];
  by: By;
  names: Names;
  /** The columns are one team's. Otherwise they are statuses. */
  shared: boolean;
};

/**
 * What dropping a card at a target changes, or null when that is nothing, or isn't possible. Only what is different goes in
 * it. In a cell without other cards any place looks the same: there it keeps its place in its own column, and goes to the
 * top of another one.
 */
export function dropChange(card: Card, { columnId, row, index }: Target, { columns, cell, by, names, shared }: Around): Omit<Change, "ids"> | null {
  const to = columns.find(({ id }) => id === columnId);
  if (!to) return null; // It went while the card was on its way.
  const moves = columnOn(card, columns) !== to;
  const turns = row !== undefined && row !== rowKey(card, by);
  if (turns && !canTake(by, row, names)) return null;
  const moving = new Set([card.id]);
  const beside = index === null ? {} : neighbours(cell, index, moving);
  const at = beside.after || beside.before ? beside : undefined;
  if (!moves && !turns && (!at || staysPut(cell, index!, moving))) return null;
  return {
    ...((moves || at) && (shared ? { columnId, ...(at && { at }) } : { status: to.status })),
    ...(turns && rowChange(by, row)),
  };
}

/** What to say of a ticket that went to a column, `to`, to a row, or to both. */
export function movedWords(name: string, to: string | null, row?: { by: By; key: string | null; names: Names }): string {
  if (!row) return `Moved ${name} to ${to}.`;
  const { by, key, names } = row;
  const its = rowName(by, key, names);
  const [alone, also] = {
    none: ["", ""],
    person: key === null ? [`Unassigned ${name}`, "unassigned it"] : [`Assigned ${name} to ${its}`, `assigned it to ${its}`],
    priority: [`Set the priority of ${name} to ${key}`, `set its priority to ${key}`],
    repo: key === null ? [`Took ${name} out of its repo`, "took it out of its repo"] : [`Changed the repo of ${name} to ${its}`, `changed its repo to ${its}`],
  }[by];
  return to === null ? `${alone}.` : `Moved ${name} to ${to} and ${also}.`;
}
