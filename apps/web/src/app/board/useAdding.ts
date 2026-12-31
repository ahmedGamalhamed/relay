// What the small cards for new tickets need from the board that they are on.
import type { Filter } from "@relay/shared";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { api, ApiError, useWorkspace } from "../api";
import type { BoardColumn } from "../logic";
import { useMessage } from "../Message";
import { beside, isSavedNow, notSaved } from "../messages";
import { addedWords, columnFor, givenIn, givenWords, newTicket, stillGiven, type InRow, type Made } from "./adding";
import type { Given, Names } from "./filters";
import { boxOf, moveBoxes, type AddPage } from "./new-tickets";
import { SAVE_LIMIT } from "./useBoard";

type Options = {
  columns: BoardColumn[];
  /** Whose board it is, by its own word: the page around it and `me` can be of another workspace for a moment. */
  workspaceId: string;
  repoId?: string;
  teamId?: string;
  /** What the board is narrowed to, as it shows. */
  filter: Filter;
  names: Names;
  /** As the server is asked for this board. */
  address: string;
  reload: () => Promise<void>;
};

/** The same object until something changes that the cards show. */
export type Adds = ReturnType<typeof useAdding>;

export function useAdding(options: Options) {
  const { me, refresh } = useWorkspace();
  const say = useMessage();
  const { columns, workspaceId, repoId, teamId, filter, names } = options;
  const page = repoId ? `repo/${repoId}` : `team/${teamId}`;
  const now = useRef({ ...options, me, refresh });
  now.current = { ...options, me, refresh };
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);

  const said = givenWords(givenIn(filter, null, names), names); // All of the filter that they show.
  const known = [...names.people.keys(), ...names.repos.keys()].join(); // They can be gone from what a title was given.
  const adds = useMemo(() => {
    const columnOf = (id: string) => columnFor(id, now.current.columns);
    const wordsFor = (given: Given) => givenWords(stillGiven(given, now.current.names), now.current.names);
    const nameOf = (columnId: string) => `${page} ${columnId}`;
    return {
      page,
      nameOf,
      columnName: (columnId: string) => columnOf(columnId).name,
      open: (columnId: string, row: InRow | null) => boxOf(nameOf(columnId)).open(row),
      wordsOf: (row: InRow | null) => wordsFor(givenIn(now.current.filter, row, now.current.names)),
      wordsFor,
      /** `given` is from when a title was typed: another filter later changes nothing for it. */
      pageOf(columnId: string, row: InRow | null, given = givenIn(now.current.filter, row, now.current.names)): AddPage {
        const { address } = now.current;
        const about = `new ${nameOf(columnId)}`;
        return {
          address,
          workspaceId,
          column: columnOf(columnId).name,
          given,
          async post(title, id, workspaceId) {
            const { me, repoId, teamId, names, refresh } = now.current; // When it is sent: it can have waited for others.
            const body = { id, ...newTicket(title, columnOf(columnId), { workspaceId, me, repoId, teamId, given: stillGiven(given, names) }) };
            try {
              return await api<Made>("work", { method: "POST", body, signal: AbortSignal.timeout(SAVE_LIMIT) });
            } catch (error) {
              // A column, a person or a repo that is gone. Then the next try goes without it.
              if (error instanceof ApiError && [400, 404, 409].includes(error.status)) void refresh();
              throw error;
            }
          },
          onSaved(ticket) {
            say(beside({ text: addedWords(ticket, now.current.columns, now.current.filter) }));
            // The sidebar counts what waits in Triage, and another page can show the ticket too.
            void (isHere.current && ticket.status !== "inbox" ? now.current.reload() : now.current.refresh());
          },
          onFailed: (text) => say(notSaved(about, text)),
          onFine: () => say(isSavedNow(about)),
        };
      },
    };
  }, [page, workspaceId, said, known]);

  useLayoutEffect(() => {
    const backlog = columns.find(({ status }) => status === "backlog");
    if (backlog) moveBoxes(page, columns.map(({ id }) => id), backlog.id, (row, given) => adds.pageOf(backlog.id, row, given));
  }, [columns, page]);
  return adds;
}
