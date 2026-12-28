// What a request to change several tickets, or to take that back, may say.
import { PRIORITIES, WORK_STATUSES, type WorkStatus } from "@relay/shared";
import type { Neighbours } from "./place";
import { assertAllowed } from "./work";

/** The numbers of the tickets that would lose something: a Verified verdict by their move, or a verdict or merge by the change of repo. */
export type Asks = { verified: string[]; repo: string[] };
export type Change = {
  ids: string[]; // 1 to 100, ids or numbers, in the order they should end up
  columnId?: string; // or status, where a board has no team columns
  status?: WorkStatus;
  at?: Neighbours; // only with columnId, or without either to reorder. A finished column has no order, so there it says nothing
  assigneeId?: string | null;
  priority?: string;
  repoId?: string | null;
  agreed?: Asks; // the `asks` that the person was shown and said yes to
};
export type Undo = {
  id: string;
  updatedAt: number; // as the change left it, and so is `place`
  place: number | null;
  before: {
    columnId: string | null;
    at?: Neighbours; // the tickets directly above and below it. Left out when the change left it in its place
    assigneeId: string | null;
    priority: string | null;
    blockedReason?: string | null;
  };
};

const MOST = 100;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readNeighbours(given: unknown): Neighbours | undefined {
  if (given === undefined) return;
  const wrong = !isObject(given) || [given.after, given.before].some((id) => id !== undefined && !isText(id));
  if (wrong) throw new Error("Invalid at: give the id of the ticket above it as after, or of the one below it as before");
  return { after: given.after as string | undefined, before: given.before as string | undefined };
}

function readAgreed(given: unknown): Asks | undefined {
  if (given === undefined) return;
  const isNumbers = (value: unknown) => Array.isArray(value) && value.every(isText);
  if (!isObject(given) || !isNumbers(given.verified) || !isNumbers(given.repo)) throw new Error("Invalid agreed: send back the asks that the person said yes to");
  return { verified: given.verified, repo: given.repo } as Asks;
}

/** What a request asks for, if it can be one. A ticket that is named twice counts once. */
export function readChange(given: unknown): Change {
  if (!isObject(given)) throw new Error("Invalid change: say which tickets and what to change");
  const { ids, columnId, status, assigneeId, priority, repoId, agreed } = given;
  if (!Array.isArray(ids) || !ids.every(isText)) throw new Error("Invalid ids: give a list of tickets");
  const named = [...new Set(ids)];
  if (!named.length || named.length > MOST) throw new Error(`Invalid ids: give 1 to ${MOST} tickets`);
  if (columnId !== undefined && !isText(columnId)) throw new Error("Invalid columnId: it has to be a column's id");
  if (columnId !== undefined && status !== undefined) throw new Error("Invalid change: give a column or a status, not both");
  if (status !== undefined && !WORK_STATUSES.includes(status as WorkStatus)) throw new Error(`Invalid status: ${String(status)}. Use one of ${WORK_STATUSES.join(", ")}`);
  if (priority !== undefined && !PRIORITIES.includes(priority as never)) throw new Error(`Invalid priority: ${String(priority)}. Use one of ${PRIORITIES.join(", ")}`);
  for (const [name, value] of Object.entries({ assigneeId, repoId })) {
    if (value !== undefined && value !== null && typeof value !== "string") throw new Error(`Invalid ${name}: it has to be an id, or null for none`);
  }
  const at = readNeighbours(given.at);
  if (at && status !== undefined) throw new Error("Invalid at: a status has no order. Give a column");
  if ([columnId, status, at, assigneeId, priority, repoId].every((value) => value === undefined)) throw new Error("Invalid change: say what to change");
  return { ids: named, columnId, status, at, assigneeId, priority, repoId, agreed: readAgreed(agreed) } as Change;
}

export function readUndo(given: unknown): Undo[] {
  if (!Array.isArray(given) || !given.length || given.length > MOST) throw new Error(`Invalid undo: give 1 to ${MOST} tickets`);
  const orNull = (value: unknown) => value === null || typeof value === "string";
  const entries = given.map((entry: unknown): Undo => {
    const { id, updatedAt, place, before } = isObject(entry) ? entry : {};
    const isWhole = isText(id) && typeof updatedAt === "number" && (place === null || typeof place === "number") && isObject(before);
    if (!isWhole || ![before.columnId, before.assigneeId, before.priority, before.blockedReason ?? null].every(orNull)) {
      throw new Error("Invalid undo: send back what the change gave");
    }
    assertAllowed("priority", before.priority, PRIORITIES);
    return { id, updatedAt, place, before: { ...(before as Undo["before"]), at: readNeighbours(before.at) } };
  });
  return [...new Map(entries.reverse().map((entry) => [entry.id, entry])).values()].reverse();
}
