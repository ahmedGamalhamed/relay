// What can be done with a card, or with all that are selected, and the lists to pick a column, a person, a priority or a repo
// from.
import { PRIORITIES } from "@relay/shared";
import { ExternalLink, FileText, Link2, ListChecks, X } from "lucide-react";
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

export type List = "column" | "assignee" | "priority" | "repo";
export type MenuPage = "all" | List;

const titles = { column: "Column", assignee: "Assignee", priority: "Priority", repo: "Repo" };

type Props = {
  /** The one that it is for, or the selected ones. */
  cards: Ticket[];
  isSelection: boolean;
  /** What to call them. */
  name: string;
  /** The ones that a card can go to, and the one that all of these are in. */
  columns: BoardColumn[];
  column?: BoardColumn;
  /** A key goes straight to one of the lists. */
  start: MenuPage;
  at: Anchor;
  onColumn: (column: BoardColumn) => void;
  onAssignee: (id: string | null) => void;
  onPriority: (priority: string) => void;
  onRepo: (id: string | null) => void;
  /** Left out when no more can be selected. */
  onSelect?: () => void;
  /** Selects nothing any more. */
  onClear: () => void;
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

export function CardMenu({ cards, isSelection, name, columns, column, start, at, onColumn, onAssignee, onPriority, onRepo, onSelect, onClear, onOpen, onClose }: Props) {
  const { me } = useWorkspace();
  const copied = useCopied(name);

  const promptOf = async () => {
    const { item, repo } = readTicket(await api<Record<string, unknown>>(`work/${card.id}`));
    return startPrompt(item, repo?.repoUrl, location.origin);
  };
  const [card] = cards;
  const isOver = card.status === "released" || card.status === "dropped";
  /** What all of them have. Undefined when they differ. */
  const shared = <T,>(of: (card: Ticket) => T) => (cards.every((one) => of(one) === of(card)) ? of(card) : undefined);
  const [assignee, priority, repo] = [shared(({ assigneeId }) => assigneeId || null), shared((one) => one.priority || null), shared(({ repoId }) => repoId)];
  const people = me.members.flatMap(({ user }) => (user ? [user] : []));
  const nameIn = (all: { id: string; name: string }[], id: string | null | undefined, none: string) =>
    id === undefined ? "Several" : id === null ? none : (all.find((one) => one.id === id)?.name ?? "Unknown");
  const lists: Record<MenuPage, Item<List>[]> = {
    all: [
      { key: "column", label: "Column", value: column?.name ?? "Several", opens: "column" },
      { key: "assignee", label: "Assignee", value: nameIn(people, assignee, "Unassigned"), opens: "assignee" },
      { key: "priority", label: "Priority", value: priority === undefined ? "Several" : priority ? capitalize(priority) : "None", opens: "priority" },
      ...(isSelection && me.repos.length ? [{ key: "repo", label: "Repo", value: nameIn(me.repos, repo, "No repo"), opens: "repo" as const }] : []),
      ...(isSelection ? [{ key: "clear", label: "Clear selection", startsGroup: true, icon: <X className="size-4" />, run: onClear }] : []),
      ...(!isSelection && onSelect ? [{ key: "select", label: "Select", startsGroup: true, icon: <ListChecks className="size-4" />, run: onSelect }] : []),
      ...(cards.length > 1 ? [] : [
        { key: "open", label: "Open", startsGroup: !isSelection && !onSelect, icon: <ExternalLink className="size-4" />, run: onOpen },
        { key: "link", label: "Copy link", icon: <Link2 className="size-4" />, run: () => copied(Promise.resolve(location.origin + workPath(card)), "link") },
      ]),
      // As on its page: there is nothing left to start.
      ...(isOver || cards.length > 1 ? [] : [{ key: "prompt", label: "Copy start prompt", icon: <FileText className="size-4" />, run: () => copied(promptOf(), "start prompt", () => track("start_from_ticket", { how: "copy" })) }]),
    ],
    column: columns.map((one) => ({ key: one.id, label: one.name, look: <Status status={one.status} label={one.name} />, isChosen: one.id === column?.id, run: () => onColumn(one) })),
    assignee: [
      { key: "", label: "Unassigned", isChosen: assignee === null, run: () => onAssignee(null) },
      ...people.map(({ id, name }) => ({ key: id, label: name, isChosen: id === assignee, run: () => onAssignee(id) })),
    ],
    priority: PRIORITIES.map((one) => ({ key: one, label: capitalize(one), icon: <PriorityMark priority={one} />, isChosen: one === priority, run: () => onPriority(one) })),
    repo: [
      { key: "", label: "No repo", isChosen: repo === null, run: () => onRepo(null) },
      ...me.repos.map(({ id, name }) => ({ key: id, label: name, isChosen: id === repo, run: () => onRepo(id) })),
    ],
  };
  return <Menu label={(title) => (title ? `${title} of ${name}` : name)} lists={lists} titles={titles} hasHeading={isSelection} start={start} at={at} onClose={onClose} />;
}
