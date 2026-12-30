// The rows of a board, and what a drop in one of them changes.
import { PRIORITIES } from "@relay/shared";
import type { Change } from "../../lib/change-request.ts";
import { capitalize, columnOn, count, type BoardColumn } from "../logic.ts";
import type { Card } from "../types.ts";
import type { Target } from "./drop.ts";
import { choiceName, type Names } from "./filters.ts";
import type { List } from "./moves.ts";
import { sharedOrder, toPlace } from "./order.ts";
import type { Refused } from "./pending.ts";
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

/** Why a ticket from another row can't come here, if so. */
function refusal(by: By, key: string | null, names: Names): string | null {
  if (key === null) return by === "priority" ? "A priority can't be taken away." : null;
  if (isKnown(by, key, names)) return null;
  return by === "person" ? "That person left the workspace." : by === "repo" ? "That repo was removed." : "There's no such priority.";
}

/** Whether a ticket can come to a row. */
export const takesTickets = (by: By, key: string | null, names: Names) => refusal(by, key, names) === null;

type Around = {
  /** All the board's cards, in the shared order. */
  board: Card[];
  columns: BoardColumn[];
  /** The cards of the cell, or of the column, as they are shown. */
  cell: Card[];
  by: By;
  names: Names;
  /** The columns are one team's. Otherwise they are statuses. */
  shared: boolean;
};

/** The tickets to change, what changes, and those that can't take it. */
export type Drop = { ids: string[]; what: Omit<Change, "ids">; left: Refused[] };

/**
 * What dropping these cards at a target changes, or null when that is nothing, or isn't possible. They keep their shared
 * order, whichever they are given in. Only what is different goes in it, and only the tickets that aren't there already. In a
 * cell without other cards any place looks the same: there they keep their place in their own column, and go to the top of
 * another one.
 */
export function dropChange(ids: string[], { columnId, row, index }: Target, { board, columns, cell, by, names, shared }: Around): Drop | null {
  const to = columns.find(({ id }) => id === columnId);
  if (!to) return null; // It went while the cards were on their way.
  const cards = sharedOrder(ids, board, columns);
  const moves = (card: Card) => columnOn(card, columns) !== to;
  const turns = (card: Card) => row !== undefined && row !== rowKey(card, by);
  const why = row === undefined ? null : refusal(by, row, names);
  const left = why === null ? [] : cards.filter(turns).map(({ id, number, title }) => ({ id, number: number ?? title, why }));
  const going = why === null ? cards : cards.filter((card) => !turns(card));
  const place = index === null ? null : toPlace(cell, index, going.map(({ id }) => id));
  const at = place?.at;
  const sent = at ? going.filter(({ id }) => place!.ids.includes(id)) : going.filter((card) => moves(card) || turns(card));
  if (!sent.length) return null;
  return {
    ids: sent.map(({ id }) => id),
    what: {
      ...((at || sent.some(moves)) && (shared ? { columnId, ...(at && { at }) } : { status: to.status })),
      ...(sent.some(turns) && rowChange(by, row!)),
    },
    left,
  };
}

/** What to say of a ticket that went to a column, `to`, to a row, or to both. `many`: the name stands for several. */
export function movedWords(name: string, to: string | null, row?: { by: By; key: string | null; names: Names }, many = false): string {
  if (!row) return `Moved ${name} to ${to}.`;
  const { by, key, names } = row;
  const value = rowName(by, key, names);
  const [it, its] = many ? ["them", "their"] : ["it", "its"];
  const [alone, also] = {
    none: ["", ""],
    person: key === null ? [`Unassigned ${name}`, `unassigned ${it}`] : [`Assigned ${name} to ${value}`, `assigned ${it} to ${value}`],
    priority: [`Set the priority of ${name} to ${key}`, `set ${its} priority to ${key}`],
    repo: key === null ? [`Took ${name} out of ${its} repo`, `took ${it} out of ${its} repo`] : [`Changed the repo of ${name} to ${value}`, `changed ${its} repo to ${value}`],
  }[by];
  return to === null ? `${alone}.` : `Moved ${name} to ${to} and ${also}.`;
}

/** A ticket's number, or how many tickets it is. */
export const nameOf = (cards: Card[]) => (cards.length === 1 ? (cards[0].number ?? cards[0].title) : count(cards.length, "ticket"));

type Landing = { column: string; /** The column, with the place in it when that says something. */ place: string; row?: { by: By; key: string | null; names: Names } };
/** What to say of tickets, as they were before, that landed in a column and perhaps a row. `there` are the ids of those that were in that column already. */
export function landedWords(done: Card[], there: Set<string>, { column, place, row }: Landing): string {
  const [many, came] = [done.length > 1, done.filter(({ id }) => !there.has(id))];
  if (came.length === done.length) return movedWords(nameOf(done), place, row, many);
  if (!came.length) return row || !many ? movedWords(nameOf(done), row ? null : place, row, many) : `Moved ${nameOf(done)} within ${column}.`;
  const turned = row ? done.filter((card) => rowKey(card, row.by) !== row.key) : [];
  if (turned.length === came.length && came.every((card) => turned.includes(card))) return movedWords(nameOf(came), column, row, came.length > 1);
  const rest = done.length - came.length;
  if (!turned.length) return `Moved ${nameOf(came)} to ${column} and ${came.length > 1 ? rest : count(rest, "ticket")} within it.`;
  const those = turned.length > 1 && came.every((card) => turned.includes(card)) ? came.length : nameOf(came);
  return `${movedWords(nameOf(turned), null, row, turned.length > 1).slice(0, -1)} and moved ${those} to ${column}.`;
}

/** What takes focus for a card that isn't drawn: the name of its collapsed row, by `rowId`, or of its hidden column. `shown` are ids of columns. */
export function standIn(card: Card | undefined, { columns, shown, by, isAlone }: { columns: BoardColumn[]; shown: string[]; by: By; isAlone: boolean }): { row: string } | { column: string } | null {
  const its = card && columnOn(card, columns);
  if (!its || isAlone) return null; // On a phone the person stays in their column.
  return shown.includes(its.id) ? { row: rowId(by, rowKey(card, by)) } : { column: its.id };
}
