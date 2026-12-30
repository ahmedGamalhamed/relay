// What the small cards for new tickets need from the board that they are on.
import type { Filter } from "@relay/shared";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { api, useWorkspace } from "../api";
import type { BoardColumn } from "../logic";
import { useMessage } from "../Message";
import { beside, isSavedNow, notSaved } from "../messages";
import type { BoardData } from "../types";
import { addedWords, givenIn, givenWords, newTicket, type InRow, type Made } from "./adding";
import type { Names } from "./filters";
import { boxOf, moveBoxes, type AddPage } from "./new-tickets";
import { SAVE_LIMIT } from "./useBoard";

type Options = {
  columns: BoardColumn[];
  /** Whose page it is. */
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
  const { columns, repoId, teamId, filter, names } = options;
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
  useLayoutEffect(() => {
    const backlog = columns.find(({ status }) => status === "backlog");
    if (backlog) moveBoxes(page, columns.map(({ id }) => id), backlog.id);
  }, [columns]);

  const said = givenWords(givenIn(filter, null, names), names); // All of the filter that they show.
  return useMemo(() => {
    const columnOf = (id: string) => now.current.columns.find((column) => column.id === id);
    const nameOf = (columnId: string) => `${page} ${columnId}`;
    return {
      page,
      nameOf,
      columnName: (columnId: string) => columnOf(columnId)?.name ?? "",
      open: (columnId: string, row: InRow | null) => boxOf(nameOf(columnId)).open(row),
      wordsOf: (row: InRow | null) => givenWords(givenIn(now.current.filter, row, now.current.names), now.current.names),
      /** As things are now: another filter later changes nothing for a title that was typed before. */
      pageOf(columnId: string, row: InRow | null): AddPage {
        const { me, repoId, teamId, filter, names, address } = now.current;
        const column = columnOf(columnId) ?? { id: "backlog", name: "Backlog", status: "backlog" as const, hidden: false };
        const given = givenIn(filter, row, names);
        const about = `new ${nameOf(columnId)}`;
        return {
          address,
          column: column.name,
          post: (title) => api<Made>("work", { method: "POST", body: newTicket(title, column, { me, repoId, teamId, given }), signal: AbortSignal.timeout(SAVE_LIMIT) }),
          look: async () => (await api<BoardData>(`board?${now.current.address}`)).cards,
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
  }, [page, said]);
}
