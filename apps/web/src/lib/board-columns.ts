// The columns that a board shows, and which one a ticket is in. The app uses these too, so nothing here needs the server.
import { COLUMN_NAMES, WORK_STATUSES, type WorkStatus } from "@relay/shared";

/** How many closed tickets come at a time. Their number only grows. */
export const CLOSED_AT_ONCE = 50;

/** A column on a board. For tickets of several teams it is a status, and then that is its id too. */
export type BoardColumn = {
  id: string;
  name: string;
  status: WorkStatus;
  hidden: boolean;
  /** Triage of a team that turned it off. Nothing goes there, but a Worker from before teams can leave a ticket in it. */
  off?: true;
};
const EIGHT: BoardColumn[] = WORK_STATUSES.map((status) => ({ id: status, name: COLUMN_NAMES[status], status, hidden: false }));

/** The columns for a board with tickets of these teams: the team's own when it is one, and else the eight statuses. */
export function boardColumns(teams: { id: string; triage: boolean }[], columns: (BoardColumn & { teamId: string })[]): BoardColumn[] {
  const own = teams.length === 1 ? columns.filter((column) => column.teamId === teams[0].id) : [];
  if (!own.length) return EIGHT;
  return own.map(({ id, name, status, hidden }) => ({ id, name, status, hidden, ...(status === "inbox" && !teams[0].triage && { hidden: true, off: true as const }) }));
}

export type Placed = { status: string; columnId?: string | null };
/** The column a ticket is in, or the first of its status when that column isn't here. */
export function columnOn(item: Placed, columns: BoardColumn[]): BoardColumn | undefined {
  const fits = columns.filter((column) => column.status === item.status);
  return fits.find((column) => column.id === item.columnId) ?? fits[0];
}
