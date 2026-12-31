// What a ticket gets that is added in a column of a board.
import { CLOSED_STATUSES, WORK_STATUSES, type Filter } from "@relay/shared";
import { capitalize, columnChange, columnOn, newTicketRepo, newTicketTeam, type BoardColumn } from "../logic.ts";
import type { Card, Me } from "../types.ts";
import { fromFilter, matches, type Given, type Names } from "./filters.ts";
import { rowChange, takesTickets, type By } from "./rows.ts";

/** The row that a ticket is added in, as `rowKey` calls it. */
export type InRow = { by: By; key: string | null };

/** Whether a person adds new work here. A finished ticket is never new, and nothing goes to a Triage that is off. */
export const takesNew = ({ status, off }: Pick<BoardColumn, "status" | "off">) => !off && !CLOSED_STATUSES.includes(status);

/** Without someone who left and a repo that was removed: they can't be given to a ticket. */
export function stillGiven({ assigneeId, repoId, ...given }: Given, names: Names): Given {
  return {
    ...given,
    ...(assigneeId !== undefined && (assigneeId === null || names.people.has(assigneeId)) && { assigneeId }),
    ...(repoId !== undefined && (repoId === null || names.repos.has(repoId)) && { repoId }),
  };
}

/** What the filters and the row say of a new ticket. */
export const givenIn = (filter: Filter, row: InRow | null, names: Names): Given => ({
  ...stillGiven(fromFilter(filter), names),
  ...(row && takesTickets(row.by, row.key, names) && rowChange(row.by, row.key)),
});

/** The column that a title is for, or Backlog when it was deleted since. */
export const columnFor = (id: string, columns: BoardColumn[]): BoardColumn =>
  columns.find((column) => column.id === id) ?? columns.find(({ status }) => status === "backlog") ?? { id: "backlog", name: "Backlog", status: "backlog", hidden: false };

/** The same in words. The rest is what every new ticket gets. */
export const givenWords = ({ type, priority, assigneeId, repoId }: Given, { people, repos }: Names) =>
  [type && type !== "task" && capitalize(type), priority && `${capitalize(priority)} priority`, assigneeId && `for ${people.get(assigneeId)}`, repoId && `in ${repos.get(repoId)}`]
    .filter(Boolean)
    .join(", ");

/** The column that a new ticket starts in from this one. Undefined where nobody adds new work, and for one that isn't known. */
export function startIn(id: string | null, columns: Pick<BoardColumn, "id" | "status">[]): Pick<BoardColumn, "id" | "status"> | undefined {
  const status = WORK_STATUSES.find((one) => one === id); // On a board of several teams a column is a status.
  const column = columns.find((one) => one.id === id) ?? (status && { id: status, status });
  return column && takesNew(column) ? column : undefined;
}

type Around = {
  /** The one that it was typed in, which `me` can have left since. */
  workspaceId: string;
  me: Pick<Me, "repos" | "teams">;
  /** Whose page it is. */
  repoId?: string;
  teamId?: string;
  given: Given;
};

/** What is sent for a title. */
export function newTicket(title: string, column: BoardColumn, { workspaceId, me, repoId, teamId, given }: Around) {
  return {
    workspaceId,
    type: "task",
    ...given,
    title,
    team: teamId ?? newTicketTeam(me, { repoId })?.id,
    repoId: newTicketRepo(me, { repoId, given: given.repoId }),
    status: column.status,
    ...columnChange(column, column),
  };
}

/** What was typed or pasted, as a title has one line. */
export const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ");

/** A title inside a message. */
export const inQuotes = (title: string) => `“${title.trim().length > 60 ? `${title.trim().slice(0, 60).trimEnd()}…` : title.trim()}”`;

/** What a ticket has as soon as it is saved. */
export type Made = Pick<Card, "id" | "number" | "title" | "type" | "priority" | "status" | "columnId" | "assigneeId" | "repoId">;

/** What to say of a ticket once it is saved, which can be hidden from the start: Find can look for another word. */
export function addedWords(ticket: Made, columns: BoardColumn[], filter: Filter): string {
  const isHidden = !matches({ ...ticket, state: null } as Card, filter);
  return `Added ${ticket.number ?? inQuotes(ticket.title)} to ${columnOn(ticket, columns)?.name ?? "the board"}.${isHidden ? " Your filters hide it." : ""}`;
}

/** The id of a ticket that isn't saved yet. The app makes it, so that sending it twice can't make two. */
export const newId = () => `wrk_${crypto.randomUUID()}`;

/** For a form: the same id for as long as the same ticket is sent. What was changed after a try is another one, or the change would be lost. */
export function idsForSame() {
  const ids = new Map<string, string>();
  return (ticket: object) => {
    const text = JSON.stringify(ticket);
    if (!ids.has(text)) ids.set(text, newId());
    return ids.get(text)!;
  };
}
