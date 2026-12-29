// What can be done with a card, and the lists to pick a column, a person or a priority from.
import { PRIORITIES } from "@relay/shared";
import { ExternalLink, FileText, Link2 } from "lucide-react";
import { track } from "../../lib/analytics";
import { startPrompt } from "../../lib/start-link";
import { api, useWorkspace } from "../api";
import { capitalize, readTicket, workPath, type BoardColumn } from "../logic";
import { useMessage } from "../Message";
import { beside } from "../messages";
import { Status } from "../parts";
import type { Card as Ticket } from "../types";
import { PriorityMark } from "./Card";
import { Menu, type Anchor, type Item } from "./Menu";

type List = "column" | "assignee" | "priority";
export type MenuPage = "all" | List;

const titles = { column: "Column", assignee: "Assignee", priority: "Priority" };

type Props = {
  card: Ticket;
  /** What to call the ticket. */
  name: string;
  /** The assignee's name. */
  person?: string;
  /** The ones that a card can go to, and the one it is in. */
  columns: BoardColumn[];
  column: BoardColumn;
  /** A key goes straight to one of the lists. */
  start: MenuPage;
  at: Anchor;
  onColumn: (column: BoardColumn) => void;
  onAssignee: (id: string | null, name?: string) => void;
  onPriority: (priority: string) => void;
  onOpen: () => void;
  onClose: () => void;
};

/** Safari only lets a page copy during the press, so text that is still loading is handed over as a promise. */
async function copy(text: Promise<string>) {
  const blob = text.then((given) => new Blob([given], { type: "text/plain" }));
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  } catch {
    await navigator.clipboard.writeText(await text);
  }
}

/** Copies something of a ticket, called `name`, and says so. */
export function useCopied(name: string) {
  const say = useMessage();
  return (text: Promise<string>, what: string, then?: () => void) =>
    void copy(text).then(
      () => {
        say(beside({ text: `Copied the ${what} of ${name}.` }));
        then?.();
      },
      (cause) => say(beside({ problem: `The ${what} of ${name} wasn't copied. ${cause?.name === "Error" ? cause.message : "Your browser didn't allow it."}` })),
    );
}

export function CardMenu({ card, name, person, columns, column, start, at, onColumn, onAssignee, onPriority, onOpen, onClose }: Props) {
  const { me } = useWorkspace();
  const copied = useCopied(name);

  const promptOf = async () => {
    const { item, repo } = readTicket(await api<Record<string, unknown>>(`work/${card.id}`));
    return startPrompt(item, repo?.repoUrl, location.origin);
  };
  const isOver = card.status === "released" || card.status === "dropped";
  const lists: Record<MenuPage, Item<List>[]> = {
    all: [
      { key: "column", label: "Column", value: column.name, opens: "column" },
      { key: "assignee", label: "Assignee", value: person ?? "Unassigned", opens: "assignee" },
      { key: "priority", label: "Priority", value: card.priority ? capitalize(card.priority) : "None", opens: "priority" },
      { key: "open", label: "Open", startsGroup: true, icon: <ExternalLink className="size-4" />, run: onOpen },
      { key: "link", label: "Copy link", icon: <Link2 className="size-4" />, run: () => copied(Promise.resolve(location.origin + workPath(card)), "link") },
      // As on its page: there is nothing left to start.
      ...(isOver ? [] : [{ key: "prompt", label: "Copy start prompt", icon: <FileText className="size-4" />, run: () => copied(promptOf(), "start prompt", () => track("start_from_ticket", { how: "copy" })) }]),
    ],
    column: columns.map((one) => ({ key: one.id, label: one.name, look: <Status status={one.status} label={one.name} />, isChosen: one.id === column.id, run: () => onColumn(one) })),
    assignee: [
      { key: "", label: "Unassigned", isChosen: !card.assigneeId, run: () => onAssignee(null) },
      ...me.members.flatMap(({ user }) => (user ? [{ key: user.id, label: user.name, isChosen: user.id === card.assigneeId, run: () => onAssignee(user.id, user.name) }] : [])),
    ],
    priority: PRIORITIES.map((one) => ({ key: one, label: capitalize(one), icon: <PriorityMark priority={one} />, isChosen: one === card.priority, run: () => onPriority(one) })),
  };
  return <Menu label={(title) => (title ? `${title} of ${name}` : name)} lists={lists} titles={titles} start={start} at={at} onClose={onClose} />;
}
